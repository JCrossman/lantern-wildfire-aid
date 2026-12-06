import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp, reseed } from "../app.js";
import { createGate } from "../gate.js";
import { Ledger } from "../ledger.js";
import { MockPassClient, MockPassService } from "../passClient.js";
import { PAY_ROOT } from "../seed.js";
import { join } from "node:path";

const SECRET = "test-secret-123";
let app: ReturnType<typeof createApp>;
let ledger: Ledger;
let mock: MockPassService;

beforeEach(() => {
  mock = new MockPassService();
  ledger = new Ledger(new MockPassClient(mock));
  const seedDir = join(PAY_ROOT, "seed-stub");
  reseed({ ledger, mock, seedDir });
  app = createApp({ ledger, mock, seedDir, serviceSecret: SECRET, staticDir: "/nonexistent" });
});

async function merchantAgent(merchant_id = "m_northfield_1", cashier = "Sam") {
  const agent = request.agent(app);
  await agent.post("/api/merchant/login").send({ merchant_id, cashier, passcode: "2468" }).expect(200);
  return agent;
}
async function govAgent() {
  const agent = request.agent(app);
  await agent.post("/api/gov/login").send({ officer: "Alex", passcode: "1357" }).expect(200);
  return agent;
}

describe("http api", () => {
  it("healthz", async () => {
    const r = await request(app).get("/healthz").expect(200);
    expect(r.body).toMatchObject({ ok: true, service: "lantern-pay" });
  });

  it("returns only the configured government destination, never an arbitrary URL from checkout", async () => {
    const mock = new MockPassService();
    const configured = createApp({ ledger, mock, dispatchUrl: "https://app.example/dispatch", deskUrl: "https://pass.example/desk", staticDir: "/nonexistent" });
    const result = await request(configured).get("/api/dispatch/journey?returnUrl=https://untrusted.example").expect(200);
    expect(result.body).toEqual({ returnUrl: "https://app.example/dispatch", deskReturnUrl: "https://pass.example/desk" });
    expect((await request(app).get("/api/dispatch/journey").expect(200)).body).toEqual({ returnUrl: null, deskReturnUrl: null });
  });

  it("role separation: merchant session cannot read /gov, gov cannot charge, anonymous gets 401", async () => {
    const m = await merchantAgent();
    await m.get("/api/gov/summary").expect(401);
    await m.get("/api/gov/feed").expect(401);
    await m.get("/api/gov/export.csv").expect(401);
    await m.post("/api/gov/allowances/al_marguerite_groceries/revoke").expect(401);
    const g = await govAgent();
    await g.post("/api/merchant/scan").send({ code: "DEMO-0200" }).expect(401);
    await request(app).get("/api/merchant/transactions").expect(401);
    await request(app).get("/api/ledger/households/hh_marguerite/allowances").expect(401);
    await request(app).post("/api/admin/reset").expect(401);
  });

  it("rejects bad logins", async () => {
    await request(app).post("/api/merchant/login").send({ merchant_id: "m_northfield_1", cashier: "Sam", passcode: "0000" }).expect(401);
    await request(app).post("/api/gov/login").send({ officer: "Alex", passcode: "2468" }).expect(401);
  });

  it("headline flow over HTTP, visible on /gov and to the pass service", async () => {
    const m = await merchantAgent();
    const scan = await m.post("/api/merchant/scan").send({ code: "DEMO-0200" }).expect(200);
    expect(Object.keys(scan.body).sort()).toEqual(["available_cents", "category", "first_name", "redemption_context_id", "tier", "verified"]);
    expect(scan.body).toMatchObject({ first_name: "Marguerite", available_cents: 20000 });
    const charge = await m.post("/api/merchant/charge").send({ redemption_context_id: scan.body.redemption_context_id, total_cents: 4318, idempotency_key: "idem-key-0001", pin: "1234" }).expect(200);
    expect(charge.body).toMatchObject({ status: "captured", remaining_cents: 15682 });

    const m2 = await merchantAgent("m_northfield_2", "Lee");
    const scan2 = await m2.post("/api/merchant/scan").send({ code: "DEMO-0200" }).expect(200);
    const d = await m2.post("/api/merchant/charge").send({ redemption_context_id: scan2.body.redemption_context_id, total_cents: 19000, idempotency_key: "idem-key-0002", pin: "1234" }).expect(200);
    expect(d.body).toMatchObject({ status: "declined", reason: "insufficient", available_cents: 15682, message: "Up to $156.82 is available." });

    const g = await govAgent();
    const feed = await g.get("/api/gov/feed").expect(200);
    const first = feed.body.items.find((i: { status: string }) => i.status === "captured");
    expect(feed.body.items[0]).toMatchObject({ status: "declined", decline_reason: "insufficient" });
    expect(first).toMatchObject({ merchant_name: "Northfield Market", amount_cents: 4318, category: "groceries" });
    expect(first.pass_ref).toHaveLength(3);
    expect(JSON.stringify(feed.body)).not.toMatch(/Marguerite|hh_marguerite/);
    const sum = await g.get("/api/gov/summary").expect(200);
    expect(sum.body.invariant_ok).toBe(true);

    const payable = await m.get("/api/merchant/payable").expect(200);
    expect(payable.body.payable_cents).toBeGreaterThanOrEqual(4318);

    const ledgerView = await request(app).get("/api/ledger/households/hh_marguerite/allowances").set("x-lantern-service-secret", SECRET).expect(200);
    expect(ledgerView.body.allowances[0].remaining_cents).toBe(15682);
    expect(ledgerView.body.recent[0].amount_cents).toBe(4318);
  });

  it("matches a Wallet LP1 QR to the journey short code without exposing household identifiers", async () => {
    const m = await merchantAgent();
    const wallet = mock.passes.find(p => p.household_id === "hh_marguerite")!;
    const result = await m.post("/api/merchant/scan").send({ code: wallet.code, expected_code: "DEMO-0200" }).expect(200);
    expect(Object.keys(result.body).sort()).toEqual(["available_cents", "category", "first_name", "redemption_context_id", "tier", "verified"]);
    expect(result.body).toMatchObject({ first_name: "Marguerite", available_cents: 20000 });
    const fallback = await m.post("/api/merchant/scan").send({ code: "DEMO-0200", expected_code: "DEMO-0200" }).expect(200);
    expect(fallback.body).toMatchObject({ first_name: "Marguerite", available_cents: 20000 });
  });

  it("rejects a different household before creating a context, decline or ledger record", async () => {
    const m = await merchantAgent();
    const other = mock.passes.find(p => p.household_id !== "hh_marguerite")!;
    const before = ledger.exportState();
    const result = await m.post("/api/merchant/scan").send({ code: other.code, expected_code: "DEMO-0200" }).expect(409);
    expect(result.body).toMatchObject({ error: "journey_pass_mismatch" });
    expect(JSON.stringify(result.body)).not.toContain(other.household_id);
    expect(JSON.stringify(result.body)).not.toContain(other.first_name);
    expect(ledger.exportState()).toEqual(before);
    expect(mock.activityLog).toEqual([]);
  });

  it("does not continue when the expected journey pass is unavailable or malformed", async () => {
    const m = await merchantAgent();
    const before = ledger.exportState();
    await m.post("/api/merchant/scan").send({ code: "DEMO-0200", expected_code: "XXXX-9999" }).expect(409);
    for (const expected_code of ["", "not-a-pass", null, ["DEMO-0200"]]) {
      await m.post("/api/merchant/scan").send({ code: "DEMO-0200", expected_code }).expect(400);
    }
    expect(ledger.exportState()).toEqual(before);
  });

  it("admin reset re-seeds", async () => {
    const m = await merchantAgent();
    const scan = await m.post("/api/merchant/scan").send({ code: "DEMO-0200" });
    await m.post("/api/merchant/charge").send({ redemption_context_id: scan.body.redemption_context_id, total_cents: 1000, idempotency_key: "idem-key-0003", pin: "1234" });
    await request(app).post("/api/admin/reset").set("x-lantern-service-secret", SECRET).expect(200);
    expect(ledger.allowances.get("al_marguerite_groceries")?.remaining_cents).toBe(20000);
  });

  it("government top-up: lookup by pass code, idempotent, validated, gov-only, visible to cashier and pass", async () => {
    const g = await govAgent();
    const m = await merchantAgent();
    const scan = await m.post("/api/merchant/scan").send({ code: "DEMO-0200" }).expect(200);
    const look = await g.post("/api/gov/lookup").send({ code: "DEMO-0200" }).expect(200);
    expect(look.body).toMatchObject({ first_name: "Marguerite" });
    expect(look.body.pass_ref).toHaveLength(3);
    expect(JSON.stringify(look.body)).not.toMatch(/hh_marguerite/);
    const body = { lookup_id: look.body.lookup_id, category: "groceries", amount_cents: 5000, idempotency_key: "fund-key-0001" };

    await m.post("/api/gov/fund").send(body).expect(401);
    await request(app).post("/api/gov/fund").send(body).expect(401);
    await g.post("/api/gov/fund").send({ ...body, amount_cents: 12.5 }).expect(400);
    await g.post("/api/gov/fund").send({ ...body, amount_cents: -500 }).expect(400);
    const other = await govAgent();
    await other.post("/api/gov/fund").send(body).expect(404);

    const first = await g.post("/api/gov/fund").send(body).expect(201);
    expect(first.body.allowance.remaining_cents).toBe(25000);
    expect(first.body.totals.invariant_ok).toBe(true);
    const again = await g.post("/api/gov/fund").send(body).expect(200);
    expect(again.body.replayed).toBe(true);
    await g.post("/api/gov/fund").send({ ...body, idempotency_key: "fund-key-0002" }).expect(409);

    const live = await m.get(`/api/merchant/scan/${scan.body.redemption_context_id}`).expect(200);
    expect(live.body.available_cents).toBe(25000);
    const view = await request(app).get("/api/ledger/households/hh_marguerite/allowances").set("x-lantern-service-secret", SECRET).expect(200);
    expect(Object.keys(view.body).sort()).toEqual(["allowances", "recent"]);
    expect(view.body.allowances[0].remaining_cents).toBe(25000);
    const audit = await g.get("/api/gov/fundings").expect(200);
    expect(audit.body.fundings).toHaveLength(1);
    expect(audit.body.fundings[0]).toMatchObject({ officer: "Alex", amount_cents: 5000 });
    const refreshed = await g.get(`/api/gov/lookup/${look.body.lookup_id}`).expect(200);
    expect(refreshed.body.topups).toHaveLength(1);
  });
});

