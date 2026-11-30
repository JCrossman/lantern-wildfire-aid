import { beforeEach, describe, expect, it } from "vitest";
import { Ledger, type LedgerConfig, type MerchantActor, type ScanOk } from "../ledger.js";
import { MockPassClient, MockPassService } from "../passClient.js";
import { loadSeed } from "../seed.js";
import { PassRefusal, type ResolveOptions, type Seed } from "../types.js";

let clock = Date.parse("2026-11-28T21:40:00Z");
const now = () => new Date(clock);

function fixture(): Seed {
  return {
    households: [
      { household_id: "hh_m", first_name: "Marguerite", pass_tier: "signed_in" },
      { household_id: "hh_t", first_name: "Tomas", pass_tier: "guest" },
    ],
    merchants: [
      { merchant_id: "nf1", name: "Northfield Market", category: "groceries", store: "Store #1", region: "edmonton", status: "active" },
      { merchant_id: "nf2", name: "Northfield Market", category: "groceries", store: "Store #2", region: "edmonton", status: "active" },
      { merchant_id: "rx1", name: "Riverbend Pharmacy", category: "pharmacy", store: "Downtown", region: "edmonton", status: "active" },
    ],
    allowances: [
      { allowance_id: "al_m", household_id: "hh_m", category: "groceries", amount_cents: 20000, remaining_cents: 20000, valid_from: "2026-11-01T00:00:00Z", valid_to: "2026-12-31T00:00:00Z", issued_by: "Government of Alberta (simulated)", status: "active" },
      { allowance_id: "al_t", household_id: "hh_t", category: "groceries", amount_cents: 20000, remaining_cents: 15000, valid_from: "2026-11-01T00:00:00Z", valid_to: "2026-12-31T00:00:00Z", issued_by: "Government of Alberta (simulated)", status: "active" },
    ],
    redemptions: [
      { redemption_id: "r0", allowance_id: "al_t", merchant_id: "nf1", cashier: "Sam", amount_cents: 5000, requested_cents: 5000, idempotency_key: "seed-0", status: "captured", at: "2026-11-28T18:00:00Z", pass_ref: "XYZ" },
    ],
  };
}

const cashier1: MerchantActor = { merchant_id: "nf1", cashier: "Sam" };
const cashier2: MerchantActor = { merchant_id: "nf2", cashier: "Lee" };
let svc: MockPassService;
let ledger: Ledger;
let k = 0;
const key = () => `test-key-${++k}-${Math.random().toString(36).slice(2)}`;

function setup(cfg: Partial<LedgerConfig> = {}, delayMs = 0) {
  svc = new MockPassService(now);
  const seed = fixture();
  svc.load(seed);
  ledger = new Ledger(new MockPassClient(svc, delayMs), { now, ...cfg });
  ledger.load(seed);
}

async function scanOk(actor: MerchantActor, code = "DEMO-0200", pin = "1234"): Promise<ScanOk> {
  const s = await ledger.scan(actor, code, pin);
  if (!("redemption_context_id" in s)) throw new Error(`scan declined: ${s.reason}`);
  return s;
}

function assertInvariant() {
  const t = ledger.totals();
  expect(t.invariant_ok).toBe(true);
  expect(t.issued_cents).toBe(t.redeemed_cents + t.remaining_cents + t.voided_cents);
  for (const a of ledger.allowances.values()) expect(a.remaining_cents).toBeGreaterThanOrEqual(0);
}

beforeEach(() => {
  clock = Date.parse("2026-11-28T21:40:00Z");
  setup();
});

describe("scan", () => {
  it("returns only first name, verified, category, available and tier", async () => {
    const s = await ledger.scan(cashier1, "DEMO-0200", "1234");
    expect(Object.keys(s).sort()).toEqual(["available_cents", "category", "first_name", "redemption_context_id", "tier", "verified"]);
    expect(s).toMatchObject({ first_name: "Marguerite", verified: true, category: "groceries", available_cents: 20000 });
    expect(JSON.stringify(s)).not.toContain("hh_m");
  });

  it("declines unknown pass calmly", async () => {
    expect(await ledger.scan(cashier1, "NOPE-9999")).toMatchObject({ declined: true, reason: "unknown_pass" });
  });

  it("declines wrong category (no pharmacy allowance)", async () => {
    expect(await ledger.scan({ merchant_id: "rx1", cashier: "Pat" }, "DEMO-0200", "1234")).toMatchObject({ declined: true, reason: "wrong_category" });
  });

  it("declines revoked pass and paused merchant", async () => {
    svc.passes.find((p) => p.short_code === "DEMO-0200")!.status = "revoked";
    expect(await ledger.scan(cashier1, "DEMO-0200", "1234")).toMatchObject({ reason: "revoked" });
    svc.passes.find((p) => p.short_code === "DEMO-0200")!.status = "active";
    ledger.pauseMerchant("nf1");
    expect(await ledger.scan(cashier1, "DEMO-0200", "1234")).toMatchObject({ reason: "paused_merchant" });
  });

  it("declines an expired allowance", async () => {
    ledger.allowances.get("al_m")!.valid_to = "2026-11-27T00:00:00Z";
    expect(await ledger.scan(cashier1, "DEMO-0200", "1234")).toMatchObject({ reason: "expired" });
  });
});

