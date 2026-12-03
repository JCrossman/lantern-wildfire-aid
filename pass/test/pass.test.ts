import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { Router } from "express";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, passGateExempt } from "../src/app.js";
import { createGate } from "../src/gate.js";
import { PassStore } from "../src/store.js";
import { createWalletRouter } from "../src/wallet/index.js";
import { roles, type Role } from "../src/types.js";
import jsQR from "jsqr";

const secret = "unit-test-only-service-secret";
const deskPasscode = "unit-test-desk-passcode";
const unavailable = async () => { throw new Error("Upstream offline in test"); };
let clock: number;
let store: PassStore;
let api: ReturnType<typeof createApp>["app"];
let code: string;
let id: string;
let householdId: string;
beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  clock = Date.UTC(2026, 10, 28, 19);
  store = new PassStore("/missing-test-seeds", undefined, () => clock);
  api = createApp({ store, serviceSecret: secret, deskPasscode, fetcher: unavailable }).app;
  householdId = store.state.households[0].household_id;
  const pass = store.issue(store.state.households[0], "signed_in", "2468");
  code = pass.code; id = pass.id;
});
afterEach(() => { vi.restoreAllMocks(); });
/** Rasterizes the qrcode package's SVG (one stroke run per module row) so the code a screen shows can be decoded. */
function decodeQrSvg(svg: string) {
  const size = Number(/viewBox="0 0 (\d+) \1"/.exec(svg)![1]), scale = 4;
  const pixels = new Uint8ClampedArray(size * scale * size * scale * 4).fill(255);
  let x = 0, y = 0;
  for (const [, op, a, b] of /stroke="#000000" d="([^"]+)"/.exec(svg)![1].matchAll(/([Mmh])(-?[\d.]+)(?: (-?[\d.]+))?/g)) {
    if (op === "M") { x = +a; y = +b; } else if (op === "m") { x += +a; y += +b; }
    else for (let column = x; column < x + +a; column++) for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) pixels.fill(0, ((Math.floor(y) * scale + dy) * size * scale + column * scale + dx) * 4, ((Math.floor(y) * scale + dy) * size * scale + column * scale + dx) * 4 + 3);
    if (op === "h") x += +a;
  }
  return jsQR(pixels, size * scale, size * scale)?.data;
}
const service = (path: string) => request(api).post(path).set("x-lantern-service-secret", secret);
async function desk(role: Role) {
  const agent = request.agent(api);
  await agent.post("/api/desk/login").send({ role, passcode: deskPasscode }).expect(200);
  return agent;
}
async function holder(app = api) {
  const agent = request.agent(app);
  await agent.post("/api/auth/demo").send({ identity_id: "id_priya" }).expect(200);
  return agent;
}
type LiveCode = { code: string; value: string; handle: string; expires_at: string; qr_svg: string };
async function liveCode(agent?: Awaited<ReturnType<typeof holder>>): Promise<LiveCode> {
  return (await (agent ?? await holder()).post(`/api/pass/${householdId}/use-code`).expect(201)).body;
}
/** A desk that checked the holder's one-time code, ready to record support. */
async function checked(role: Role) {
  const agent = await desk(role);
  const { body } = await agent.post("/api/desk/verify").send({ code: (await liveCode()).value, role }).expect(200);
  return { agent, check: body.check_id as string, body };
}

describe("production canonical host", () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  it("blocks revision-host requests before all routes and body parsing, ignoring forwarded host", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PASS_URL", "https://pass.example");
    const guarded = createApp({ store, serviceSecret: secret, fetcher: unavailable }).app;
    const before = structuredClone(store.state);
    for (const path of ["/api/auth/demo", "/api/internal/verify-pin", "/api/wallet/apple/v1/devices/device/registrations/type/serial", "/api/wallet/install/exchange", "/api/admin/reset"]) {
      await request(guarded).post(path).set("Host", "candidate.example").set("X-Forwarded-Host", "pass.example")
        .set("x-lantern-service-secret", secret).set("Content-Type", "application/json").send("{").expect(421);
    }
    await request(guarded).get("/api/config").set("Host", "candidate.example").expect(421);
    for (const path of ["/healthz", "/api/wallet/availability"]) {
      await request(guarded).get(path).set("Host", "localhost:4002").expect(200);
      await request(guarded).head(path).set("Host", "localhost:4002").expect(421);
      await request(guarded).post(path).set("Host", "localhost:4002").expect(421);
    }
    expect(store.state).toEqual(before);
    await request(guarded).post("/api/auth/demo").set("Host", "pass.example").set("X-Forwarded-Host", "candidate.example")
      .send({ identity_id: "id_priya" }).expect(200);
  });
  it.each([["development", "https://pass.example"], ["production", ""]])("keeps local access when NODE_ENV=%s and PASS_URL=%s", async (environment, passUrl) => {
    vi.stubEnv("NODE_ENV", environment);
    vi.stubEnv("PASS_URL", passUrl);
    const local = createApp({ store, fetcher: unavailable }).app;
    await request(local).get("/api/config").set("Host", "localhost:4002").expect(200);
  });
});