describe("shared access gate", () => {
  const HUB = "https://app.example.test";
  const PAY = "https://pay.example.test";
  const host = new URL(PAY).host;
  let gated: ReturnType<typeof createApp>;
  beforeEach(() => {
    const mock = new MockPassService();
    const gatedLedger = new Ledger(new MockPassClient(mock));
    const seedDir = join(PAY_ROOT, "seed-stub");
    reseed({ ledger: gatedLedger, mock, seedDir });
    const gate = createGate({ token: "cedar-lantern-4821", key: "pay-gate-test-key-0123456789abcdefghijk", hub: HUB, origins: [HUB, PAY], serviceSecret: SECRET });
    gated = createApp({ ledger: gatedLedger, mock, seedDir, serviceSecret: SECRET, staticDir: "/nonexistent", gate });
  });

  it("hides pages and APIs until the browser has access, then keeps the demo passcodes", async () => {
    const page = await request(gated).get("/gov").set("Host", host).expect(200);
    expect(page.text).toContain(`${HUB}/__lantern/access?return=`);
    expect(page.text).not.toMatch(/Lantern|Alberta|\bGoA\b/);
    await request(gated).get("/api/merchant/merchants").set("Host", host).expect(401);
    await request(gated).post("/api/merchant/login").set("Host", host).send({ merchant_id: "m_northfield_1", cashier: "Sam", passcode: "2468" }).expect(401);
    await request(gated).get("/healthz").set("Host", host).expect(200);
    await request(gated).get("/api/ledger/households/hh_test/allowances").set("Host", host).set("x-lantern-service-secret", SECRET).expect(200);

    const hub = await request(gated).get(`/?lantern_access=forged`).set("Host", host).expect(200);
    expect(hub.text).toContain("That link has expired");
    const signIn = await request(gated).post("/__lantern/access").set("Host", host).type("form").send({ token: "Cedar-Lantern-4821", return: `${PAY}/gov` }).expect(303);
    const access = signIn.headers["set-cookie"][0].split(";")[0];
    await request(gated).post("/api/merchant/login").set("Host", host).set("Cookie", access).send({ merchant_id: "m_northfield_1", cashier: "Sam", passcode: "2468" }).expect(200);
    await request(gated).post("/api/gov/login").set("Host", host).set("Cookie", access).send({ officer: "Alex", passcode: "1357" }).expect(200);
  });
});
