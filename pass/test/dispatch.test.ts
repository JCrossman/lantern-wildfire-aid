import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.js";
import { MemoryDocStore } from "../src/durable.js";
import { bootPassPersistence, type PassFiles } from "../src/persistence.js";
import { SessionStore } from "../src/sessions.js";
import { PassStore } from "../src/store.js";
import { Registrations } from "../src/wallet/registrations.js";

const secret = "unit-test-only-service-secret";
const unavailable = async () => { throw new Error("Upstream offline in test"); };
const claimSecret = "Zm9vYmFyYmF6cXV4cXV1eGNvcmdlZ3JhdWx0Z2FycGx";
let clock: number;
const body = (over: Record<string, unknown> = {}) => ({
  household_id: "hh_d_abc123def456", program_id: "prog_pine01", program_name: "Pine Crossing wildfire support", first_name: "Maya",
  lang: "en", size: 2, pets: 1, accessibility: ["Assisted transport"], region_from: "Pine Crossing (fictional)",
  services: ["lodging", "groceries", "pets"], pin: "4826", claim_secret: claimSecret, ...over,
});
async function instance(docs?: MemoryDocStore, files: PassFiles | null = null, fetcher: typeof fetch = unavailable) {
  const store = new PassStore("/missing-test-seeds", undefined, () => clock);
  const registrations = new Registrations();
  const sessions = new SessionStore();
  const boot = docs ? await bootPassPersistence(docs, { store, registrations, sessions }, files, () => {}) : null;
  const { app } = createApp({ store, sessions, durable: boot?.persister, serviceSecret: secret, fetcher });
  const service = (path: string) => request(app).post(path).set("x-lantern-service-secret", secret);
  return { store, registrations, sessions, app, service, persister: boot?.persister, origin: boot?.origin };
}
const cookieOf = (res: request.Response) => String(res.headers["set-cookie"]).split(";")[0];
beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  clock = Date.UTC(2026, 10, 28, 19);
});