describe("role-scoped scans", () => {
  const fields: Record<Role, string[]> = {
    reception: ["size", "accessibility", "lodging"],
    food: ["size", "meals", "dietary_notes"],
    funding: ["identity_verified", "eligibility_verified", "simulated", "allowances_issued"],
    pharmacy: ["verified_evacuee", "simulated", "medication_list", "medical_advice"],
    tracing: ["safe_checkin"],
  };
  it.each(roles)("%s sees exactly its allowlisted fields, never another role's data", async role => {
    const { body } = await checked(role);
    expect(Object.keys(body).sort()).toEqual([...fields[role], "check_id", "check_expires_at", "credential"].sort());
    expect(body.credential).toBe("one_time");
    expect(body).not.toHaveProperty("household_id");
    expect(body).not.toHaveProperty("activity_log");
    for (const other of roles.filter(r => r !== role)) {
      for (const field of fields[other].filter(f => !fields[role].includes(f))) expect(body).not.toHaveProperty(field);
    }
    expect(store.state.households[0].activity_log.at(-1)?.role).toBe(role);
  });
  it("rejects role spoofing and unauthenticated scans", async () => {
    await request(api).post("/api/desk/verify").send({ code, role: "pharmacy" }).expect(401);
    const { agent, check } = await checked("food");
    await agent.post("/api/desk/verify").send({ code, role: "pharmacy" }).expect(403);
    await agent.post("/api/desk/claim").send({ check_id: check, role: "food", item: "funding" }).expect(403);
  });
  it("removes medications and tracing details when consent is absent", async () => {
    store.state.households[0].entitlements.find(e => e.service === "pharmacy")!.consented_to_roles = [];
    store.state.households[0].safe_checkin.consented = false;
    const pharmacy = await checked("pharmacy");
    expect(pharmacy.body.medication_list).toEqual([]);
    await pharmacy.agent.post("/api/desk/claim").send({ check_id: pharmacy.check, role: "pharmacy", item: "pharmacy" }).expect(403);
    const tracing = await checked("tracing");
    expect(tracing.body.safe_checkin).toEqual({ consented: false });
    await tracing.agent.post("/api/desk/claim").send({ check_id: tracing.check, role: "tracing", item: "safe_checkin" }).expect(403);
  });
  it("prevents simultaneous double claims and keeps prevention after pass replacement", async () => {
    const { agent, check } = await checked("food");
    const results = await Promise.all([1, 2].map(() => agent.post("/api/desk/claim").send({ check_id: check, role: "food", item: "food" })));
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    store.issue(store.state.households[0], "signed_in", "2468");
    await agent.post("/api/desk/claim").send({ check_id: check, role: "food", item: "food" }).expect(409);
    const again = await agent.post("/api/desk/verify").send({ code: (await liveCode()).value, role: "food" }).expect(200);
    await agent.post("/api/desk/claim").send({ check_id: again.body.check_id, role: "food", item: "food" }).expect(409);
    expect(store.state.households[0].entitlements.find(e => e.service === "food")?.claimed_count).toBe(1);
  });
});
describe("one-time codes", () => {
  const verify = (agent: Awaited<ReturnType<typeof desk>>, presented: string, extra: object = {}) => agent.post("/api/desk/verify").send({ code: presented, role: "food", ...extra });
  it("gives only the holder a fresh code that never reveals the household or the durable pass", async () => {
    await request(api).post(`/api/pass/${householdId}/use-code`).expect(401);
    const issued = await liveCode();
    expect(issued.value).toMatch(/^LT1\.[0-9A-HJKMNP-TV-Z]{10}$/);
    expect(issued.code).toBe(`${issued.value.slice(4, 9)}-${issued.value.slice(9)}`);
    expect(Date.parse(issued.expires_at)).toBe(clock + 3 * 60000);
    expect(issued.qr_svg).toContain("<svg");
    for (const secretValue of [householdId, code, store.find(code)!.short_code]) expect(JSON.stringify(issued)).not.toContain(secretValue);
    const printed = request.agent(api);
    await printed.post("/api/printed/unlock").send({ code, pin: "2468" }).expect(200);
    await printed.post(`/api/pass/${householdId}/use-code`).expect(201);
    await request(api).get(`/api/pass/${householdId}/use-code/${issued.handle}`).expect(401);
  });
  it("works once, then the holder's next code works without re-enrolling", async () => {
    const owner = await holder();
    const first = await liveCode(owner);
    const food = await desk("food");
    await verify(food, first.code.toLowerCase().replace("-", " ")).expect(200);
    expect((await owner.get(`/api/pass/${householdId}/use-code/${first.handle}`).expect(200)).body).toMatchObject({ status: "used", used_where: "food desk" });
    const other = await desk("food");
    expect((await verify(other, first.value).expect(409)).body).toEqual({ error: expect.any(String), code_status: "used" });
    const next = await liveCode(owner);
    expect(next.value).not.toBe(first.value);
    await verify(other, next.value).expect(200);
    expect(store.active(householdId)?.id).toBe(id);
    expect(store.verifyPin(householdId, "2468").ok).toBe(true);
  });
  it("expires an unused code after three minutes without closing the pass", async () => {
    const owner = await holder();
    const issued = await liveCode(owner);
    clock += 3 * 60000;
    expect((await verify(await desk("food"), issued.value).expect(410)).body.code_status).toBe("expired");
    expect((await owner.get(`/api/pass/${householdId}/use-code/${issued.handle}`).expect(200)).body.status).toBe("expired");
    expect(store.active(householdId)?.id).toBe(id);
    await verify(await desk("food"), (await liveCode(owner)).value).expect(200);
  });
  it("lets exactly one of two simultaneous desks use a code, and the winner can safely retry", async () => {
    const issued = await liveCode();
    const desks = [await desk("food"), await desk("food")];
    const results = await Promise.all(desks.map(agent => verify(agent, issued.value)));
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    const winner = desks[results.findIndex(r => r.status === 200)];
    const logged = store.household(householdId)!.activity_log.length;
    expect((await verify(winner, issued.value).expect(200)).body.credential).toBe("one_time");
    expect(store.household(householdId)!.activity_log).toHaveLength(logged);
    clock += 11 * 60000;
    await verify(winner, issued.value).expect(409);
  });
  it("needs the holder's PIN for printed, saved and Wallet codes, and reveals nothing without it", async () => {
    const food = await desk("food");
    const short = store.find(code)!.short_code;
    for (const presented of [code, short, short.toLowerCase()]) {
      expect((await verify(food, presented).expect(428)).body).toEqual({ holder_check: "pin", error: expect.any(String) });
    }
    const wrong = await verify(food, code, { pin: "0000" }).expect(401);
    expect(wrong.body).toMatchObject({ ok: false, attempts_remaining: 2 });
    expect(wrong.body).not.toHaveProperty("size");
    const opened = await verify(food, short, { pin: "2468" }).expect(200);
    expect(opened.body.credential).toBe("static_pin");
    await food.post("/api/desk/claim").send({ check_id: opened.body.check_id, role: "food", item: "food" }).expect(200);
    for (let n = 0; n < 2; n++) await verify(food, code, { pin: "0000" }).expect(401);
    await verify(food, code, { pin: "0000" }).expect(429);
    await verify(food, code, { pin: "2468" }).expect(429);
  });
  it("keeps at most four unused codes, so a pile of screenshots cannot outlive new ones", async () => {
    const owner = await holder();
    const issued = [];
    for (let n = 0; n < 5; n++) issued.push(await liveCode(owner));
    expect((await owner.get(`/api/pass/${householdId}/use-code/${issued[0].handle}`).expect(200)).body.status).toBe("replaced");
    expect((await verify(await desk("food"), issued[0].value).expect(410)).body.code_status).toBe("expired");
    await verify(await desk("food"), issued[4].code.replace("-", "").replaceAll("1", "l").replaceAll("0", "o")).expect(200);
  });
  it("ends live codes and open desk checks when the pass is replaced", async () => {
    const owner = await holder();
    const issued = await liveCode(owner);
    const { agent, check } = await checked("food");
    store.issue(store.household(householdId)!, "signed_in", "2468");
    expect((await verify(await desk("food"), issued.value).expect(409)).body.code_status).toBe("changed");
    await agent.post("/api/desk/claim").send({ check_id: check, role: "food", item: "food" }).expect(409);
    expect((await owner.get(`/api/pass/${householdId}/use-code/${issued.handle}`).expect(200)).body.status).toBe("replaced");
  });
  it("binds a desk check to its desk session, role and ten minutes, and no longer accepts codes there", async () => {
    const { agent, check } = await checked("food");
    await (await desk("food")).post("/api/desk/claim").send({ check_id: check, role: "food", item: "food" }).expect(410);
    await agent.post("/api/desk/claim").send({ code, role: "food", item: "food" }).expect(400);
    clock += 10 * 60000;
    await agent.post("/api/desk/claim").send({ check_id: check, role: "food", item: "food" }).expect(410);
  });
  it("lets one service consumer use a live code, retry safely, and lets lookups read without using it", async () => {
    const issued = await liveCode();
    const resolve = (body: object) => service("/api/internal/resolve").send({ code: issued.value, ...body });
    expect((await resolve({ purpose: "lookup" }).expect(200)).body).toMatchObject({ household_id: householdId, credential: "one_time", code_status: "ready" });
    const results = await Promise.all(["pay:m_one", "pay:m_two"].map(consumer => resolve({ consumer })));
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    const winner = ["pay:m_one", "pay:m_two"][results.findIndex(r => r.status === 200)];
    expect((await resolve({ consumer: winner }).expect(200)).body).toMatchObject({ household_id: householdId, replay: true });
    expect((await resolve({ purpose: "lookup" }).expect(200)).body.code_status).toBe("used");
    await resolve({ purpose: "audit" }).expect(400);
  });
  it("needs the PIN to redeem a static code through a service, but not to look it up", async () => {
    const resolve = (body: object) => service("/api/internal/resolve").send({ code, ...body });
    expect((await resolve({}).expect(428)).body).toEqual({ holder_check: "pin", error: expect.any(String) });
    expect((await resolve({ pin: "0000" }).expect(401)).body.attempts_remaining).toBe(2);
    expect((await resolve({ pin: "2468" }).expect(200)).body).toMatchObject({ household_id: householdId, credential: "static_pin" });
    expect((await resolve({ purpose: "lookup" }).expect(200)).body).toMatchObject({ status: "active", credential: "static" });
  });
});
describe("short-lived Apple installation transfers", () => {
  let wired: ReturnType<typeof createApp>;
  let router: Parameters<typeof createApp>[0]["walletRouter"];
  let appleAvailable: boolean;
  beforeEach(() => {
    appleAvailable = true;
    router = Object.assign(Router(), { availability: () => ({ apple: appleAvailable, google: false }) });
    router!.get(["/apple/:householdId.pkpass", "/google/:householdId"], (req, res) => {
      if (!wired.walletOwner(req, req.params.householdId)) { res.status(403).end(); return; }
      res.json({ household_id: req.params.householdId, code: store.active(req.params.householdId)?.code });
    });
    wired = createApp({ store, serviceSecret: secret, fetcher: unavailable, walletRouter: router });
  });
  async function signedOwner() {
    const owner = request.agent(wired.app);
    await owner.post("/api/auth/demo").send({ identity_id: "id_priya" }).expect(200);
    return owner;
  }
  async function mint(owner?: Awaited<ReturnType<typeof signedOwner>>) {
    return (await mintWithHandle(owner)).token;
  }
  async function mintWithHandle(owner?: Awaited<ReturnType<typeof signedOwner>>) {
    owner ??= await signedOwner();
    const { body } = await owner.post("/api/wallet/install-transfers").send({ household_id: householdId }).expect(201);
    const url = new URL(body.install_url);
    expect(url.pathname).toBe("/wallet/install");
    expect(url.search).toBe("");
    expect(url.hash).toMatch(/^#[A-Za-z0-9_-]{43}$/);
    expect(body.install_url).not.toContain(householdId);
    expect(body.install_url).not.toContain(code);
    expect(Date.parse(body.expires_at)).toBe(clock + 3 * 60000);
    expect(body.handle).toMatch(/^[A-Za-z0-9_-]{22}$/);
    return { token: url.hash.slice(1), handle: body.handle as string, owner };
  }
  const status = async (owner: Awaited<ReturnType<typeof signedOwner>>, handle: string) => (await owner.get(`/api/wallet/install-transfers/${handle}`).expect(200)).body.status;
  it("allows only a signed-in owner to issue a transfer, never another household, service secret or printed viewer", async () => {
    const path = "/api/wallet/install-transfers";
    await request(wired.app).post(path).send({ household_id: householdId }).expect(403);
    await request(wired.app).post(path).set("x-lantern-service-secret", secret).send({ household_id: householdId }).expect(403);
    const owner = await signedOwner();
    await owner.post(path).send({ household_id: "hh_dale" }).expect(403);
    const printed = request.agent(wired.app);
    await printed.post("/api/printed/unlock").send({ code, pin: "2468" }).expect(200);
    await printed.post(path).send({ household_id: householdId }).expect(403);
    appleAvailable = false;
    await owner.post(path).send({ household_id: householdId }).expect(503);
  });
  it("shows a scannable HTTPS install link, separate from the desk QR, that a fresh phone can follow to the pass", async () => {
    wired = createApp({ store, serviceSecret: secret, fetcher: unavailable, walletRouter: router, passUrl: "https://pass.example.test" });
    const signIn = await request(wired.app).post("/api/auth/demo").send({ identity_id: "id_priya" }).expect(200);
    const session = signIn.headers["set-cookie"][0].split(";")[0];
    const owner = { post: (path: string) => request(wired.app).post(path).set("Cookie", session), get: (path: string) => request(wired.app).get(path).set("Cookie", session) };
    const { body } = await owner.post("/api/wallet/install-transfers").send({ household_id: householdId }).expect(201);
    const scanned = decodeQrSvg(body.qr_svg)!;
    expect(scanned).toBe(body.install_url);
    expect(scanned).toMatch(/^https:\/\/pass\.example\.test\/wallet\/install#[A-Za-z0-9_-]{43}$/);
    expect(scanned).not.toContain(householdId);
    expect(scanned).not.toContain(code);
    const deskQr = (await owner.get(`/api/pass/${householdId}`).expect(200)).body.qr_svg;
    expect(decodeQrSvg(deskQr)).toBe(code);
    const exchange = await request(wired.app).post("/api/wallet/install/exchange").send({ token: new URL(scanned).hash.slice(1) }).expect(200);
    expect(exchange.headers["set-cookie"][0]).toContain("Secure");
    const cookie = exchange.headers["set-cookie"][0].split(";")[0];
    const pass = await request(wired.app).get("/api/wallet/install/apple.pkpass").set("Cookie", cookie).expect(200);
    expect(pass.body).toEqual({ household_id: householdId, code });
  });
  it("lets a cookie-free phone exchange and retry the installation without changing the checkout pass or state", async () => {
    const before = structuredClone(store.state);
    const token = await mint();
    const phone = request.agent(wired.app);
    const exchanged = await phone.post("/api/wallet/install/exchange").send({ token }).expect(200);
    expect(JSON.stringify(exchanged.body)).not.toContain(token);
    const cookie = exchanged.headers["set-cookie"][0];
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Path=/api/wallet/install");
    expect(cookie).not.toContain("lantern_pass_session");
    for (let retry = 0; retry < 2; retry++) {
      const downloaded = await phone.get("/api/wallet/install/apple.pkpass").expect(200);
      expect(downloaded.body).toEqual({ household_id: householdId, code });
    }
    await phone.post("/api/wallet/install/exchange").send({}).expect(200);
    await phone.post("/api/wallet/install/exchange").send({ token }).expect(200);
    expect(store.state).toEqual(before);
    const bearerCookie = cookie.split(";")[0];
    await request(wired.app).get(`/api/wallet/apple/${householdId}.pkpass`).set("Cookie", bearerCookie).expect(403);
    await request(wired.app).get("/api/wallet/apple/hh_dale.pkpass").set("Cookie", bearerCookie).expect(403);
    await request(wired.app).get(`/api/wallet/google/${householdId}`).set("Cookie", bearerCookie).expect(403);
    await phone.get(`/api/pass/${householdId}`).expect(401);
    await phone.post("/api/wallet/install-transfers").send({ household_id: householdId }).expect(403);
  });
  it.each(["expired", "revoked", "replaced"] as const)("rejects an %s transfer, including an already-exchanged phone cookie", async reason => {
    const token = await mint();
    const phone = request.agent(wired.app);
    await phone.post("/api/wallet/install/exchange").send({ token }).expect(200);
    if (reason === "expired") clock += 3 * 60000;
    if (reason === "revoked") store.find(code)!.status = "revoked";
    if (reason === "replaced") store.issue(store.household(householdId)!, "signed_in", "1234");
    await phone.post("/api/wallet/install/exchange").send({ token }).expect(410);
    const download = await phone.get("/api/wallet/install/apple.pkpass").expect(303);
    expect(download.headers.location).toBe("/wallet/install?expired=1");
  });
  it("lets only the first phone claim a code; a second or concurrent phone gets used while the first can retry", async () => {
    const { token, handle, owner } = await mintWithHandle();
    await request(wired.app).get("/wallet/install").expect(404);
    expect(await status(owner, handle)).toBe("waiting");
    const [first, second] = [request.agent(wired.app), request.agent(wired.app)];
    const results = await Promise.all([first.post("/api/wallet/install/exchange").send({ token }), second.post("/api/wallet/install/exchange").send({ token })]);
    expect(results.map(r => r.status).sort()).toEqual([200, 410]);
    const [winner, loser] = results[0].status === 200 ? [first, second] : [second, first];
    expect(results.find(r => r.status === 410)!.body.status).toBe("used");
    expect(await status(owner, handle)).toBe("opened");
    await loser.get("/api/wallet/install/apple.pkpass").expect(303);
    await winner.post("/api/wallet/install/exchange").send({ token }).expect(200);
    await winner.post("/api/wallet/install/exchange").send({}).expect(200);
    await winner.get("/api/wallet/install/apple.pkpass").expect(200);
    expect(await status(owner, handle)).toBe("downloaded");
    await winner.get("/api/wallet/install/apple.pkpass").expect(200);
    await loser.post("/api/wallet/install/exchange").send({ token }).expect(410);
  });
  it("shows progress and cancel only to the owner; cancel stops an unclaimed code but not a phone that claimed it", async () => {
    const { token, handle, owner } = await mintWithHandle();
    const printed = request.agent(wired.app);
    await printed.post("/api/printed/unlock").send({ code, pin: "2468" }).expect(200);
    const otherOwner = request.agent(wired.app);
    await otherOwner.post("/api/auth/demo").send({ identity_id: "id_dale" }).expect(200);
    const outsiders = [
      (path: string, cancel: boolean) => cancel ? request(wired.app).post(path) : request(wired.app).get(path),
      (path: string, cancel: boolean) => (cancel ? request(wired.app).post(path) : request(wired.app).get(path)).set("x-lantern-service-secret", secret),
      (path: string, cancel: boolean) => cancel ? printed.post(path) : printed.get(path),
      (path: string, cancel: boolean) => cancel ? otherOwner.post(path) : otherOwner.get(path),
    ];
    for (const call of outsiders) {
      await call(`/api/wallet/install-transfers/${handle}`, false).expect(404);
      await call(`/api/wallet/install-transfers/${handle}/cancel`, true).expect(404);
    }
    expect(await status(owner, handle)).toBe("waiting");
    await request(wired.app).post(`/api/wallet/install-transfers/${handle}/cancel`).set("Origin", "https://other.example").expect(403);
    expect((await owner.post(`/api/wallet/install-transfers/${handle}/cancel`).expect(200)).body.status).toBe("cancelled");
    expect(await status(owner, handle)).toBe("cancelled");
    await request(wired.app).post("/api/wallet/install/exchange").send({ token }).expect(410);
    const claimed = await mintWithHandle(owner);
    const phone = request.agent(wired.app);
    await phone.post("/api/wallet/install/exchange").send({ token: claimed.token }).expect(200);
    await phone.get(`/api/wallet/install-transfers/${claimed.handle}`).expect(404);
    await phone.post(`/api/wallet/install-transfers/${claimed.handle}/cancel`).expect(404);
    expect((await owner.post(`/api/wallet/install-transfers/${claimed.handle}/cancel`).expect(200)).body.status).toBe("opened");
    await phone.get("/api/wallet/install/apple.pkpass").expect(200);
    expect(await status(owner, claimed.handle)).toBe("downloaded");
    const older = await mintWithHandle(owner);
    const newer = await mintWithHandle(owner);
    expect(await status(owner, older.handle)).toBe("replaced");
    expect(await status(owner, newer.handle)).toBe("waiting");
    await request(wired.app).post("/api/wallet/install/exchange").send({ token: older.token }).expect(410);
    await request(wired.app).post("/api/wallet/install/exchange").send({ token: newer.token }).expect(200);
    clock += 3 * 60000;
    expect(await status(owner, newer.handle)).toBe("expired");
    await owner.get("/api/wallet/install-transfers/not-a-handle").expect(404);
  });
  it("gives a phone that scans just before expiry two minutes to finish, then stops", async () => {
    const token = await mint();
    clock += 3 * 60000 - 1000;
    const phone = request.agent(wired.app);
    const { body } = await phone.post("/api/wallet/install/exchange").send({ token }).expect(200);
    expect(Date.parse(body.expires_at)).toBe(clock + 2 * 60000);
    clock += 2 * 60000 - 1000;
    await phone.get("/api/wallet/install/apple.pkpass").expect(200);
    clock += 1000;
    await phone.get("/api/wallet/install/apple.pkpass").expect(303);
  });
  it("rejects malformed, unknown and permanent checkout credentials without exposing data", async () => {
    for (const token of [undefined, {}, "", "x".repeat(43), code, store.find(code)!.short_code]) {
      const response = await request(wired.app).post("/api/wallet/install/exchange").send({ token }).expect(410);
      expect(response.body).not.toHaveProperty("household_id");
      expect(response.body).not.toHaveProperty("code");
    }
    await request(wired.app).get("/api/wallet/install/apple.pkpass").expect(303);
    await request(wired.app).post("/api/wallet/install/exchange").set("Origin", "https://other.example").send({ token: await mint() }).expect(403);
  });
});
describe("PIN and opaque pass lifecycle", () => {
  it("locks after three wrong attempts for ten minutes without extending the lock", async () => {
    for (let n = 1; n <= 3; n++) {
      const { body } = await service("/api/internal/verify-pin").send({ household_id: householdId, pin: "0000" }).expect(200);
      expect(body).toEqual({ ok: false, attempts_remaining: 3 - n, locked: n === 3 });
    }
    clock += 9 * 60000;
    expect((await service("/api/internal/verify-pin").send({ household_id: householdId, pin: "2468" })).body.locked).toBe(true);
    clock += 60000;
    expect((await service("/api/internal/verify-pin").send({ household_id: householdId, pin: "2468" })).body).toEqual({ ok: true, attempts_remaining: 3, locked: false });
  });
  it("shares lockout with printed unlock and counts malformed PINs", async () => {
    await request(api).post("/api/printed/unlock").send({ code, pin: "no" }).expect(401);
    await service("/api/internal/verify-pin").send({ household_id: householdId, pin: {} }).expect(200);
    await request(api).post("/api/printed/unlock").send({ code, pin: "0000" }).expect(429);
    expect(store.state.pins[householdId].failures).toBe(3);
  });
  it("resolves short codes, unknown, expired and revoked states", async () => {
    const pass = store.state.passes[0];
    expect(code).toMatch(/^LP1\.[A-Za-z0-9_-]+$/);
    expect(code).not.toContain(householdId);
    expect(pass.short_code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect((await service("/api/internal/resolve").send({ code: pass.short_code.toLowerCase(), purpose: "lookup" })).body.status).toBe("active");
    await service("/api/internal/resolve").send({ code: "LP1.unknown" }).expect(404);
    clock += 8 * 86400000;
    expect((await service("/api/internal/resolve").send({ code })).body.status).toBe("expired");
    await service(`/api/pass/${id}/revoke`).send({}).expect(200);
    expect((await service("/api/internal/resolve").send({ code })).body.status).toBe("revoked");
    const agent = await desk("food");
    await agent.post("/api/desk/verify").send({ code, role: "food", pin: "2468" }).expect(409);
    expect((await service("/api/internal/verify-pin").send({ household_id: householdId, pin: "2468" })).body.ok).toBe(false);
  });
  it("stores salted hashes, preserves the lockout and activity across restarts", () => {
    const dir = mkdtempSync(join(tmpdir(), "lantern-pass-"));
    try {
      const path = join(dir, "state.json");
      const persistent = new PassStore("/missing-test-seeds", path, () => clock);
      persistent.issue(persistent.state.households[0], "signed_in", "2468");
      for (let n = 0; n < 3; n++) persistent.verifyPin(householdId, "0000");
      const saved = readFileSync(path, "utf8");
      expect(saved).not.toContain('"2468"');
      expect(persistent.state.pins[householdId].hash).toHaveLength(64);
      const restored = new PassStore("/missing-test-seeds", path, () => clock);
      expect(restored.verifyPin(householdId, "2468").locked).toBe(true);
      expect(restored.state.households[0].activity_log).toHaveLength(1);
    } finally { rmSync(dir, { recursive: true }); }
  });
  it("loads an existing deployment snapshot without rewriting bytes or reseeding passes", () => {
    const dir = mkdtempSync(join(tmpdir(), "lantern-pass-snapshot-"));
    try {
      const path = join(dir, "state.json");
      const snapshot = `${JSON.stringify(store.state, null, 2)}\n`;
      writeFileSync(path, snapshot, { mode: 0o600 });
      const restored = new PassStore("/missing-test-seeds", path, () => clock);
      expect(readFileSync(path, "utf8")).toBe(snapshot);
      expect(restored.state).toEqual(store.state);
      expect(restored.active(householdId)?.code).toBe(code);
    } finally { rmSync(dir, { recursive: true }); }
  });
});
describe("authorization and integrations", () => {
  it.each(["resolve", "verify-pin", "activity"])("guards internal %s", async path => {
    await request(api).post(`/api/internal/${path}`).send({}).expect(401);
    await request(api).post(`/api/internal/${path}`).set("x-lantern-service-secret", "wrong").send({}).expect(401);
  });
  it("guards summary and reset and fails closed without configuration", async () => {
    await request(api).get(`/api/internal/households/${householdId}/summary`).expect(401);
    await request(api).post("/api/admin/reset").expect(401);
    const unconfigured = createApp({ store }).app;
    await request(unconfigured).post("/api/internal/resolve").send({ code }).expect(503);
  });
  it("requires ownership to issue, read and revoke; reception alone can upgrade", async () => {
    await request(api).post("/api/pass").send({ household_id: householdId, pin: "2468", tier: "signed_in" }).expect(403);
    await request(api).get(`/api/pass/${householdId}`).expect(401);
    await request(api).post(`/api/pass/${id}/revoke`).expect(403);
    const agent = request.agent(api);
    await agent.post("/api/auth/demo").send({ identity_id: "id_priya" }).expect(200);
    await agent.post("/api/pass").send({ household_id: householdId, pin: "2468", tier: "desk_verified" }).expect(403);
    const reception = await desk("reception");
    await reception.post("/api/pass").send({ household_id: householdId, pin: "2468", tier: "desk_verified" }).expect(201);
  });
  it("creates a limited guest pass without an account, but does not let it self-upgrade", async () => {
    const guest = request.agent(api);
    const result = await guest.post("/api/pass").send({ tier: "guest", first_name: "Alex", pin: "1234" }).expect(201);
    const h = store.household(result.body.household_id)!;
    expect(h.entitlements.map(e => e.service)).toEqual(["food", "info"]);
    await guest.post("/api/pass").send({ tier: "signed_in", household_id: h.household_id, pin: "1234" }).expect(403);
    await guest.get(`/api/pass/${householdId}`).expect(401);
  });
  it("guards native Wallet downloads by household without guarding Apple's device service", async () => {
    const getPassView = vi.fn(async () => null);
    const walletRouter = createWalletRouter({
      baseUrl: "https://pass.example",
      env: {},
      getPassView,
      authorize: (req, target) => wired.owner(req, target),
    });
    const wired = createApp({ store, serviceSecret: secret, fetcher: unavailable, walletRouter });
    const resident = request.agent(wired.app);
    await resident.post("/api/auth/demo").send({ identity_id: "id_priya" }).expect(200);
    for (const route of [`apple/${householdId}.pkpass`, `google/${householdId}`]) {
      await request(wired.app).get(`/api/wallet/${route}`).expect(403);
      await resident.get(`/api/wallet/${route.replace(householdId, "hh_dale")}`).expect(403);
      await resident.get(`/api/wallet/${route}`).expect(503);
    }
    expect(getPassView).not.toHaveBeenCalled();
    await request(wired.app).post("/api/wallet/apple/v1/log").send({ logs: [] }).expect(200);
    expect((await resident.get("/api/wallet/availability").expect(200)).body).toEqual({ apple: false, google: false });
    expect((await resident.get("/api/config").expect(200)).body.wallet_available).toBe(false);
  });
  it("printed PIN session is read-only and the public code does not expose data", async () => {
    const printed = request.agent(api);
    await printed.post("/api/printed/unlock").send({ code, pin: "2468" }).expect(200);
    expect((await printed.get(`/api/pass/${householdId}`).expect(200)).body.read_only).toBe(true);
    await printed.post(`/api/pass/${id}/revoke`).expect(403);
    await printed.post("/api/pass").send({ household_id: householdId, pin: "2468", tier: "signed_in" }).expect(403);
    store.issue(store.state.households[0], "signed_in", "1234");
    await printed.get(`/api/pass/${householdId}`).expect(401);
  });
  it("allows only reception to upgrade the same code, without creating an allowance", async () => {
    const food = await checked("food");
    await food.agent.post("/api/desk/upgrade").send({ check_id: food.check, role: "food" }).expect(403);
    const reception = await checked("reception");
    const before = structuredClone(store.household(householdId)!.entitlements);
    await reception.agent.post("/api/desk/upgrade").send({ role: "reception" }).expect(400);
    await reception.agent.post("/api/desk/upgrade").send({ check_id: reception.check, role: "reception" }).expect(200);
    expect(store.find(code)?.tier).toBe("desk_verified");
    expect(store.verifyPin(householdId, "2468").ok).toBe(true);
    expect(store.household(householdId)!.entitlements).toEqual(before);
  });
  it("shows the actual live remaining balance, never a hard-coded amount", async () => {
    const live = createApp({ store, serviceSecret: secret, fetcher: async input => new Response(JSON.stringify(String(input).includes("allowances") ? { allowances: [{ household_id: householdId, category: "groceries", amount_cents: 20000, remaining_cents: 15682 }], recent: [] } : { lodging: { status: "confirmed", host_first_name: "Dale" } }), { status: 200 }) }).app;
    const response = await request(live).get(`/api/pass/${householdId}`).set("x-lantern-service-secret", secret).expect(200);
    expect(response.body.ledger.source).toBe("live");
    expect(response.body.ledger.allowances[0].remaining_cents).toBe(15682);
    expect(response.body.lodging.host_first_name).toBe("Dale");
    expect(response.body.qr_svg).toContain("<svg");
    expect(response.body.qr_svg).not.toContain(householdId);
  });
  it("marks offline neighbour data as fallback and accepts Pay activity", async () => {
    await service("/api/internal/activity").send({ household_id: householdId, role: "merchant", actor: "Northfield Market", what: "Northfield Market used $43.18." }).expect(201);
    const response = await request(api).get(`/api/pass/${householdId}`).set("x-lantern-service-secret", secret).expect(200);
    expect(response.body.ledger.source).toBe("demo_fallback");
    expect(response.body.household.activity_log.at(-1).actor).toBe("Northfield Market");
  });
  it("reflects top-ups and purchases and retains the last live balance with a stale timestamp", async () => {
    let remaining = 20000;
    let issued = 20000;
    let offline = false;
    const service = createApp({ store, serviceSecret: secret, fetcher: async input => {
      if (offline) throw new Error("Ledger offline");
      return new Response(JSON.stringify(String(input).includes("allowances") ? { allowances: [{ household_id: householdId, category: "groceries", amount_cents: issued, remaining_cents: remaining, status: "active" }], recent: [] } : { lodging: { status: "confirmed" } }));
    } }).app;
    const balance = async () => (await request(service).get(`/api/pass/${householdId}`).set("x-lantern-service-secret", secret).expect(200)).body.ledger;
    expect((await balance()).allowances[0].remaining_cents).toBe(20000);
    remaining += 5000; issued += 5000; clock += 3000;
    expect((await balance()).allowances[0].remaining_cents).toBe(25000);
    remaining -= 4318; clock += 3000;
    const purchased = await balance();
    expect(purchased.allowances[0].remaining_cents).toBe(20682);
    offline = true; clock += 3000;
    const stale = await balance();
    expect(stale.source).toBe("stale");
    expect(stale.allowances[0].remaining_cents).toBe(20682);
    expect(stale.refreshed_at).toBe(purchased.refreshed_at);
  });
  it("rejects cross-origin mutations", async () => {
    await request(api).post("/api/auth/demo").set("Origin", "https://untrusted.example").send({ identity_id: "id_priya" }).expect(403);
  });
  it("exchanges one-time simulated OIDC codes and rejects off-site redirects", async () => {
    const agent = request.agent(api);
    await agent.post("/api/auth/demo").send({ identity_id: "id_priya" });
    await agent.get("/oidc/authorize?response_type=code&redirect_uri=https://evil.example").expect(400);
    const redirectUri = "http://localhost:4002/oidc/callback";
    const authorization = await agent.get(`/oidc/authorize?response_type=code&redirect_uri=${encodeURIComponent(redirectUri)}&state=demo`).expect(302);
    const url = new URL(authorization.headers.location);
    expect(url.searchParams.get("state")).toBe("demo");
    const grant = { grant_type: "authorization_code", code: url.searchParams.get("code"), redirect_uri: redirectUri };
    const token = await agent.post("/oidc/token").send(grant).expect(200);
    const info = await agent.get("/oidc/userinfo").set("Authorization", `Bearer ${token.body.access_token}`).expect(200);
    expect(info.body).toEqual({ sub: householdId, given_name: "Marguerite", locale: "en", simulated: true });
    await agent.post("/oidc/token").send(grant).expect(400);
  });
});

describe("desk sign-in", () => {
  const login = (body: object, address = "203.0.113.5") => request(api).post("/api/desk/login").set("X-Forwarded-For", address).send(body);
  it("needs the desk passcode and starts no session without it", async () => {
    for (const body of [{ role: "pharmacy" }, { role: "pharmacy", passcode: "wrong" }, { role: "pharmacy", passcode: [deskPasscode] }]) {
      const refused = await login(body).expect(401);
      expect(refused.headers["set-cookie"]).toBeUndefined();
    }
    await login({ role: "pharmacy", passcode: deskPasscode }).expect(200);
  });
  it("stays closed when no passcode is configured", async () => {
    const unset = createApp({ store, fetcher: unavailable }).app;
    await request(unset).post("/api/desk/login").send({ role: "reception", passcode: "" }).expect(503);
  });
  it("locks an address after repeated failures, then lets it back in", async () => {
    for (let i = 0; i < 40; i++) await login({ role: "food" }).expect(401);
    for (let i = 0; i < 30; i++) await login({ role: "food", passcode: "wrong" }).expect(401);
    const locked = await login({ role: "food", passcode: deskPasscode }).expect(429);
    expect(Number(locked.headers["retry-after"])).toBe(900);
    // A spoofed earlier hop does not change the address the proxy reported.
    await login({ role: "food", passcode: deskPasscode }, "198.51.100.1, 203.0.113.5").expect(429);
    await login({ role: "food", passcode: deskPasscode }, "203.0.113.6").expect(200);
    clock += 15 * 60_000;
    await login({ role: "food", passcode: deskPasscode }).expect(200);
  });
});

describe("shared access gate", () => {
  const HUB = "https://app.example.test";
  const PASS = "https://pass.example.test";
  const host = new URL(PASS).host;
  let gated: ReturnType<typeof createApp>;
  beforeEach(() => {
    const walletRouter = createWalletRouter({ baseUrl: PASS, env: {}, getPassView: async () => null, authorize: (req, target) => gated.owner(req, target) });
    const router = Object.assign(Router(), { availability: () => ({ apple: true, google: false }) });
    router.get("/apple/:householdId.pkpass", (req, res) => {
      if (!gated.walletOwner(req, req.params.householdId)) { res.status(403).end(); return; }
      res.json({ household_id: req.params.householdId });
    });
    router.use(walletRouter);
    const gate = createGate({ token: "cedar-lantern-4821", key: "pass-gate-test-key-0123456789abcdefghij", hub: HUB, origins: [HUB, PASS], serviceSecret: secret, exempt: passGateExempt, now: () => clock });
    gated = createApp({ store, serviceSecret: secret, fetcher: unavailable, walletRouter: router, passUrl: PASS, gate });
  });
  const get = (path: string) => request(gated.app).get(path).set("Host", host).set("X-Forwarded-Proto", "https");

  it("sends page visits to the hub without branding and refuses data, but keeps Wallet and service paths open", async () => {
    const page = await get("/signin").expect(200);
    expect(page.text).toContain(`${HUB}/__lantern/access?return=`);
    expect(page.text).not.toMatch(/Lantern|Alberta|\bGoA\b/);
    await get("/api/config").expect(401);
    await get(`/api/pass/${householdId}`).expect(401);
    await request(gated.app).post("/api/auth/demo").set("Host", host).send({ identity_id: "id_priya" }).expect(401);
    await get("/healthz").expect(200);
    await get("/api/wallet/availability").expect(200);
    await get("/api/wallet/assets/logo.png").expect(200);
    await request(gated.app).post("/api/wallet/apple/v1/log").set("Host", host).send({ logs: [] }).expect(200);
    await get(`/api/wallet/apple/v1/passes/pass.example/${householdId}`).expect(404);
    await get("/api/wallet/apple/../../api/config").expect(401);
    await request(gated.app).get(`/api/internal/households/${householdId}/summary`).set("Host", host).set("x-lantern-service-secret", secret).expect(200);
  });

  it("lets a phone that scans the Wallet install code through the gate once, keeping the token in the fragment", async () => {
    const signIn = await request(gated.app).post("/__lantern/access").set("Host", host).set("X-Forwarded-Proto", "https")
      .type("form").send({ token: "Cedar-Lantern-4821", return: `${PASS}/signin` }).expect(303);
    const access = signIn.headers["set-cookie"][0].split(";")[0];
    const demo = await request(gated.app).post("/api/auth/demo").set("Host", host).set("Cookie", access).send({ identity_id: "id_priya" }).expect(200);
    const owner = `${access}; ${demo.headers["set-cookie"][0].split(";")[0]}`;
    const { body } = await request(gated.app).post("/api/wallet/install-transfers").set("Host", host).set("Cookie", owner).send({ household_id: householdId }).expect(201);
    const scanned = new URL(body.install_url);
    expect(`${scanned.origin}${scanned.pathname}`).toBe(`${PASS}/wallet/install`);
    expect(scanned.searchParams.get("lantern_access")).toBeTruthy();
    expect(scanned.hash).toMatch(/^#[A-Za-z0-9_-]{43}$/);

    const phone = await get(`${scanned.pathname}${scanned.search}`).expect(303);
    expect(phone.headers.location).toBe("/wallet/install");
    const phoneAccess = phone.headers["set-cookie"][0].split(";")[0];
    await request(gated.app).post("/api/wallet/install/exchange").set("Host", host).send({ token: scanned.hash.slice(1) }).expect(401);
    const exchange = await request(gated.app).post("/api/wallet/install/exchange").set("Host", host).set("Cookie", phoneAccess).send({ token: scanned.hash.slice(1) }).expect(200);
    const claim = exchange.headers["set-cookie"][0].split(";")[0];
    expect((await request(gated.app).get(`/api/wallet/install/apple.pkpass`).set("Host", host).set("Cookie", `${phoneAccess}; ${claim}`).expect(200)).body).toEqual({ household_id: householdId });

    clock += 3 * 60000 + 1000;
    await get(`${scanned.pathname}${scanned.search}`).expect(200);
  });
});