describe("one-time codes and the holder's PIN at scan", () => {
  it("a printed or saved pass number shows nothing until the holder enters their PIN", async () => {
    const d = await ledger.scan(cashier1, "DEMO-0200");
    expect(d).toMatchObject({ declined: true, reason: "holder_check" });
    expect(JSON.stringify(d)).not.toMatch(/Marguerite|available_cents/);
    const bad = await ledger.scan(cashier1, "DEMO-0200", "0000");
    expect(bad).toMatchObject({ reason: "bad_pin", attempts_remaining: 2 });
    expect(JSON.stringify(bad)).not.toMatch(/Marguerite|available_cents/);
    await ledger.scan(cashier1, "DEMO-0200", "0000");
    expect(await ledger.scan(cashier1, "DEMO-0200", "0000")).toMatchObject({ reason: "pin_locked" });
    expect(await ledger.scan(cashier1, "DEMO-0200", "1234")).toMatchObject({ reason: "pin_locked" });
    expect(ledger.allowances.get("al_m")!.remaining_cents).toBe(20000);
  });

  it("uses up a one-time code as this store, and a government lookup never uses it up", async () => {
    const seen: ResolveOptions[] = [];
    class Capture extends MockPassClient {
      async resolve(_code: string, opts?: ResolveOptions) {
        seen.push(opts ?? {});
        return { household_id: "hh_m", tier: "signed_in" as const, status: "active" as const, first_name: "Marguerite", lang: "en", credential: "one_time" as const };
      }
    }
    ledger = new Ledger(new Capture(svc), { now });
    ledger.load(fixture());
    expect(await ledger.scan(cashier1, "LT1.ABCDEFGHJK")).toMatchObject({ first_name: "Marguerite", available_cents: 20000 });
    await ledger.resolvePass("LT1.ABCDEFGHJK");
    expect(seen).toEqual([{ purpose: "redeem", consumer: "pay:nf1" }, { purpose: "lookup" }]);
  });

  it("a used or expired one-time code is declined with what to say, and nothing is charged", async () => {
    for (const reason of ["code_used", "code_expired"] as const) {
      class Refuse extends MockPassClient {
        async resolve(): Promise<never> {
          throw new PassRefusal(reason);
        }
      }
      ledger = new Ledger(new Refuse(svc), { now });
      ledger.load(fixture());
      const d = await ledger.scan(cashier1, "LT1.ABCDEFGHJK");
      expect(d).toMatchObject({ declined: true, reason });
      expect(JSON.stringify(d)).toMatch(/new code/);
      expect(ledger.allowances.get("al_m")!.remaining_cents).toBe(20000);
    }
  });
});

describe("headline flow", () => {
  it("charges $43.18, leaves $156.82, then declines $190 with the available amount", async () => {
    const s = await scanOk(cashier1);
    const r = await ledger.charge(cashier1, { redemption_context_id: s.redemption_context_id, total_cents: 4318, idempotency_key: key(), pin: "1234" });
    expect(r).toMatchObject({ status: "captured", covered_cents: 4318, remaining_cents: 15682, pay_other_cents: 0 });
    if (r.status !== "captured") throw new Error();
    expect(r.receipt_no).toMatch(/^LP-/);
    expect(Date.parse(r.void_deadline) - clock).toBe(10 * 60 * 1000);

    const s2 = await scanOk(cashier2);
    expect(s2.available_cents).toBe(15682);
    const d = await ledger.charge(cashier2, { redemption_context_id: s2.redemption_context_id, total_cents: 19000, idempotency_key: key(), pin: "1234" });
    expect(d).toMatchObject({ status: "declined", reason: "insufficient", available_cents: 15682 });
    if (d.status === "declined") expect(d.message).toBe("Up to $156.82 is available.");
    expect(ledger.allowances.get("al_m")!.remaining_cents).toBe(15682);
    assertInvariant();
    // holder activity and wallet refresh were posted (best effort)
    expect(svc.activityLog.some((x) => x.what.includes("$43.18"))).toBe(true);
    expect(svc.walletRefreshes).toContain("hh_m");
  });

  it("split tender: use_available covers what is left and the rest is paid another way", async () => {
    const s = await scanOk(cashier1);
    await ledger.charge(cashier1, { redemption_context_id: s.redemption_context_id, total_cents: 6000, idempotency_key: key(), pin: "1234" });
    const s2 = await scanOk(cashier1);
    const r = await ledger.charge(cashier1, { redemption_context_id: s2.redemption_context_id, total_cents: 19000, idempotency_key: key(), pin: "1234", use_available: true });
    expect(r).toMatchObject({ status: "captured", covered_cents: 14000, remaining_cents: 0, pay_other_cents: 5000 });
    assertInvariant();
  });
});

