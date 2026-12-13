import request from "supertest";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp, SessionStore, type PayState } from "../app.js";
import { MemoryDocStore, Persister } from "../durable.js";
import { Ledger, LedgerError } from "../ledger.js";
import { MockPassClient, MockPassService } from "../passClient.js";
import { loadSeed, PAY_ROOT } from "../seed.js";
import type { Merchant } from "../types.js";

const SECRET = "test-secret-123";
const seedDir = join(PAY_ROOT, "seed-stub");
const LODGE: Merchant = {
  merchant_id: "m_lodge_t",
  name: "Test Lodge",
  category: "lodging",
  store: "Front desk",
  region: "edmonton",
  status: "active",
  lat: 53.5,
  lng: -113.5,
  cashiers: ["Amara"],
};
const DISPATCHED = { code: "LP1.dispatch-test", short_code: "ROSA-0901", household_id: "hh_d_test01", first_name: "Rosa", tier: "signed_in" as const, status: "active" as const, pin: "4321" };

/** One Pay process: ledger, sessions and app over a shared document store (a "database"). */
async function boot(store: MemoryDocStore) {
  const { seed } = loadSeed(seedDir);
  const mock = new MockPassService();
  mock.load(seed);
  mock.passes.push(DISPATCHED);
  const ledger = new Ledger(new MockPassClient(mock));
  const sessions = new SessionStore();
  const persister = new Persister<PayState>(
    store,
    "pay",
    () => ({ ledger: ledger.exportState(), sessions: sessions.export() }),
    (doc) => {
      ledger.importState(doc.ledger);
      sessions.import(doc.sessions);
    },
    { log: () => {} },
  );
  if (!(await persister.load())) {
    ledger.load(seed);
    await persister.create();
  }
  if (ledger.ensureMerchants([...seed.merchants, LODGE]).length) {
    persister.markDirty();
    await persister.flush();
  }
  ledger.cfg.effectSink = (fn) => persister.afterCommit(fn);
  const app = createApp({ ledger, mock, seedDir, serviceSecret: SECRET, staticDir: "/nonexistent", sessions, persister });
  return { app, ledger, mock, persister };
}

const fund = (app: Parameters<typeof request>[0], body: unknown) =>
  request(app).post("/api/internal/dispatch/fund").set("x-lantern-service-secret", SECRET).send(body);

const dispatchBody = {
  program_id: "prg_test01",
  household_id: DISPATCHED.household_id,
  allocations: [
    { category: "lodging", amount_cents: 54000 },
    { category: "groceries", amount_cents: 31500 },
    { category: "pets", amount_cents: 7500 },
  ],
};

describe("emergency dispatch funding", () => {
  it("funds every category once, replays retries and refuses a changed amount", async () => {
    const { app, ledger, mock } = await boot(new MemoryDocStore());
    await request(app).post("/api/internal/dispatch/fund").send(dispatchBody).expect(401);

    const first = await fund(app, dispatchBody).expect(200);
    expect(first.body).toMatchObject({ status: "funded", replayed: false });
    expect(first.body.allocations.map((a: { category: string; remaining_cents: number }) => [a.category, a.remaining_cents])).toEqual([
      ["lodging", 54000],
      ["groceries", 31500],
      ["pets", 7500],
    ]);
    const again = await fund(app, dispatchBody).expect(200);
    expect(again.body.replayed).toBe(true);
    expect(ledger.fundings.filter((f) => f.household_id === DISPATCHED.household_id)).toHaveLength(3);
    expect(ledger.totals().invariant_ok).toBe(true);

    const changed = { ...dispatchBody, allocations: [{ category: "lodging", amount_cents: 60000 }] };
    expect((await fund(app, changed).expect(409)).body.error).toBe("idempotency_conflict");
    expect(mock.activityLog.filter((a) => a.household_id === DISPATCHED.household_id)).toHaveLength(1);

    for (const bad of [
      { ...dispatchBody, household_id: "x" },
      { ...dispatchBody, allocations: [] },
      { ...dispatchBody, allocations: [{ category: "casino", amount_cents: 100 }] },
      { ...dispatchBody, allocations: [{ category: "fuel", amount_cents: 50 }] },
      { ...dispatchBody, allocations: [{ category: "fuel", amount_cents: 100 }, { category: "fuel", amount_cents: 100 }] },
    ]) {
      await fund(app, bad).expect(400);
    }
    expect(() => ledger.dispatchFund({ ...dispatchBody, allocations: [{ category: "fuel", amount_cents: 600_000_00 }] })).toThrow(LedgerError);
  });

  it("lodging uses its own per-sale cap and appears in the program ledger", async () => {
    const { app } = await boot(new MemoryDocStore());
    await fund(app, dispatchBody).expect(200);
    const m = request.agent(app);
    await m.post("/api/merchant/login").send({ merchant_id: LODGE.merchant_id, cashier: "Amara", passcode: "2468" }).expect(200);
    expect((await m.get("/api/merchant/me").expect(200)).body.cap_cents).toBe(100000);
    const scan = await m.post("/api/merchant/scan").send({ code: DISPATCHED.short_code }).expect(200);
    expect(scan.body).toMatchObject({ category: "lodging", available_cents: 54000 });
    const charge = await m.post("/api/merchant/charge").send({ redemption_context_id: scan.body.redemption_context_id, total_cents: 36000, idempotency_key: "lodge-0001", pin: "4321" }).expect(200);
    expect(charge.body).toMatchObject({ status: "captured", remaining_cents: 18000 });

    const view = await request(app).post("/api/internal/dispatch/ledger").set("x-lantern-service-secret", SECRET).send({ household_ids: [DISPATCHED.household_id, "hh_nobody"] }).expect(200);
    const hh = view.body.households.find((h: { household_id: string }) => h.household_id === DISPATCHED.household_id);
    expect(hh.allowances.find((a: { category: string }) => a.category === "lodging")).toMatchObject({ amount_cents: 54000, remaining_cents: 18000, redeemed_cents: 36000 });
    expect(hh.uses[0]).toMatchObject({ amount_cents: 36000, category: "lodging", merchant_name: "Test Lodge" });
    expect(view.body.households.find((h: { household_id: string }) => h.household_id === "hh_nobody").allowances).toEqual([]);
  });
});

