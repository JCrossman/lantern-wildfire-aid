import jsQR from "jsqr";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../server/api.js";
import { createDispatchService, DISPATCH_LIMITS, PROGRAM_HEADER } from "../server/dispatch.js";
import { MemoryDocStore } from "../server/durable.js";
import { appendAccessGrant } from "../server/gate.js";
import { allHouseholds, allocation } from "../shared/dispatch-model.js";
import { dispatchService, fakeLantern, PASS_URL, PAY_URL } from "./fake-lantern.js";

/** Rasterises the qrcode package's SVG (one stroked path of 1-unit runs) and decodes it like a camera would. */
function decodeSvg(svg: string) {
  const size = Number(/viewBox="0 0 (\d+)/.exec(svg)![1]);
  const path = /stroke="#000000" d="([^"]+)"/.exec(svg)![1];
  const scale = 4, width = size * scale;
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
  let x = 0, y = 0;
  for (const [, command, a, b] of path.matchAll(/([Mmh])([\d.-]+)(?: ([\d.-]+))?/g)) {
    if (command === "M") { x = Number(a); y = Number(b); continue; }
    if (command === "m") { x += Number(a); y += Number(b); continue; }
    for (let column = x; column < x + Number(a); column++) for (let i = 0; i < scale; i++) for (let j = 0; j < scale; j++) {
      const offset = ((Math.floor(y) * scale + i) * width + column * scale + j) * 4;
      pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = 0;
    }
    x += Number(a);
  }
  return jsQR(pixels, width, width)?.data;
}

const MEDICAL = /oxygen|concentrator|powered|refrigerat|medication|clinical|wheelchair|walker|evacuation|assembly/i;
const maya = allHouseholds.find(h => h.id === "PINE-01")!;
const order = { days: 3, delivery: "assisted", households: [{ householdId: "PINE-01", services: ["lodging", "groceries", "health"] }, { householdId: "PINE-02", services: ["groceries"] }] };
type Household = { rosterId: string; householdId: string; residentToken: string; state: string; shortCode?: string; error?: { step: string }; services: { id: string; planned: number; allocated: number | null; spent: number | null; available: number | null }[] };

function setup(ctx = dispatchService()) {
  const app = createApp(undefined, { serviceSecret: "test-letter-service", dispatch: { service: ctx.service, publicUrl: "https://lantern.example/", handoff: url => appendAccessGrant(url, "grant-1") } });
  const programOf = (id: string) => request(app).get("/api/dispatch/program").set(PROGRAM_HEADER, id);
  const issued = (path: string) => ctx.lantern.calls.filter(c => c.path === path && c.body);
  return { ...ctx, app, programOf, issued };
}
const household = (program: { households: Household[] }, rosterId: string) => program.households.find(h => h.rosterId === rosterId)!;