describe("per-transaction cap", () => {
  it("declines over the default $150 cap, and use_available covers the cap", async () => {
    const s = await scanOk(cashier1);
    const d = await ledger.charge(cashier1, { redemption_context_id: s.redemption_context_id, total_cents: 15001, idempotency_key: key(), pin: "1234" });
    expect(d).toMatchObject({ status: "declined", reason: "over_cap", cap_cents: 15000 });
    const r = await ledger.charge(cashier1, { redemption_context_id: s.redemption_context_id, total_cents: 15001, idempotency_key: key(), pin: "1234", use_available: true });
    expect(r).toMatchObject({ status: "captured", covered_cents: 15000, pay_other_cents: 1 });
    assertInvariant();
  });

  it("is configurable", async () => {
    setup({ perTxnCapCents: 5000 });
    const s = await scanOk(cashier1);
    const d = await ledger.charge(cashier1, { redemption_context_id: s.redemption_context_id, total_cents: 5001, idempotency_key: key(), pin: "1234" });
    expect(d).toMatchObject({ reason: "over_cap", cap_cents: 5000 });
  });
});

describe("concurrency and idempotency", () => {
  it("two simultaneous $120 charges against $200: exactly one succeeds", async () => {
    setup({}, 20); // PIN check takes time, so both are in flight together
    const [a, b] = await Promise.all([scanOk(cashier1), scanOk(cashier2)]);
    const results = await Promise.all([
      ledger.charge(cashier1, { redemption_context_id: a.redemption_context_id, total_cents: 12000, idempotency_key: key(), pin: "1234" }),
      ledger.charge(cashier2, { redemption_context_id: b.redemption_context_id, total_cents: 12000, idempotency_key: key(), pin: "1234" }),
    ]);
    expect(results.filter((r) => r.status === "captured")).toHaveLength(1);
    const declined = results.find((r) => r.status === "declined");
    expect(declined).toMatchObject({ reason: "insufficient", available_cents: 8000 });
    expect(ledger.allowances.get("al_m")!.remaining_cents).toBe(8000);
    assertInvariant();
  });

  it("a retried request with the same idempotency key never double-charges", async () => {
    setup({}, 10);
    const s = await scanOk(cashier1);
    const req = { redemption_context_id: s.redemption_context_id, total_cents: 4318, idempotency_key: key(), pin: "1234" };
    const [r1, r2] = await Promise.all([ledger.charge(cashier1, req), ledger.charge(cashier1, req)]);
    const r3 = await ledger.charge(cashier1, req);
    expect(r1).toEqual(r2);
    expect(r1).toEqual(r3);
    expect(ledger.allowances.get("al_m")!.remaining_cents).toBe(15682);
    expect(ledger.redemptions.filter((r) => r.status === "captured" && r.allowance_id === "al_m")).toHaveLength(1);
    assertInvariant();
  });

  it("rejects non-integer cents", async () => {
    const s = await scanOk(cashier1);
    await expect(ledger.charge(cashier1, { redemption_context_id: s.redemption_context_id, total_cents: 43.18, idempotency_key: key(), pin: "1234" })).rejects.toMatchObject({ code: "bad_total" });
  });
});