describe("government dispatch issues real Lantern Pass records", () => {
  it("continues the full holder to only their own letter, never a PIN-only viewer or another household", async () => {
    const fetcher = vi.fn(async (_url: string | URL | Request, _options?: RequestInit) =>
      new Response(JSON.stringify({ householdId: body().household_id, residentToken: "resident_letter_1234567890" })));
    const docs = new MemoryDocStore();
    const { service, app } = await instance(docs, null, fetcher as typeof fetch);
    const issued = await service("/api/internal/dispatch/households").send(body()).expect(201);
    const path = `/api/pass/${body().household_id}/letter`;
    await request(app).get(path).expect(403);
    const holder = request.agent(app);
    await holder.post("/api/claim").send({ secret: claimSecret }).expect(200);
    const writes = docs.writes;
    const link = await holder.get(path).expect(200);
    expect(link.body.url).toBe("http://localhost:4001/dispatch/pass/resident_letter_1234567890?next=checkout");
    expect(link.headers["cache-control"]).toContain("no-store");
    expect(docs.writes).toBe(writes);
    expect(fetcher).toHaveBeenCalledWith(`http://localhost:4001/api/internal/dispatch/households/${body().household_id}/letter`,
      expect.objectContaining({ headers: { "x-lantern-service-secret": secret } }));
    await holder.get("/api/pass/hh_d_someoneelse/letter").expect(403);
    const printed = request.agent(app);
    await printed.post("/api/printed/unlock").send({ code: issued.body.pass.code, pin: body().pin }).expect(200);
    await printed.get(path).expect(403);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each([
    { householdId: "hh_d_someoneelse", residentToken: "resident_letter_1234567890" },
    { householdId: body().household_id, residentToken: "https://untrusted.example" },
    null,
  ])("does not substitute an invalid or different household letter", async value => {
    const { service, app } = await instance(undefined, null, (async () => new Response(JSON.stringify(value))) as typeof fetch);
    await service("/api/internal/dispatch/households").send(body()).expect(201);
    const holder = request.agent(app);
    await holder.post("/api/claim").send({ secret: claimSecret }).expect(200);
    const result = await holder.get(`/api/pass/${body().household_id}/letter`).expect(503);
    expect(result.body.url).toBeUndefined();
    expect(result.body.error).toContain("Your pass and funds are unchanged");
  });
  it("gives the holder a recoverable error when their letter service is offline", async () => {
    const { service, app } = await instance();
    await service("/api/internal/dispatch/households").send(body()).expect(201);
    const holder = request.agent(app);
    await holder.post("/api/claim").send({ secret: claimSecret }).expect(200);
    await holder.get(`/api/pass/${body().household_id}/letter`).expect(503);
  });
  it("issues once, replays a retry without a second pass or PIN change, and refuses different details", async () => {
    const { service, store, app } = await instance();
    await request(app).post("/api/internal/dispatch/households").send(body()).expect(401);
    const first = await service("/api/internal/dispatch/households").send(body()).expect(201);
    expect(first.body).toMatchObject({ status: "issued", replayed: false, household_id: "hh_d_abc123def456", pass: { tier: "signed_in", status: "active" } });
    expect(first.body.pass.code).toMatch(/^LP1\./);
    expect(Date.parse(first.body.pass.expires_at) - clock).toBe(30 * 86400000);
    const replay = await service("/api/internal/dispatch/households").send(body()).expect(200);
    expect(replay.body).toMatchObject({ replayed: true, pass: { code: first.body.pass.code } });
    expect(store.state.passes.filter(p => p.household_id === "hh_d_abc123def456")).toHaveLength(1);
    await service("/api/internal/dispatch/households").send(body({ size: 3 })).expect(409);
    expect(store.verifyPin("hh_d_abc123def456", "4826").ok).toBe(true);
    const h = store.household("hh_d_abc123def456")!;
    expect(h.entitlements.map(e => e.service)).toEqual(["groceries", "lodging", "pets", "info"]);
    expect(h.medication_list).toEqual([]);
    expect(JSON.stringify(h)).not.toContain(claimSecret);
  });
  it("accepts only non-medical access needs and well-formed requests", async () => {
    const { service } = await instance();
    for (const bad of [{ accessibility: ["Oxygen tank / equipment"] }, { services: ["health"] }, { household_id: "hh_priya" }, { pin: "12" }, { claim_secret: "short" }, { services: [] }])
      await service("/api/internal/dispatch/households").send(body(bad)).expect(400);
  });
  it("opens the pass from the letter link as its owner, and stops once the pass is closed", async () => {
    const { service, app } = await instance();
    await service("/api/internal/dispatch/households").send(body()).expect(201);
    await request(app).post("/api/claim").send({ secret: "x".repeat(43) }).expect(410);
    const opened = await request(app).post("/api/claim").send({ secret: claimSecret }).expect(200);
    expect(opened.body.redirect).toBe("/pass/hh_d_abc123def456");
    const pass = await request(app).get("/api/pass/hh_d_abc123def456").set("Cookie", cookieOf(opened)).expect(200);
    expect(pass.body.read_only).toBe(false);
    expect(pass.body.ledger).toMatchObject({ source: "unavailable", allowances: [] });
    expect(pass.body.household.activity_log.at(-1).what).toBe("Opened the pass from the household letter link.");
    await request(app).post(`/api/pass/${pass.body.pass.id}/revoke`).set("Cookie", cookieOf(opened)).send({}).expect(200);
    await request(app).post("/api/claim").send({ secret: claimSecret }).expect(410);
  });
  it("sends funded support to partner checkout instead of a desk claim, and follows the lodging balance", async () => {
    let remaining = 54000;
    const fetcher = (async (input: string | URL | Request) => {
      if (!String(input).includes("/allowances")) throw new Error("App must not be called for a dispatched household");
      return new Response(JSON.stringify({ allowances: [{ household_id: "hh_d_abc123def456", category: "lodging", amount_cents: 54000, remaining_cents: remaining, status: "active", valid_from: "2026-01-01T00:00:00Z", valid_to: "2027-01-01T00:00:00Z" }], recent: [] }));
    }) as typeof fetch;
    const { service, app } = await instance(undefined, null, fetcher);
    const issued = await service("/api/internal/dispatch/households").send(body()).expect(201);
    const desk = request.agent(app);
    await desk.post("/api/desk/login").send({ role: "reception" }).expect(200);
    const verified = await desk.post("/api/desk/verify").send({ role: "reception", code: issued.body.pass.code }).expect(200);
    const checkout = new URL(verified.body.checkout.url);
    expect(checkout.origin).toBe("http://localhost:4003");
    expect(Object.fromEntries(new URLSearchParams(checkout.hash.slice(1)))).toEqual({
      dispatch_code: issued.body.pass.short_code, category: "lodging", return_view: "desk", continuation: expect.any(String),
    });
    expect(JSON.stringify(verified.body)).not.toMatch(/4826|claim_secret|residentToken|medication_list/);
    await desk.post("/api/desk/verify").send({ role: "pharmacy", code: issued.body.pass.code }).expect(403);
    const claim = await desk.post("/api/desk/claim").send({ role: "reception", code: issued.body.pass.code, item: "lodging" }).expect(409);
    expect(claim.body.error).toContain("Lantern Pay");
    const status = async () => (await request(app).get("/api/pass/hh_d_abc123def456").set("x-lantern-service-secret", secret).expect(200)).body.lodging;
    expect(await status()).toEqual({ status: "ready", source: "live" });
    remaining = 36000; clock += 5000;
    expect(await status()).toEqual({ status: "in_progress", source: "live" });
    remaining = 0; clock += 5000;
    expect(await status()).toMatchObject({ status: "done" });
  });
  it("offers only the signed-in desk's allocated checkout, without making a claim", async () => {
    const { service, app, store } = await instance();
    const issued = await service("/api/internal/dispatch/households").send(body({ services: ["pharmacy"] })).expect(201);
    const desk = request.agent(app);
    await desk.post("/api/desk/login").send({ role: "pharmacy" }).expect(200);
    const checked = await desk.post("/api/desk/verify").send({ role: "pharmacy", code: issued.body.pass.code }).expect(200);
    const params = new URLSearchParams(new URL(checked.body.checkout.url).hash.slice(1));
    expect(params.get("category")).toBe("pharmacy");
    expect(params.get("dispatch_code")).toBe(issued.body.pass.short_code);
    expect(store.state.claims).toEqual([]);
    await desk.post("/api/desk/login").send({ role: "reception" }).expect(200);
    const other = await desk.post("/api/desk/verify").send({ role: "reception", code: issued.body.pass.code }).expect(200);
    expect(other.body.checkout).toBeUndefined();
  });
  it("reports pass state and scan events to the program office, never medical details", async () => {
    const { service } = await instance();
    const issued = await service("/api/internal/dispatch/households").send(body()).expect(201);
    await service("/api/internal/resolve").send({ code: issued.body.pass.code }).expect(200);
    const status = await service("/api/internal/dispatch/status").send({ household_ids: ["hh_d_abc123def456", "hh_d_unknown000000"] }).expect(200);
    expect(status.body.households[0]).toMatchObject({ found: true, program_id: "prog_pine01", pass: { status: "active", replaced: false } });
    expect(status.body.households[0].events.map((e: { what: string }) => e.what)).toEqual(["Pine Crossing wildfire support issued this pass for your household.", "A service checked your pass."]);
    expect(status.body.households[1]).toEqual({ household_id: "hh_d_unknown000000", found: false });
    expect(JSON.stringify(status.body)).not.toMatch(/medication|oxygen|PIN|claim_hash|LP1\./);
    await service("/api/internal/dispatch/status").send({ household_ids: ["hh_priya"] }).expect(400);
  });
});

describe("durable Lantern Pass state", () => {
  it("keeps households, passes, PINs, sessions and Wallet registrations across a restart without duplicating them", async () => {
    const docs = new MemoryDocStore();
    const one = await instance(docs);
    expect(one.origin).toBe("seeded (created) v1");
    const issued = await one.service("/api/internal/dispatch/households").send(body()).expect(201);
    const opened = await request(one.app).post("/api/claim").send({ secret: claimSecret }).expect(200);
    one.registrations.register(issued.body.pass.id, "device-1", "push-1");
    await one.persister!.flush();
    const two = await instance(docs);
    expect(two.origin).toMatch(/^loaded v\d+$/);
    expect(two.store.find(issued.body.pass.code)?.household_id).toBe("hh_d_abc123def456");
    expect(two.store.verifyPin("hh_d_abc123def456", "4826").ok).toBe(true);
    expect(two.registrations.devices(issued.body.pass.id)).toHaveLength(1);
    await request(two.app).get("/api/pass/hh_d_abc123def456").set("Cookie", cookieOf(opened)).expect(200);
    const replay = await two.service("/api/internal/dispatch/households").send(body()).expect(200);
    expect(replay.body.pass.code).toBe(issued.body.pass.code);
    expect(two.store.state.households.filter(h => h.household_id === "hh_d_abc123def456")).toHaveLength(1);
    expect(JSON.stringify(await docs.read("pass"))).not.toContain(cookieOf(opened).split("=")[1]);
  });
  it("refuses to report an issued pass when the commit fails, and keeps nothing of it", async () => {
    const docs = new MemoryDocStore();
    const one = await instance(docs);
    docs.failWrites = 1;
    const failed = await one.service("/api/internal/dispatch/households").send(body()).expect(503);
    expect(failed.body.error).toBe("state_not_saved");
    expect(one.store.household("hh_d_abc123def456")).toBeUndefined();
    await one.service("/api/internal/dispatch/households").send(body()).expect(201);
  });
  it("does not let a status poll rewrite the document, and refuses a wipe", async () => {
    const docs = new MemoryDocStore();
    const one = await instance(docs);
    await one.service("/api/internal/dispatch/households").send(body()).expect(201);
    const writes = docs.writes;
    await one.service("/api/internal/dispatch/status").send({ household_ids: ["hh_d_abc123def456"] }).expect(200);
    expect(docs.writes).toBe(writes);
    await one.service("/api/admin/reset").send({}).expect(409);
    expect(one.store.household("hh_d_abc123def456")).toBeDefined();
  });
  it("imports a restored file snapshot once, re-imports a restaged one only before new writes, then keeps the database", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pass-import-"));
    const files = { state: join(dir, "pass.json"), wallet: join(dir, "wallet-registrations.json") };
    const legacy = new PassStore("/missing-test-seeds", undefined, () => clock);
    const write = (first: string) => {
      legacy.state.households[0].first_name = first;
      writeFileSync(files.state, JSON.stringify(legacy.state));
      writeFileSync(files.wallet, JSON.stringify({ devices: { serial1: { dev1: { pushToken: "p" } } }, updated: { serial1: 1 } }));
    };
    write("Snapshot");
    const docs = new MemoryDocStore();
    const id = legacy.state.households[0].household_id;
    const one = await instance(docs, files);
    expect(one.origin).toBe("imported the file snapshot (created) v1");
    expect(one.registrations.devices("serial1")).toHaveLength(1);
    expect((await instance(docs, files)).origin).toBe("loaded v1");
    write("Restaged");
    const restaged = await instance(docs, files);
    expect(restaged.origin).toBe("re-imported a restaged file snapshot as v2");
    expect(restaged.store.household(id)?.first_name).toBe("Restaged");
    await restaged.service("/api/internal/dispatch/households").send(body()).expect(201);
    write("Stale");
    const kept = await instance(docs, files);
    expect(kept.origin).toMatch(/ignored a different file snapshot/);
    expect(kept.store.household(id)?.first_name).toBe("Restaged");
    expect(kept.store.household("hh_d_abc123def456")).toBeDefined();
  });
});