describe("emergency dispatch through Lantern Pass and Pay", () => {
  it("returns the existing letter only to the trusted service without issuing or funding again", async () => {
    const store = new MemoryDocStore();
    const { app, lantern } = setup(dispatchService(fakeLantern(), store));
    const created = (await request(app).post("/api/dispatch/programs").send(order).expect(201)).body;
    const m = household(created.program, "PINE-01"), path = `/api/internal/dispatch/households/${m.householdId}/letter`;
    const writes = store.writes, calls = lantern.calls.length;
    await request(app).get(path).expect(401);
    const link = await request(app).get(path).set("x-lantern-service-secret", "test-letter-service").expect(200);
    expect(link.body).toEqual({ householdId: m.householdId, residentToken: m.residentToken });
    expect(link.headers["cache-control"]).toBe("no-store");
    expect(store.writes).toBe(writes);
    expect(lantern.calls).toHaveLength(calls);
    await request(app).get("/api/internal/dispatch/households/missing/letter").set("x-lantern-service-secret", "test-letter-service").expect(404);
    const offline = new MemoryDocStore();
    offline.failReads = 1;
    const unavailable = setup(dispatchService(fakeLantern(), offline));
    await request(unavailable.app).get(path).set("x-lantern-service-secret", "test-letter-service").expect(503);
  });
  it("issues a real pass and funds allowances computed on the server, then reflects service use", async () => {
    const { app, lantern, programOf } = setup();
    const created = await request(app).post("/api/dispatch/programs")
      .send({ ...order, households: [{ ...order.households[0], amounts: { lodging: 99999999 } }, order.households[1]] }).expect(201);
    const program = created.body.program;
    expect(program.complete).toBe(true);
    const m = household(program, "PINE-01");
    expect(m.householdId).toMatch(/^hh_d_[a-z0-9]{16}$/);
    expect(m.shortCode).toMatch(/^LP-\d+$/);
    const expected = allocation(maya, 3, ["lodging", "groceries", "health"]);
    expect(m.services.map(s => [s.id, s.planned, s.allocated, s.available])).toEqual([
      ["lodging", expected.lodging, expected.lodging, expected.lodging], ["groceries", expected.groceries, expected.groceries, expected.groceries], ["health", expected.health, expected.health, expected.health]]);
    expect(program.totals).toMatchObject({ planned: 129000, allocated: 129000, spent: 0, available: 129000 });

    const issue = lantern.calls.find(c => c.path === "/api/internal/dispatch/households" && c.body.household_id === m.householdId)!.body;
    expect(issue).toMatchObject({ first_name: "Maya", lang: "en", size: 2, pets: 1, services: ["lodging", "groceries", "pharmacy"], accessibility: ["Assisted transport"], region_from: "Pine Crossing, fictional Pine Valley" });
    expect(issue.pin).toMatch(/^\d{4}$/);
    expect(String(issue.claim_secret)).toHaveLength(43);
    const fund = lantern.calls.find(c => c.path === "/api/internal/dispatch/fund" && c.body.household_id === m.householdId)!.body;
    expect(fund.allocations).toEqual([{ category: "lodging", amount_cents: 54000 }, { category: "groceries", amount_cents: 21000 }, { category: "pharmacy", amount_cents: 12000 }]);
    expect(JSON.stringify(lantern.calls)).not.toMatch(MEDICAL);

    const resident = (await request(app).get(`/api/dispatch/passes/${m.residentToken}`).expect(200)).body;
    expect(decodeSvg(resident.qrSvg)).toBe(lantern.passes.get(m.householdId)!.pass.code);
    expect(resident).toMatchObject({ firstName: "Maya", pin: issue.pin, pass: { shortCode: m.shortCode, replaced: false } });
    expect(JSON.stringify(resident)).not.toMatch(MEDICAL);

    lantern.spend(m.householdId, "groceries", 4318);
    const after = (await request(app).get(`/api/dispatch/passes/${m.residentToken}`)).body;
    expect(after.services.find((s: { id: string }) => s.id === "groceries")).toMatchObject({ allocated: 21000, spent: 4318, available: 16682 });
    const view = (await programOf(created.body.programId).expect(200)).body;
    expect(view.events).toEqual([expect.objectContaining({ rosterId: "PINE-01", serviceLabel: "Food & essentials", provider: "Northfield Market", amount: 4318, status: "captured" })]);
    expect(view.totals).toMatchObject({ allocated: 129000, spent: 4318, available: 129000 - 4318 });

    const other = (await request(app).post("/api/dispatch/programs").send({ ...order, households: [order.households[0]] }).expect(201)).body;
    expect(other.programId).not.toBe(created.body.programId);
    expect(household(other.program, "PINE-01").householdId).not.toBe(m.householdId);
    await request(app).get("/api/dispatch/program").expect(404);
    await request(app).get("/api/dispatch/program").set(PROGRAM_HEADER, "not-a-real-program-id-000").expect(404);
    expect((await request(app).get("/healthz")).body).toMatchObject({ dispatch_records: "memory", dispatch_records_healthy: true });
  });

  it("rejects bad orders before anything is issued, including support a household cannot use", async () => {
    const { app, lantern } = setup();
    const id = (await request(app).post("/api/dispatch/programs").send({ ...order, households: [order.households[0]] }).expect(201)).body.programId;
    const before = lantern.calls.length;
    const send = (households: unknown, days = 3) => request(app).post("/api/dispatch/program/passes").set(PROGRAM_HEADER, id).send({ days, delivery: "digital", households });
    await send([{ householdId: "NOWHERE-01", services: ["lodging"] }]).expect(400);
    await send([{ householdId: "PINE-03", services: [] }]).expect(400);
    await send([{ householdId: "PINE-03", services: ["lodging"] }], 8).expect(400);
    await send([]).expect(400);
    expect((await send([{ householdId: "PINE-02", services: ["groceries", "pets"] }]).expect(400)).body.error).toMatch(/no pets/);
    await send([{ householdId: "PINE-03", services: ["lodging"] }, { householdId: "PINE-03", services: ["groceries"] }]).expect(409);
    await send([{ householdId: "PINE-01", services: ["groceries"] }]).expect(409);
    expect(lantern.calls.length).toBe(before);
    await request(app).post("/api/dispatch/program/passes").set(PROGRAM_HEADER, "not-a-real-program-id-000").send({ days: 1, delivery: "digital", households: [{ householdId: "PINE-03", services: ["lodging"] }] }).expect(404);
  });

  it("reports a partial dispatch honestly and retries without duplicating passes or funding", async () => {
    const { app, lantern, programOf } = setup();
    lantern.down.pay = true;
    const failed = await request(app).post("/api/dispatch/programs").send(order).expect(502);
    expect(failed.body.error).toMatch(/^2 of 2 households are not ready: 2 of 2 have a pass, 0 are funded/);
    expect(failed.body.program).toMatchObject({ complete: false, sources: { pay: "unavailable" }, totals: { planned: 129000, allocated: null } });
    const id = failed.body.programId as string;
    expect(failed.body.program.households.map((h: Household) => [h.state, h.error?.step])).toEqual([["pass_issued", "funding"], ["pass_issued", "funding"]]);

    lantern.down.pay = false;
    const count = (path: string) => lantern.calls.filter(c => c.path === path).length;
    const issuedBefore = count("/api/internal/dispatch/households");
    const [a, b] = await Promise.all([request(app).post("/api/dispatch/program/retry").set(PROGRAM_HEADER, id), request(app).post("/api/dispatch/program/retry").set(PROGRAM_HEADER, id)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(b.body.program.complete).toBe(true);
    expect(count("/api/internal/dispatch/households")).toBe(issuedBefore);
    expect(lantern.funded.size).toBe(2);
    const fundCalls = count("/api/internal/dispatch/fund");
    await request(app).post("/api/dispatch/program/retry").set(PROGRAM_HEADER, id).expect(200);
    expect(count("/api/internal/dispatch/fund")).toBe(fundCalls);
    expect((await programOf(id)).body.totals).toMatchObject({ allocated: 129000, spent: 0 });

    lantern.failNext.set("/api/internal/dispatch/households", 1);
    const partial = await request(app).post("/api/dispatch/programs").send(order).expect(502);
    expect(partial.body.error).toMatch(/^1 of 2 households are not ready: 1 of 2 have a pass, 1 are funded/);
    const stuck = partial.body.program.households.find((h: Household) => h.state === "pending") as Household;
    expect(stuck.error?.step).toBe("pass");
    await request(app).post("/api/dispatch/program/retry").set(PROGRAM_HEADER, partial.body.programId).expect(200);
    const attempts = lantern.calls.filter(c => c.path === "/api/internal/dispatch/households" && c.body.household_id === stuck.householdId).map(c => JSON.stringify(c.body));
    expect(attempts).toHaveLength(2);
    expect(new Set(attempts).size).toBe(1);
  });

  it("replays a resent program request instead of dispatching the households again", async () => {
    const { app, lantern } = setup();
    const count = (path: string) => lantern.calls.filter(c => c.path === path).length;
    const resend = { ...order, requestId: "req_resent_dispatch_0001" };
    const [a, b] = await Promise.all([request(app).post("/api/dispatch/programs").send(resend), request(app).post("/api/dispatch/programs").send(resend)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(b.body.programId).toBe(a.body.programId);
    const again = await request(app).post("/api/dispatch/programs").send(resend).expect(201);
    expect(again.body.programId).toBe(a.body.programId);
    expect(again.body.program.households).toHaveLength(2);
    expect([count("/api/internal/dispatch/households"), count("/api/internal/dispatch/fund")]).toEqual([2, 2]);
    await request(app).post("/api/dispatch/programs").send({ ...order, requestId: "short" }).expect(400);
  });

  it("commits before contacting Pass or Pay and keeps every record across a restart", async () => {
    const lantern = fakeLantern(), store = new MemoryDocStore();
    const first = setup(dispatchService(lantern, store));
    await first.service.ready();
    store.failWrites = 1;
    expect((await request(first.app).post("/api/dispatch/programs").send(order).expect(503)).body.error).toMatch(/nothing was issued or funded/);
    expect(lantern.calls).toHaveLength(0);
    const created = (await request(first.app).post("/api/dispatch/programs").send(order).expect(201)).body;
    const m = household(created.program, "PINE-01");
    const pin = (await request(first.app).get(`/api/dispatch/passes/${m.residentToken}`)).body.pin;
    const writes = store.writes;
    await first.programOf(created.programId).expect(200);
    expect(store.writes).toBe(writes);

    const restarted = setup(dispatchService(lantern, store));
    const view = (await restarted.programOf(created.programId).expect(200)).body;
    expect(view.households.map((h: Household) => [h.rosterId, h.householdId, h.shortCode, h.state])).toEqual(created.program.households.map((h: Household) => [h.rosterId, h.householdId, h.shortCode, h.state]));
    const resident = (await request(restarted.app).get(`/api/dispatch/passes/${m.residentToken}`).expect(200)).body;
    expect(resident.pin).toBe(pin);
    expect(decodeSvg(resident.qrSvg)).toBe(lantern.passes.get(m.householdId)!.pass.code);
    const writesOrFunds = () => lantern.calls.filter(c => c.path.endsWith("/households") || c.path.endsWith("/fund")).length;
    const before = writesOrFunds();
    await request(restarted.app).post("/api/dispatch/program/retry").set(PROGRAM_HEADER, created.programId).expect(200);
    expect(writesOrFunds()).toBe(before);
  });

  it("reports an unavailable record store and an unreadable Pass or Pay instead of guessing", async () => {
    const lantern = fakeLantern(), store = new MemoryDocStore();
    store.failReads = 1;
    const { app, programOf } = setup(dispatchService(lantern, store));
    expect((await request(app).get("/api/dispatch/program").set(PROGRAM_HEADER, "not-a-real-program-id-000").expect(503)).body.error).toMatch(/unavailable/);
    const created = (await request(app).post("/api/dispatch/programs").send(order).expect(201)).body;

    lantern.down.payReads = true;
    const view = (await programOf(created.programId).expect(200)).body;
    expect(view.sources).toMatchObject({ pass: "ok", pay: "unavailable" });
    expect(view.sources.message).toMatch(/not shown rather than guessed/);
    expect(view.totals).toMatchObject({ planned: 129000, allocated: null, spent: null, available: null });
    expect(household(view, "PINE-01").services[0]).toMatchObject({ planned: 54000, allocated: null, available: null });

    lantern.down.payReads = false;
    lantern.down.passReads = true;
    const noPass = (await programOf(created.programId).expect(200)).body;
    expect(noPass.sources.pass).toBe("unavailable");
    expect(household(noPass, "PINE-01").shortCode).toBe(household(created.program, "PINE-01").shortCode);
  });

  it("builds phone handoff links with the access grant ahead of the claim secret", async () => {
    const { app, lantern } = setup();
    const created = (await request(app).post("/api/dispatch/programs").send(order).expect(201)).body;
    const m = household(created.program, "PINE-01");
    const secret = lantern.calls.find(c => c.body.household_id === m.householdId)!.body.claim_secret;
    const handoff = (body: object) => request(app).post("/api/dispatch/handoff").send(body);
    const claim = (await handoff({ target: "claim", residentToken: m.residentToken }).expect(200)).body;
    expect(claim.url).toBe(`${PASS_URL}/claim?lantern_access=grant-1#${secret}`);
    expect(decodeSvg(claim.qrSvg)).toBe(claim.url);
    expect((await handoff({ target: "letter", residentToken: m.residentToken }).expect(200)).body.url).toBe(`https://lantern.example/dispatch/pass/${m.residentToken}?lantern_access=grant-1`);
    expect((await handoff({ target: "desk" }).expect(200)).body.url).toBe(`${PASS_URL}/desk?lantern_access=grant-1`);
    expect((await handoff({ target: "cashier" }).expect(200)).body.url).toBe(`${PAY_URL}/?lantern_access=grant-1`);
    await handoff({ target: "claim", residentToken: "missing-token-aaaaaaaaaaaa" }).expect(404);
    await handoff({ target: "letter", residentToken: "missing-token-aaaaaaaaaaaa" }).expect(404);
    await handoff({ target: "provider" }).expect(400);

    const unconnected = createApp(undefined, { dispatch: { service: createDispatchService({ log: () => {} }) } });
    await request(unconnected).post("/api/dispatch/handoff").send({ target: "desk" }).expect(503);
    const refused = await request(unconnected).post("/api/dispatch/programs").send(order).expect(502);
    expect(refused.body.program.households[0].error.message).toMatch(/Lantern Pass: not connected/);
  });

  it("lets a shared demo network start many programs before limiting one connection", async () => {
    const { app } = setup();
    const one = { ...order, households: [order.households[1]] };
    for (let i = 0; i < DISPATCH_LIMITS.programsPerConnection; i++) await request(app).post("/api/dispatch/programs").send(one).expect(201);
    const limited = await request(app).post("/api/dispatch/programs").send(one).expect(429);
    expect(limited.headers["retry-after"]).toBeDefined();
  }, 30_000);

  it("hands the selected funded pass to checkout without its PIN or program credential, and refuses unusable support", async () => {
    const { app, lantern } = setup();
    const created = (await request(app).post("/api/dispatch/programs").send(order).expect(201)).body;
    const m = household(created.program, "PINE-01");
    const body = { target: "checkout", residentToken: m.residentToken, service: "groceries", continuation: "browser_bookmark_12345678" };
    const send = (changes = {}) => request(app).post("/api/dispatch/handoff").send({ ...body, ...changes });
    const result = (await send().expect(200)).body;
    const url = new URL(result.url), fragment = new URLSearchParams(url.hash.slice(1));
    expect(url.origin).toBe(PAY_URL);
    expect(url.searchParams.get("lantern_access")).toBe("grant-1");
    expect(Object.fromEntries(fragment)).toEqual({ dispatch_code: m.shortCode, category: "groceries", continuation: body.continuation });
    expect(decodeSvg(result.qrSvg)).toBe(result.url);
    expect(result.url).not.toContain(created.programId);
    expect(result.url).not.toContain(m.residentToken);
    expect(fragment.has("pin")).toBe(false);
    const resident = new URL((await send({ returnView: "resident" }).expect(200)).body.url);
    expect(new URLSearchParams(resident.hash.slice(1)).get("return_view")).toBe("resident");
    await send({ returnView: "https://untrusted.example" }).expect(400);
    await send({ service: "pets" }).expect(409);
    await send({ continuation: "bad" }).expect(400);
    const allowance = lantern.funded.get(m.householdId)!.allowances.find(a => a.category === "groceries")!;
    allowance.remaining_cents = 0;
    await send().expect(409);
    allowance.remaining_cents = 1000;
    allowance.valid_to = "2020-01-01";
    await send().expect(409);
    allowance.valid_to = "2027-01-31";
    for (const status of ["expired", "revoked", "replaced"]) {
      lantern.passes.get(m.householdId)!.pass.status = status;
      await send().expect(409);
    }
    lantern.passes.get(m.householdId)!.pass.status = "active";
    lantern.down.payReads = true;
    await send().expect(503);
    lantern.down.payReads = false;
    lantern.down.pay = true;
    const partial = (await request(app).post("/api/dispatch/programs").send(order).expect(502)).body;
    await send({ residentToken: partial.program.households[0].residentToken }).expect(503);
  });
});