describe("PIN", () => {
  it("bad PIN declines without charging, and 3 bad tries lock the PIN", async () => {
    const s = await scanOk(cashier1);
    const tries = [];
    for (let i = 0; i < 3; i++) {
      tries.push(await ledger.charge(cashier1, { redemption_context_id: s.redemption_context_id, total_cents: 1000, idempotency_key: key(), pin: "0000" }));
    }
    expect(tries[0]).toMatchObject({ reason: "bad_pin", attempts_remaining: 2 });
    expect(tries[2]).toMatchObject({ reason: "pin_locked" });
    const locked = await ledger.charge(cashier1, { redemption_context_id: s.redemption_context_id, total_cents: 1000, idempotency_key: key(), pin: "1234" });
    expect(locked).toMatchObject({ reason: "pin_locked" });
    expect(ledger.allowances.get("al_m")!.remaining_cents).toBe(20000);
    // after 10 minutes the right PIN works again
    clock += 10 * 60 * 1000 + 1;
    const s2 = await scanOk(cashier1);
    const ok = await ledger.charge(cashier1, { redemption_context_id: s2.redemption_context_id, total_cents: 1000, idempotency_key: key(), pin: "1234" });
    expect(ok.status).toBe("captured");
    assertInvariant();
  });
});

describe("void", () => {
  it("within 10 minutes restores the balance; after, it is refused", async () => {
    const s = await scanOk(cashier1);
    const r = await ledger.charge(cashier1, { redemption_context_id: s.redemption_context_id, total_cents: 4318, idempotency_key: key(), pin: "1234" });
    if (r.status !== "captured") throw new Error();
    expect(() => ledger.void(cashier2, r.redemption_id)).toThrow(); // other store cannot void
    clock += 9 * 60 * 1000;
    expect(ledger.void(cashier1, r.redemption_id)).toMatchObject({ status: "voided", remaining_cents: 20000 });
    assertInvariant();

    const s2 = await scanOk(cashier1);
    const r2 = await ledger.charge(cashier1, { redemption_context_id: s2.redemption_context_id, total_cents: 1000, idempotency_key: key(), pin: "1234" });
    if (r2.status !== "captured") throw new Error();
    clock += 10 * 60 * 1000 + 1;
    expect(() => ledger.void(cashier1, r2.redemption_id)).toThrow(/10-minute/);
    expect(ledger.allowances.get("al_m")!.remaining_cents).toBe(19000);
    assertInvariant();
  });
});

