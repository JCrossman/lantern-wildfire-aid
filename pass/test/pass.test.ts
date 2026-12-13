import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { Router } from "express";
import { createPublicKey, verify } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, passGateExempt } from "../src/app.js";
import { createGate } from "../src/gate.js";
import { PassStore } from "../src/store.js";
import { createWalletRouter, type PassView } from "../src/wallet/index.js";
import { makeFixtures, opensslAvailable, type Fixtures } from "../src/wallet/test-fixtures.js";
import { roles, type Role } from "../src/types.js";
import jsQR from "jsqr";

const secret = "unit-test-only-service-secret";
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
  api = createApp({ store, serviceSecret: secret, fetcher: unavailable }).app;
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
  await agent.post("/api/desk/login").send({ role }).expect(200);
  return agent;
}

describe("demo identity display", () => {
  it.each(["Priya T.", "Priya, helping Marguerite"])("labels the holder without changing the stored identity %s or its authentication", async displayName => {
    store.state.identities.find(identity => identity.identity_id === "id_priya")!.display_name = displayName;
    const before = structuredClone(store.state);
    const listed = (await request(api).get("/api/auth/identities").expect(200)).body.identities;
    expect(listed).toEqual(before.identities.map(identity => identity.identity_id === "id_priya"
      ? { ...identity, display_name: "Marguerite" } : identity));
    for (const identity of listed) {
      const owner = request.agent(api);
      const login = await owner.post("/api/auth/demo").send({ identity_id: identity.identity_id }).expect(200);
      expect(login.body.household_id).toBe(identity.household_id);
      const pass = await owner.get(`/api/pass/${identity.household_id}`).expect(200);
      expect(pass.body.household.first_name).toBe(store.household(identity.household_id)?.first_name);
      if (identity.identity_id === "id_priya") expect(pass.body.pass.code).toBe(code);
    }
    expect(store.state).toEqual(before);
    expect(store.household("hh_marguerite")?.safe_checkin.audience).toContain("Priya");
  });
});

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
    const agent = await desk(role);
    const response = await agent.post("/api/desk/verify").send({ code, role }).expect(200);
    expect(Object.keys(response.body).sort()).toEqual(fields[role].sort());
    expect(response.body).not.toHaveProperty("household_id");
    expect(response.body).not.toHaveProperty("activity_log");
    for (const other of roles.filter(r => r !== role)) {
      for (const field of fields[other].filter(f => !fields[role].includes(f))) expect(response.body).not.toHaveProperty(field);
    }
    expect(store.state.households[0].activity_log.at(-1)?.role).toBe(role);
  });
  it("rejects role spoofing and unauthenticated scans", async () => {
    await request(api).post("/api/desk/verify").send({ code, role: "pharmacy" }).expect(401);
    const agent = await desk("food");
    await agent.post("/api/desk/verify").send({ code, role: "pharmacy" }).expect(403);
    await agent.post("/api/desk/claim").send({ code, role: "food", item: "funding" }).expect(403);
  });
  it("removes medications and tracing details when consent is absent", async () => {
    store.state.households[0].entitlements.find(e => e.service === "pharmacy")!.consented_to_roles = [];
    store.state.households[0].safe_checkin.consented = false;
    const pharmacy = await desk("pharmacy");
    expect((await pharmacy.post("/api/desk/verify").send({ code, role: "pharmacy" })).body.medication_list).toEqual([]);
    await pharmacy.post("/api/desk/claim").send({ code, role: "pharmacy", item: "pharmacy" }).expect(403);
    const tracing = await desk("tracing");
    expect((await tracing.post("/api/desk/verify").send({ code, role: "tracing" })).body).toEqual({ safe_checkin: { consented: false } });
    await tracing.post("/api/desk/claim").send({ code, role: "tracing", item: "safe_checkin" }).expect(403);
  });
  it("prevents simultaneous double claims and keeps prevention after pass replacement", async () => {
    const agent = await desk("food");
    const results = await Promise.all([1, 2].map(() => agent.post("/api/desk/claim").send({ code, role: "food", item: "food" })));
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    const newPass = store.issue(store.state.households[0], "signed_in", "2468");
    await agent.post("/api/desk/claim").send({ code: newPass.code, role: "food", item: "food" }).expect(409);
    expect(store.state.households[0].entitlements.find(e => e.service === "food")?.claimed_count).toBe(1);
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
describe("short-lived Google installation transfers", () => {
  let wired: ReturnType<typeof createApp>;
  let router: Parameters<typeof createApp>[0]["walletRouter"];
  let googleAvailable: boolean;
  const saveLink = (value: string) => `https://pay.google.com/gp/v/save/test-${value}`;
  beforeEach(() => {
    googleAvailable = true;
    router = Object.assign(Router(), { availability: () => ({ apple: true, google: googleAvailable }) });
    router!.get("/apple/:householdId.pkpass", (req, res) => {
      if (!wired.walletOwner(req, req.params.householdId)) { res.status(403).end(); return; }
      res.json({ household_id: req.params.householdId, code: store.active(req.params.householdId)?.code });
    });
    router!.get("/google/:householdId", (req, res) => {
      if (!wired.walletOwner(req, req.params.householdId)) { res.status(403).end(); return; }
      const link = saveLink(store.active(req.params.householdId)!.code);
      if (req.query.redirect === "1") res.redirect(302, link); else res.json({ save_url: link });
    });
    wired = createApp({ store, serviceSecret: secret, fetcher: unavailable, walletRouter: router });
  });
  async function mint(platform = "google") {
    const owner = request.agent(wired.app);
    await owner.post("/api/auth/demo").send({ identity_id: "id_priya" }).expect(200);
    const { body } = await owner.post("/api/wallet/install-transfers").send({ household_id: householdId, platform }).expect(201);
    return { token: new URL(body.install_url).hash.slice(1), handle: body.handle as string, owner, url: body.install_url as string };
  }
  async function claim(token: string) {
    const phone = request.agent(wired.app);
    const { body } = await phone.post("/api/wallet/install/exchange").send({ token }).expect(200);
    return { phone, body };
  }
  it("issues a Google code only to a signed-in owner, only for a known Wallet, and only while Google Wallet is on", async () => {
    const path = "/api/wallet/install-transfers";
    await request(wired.app).post(path).send({ household_id: householdId, platform: "google" }).expect(403);
    const printed = request.agent(wired.app);
    await printed.post("/api/printed/unlock").send({ code, pin: "2468" }).expect(200);
    await printed.post(path).send({ household_id: householdId, platform: "google" }).expect(403);
    const { owner, url } = await mint();
    expect(new URL(url).search).toBe("?wallet=google");
    await owner.post(path).send({ household_id: "hh_dale", platform: "google" }).expect(403);
    await owner.post(path).send({ household_id: householdId, platform: "samsung" }).expect(400);
    googleAvailable = false;
    expect((await owner.post(path).send({ household_id: householdId, platform: "google" }).expect(503)).body.error).toContain("Google Wallet is unavailable");
    await owner.post(path).send({ household_id: householdId }).expect(201);
  });
  it("sends a fresh Android phone that scans the screen to the save link, once, with retries, without changing state", async () => {
    wired = createApp({ store, serviceSecret: secret, fetcher: unavailable, walletRouter: router, passUrl: "https://pass.example.test" });
    const signIn = await request(wired.app).post("/api/auth/demo").send({ identity_id: "id_priya" }).expect(200);
    const session = signIn.headers["set-cookie"][0].split(";")[0];
    const { body } = await request(wired.app).post("/api/wallet/install-transfers").set("Cookie", session).send({ household_id: householdId, platform: "google" }).expect(201);
    const scanned = decodeQrSvg(body.qr_svg)!;
    expect(scanned).toBe(body.install_url);
    expect(scanned).toMatch(/^https:\/\/pass\.example\.test\/wallet\/install\?wallet=google#[A-Za-z0-9_-]{43}$/);
    expect(scanned).not.toContain(householdId);
    expect(scanned).not.toContain(code);
    const before = structuredClone(store.state);
    const token = new URL(scanned).hash.slice(1);
    const exchange = await request(wired.app).post("/api/wallet/install/exchange").send({ token }).expect(200);
    expect(exchange.body).toEqual({ expires_at: expect.any(String), platform: "google" });
    expect(exchange.headers["set-cookie"][0]).toContain("Secure");
    const cookie = exchange.headers["set-cookie"][0].split(";")[0];
    const progress = () => request(wired.app).get(`/api/wallet/install-transfers/${body.handle}`).set("Cookie", session).expect(200).then(r => r.body.status);
    expect(await progress()).toBe("opened");
    for (let retry = 0; retry < 2; retry++) {
      const saved = await request(wired.app).get("/api/wallet/install/google").set("Cookie", cookie).expect(302);
      expect(saved.headers.location).toBe(saveLink(code));
    }
    expect(await progress()).toBe("downloaded");
    const second = await request(wired.app).post("/api/wallet/install/exchange").send({ token }).expect(410);
    expect(second.body).toEqual({ error: expect.stringContaining("select Add to Google Wallet"), status: "used" });
    expect(store.state).toEqual(before);
  });
  it("keeps Apple and Google codes apart, and the phone cookie never opens the ordinary download routes", async () => {
    const google = await mint();
    const { phone } = await claim(google.token);
    const wrong = await phone.get("/api/wallet/install/apple.pkpass").expect(303);
    expect(wrong.headers.location).toBe("/wallet/install?expired=1");
    expect(wrong.headers["set-cookie"]).toBeUndefined();
    await phone.get("/api/wallet/install/google").expect(302);
    await phone.get(`/api/wallet/google/${householdId}?redirect=1`).expect(403);
    await phone.get(`/api/wallet/apple/${householdId}.pkpass`).expect(403);
    await phone.get("/api/wallet/google/hh_dale?redirect=1").expect(403);
    await phone.get(`/api/pass/${householdId}`).expect(401);
    // A new Apple code replaces the Google one: one live code per household.
    const apple = await mint("apple");
    await request(wired.app).post("/api/wallet/install/exchange").send({ token: google.token }).expect(410);
    const ended = await phone.get("/api/wallet/install/google").expect(303);
    expect(ended.headers.location).toBe("/wallet/install?expired=1&wallet=google");
    const iphone = (await claim(apple.token)).phone;
    expect((await iphone.get("/api/wallet/install/google").expect(303)).headers.location).toBe("/wallet/install?expired=1&wallet=google");
    await iphone.get("/api/wallet/install/apple.pkpass").expect(200);
  });
  it("expires, refuses when Google turns off, and does not reveal which Wallet an unknown code was for", async () => {
    const off = await mint();
    googleAvailable = false;
    expect((await request(wired.app).post("/api/wallet/install/exchange").send({ token: off.token }).expect(503)).body.error).toContain("Google Wallet");
    googleAvailable = true;
    const late = await mint();
    clock += 3 * 60000;
    await request(wired.app).post("/api/wallet/install/exchange").send({ token: late.token }).expect(410);
    const unknown = await request(wired.app).post("/api/wallet/install/exchange").send({ token: "x".repeat(43) }).expect(410);
    expect(unknown.body.error).toBe("This code expired. On your computer, select Add to Apple Wallet or Add to Google Wallet to show a new code.");
    expect((await request(wired.app).get("/api/wallet/install/google").expect(303)).headers.location).toBe("/wallet/install?expired=1&wallet=google");
  });
});
describe.skipIf(!opensslAvailable)("signed Google Wallet save link from a scanned screen", () => {
  let fixtures: Fixtures;
  beforeAll(() => { fixtures = makeFixtures(); });
  afterAll(() => fixtures?.cleanup());
  it("gives a cookie-free Android phone a save link signed by the service account for exactly the owner's pass", async () => {
    const base = "https://pass.example.test";
    const issuer = "3388000000000000001";
    const getPassView = async (id: string): Promise<PassView | null> => {
      const household = store.household(id), active = store.active(id);
      return household && active ? { first_name: household.first_name, code: active.code, short_code: active.short_code, balances: [{ category: "groceries", remaining_cents: 20000 }], entitlements: [] } : null;
    };
    const env = { WALLET_GOOGLE_ENABLED: "true", WALLET_GOOGLE_ISSUER_ID: issuer, WALLET_GOOGLE_SERVICE_ACCOUNT: fixtures.googleServiceAccount };
    const walletRouter = createWalletRouter({ baseUrl: base, env, getPassView, authorize: (req, id) => wired.walletOwner(req, id),
      fetch: async url => Response.json(String(url).endsWith("/token") ? { access_token: "fixture", expires_in: 3600 } : {}) });
    const wired = createApp({ store, serviceSecret: secret, fetcher: unavailable, walletRouter, passUrl: base });
    expect((await request(wired.app).get("/api/wallet/availability")).body).toEqual({ apple: false, google: true });
    const session = (await request(wired.app).post("/api/auth/demo").send({ identity_id: "id_priya" }).expect(200)).headers["set-cookie"][0].split(";")[0];
    await request(wired.app).post("/api/wallet/install-transfers").set("Cookie", session).send({ household_id: householdId }).expect(503);
    const { body } = await request(wired.app).post("/api/wallet/install-transfers").set("Cookie", session).send({ household_id: householdId, platform: "google" }).expect(201);
    const token = new URL(decodeQrSvg(body.qr_svg)!).hash.slice(1);
    const cookie = (await request(wired.app).post("/api/wallet/install/exchange").send({ token }).expect(200)).headers["set-cookie"][0].split(";")[0];
    const saved = await request(wired.app).get("/api/wallet/install/google").set("Cookie", cookie).expect(302);
    expect(saved.headers["cache-control"]).toBe("no-store");
    const prefix = "https://pay.google.com/gp/v/save/";
    expect(saved.headers.location.startsWith(prefix)).toBe(true);
    const jwt = saved.headers.location.slice(prefix.length);
    const [header, payload, signature] = jwt.split(".");
    const account = JSON.parse(fixtures.googleServiceAccount);
    expect(verify("RSA-SHA256", Buffer.from(`${header}.${payload}`), createPublicKey(account.private_key), Buffer.from(signature!, "base64url"))).toBe(true);
    const claims = JSON.parse(Buffer.from(payload!, "base64url").toString());
    expect(claims).toMatchObject({ iss: account.client_email, aud: "google", typ: "savetowallet", origins: [base] });
    const objects = claims.payload.genericObjects;
    expect(objects).toHaveLength(1);
    expect(objects[0].id.startsWith(`${issuer}.lantern_`)).toBe(true);
    expect(objects[0].barcode).toMatchObject({ type: "QR_CODE", value: code });
    expect(JSON.stringify(claims)).not.toContain(token);
    // The phone cookie opens only the install route; the owner's own Android link still works.
    await request(wired.app).get(`/api/wallet/google/${householdId}?redirect=1`).set("Cookie", cookie).expect(403);
    const direct = await request(wired.app).get(`/api/wallet/google/${householdId}?redirect=1`).set("Cookie", session).expect(302);
    expect(direct.headers.location.startsWith(prefix)).toBe(true);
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
    expect((await service("/api/internal/resolve").send({ code: pass.short_code.toLowerCase() })).body.status).toBe("active");
    await service("/api/internal/resolve").send({ code: "LP1.unknown" }).expect(404);
    clock += 8 * 86400000;
    expect((await service("/api/internal/resolve").send({ code })).body.status).toBe("expired");
    await service(`/api/pass/${id}/revoke`).send({}).expect(200);
    expect((await service("/api/internal/resolve").send({ code })).body.status).toBe("revoked");
    const agent = await desk("food");
    await agent.post("/api/desk/verify").send({ code, role: "food" }).expect(409);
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
    const food = await desk("food");
    await food.post("/api/desk/upgrade").send({ code, role: "food" }).expect(403);
    const reception = await desk("reception");
    const before = structuredClone(store.household(householdId)!.entitlements);
    await reception.post("/api/desk/upgrade").send({ code, role: "reception" }).expect(200);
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