describe("durable ledger", () => {
  it("keeps allowances, charges, sessions and idempotency across a restart without duplicates", async () => {
    const store = new MemoryDocStore();
    const one = await boot(store);
    await fund(one.app, dispatchBody).expect(200);
    const login = await request(one.app).post("/api/merchant/login").send({ merchant_id: "m_northfield_1", cashier: "Sam", passcode: "2468" }).expect(200);
    const cookie = ([] as string[]).concat(login.headers["set-cookie"] ?? []).map((c) => c.split(";")[0]).join("; ");
    const m = { post: (u: string) => request(one.app).post(u).set("cookie", cookie) };
    const scan = await m.post("/api/merchant/scan").send({ code: DISPATCHED.code }).expect(200);
    const sale = { redemption_context_id: scan.body.redemption_context_id, total_cents: 4200, idempotency_key: "restart-0001", pin: "4321" };
    const charged = await m.post("/api/merchant/charge").send(sale).expect(200);
    expect(charged.body).toMatchObject({ status: "captured", remaining_cents: 27300 });
    const before = one.ledger.totals();

    // A new process over the same database: same balances, same signed-in cashier.
    const two = await boot(store);
    expect(two.ledger.totals()).toEqual(before);
    expect(two.ledger.exportState().redemptions.length).toBe(one.ledger.exportState().redemptions.length);
    const me = await request(two.app).get("/api/merchant/me").set("cookie", cookie).expect(200);
    expect(me.body.merchant_id).toBe("m_northfield_1");
    const replay = await request(two.app).post("/api/merchant/charge").set("cookie", cookie).send(sale).expect(200);
    expect(replay.body).toMatchObject({ status: "captured", receipt_no: charged.body.receipt_no });
    expect((await fund(two.app, dispatchBody).expect(200)).body.replayed).toBe(true);
    expect(two.ledger.redemptions.filter((r) => r.idempotency_key === "restart-0001")).toHaveLength(1);
    expect(two.ledger.fundings.filter((f) => f.household_id === DISPATCHED.household_id)).toHaveLength(3);
    expect(two.ledger.totals()).toEqual(before);

    // Government program views poll the ledger; reading it must not write a new ledger version.
    const writes = store.writes;
    await request(two.app).post("/api/internal/dispatch/ledger").set("x-lantern-service-secret", SECRET).send({ household_ids: [DISPATCHED.household_id] }).expect(200);
    expect(store.writes).toBe(writes);
  });

  it("answers 503 when a change cannot be saved, rolls it back, and a retry applies it once", async () => {
    const store = new MemoryDocStore();
    const { app, ledger, mock } = await boot(store);
    const issued = ledger.totals().issued_cents;
    store.failWrites = 1;
    const failed = await fund(app, dispatchBody).expect(503);
    expect(failed.body.error).toBe("state_not_saved");
    expect(ledger.totals().issued_cents).toBe(issued);
    expect(ledger.fundings.filter((f) => f.household_id === DISPATCHED.household_id)).toHaveLength(0);
    expect(mock.activityLog.filter((a) => a.household_id === DISPATCHED.household_id)).toHaveLength(0);

    const ok = await fund(app, dispatchBody).expect(200);
    expect(ok.body.replayed).toBe(false);
    expect(ledger.totals().issued_cents).toBe(issued + 54000 + 31500 + 7500);
    await new Promise((r) => setTimeout(r, 0));
    expect(mock.activityLog.filter((a) => a.household_id === DISPATCHED.household_id)).toHaveLength(1);
  });

  it("refuses an admin reset and reports durable storage", async () => {
    const { app, ledger } = await boot(new MemoryDocStore());
    await fund(app, dispatchBody).expect(200);
    const r = await request(app).post("/api/admin/reset").set("x-lantern-service-secret", SECRET).expect(409);
    expect(r.body.error).toBe("reset_disabled");
    expect(ledger.fundings.some((f) => f.household_id === DISPATCHED.household_id)).toBe(true);
    expect((await request(app).get("/healthz").expect(200)).body.storage).toBe("durable");
  });
});