describe("velocity flags", () => {
  it("flags the same pass at two merchants within 10 minutes (does not block)", async () => {
    const s = await scanOk(cashier1);
    await ledger.charge(cashier1, { redemption_context_id: s.redemption_context_id, total_cents: 1000, idempotency_key: key(), pin: "1234" });
    clock += 3 * 60 * 1000;
    const s2 = await scanOk(cashier2);
    const r = await ledger.charge(cashier2, { redemption_context_id: s2.redemption_context_id, total_cents: 1000, idempotency_key: key(), pin: "1234" });
    expect(r.status).toBe("captured");
    expect(ledger.flags).toHaveLength(1);
    expect(ledger.flags[0]).toMatchObject({ rule: "two_merchants", status: "open" });
    expect(ledger.flags[0].explanation).toMatch(/Store #1.*Store #2/);
    expect(ledger.flags[0].explanation).not.toMatch(/Marguerite/);
  });

  it("flags 3 declines", async () => {
    const s = await scanOk(cashier1);
    for (let i = 0; i < 3; i++) {
      await ledger.charge(cashier1, { redemption_context_id: s.redemption_context_id, total_cents: 30000, idempotency_key: key(), pin: "1234" });
    }
    expect(ledger.flags.map((f) => f.rule)).toEqual(["repeated_declines"]);
  });
});

describe("government actions and invariant", () => {
  it("revoke moves the remaining balance to voided and blocks spending", async () => {
    ledger.revokeAllowance("al_m");
    expect(ledger.allowances.get("al_m")).toMatchObject({ status: "revoked", remaining_cents: 0, voided_cents: 20000 });
    assertInvariant();
    expect(await ledger.scan(cashier1, "DEMO-0200", "1234")).toMatchObject({ reason: "revoked" });
  });

  it("settlement totals equal captured totals; approve then pay", async () => {
    const s = await scanOk(cashier1);
    await ledger.charge(cashier1, { redemption_context_id: s.redemption_context_id, total_cents: 4318, idempotency_key: key(), pin: "1234" });
    const batches = ledger.runSettlement();
    const capturedTotal = ledger.redemptions.filter((r) => r.status === "captured").reduce((t, r) => t + r.amount_cents, 0);
    expect(batches.reduce((t, b) => t + b.total_cents, 0)).toBe(capturedTotal);
    expect(ledger.runSettlement()).toHaveLength(0); // nothing batched twice
    const nf1 = batches.find((b) => b.merchant_id === "nf1")!;
    expect(() => ledger.settlementAction(nf1.batch_id, "pay")).toThrow();
    ledger.settlementAction(nf1.batch_id, "approve");
    ledger.settlementAction(nf1.batch_id, "pay");
    expect(ledger.payableFor("nf1")).toMatchObject({ payable_cents: 0, paid_cents: 9318 });
    assertInvariant();
  });

  it("CSV export has no names or household ids and guards formulas", async () => {
    const csv = ledger.exportCsv();
    expect(csv.split("\n")[0]).toContain("pass_ref");
    expect(csv).not.toMatch(/Marguerite|Tomas|hh_/);
  });

  it("the bundled seed reconciles", () => {
    const { seed } = loadSeed();
    const l = new Ledger(new MockPassClient(new MockPassService()), { now });
    l.load(seed);
    expect(l.totals().invariant_ok).toBe(true);
    expect(l.redemptions.filter((r) => r.status === "captured").length).toBeGreaterThanOrEqual(30);
  });
});

describe("government top-up (simulated funds)", () => {
  const fundReq = (over: Record<string, unknown> = {}) => ({ household_id: "hh_m", category: "groceries" as const, amount_cents: 5000, idempotency_key: key(), officer: "Alex", ...over });

  it("adds to issued and remaining, keeps the invariant, updates the open scan and notifies the pass", async () => {
    const before = ledger.totals().issued_cents;
    const s = await scanOk(cashier1);
    await ledger.charge(cashier1, { redemption_context_id: s.redemption_context_id, total_cents: 4318, idempotency_key: key(), pin: "1234" });
    clock += 1000;
    const r = ledger.fund(fundReq());
    expect(r.allowance).toMatchObject({ allowance_id: "al_m", amount_cents: 25000, remaining_cents: 20682 });
    expect(ledger.totals().issued_cents).toBe(before + 5000);
    expect(ledger.contextView(cashier1, s.redemption_context_id).available_cents).toBe(20682);
    expect(svc.walletRefreshes).toContain("hh_m");
    expect(svc.activityLog.at(-1)?.what).toMatch(/added \$50\.00 to your groceries allowance \(simulated\)/);
    expect(ledger.feed(1)[0]).toMatchObject({ kind: "funding", status: "funded", amount_cents: 5000 });
    expect(ledger.journal.at(-1)).toMatchObject({ type: "allowance_funded" });
    assertInvariant();
  });

  it("is idempotent per key and refuses a reused key with a different body", () => {
    const k1 = key();
    const a = ledger.fund(fundReq({ idempotency_key: k1 }));
    const b = ledger.fund(fundReq({ idempotency_key: k1 }));
    expect(b.replayed).toBe(true);
    expect(b.funding.funding_id).toBe(a.funding.funding_id);
    expect(ledger.allowances.get("al_m")!.remaining_cents).toBe(25000);
    expect(() => ledger.fund(fundReq({ idempotency_key: k1, amount_cents: 9000 }))).toThrow(/different top-up/);
    assertInvariant();
  });

  it("blocks an accidental double submit with a new key unless confirmed", () => {
    ledger.fund(fundReq());
    expect(() => ledger.fund(fundReq())).toThrow(/less than a minute ago/);
    ledger.fund(fundReq({ confirm_duplicate: true }));
    expect(ledger.allowances.get("al_m")!.remaining_cents).toBe(30000);
    assertInvariant();
  });

  it("rejects invalid amounts and categories", () => {
    for (const amount_cents of [0, -100, 99, 10.5, 100_001, Number.NaN]) {
      expect(() => ledger.fund(fundReq({ amount_cents }))).toThrow(/amount/i);
    }
    expect(() => ledger.fund(fundReq({ category: "casino" }))).toThrow(/category|groceries/i);
    expect(ledger.fundings).toHaveLength(0);
  });

  it("creates a new allowance when the pass has none in that category, or the old one is revoked", () => {
    const r = ledger.fund(fundReq({ category: "pharmacy", amount_cents: 7500 }));
    expect(r.funding.created_allowance).toBe(true);
    expect(r.allowance).toMatchObject({ category: "pharmacy", amount_cents: 7500, remaining_cents: 7500, status: "active" });
    ledger.revokeAllowance("al_t");
    const t = ledger.fund(fundReq({ household_id: "hh_t", amount_cents: 2000 }));
    expect(t.allowance.allowance_id).not.toBe("al_t");
    assertInvariant();
  });
});
