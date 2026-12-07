import { EventEmitter } from "node:events";
import { declineInfo, type DeclineInfo } from "./messages.js";
import { fmt, isCents, newId, passRef, randomCode } from "./money.js";
import type {
  Allowance,
  Category,
  DeclineReason,
  Flag,
  Merchant,
  PassClient,
  Redemption,
  ResolveResult,
  Seed,
  SettlementBatch,
} from "./types.js";

export interface LedgerConfig {
  perTxnCapCents: number;
  /** Per-purchase caps that differ from perTxnCapCents (a hotel night costs more than groceries). */
  categoryCaps: Partial<Record<Category, number>>;
  voidWindowMs: number;
  velocityWindowMs: number;
  declineWindowMs: number;
  declineFlagThreshold: number;
  contextTtlMs: number;
  now: () => Date;
  /**
   * Where notifications to Pass (resident activity, Wallet refresh) are sent. Durable mode
   * defers them until the ledger change has committed; the default runs them immediately.
   */
  effectSink: (fn: () => void) => void;
}

export const MAX_TOPUP_CENTS = 1_000_00;
export const MAX_DISPATCH_CENTS = 5_000_00;
export const DUPLICATE_WINDOW_MS = 60 * 1000;
export const DISPATCH_VALID_DAYS = 30;

export const DEFAULT_CONFIG: LedgerConfig = {
  perTxnCapCents: 15000,
  categoryCaps: { lodging: 100000, transport: 25000 },
  voidWindowMs: 10 * 60 * 1000,
  velocityWindowMs: 10 * 60 * 1000,
  declineWindowMs: 30 * 60 * 1000,
  declineFlagThreshold: 3,
  contextTtlMs: 15 * 60 * 1000,
  now: () => new Date(),
  effectSink: (fn) => fn(),
};

/** Ledger fields that must survive a restart, as plain JSON. */
export interface LedgerState {
  format: "lantern-pay-ledger/1";
  allowances: Allowance[];
  merchants: Merchant[];
  redemptions: Redemption[];
  batches: SettlementBatch[];
  flags: Flag[];
  journal: JournalEntry[];
  journal_seq: number;
  fundings: Funding[];
  fund_idem: [string, { fingerprint: string; result: FundResult }][];
  contexts: ScanContext[];
  idem: [string, ChargeResult][];
  declines: { household_id: string; merchant_id: string; at: number }[];
  first_names: [string, string][];
  batch_seq: number;
}

export interface DispatchAllocation {
  category: Category;
  amount_cents: number;
}

export interface DispatchFundRequest {
  program_id: string;
  household_id: string;
  allocations: DispatchAllocation[];
  officer?: string;
  reason?: string;
}

export interface MerchantActor {
  merchant_id: string;
  cashier: string;
}

interface ScanContext {
  id: string;
  merchant_id: string;
  cashier: string;
  household_id: string;
  allowance_id: string;
  first_name: string;
  tier: string;
  created_at: number;
  journey_match?: boolean;
}

export interface ScanOk {
  redemption_context_id: string;
  first_name: string;
  verified: true;
  category: Category;
  available_cents: number;
  tier: string;
  /** Present only when a journey code was supplied and could be checked; never restricts the scan. */
  journey_match?: boolean;
}

export interface ChargeRequest {
  redemption_context_id: string;
  total_cents: number;
  idempotency_key: string;
  pin: string;
  /** Cover min(total, available, cap) and leave the rest to another payment method. */
  use_available?: boolean;
}

export interface ChargeCaptured {
  status: "captured";
  redemption_id: string;
  covered_cents: number;
  remaining_cents: number;
  pay_other_cents: number;
  receipt_no: string;
  void_deadline: string;
  at: string;
}

export type ChargeDeclined = { status: "declined"; redemption_id?: string } & DeclineInfo;
export type ChargeResult = ChargeCaptured | ChargeDeclined;

export interface Funding {
  funding_id: string;
  allowance_id: string;
  household_id: string;
  pass_ref: string;
  category: Category;
  amount_cents: number;
  officer: string;
  reason: string;
  idempotency_key: string;
  created_allowance: boolean;
  at: string;
  program_id?: string;
}

export interface FundRequest {
  household_id: string;
  category: Category;
  amount_cents: number;
  idempotency_key: string;
  officer: string;
  reason?: string;
  /** Officer confirmed a second identical top-up within the duplicate window. */
  confirm_duplicate?: boolean;
}

export interface FundResult {
  status: "funded";
  replayed: boolean;
  funding: Funding;
  allowance: { allowance_id: string; category: Category; amount_cents: number; remaining_cents: number; status: Allowance["status"] };
}

export const CATEGORIES: Category[] = ["groceries", "pharmacy", "fuel", "lodging", "transport", "pets"];
export const CATEGORY_ERROR = "Choose groceries, pharmacy, fuel, lodging, transport or pet support.";

export class LedgerError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export interface JournalEntry {
  seq: number;
  at: string;
  type: string;
  data: unknown;
}

export interface FeedItem {
  redemption_id: string;
  kind?: "redemption" | "funding";
  status: Redemption["status"] | "funded";
  merchant_id: string;
  merchant_name: string;
  store: string;
  category: Category;
  amount_cents: number;
  pass_ref: string;
  at: string;
  decline_reason?: DeclineReason;
}

export class Ledger {
  readonly cfg: LedgerConfig;
  readonly events = new EventEmitter();
  allowances = new Map<string, Allowance>();
  merchants = new Map<string, Merchant>();
  redemptions: Redemption[] = [];
  byRedemptionId = new Map<string, Redemption>();
  batches: SettlementBatch[] = [];
  flags: Flag[] = [];
  journal: JournalEntry[] = [];
  fundings: Funding[] = [];
  private fundIdem = new Map<string, { fingerprint: string; result: FundResult }>();
  private contexts = new Map<string, ScanContext>();
  private idem = new Map<string, ChargeResult>();
  private inflight = new Map<string, Promise<ChargeResult>>();
  private declines: { household_id: string; merchant_id: string; at: number }[] = [];
  private firstNames = new Map<string, string>();
  private batchSeq = 0;
  private journalSeq = 0;

  constructor(private pass: PassClient, cfg: Partial<LedgerConfig> = {}) {
    this.cfg = { ...DEFAULT_CONFIG, ...cfg };
    this.events.setMaxListeners(200);
  }

  private nowMs(): number {
    return this.cfg.now().getTime();
  }
  private nowIso(): string {
    return this.cfg.now().toISOString();
  }

  private log(type: string, data: unknown) {
    this.journalSeq += 1;
    this.journal.push({ seq: this.journalSeq, at: this.nowIso(), type, data });
  }

  /** Per-purchase cap for a category. */
  cap(category: Category): number {
    return this.cfg.categoryCaps[category] ?? this.cfg.perTxnCapCents;
  }

  /** Everything that must survive a restart. Short-lived scan state and caches are pruned. */
  exportState(): LedgerState {
    const now = this.nowMs();
    const idem = [...this.idem.entries()].slice(-5000);
    return {
      format: "lantern-pay-ledger/1",
      allowances: [...this.allowances.values()],
      merchants: [...this.merchants.values()],
      // An "authorized" hold is an in-flight charge awaiting the PIN check; it moves no money and
      // is recorded once it captures or declines.
      redemptions: this.redemptions.filter((r) => r.status !== "authorized"),
      batches: this.batches,
      flags: this.flags,
      journal: this.journal.slice(-2000),
      journal_seq: this.journalSeq,
      fundings: this.fundings,
      fund_idem: [...this.fundIdem.entries()],
      contexts: [...this.contexts.values()].filter((c) => now - c.created_at <= this.cfg.contextTtlMs),
      idem,
      declines: this.declines.filter((d) => now - d.at <= this.cfg.declineWindowMs),
      first_names: [...this.firstNames.entries()],
      batch_seq: this.batchSeq,
    };
  }

  importState(s: LedgerState) {
    if (s?.format !== "lantern-pay-ledger/1") throw new Error("unrecognised ledger state format");
    const copy = structuredClone(s);
    this.allowances = new Map(copy.allowances.map((a) => [a.allowance_id, a]));
    this.merchants = new Map(copy.merchants.map((m) => [m.merchant_id, m]));
    this.redemptions = copy.redemptions;
    this.byRedemptionId = new Map(copy.redemptions.map((r) => [r.redemption_id, r]));
    this.batches = copy.batches;
    this.flags = copy.flags;
    this.journal = copy.journal;
    this.journalSeq = copy.journal_seq;
    this.fundings = copy.fundings;
    this.fundIdem = new Map(copy.fund_idem);
    this.contexts = new Map(copy.contexts.map((c) => [c.id, c]));
    this.idem = new Map(copy.idem);
    this.inflight.clear();
    this.declines = copy.declines;
    this.firstNames = new Map(copy.first_names);
    this.batchSeq = copy.batch_seq;
  }

  /** Add merchants that exist in the seed but not yet in the ledger (new partner categories). */
  ensureMerchants(merchants: Merchant[]): string[] {
    const added: string[] = [];
    for (const m of merchants) {
      if (this.merchants.has(m.merchant_id)) continue;
      this.merchants.set(m.merchant_id, { ...m });
      added.push(m.merchant_id);
    }
    if (added.length) this.log("merchants_added", { merchant_ids: added });
    return added;
  }

  private effect(fn: () => Promise<unknown>) {
    this.cfg.effectSink(() => void fn().catch(() => {}));
  }

  load(seed: Seed) {
    this.allowances.clear();
    this.merchants.clear();
    this.redemptions = [];
    this.byRedemptionId.clear();
    this.batches = [];
    this.flags = [];
    this.journal = [];
    this.fundings = [];
    this.fundIdem.clear();
    this.contexts.clear();
    this.idem.clear();
    this.inflight.clear();
    this.declines = [];
    this.firstNames.clear();
    this.batchSeq = 0;
    this.journalSeq = 0;
    for (const h of seed.households) this.firstNames.set(h.household_id, h.first_name);
    for (const m of seed.merchants) this.merchants.set(m.merchant_id, { ...m });
    for (const a of seed.allowances) {
      if (!isCents(a.amount_cents) || !isCents(a.remaining_cents)) {
        throw new Error(`allowance ${a.allowance_id}: amounts must be integer cents`);
      }
      this.allowances.set(a.allowance_id, { ...a, voided_cents: a.voided_cents ?? 0 });
    }
    for (const r of seed.redemptions) {
      if (!this.allowances.has(r.allowance_id) || !this.merchants.has(r.merchant_id)) continue;
      if (!isCents(r.amount_cents)) throw new Error(`redemption ${r.redemption_id}: amount must be integer cents`);
      const copy: Redemption = { ...r };
      if (!copy.pass_ref) {
        const a = this.allowances.get(copy.allowance_id);
        copy.pass_ref = a ? passRef(a.household_id) : "???";
      }
      this.redemptions.push(copy);
      this.byRedemptionId.set(copy.redemption_id, copy);
    }
    // Keep the story believable whenever the demo runs: no seeded sale may be in the future.
    const latest = Math.max(0, ...this.redemptions.map((r) => Date.parse(r.at) || 0));
    const shift = latest > this.nowMs() ? latest - this.nowMs() + 5 * 60 * 1000 : 0;
    if (shift) {
      const move = (iso?: string) => (iso ? new Date(Date.parse(iso) - shift).toISOString() : iso);
      for (const r of this.redemptions) {
        r.at = move(r.at)!;
        r.void_deadline = move(r.void_deadline);
      }
    }
    // Seed data is trusted only if it reconciles; otherwise derive remaining from captured spend.
    for (const a of this.allowances.values()) {
      const redeemed = this.redeemedFor(a.allowance_id);
      if (a.amount_cents !== redeemed + a.remaining_cents + (a.voided_cents ?? 0)) {
        a.remaining_cents = Math.max(0, a.amount_cents - redeemed - (a.voided_cents ?? 0));
      }
    }
    this.log("seed_loaded", {
      allowances: this.allowances.size,
      merchants: this.merchants.size,
      redemptions: this.redemptions.length,
    });
  }

  private redeemedFor(allowance_id: string): number {
    let sum = 0;
    for (const r of this.redemptions) if (r.allowance_id === allowance_id && r.status === "captured") sum += r.amount_cents;
    return sum;
  }

  merchant(id: string): Merchant {
    const m = this.merchants.get(id);
    if (!m) throw new LedgerError(404, "unknown_merchant", "Unknown merchant");
    return m;
  }

  private allowanceProblem(a: Allowance): DeclineReason | null {
    const now = this.nowMs();
    if (a.status === "revoked" || a.status === "paused") return "revoked";
    if (a.status === "expired") return "expired";
    if (Date.parse(a.valid_to) < now || Date.parse(a.valid_from) > now) return "expired";
    return null;
  }

  private findAllowance(household_id: string, category: Category): Allowance | undefined {
    const matches = [...this.allowances.values()].filter((a) => a.household_id === household_id && a.category === category);
    return matches.find((a) => a.status === "active") ?? matches[0];
  }

  // ---------------------------------------------------------------- scan
  /** Looks up whichever valid pass is presented, as at any store. A journey code only reports whether this is the letter's household. */
  async scan(actor: MerchantActor, code: string, journeyCode?: string): Promise<ScanOk | DeclineInfo> {
    const m = this.merchant(actor.merchant_id);
    if (typeof code !== "string" || code.trim().length < 4 || code.length > 512) {
      return declineInfo("unknown_pass");
    }
    if (m.status !== "active") return declineInfo("paused_merchant");
    let resolved: ResolveResult | null;
    try {
      resolved = await this.pass.resolve(code.trim());
    } catch {
      resolved = null;
    }
    if (!resolved) return declineInfo("unknown_pass");
    if (resolved.status === "revoked") return this.scanDecline(resolved.household_id, m, "revoked");
    if (resolved.status === "expired") return this.scanDecline(resolved.household_id, m, "expired");
    const a = this.findAllowance(resolved.household_id, m.category);
    if (!a) return this.scanDecline(resolved.household_id, m, "wrong_category");
    const problem = this.allowanceProblem(a);
    if (problem) return this.scanDecline(resolved.household_id, m, problem);
    const journey_match = await this.journeyMatch(resolved, code, journeyCode);
    this.firstNames.set(resolved.household_id, resolved.first_name);
    const ctx: ScanContext = {
      id: newId("rctx"),
      merchant_id: m.merchant_id,
      cashier: actor.cashier,
      household_id: resolved.household_id,
      allowance_id: a.allowance_id,
      first_name: resolved.first_name,
      tier: resolved.tier,
      created_at: this.nowMs(),
      ...(journey_match === undefined ? {} : { journey_match }),
    };
    this.contexts.set(ctx.id, ctx);
    this.log("scan", { merchant_id: m.merchant_id, pass_ref: passRef(resolved.household_id) });
    return {
      redemption_context_id: ctx.id,
      first_name: resolved.first_name,
      verified: true,
      category: a.category,
      available_cents: a.remaining_cents,
      tier: resolved.tier,
      ...(journey_match === undefined ? {} : { journey_match }),
    };
  }

  // Wallet QR payloads and printed short codes differ, so compare resolved households. Unknown stays undefined, never a refusal.
  private async journeyMatch(resolved: ResolveResult, code: string, journeyCode?: string): Promise<boolean | undefined> {
    if (typeof journeyCode !== "string" || !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(journeyCode)) return undefined;
    if (code.trim().toUpperCase() === journeyCode) return true;
    try {
      const journey = await this.pass.resolve(journeyCode);
      return journey ? journey.household_id === resolved.household_id : undefined;
    } catch {
      return undefined;
    }
  }

  /** Live view of a scanned pass for the cashier: same minimal fields, current balance. */
  contextView(actor: MerchantActor, id: string): ScanOk {
    const ctx = this.contexts.get(id);
    if (!ctx || ctx.merchant_id !== actor.merchant_id || this.nowMs() - ctx.created_at > 15 * 60 * 1000) {
      throw new LedgerError(404, "context_expired", "Please scan the pass again.");
    }
    const a = this.allowances.get(ctx.allowance_id)!;
    return {
      redemption_context_id: ctx.id,
      first_name: ctx.first_name,
      verified: true,
      category: a.category,
      available_cents: a.status === "active" ? a.remaining_cents : 0,
      tier: ctx.tier,
      ...(ctx.journey_match === undefined ? {} : { journey_match: ctx.journey_match }),
    };
  }

  private scanDecline(household_id: string, m: Merchant, reason: DeclineReason): DeclineInfo {
    this.noteDecline(household_id, m.merchant_id);
    return declineInfo(reason, { category: m.category });
  }

  // ---------------------------------------------------------------- charge
  charge(actor: MerchantActor, req: ChargeRequest): Promise<ChargeResult> {
    if (typeof req.idempotency_key !== "string" || req.idempotency_key.length < 8 || req.idempotency_key.length > 128) {
      return Promise.reject(new LedgerError(400, "bad_idempotency_key", "idempotency_key (8-128 chars) is required"));
    }
    if (!isCents(req.total_cents) || req.total_cents <= 0 || req.total_cents > 100_000_00) {
      return Promise.reject(new LedgerError(400, "bad_total", "total_cents must be a positive integer number of cents"));
    }
    const key = `${actor.merchant_id}:${req.idempotency_key}`;
    const done = this.idem.get(key);
    if (done) return Promise.resolve(done);
    const running = this.inflight.get(key);
    if (running) return running;
    const p = this.doCharge(actor, req)
      .then((r) => {
        this.idem.set(key, r);
        return r;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  /** Synchronous rule check. Returns the covered amount or a decline. Never awaits. */
  private authorize(
    ctx: ScanContext,
    total: number,
    useAvailable: boolean,
  ): { ok: true; covered: number; a: Allowance } | { ok: false; info: DeclineInfo } {
    const m = this.merchant(ctx.merchant_id);
    const a = this.allowances.get(ctx.allowance_id);
    if (m.status !== "active") return { ok: false, info: declineInfo("paused_merchant") };
    if (!a) return { ok: false, info: declineInfo("unknown_pass") };
    if (a.category !== m.category) return { ok: false, info: declineInfo("wrong_category", { category: m.category }) };
    const problem = this.allowanceProblem(a);
    if (problem) return { ok: false, info: declineInfo(problem, { category: m.category }) };
    const cap = this.cap(a.category);
    if (a.remaining_cents <= 0) return { ok: false, info: declineInfo("insufficient", { available_cents: 0 }) };
    if (useAvailable) {
      return { ok: true, covered: Math.min(total, a.remaining_cents, cap), a };
    }
    if (total > a.remaining_cents) {
      return { ok: false, info: declineInfo("insufficient", { available_cents: a.remaining_cents }) };
    }
    if (total > cap) {
      return { ok: false, info: declineInfo("over_cap", { available_cents: a.remaining_cents, cap_cents: cap }) };
    }
    return { ok: true, covered: total, a };
  }

  private async doCharge(actor: MerchantActor, req: ChargeRequest): Promise<ChargeResult> {
    const ctx = this.contexts.get(req.redemption_context_id);
    if (!ctx || ctx.merchant_id !== actor.merchant_id || this.nowMs() - ctx.created_at > this.cfg.contextTtlMs) {
      return { status: "declined", ...declineInfo("unknown_pass"), message: "This scan has timed out. Scan the pass again." };
    }
    const useAvailable = req.use_available === true;
    const r: Redemption = {
      redemption_id: newId("red"),
      allowance_id: ctx.allowance_id,
      merchant_id: ctx.merchant_id,
      cashier: actor.cashier,
      amount_cents: 0,
      requested_cents: req.total_cents,
      idempotency_key: req.idempotency_key,
      status: "authorized",
      at: this.nowIso(),
      pass_ref: passRef(ctx.household_id),
    };

    // 1. authorize (rules only)
    const auth = this.authorize(ctx, req.total_cents, useAvailable);
    if (!auth.ok) return this.decline(r, ctx, auth.info);
    r.amount_cents = auth.covered;
    this.addRedemption(r);
    this.log("authorized", { redemption_id: r.redemption_id, amount_cents: r.amount_cents });

    // 2. holder PIN (verified by lantern-pass; we never store it)
    let pin;
    try {
      pin = await this.pass.verifyPin(ctx.household_id, String(req.pin ?? ""));
    } catch {
      pin = { ok: false, attempts_remaining: 0, locked: false };
    }
    if (!pin.ok) {
      const reason: DeclineReason = pin.locked ? "pin_locked" : "bad_pin";
      return this.decline(r, ctx, declineInfo(reason, { attempts_remaining: pin.attempts_remaining }));
    }

    // 3. capture: re-check and debit in one synchronous step (no await between check and write)
    const cap = this.authorize(ctx, req.total_cents, useAvailable);
    if (!cap.ok) return this.decline(r, ctx, cap.info);
    cap.a.remaining_cents -= cap.covered;
    const now = this.nowMs();
    r.amount_cents = cap.covered;
    r.status = "captured";
    r.at = new Date(now).toISOString();
    r.void_deadline = new Date(now + this.cfg.voidWindowMs).toISOString();
    r.receipt_no = `LP-${randomCode(6)}`;
    this.log("captured", { redemption_id: r.redemption_id, allowance_id: r.allowance_id, amount_cents: r.amount_cents });
    this.emitFeed(r);
    this.checkVelocity(ctx.household_id, r);
    const m = this.merchant(r.merchant_id);
    this.sideEffects(ctx.household_id, `${m.name} charged ${fmt(r.amount_cents)} to your ${cap.a.category} allowance (simulated)`, m);
    return {
      status: "captured",
      redemption_id: r.redemption_id,
      covered_cents: cap.covered,
      remaining_cents: cap.a.remaining_cents,
      pay_other_cents: req.total_cents - cap.covered,
      receipt_no: r.receipt_no,
      void_deadline: r.void_deadline,
      at: r.at,
    };
  }

  private addRedemption(r: Redemption) {
    if (!this.byRedemptionId.has(r.redemption_id)) {
      this.redemptions.push(r);
      this.byRedemptionId.set(r.redemption_id, r);
    }
  }

  private decline(r: Redemption, ctx: ScanContext, info: DeclineInfo): ChargeDeclined {
    r.status = "declined";
    r.decline_reason = info.reason;
    r.amount_cents = 0;
    this.addRedemption(r);
    this.log("declined", { redemption_id: r.redemption_id, reason: info.reason });
    this.emitFeed(r);
    this.noteDecline(ctx.household_id, ctx.merchant_id);
    return { status: "declined", redemption_id: r.redemption_id, ...info };
  }

  private sideEffects(household_id: string, what: string, m: Merchant) {
    // Best effort; never blocks or fails the sale, and only runs once the sale is recorded.
    this.effect(() => this.pass.activity(household_id, `${m.name}, ${m.store}`, what));
    this.effect(() => this.pass.walletRefresh(household_id));
  }

  // ---------------------------------------------------------------- void
  void(actor: MerchantActor, redemption_id: string) {
    const r = this.byRedemptionId.get(redemption_id);
    if (!r || r.merchant_id !== actor.merchant_id) throw new LedgerError(404, "not_found", "We couldn't find that sale.");
    if (r.status === "voided") return { status: "voided" as const, redemption_id, remaining_cents: this.allowances.get(r.allowance_id)?.remaining_cents ?? 0 };
    if (r.status !== "captured") throw new LedgerError(409, "not_captured", "Only approved sales can be voided.");
    if (!r.void_deadline || this.nowMs() > Date.parse(r.void_deadline)) {
      throw new LedgerError(409, "void_window_closed", "The 10-minute void window has passed. Please contact the program office.");
    }
    const batch = this.batches.find((b) => b.redemption_ids.includes(redemption_id));
    if (batch && batch.status !== "pending") throw new LedgerError(409, "settled", "This sale is already in an approved settlement.");
    const a = this.allowances.get(r.allowance_id);
    if (!a) throw new LedgerError(500, "missing_allowance", "Allowance missing");
    a.remaining_cents += r.amount_cents;
    r.status = "voided";
    r.voided_at = this.nowIso();
    if (batch) {
      batch.redemption_ids = batch.redemption_ids.filter((id) => id !== redemption_id);
      batch.total_cents -= r.amount_cents;
    }
    this.log("voided", { redemption_id, amount_cents: r.amount_cents });
    this.emitFeed(r);
    const m = this.merchant(r.merchant_id);
    this.sideEffects(a.household_id, `${m.name} reversed a ${fmt(r.amount_cents)} charge. The money is back on your allowance (simulated).`, m);
    return { status: "voided" as const, redemption_id, remaining_cents: a.remaining_cents };
  }

  // ---------------------------------------------------------------- velocity flags
  private noteDecline(household_id: string, merchant_id: string) {
    const now = this.nowMs();
    this.declines.push({ household_id, merchant_id, at: now });
    const recent = this.declines.filter((d) => d.household_id === household_id && now - d.at <= this.cfg.declineWindowMs);
    if (recent.length >= this.cfg.declineFlagThreshold) {
      const ref = passRef(household_id);
      const open = this.flags.find((f) => f.rule === "repeated_declines" && f.pass_ref === ref && now - Date.parse(f.at) <= this.cfg.declineWindowMs);
      if (open) {
        open.count = recent.length;
        return;
      }
      const merchant_ids = [...new Set(recent.map((d) => d.merchant_id))];
      this.raiseFlag({
        rule: "repeated_declines",
        pass_ref: ref,
        merchant_ids,
        count: recent.length,
        explanation: `Pass ending ${ref} was declined ${recent.length} times in ${Math.round(this.cfg.declineWindowMs / 60000)} minutes. A person should check in; this is not an accusation.`,
      });
    }
  }

  private checkVelocity(household_id: string, r: Redemption) {
    const now = this.nowMs();
    const ref = passRef(household_id);
    const allowanceIds = new Set([...this.allowances.values()].filter((a) => a.household_id === household_id).map((a) => a.allowance_id));
    const other = this.redemptions.find(
      (x) =>
        x !== r &&
        x.status === "captured" &&
        allowanceIds.has(x.allowance_id) &&
        x.merchant_id !== r.merchant_id &&
        now - Date.parse(x.at) <= this.cfg.velocityWindowMs,
    );
    if (!other) return;
    const open = this.flags.find((f) => f.rule === "two_merchants" && f.pass_ref === ref && now - Date.parse(f.at) <= this.cfg.velocityWindowMs);
    if (open) return;
    const a = this.merchant(other.merchant_id);
    const b = this.merchant(r.merchant_id);
    const mins = Math.max(1, Math.round((now - Date.parse(other.at)) / 60000));
    this.raiseFlag({
      rule: "two_merchants",
      pass_ref: ref,
      allowance_id: r.allowance_id,
      merchant_ids: [other.merchant_id, r.merchant_id],
      count: 2,
      explanation: `Pass ending ${ref} was used at ${a.name} (${a.store}) and ${b.name} (${b.store}) within ${mins} minute${mins === 1 ? "" : "s"}. This can be normal; please review.`,
    });
  }

  private raiseFlag(f: Omit<Flag, "flag_id" | "at" | "status">) {
    const flag: Flag = { ...f, flag_id: newId("flag"), at: this.nowIso(), status: "open" };
    this.flags.push(flag);
    this.log("flag", { flag_id: flag.flag_id, rule: flag.rule });
    this.events.emit("flag", flag);
  }

  reviewFlag(flag_id: string) {
    const f = this.flags.find((x) => x.flag_id === flag_id);
    if (!f) throw new LedgerError(404, "not_found", "Flag not found");
    f.status = "reviewed";
    return f;
  }

  // ---------------------------------------------------------------- reads
  feedItem(r: Redemption): FeedItem {
    const m = this.merchants.get(r.merchant_id);
    const a = this.allowances.get(r.allowance_id);
    return {
      redemption_id: r.redemption_id,
      kind: "redemption",
      status: r.status,
      merchant_id: r.merchant_id,
      merchant_name: m?.name ?? r.merchant_id,
      store: m?.store ?? "",
      category: (a?.category ?? m?.category ?? "groceries") as Category,
      amount_cents: r.status === "declined" ? r.requested_cents : r.amount_cents,
      pass_ref: r.pass_ref,
      at: r.at,
      decline_reason: r.decline_reason,
    };
  }

  private emitFeed(r: Redemption) {
    this.events.emit("feed", this.feedItem(r));
  }

  feed(limit = 50): FeedItem[] {
    const items = this.redemptions
      .filter((r) => r.status !== "authorized")
      .map((r) => ({ t: Date.parse(r.voided_at ?? r.at), item: this.feedItem(r) }));
    for (const f of this.fundings) items.push({ t: Date.parse(f.at), item: this.fundingFeedItem(f) });
    return items.sort((a, b) => b.t - a.t).slice(0, limit).map((x) => x.item);
  }

  totals() {
    let issued = 0, redeemed = 0, remaining = 0, voided = 0;
    const broken: string[] = [];
    for (const a of this.allowances.values()) {
      const red = this.redeemedFor(a.allowance_id);
      issued += a.amount_cents;
      redeemed += red;
      remaining += a.remaining_cents;
      voided += a.voided_cents ?? 0;
      if (a.amount_cents !== red + a.remaining_cents + (a.voided_cents ?? 0) || a.remaining_cents < 0) broken.push(a.allowance_id);
    }
    return {
      issued_cents: issued,
      redeemed_cents: redeemed,
      remaining_cents: remaining,
      voided_cents: voided,
      invariant_ok: broken.length === 0 && issued === redeemed + remaining + voided,
      invariant_broken_allowances: broken,
    };
  }

  summary() {
    const t = this.totals();
    const captured = this.redemptions.filter((r) => r.status === "captured");
    const byMerchant = [...this.merchants.values()].map((m) => {
      const mine = captured.filter((r) => r.merchant_id === m.merchant_id);
      return {
        merchant_id: m.merchant_id,
        name: m.name,
        store: m.store,
        category: m.category,
        region: m.region,
        status: m.status,
        count: mine.length,
        redeemed_cents: mine.reduce((s, r) => s + r.amount_cents, 0),
        payable_cents: this.payableFor(m.merchant_id).payable_cents,
      };
    });
    const byHour = new Map<string, number>();
    for (const r of captured) {
      const h = r.at.slice(0, 13) + ":00:00Z";
      byHour.set(h, (byHour.get(h) ?? 0) + r.amount_cents);
    }
    return {
      ...t,
      invariant: "issued = redeemed + remaining + voided",
      allowances: this.allowances.size,
      allowances_active: [...this.allowances.values()].filter((a) => a.status === "active").length,
      captured_count: captured.length,
      voided_sales_count: this.redemptions.filter((r) => r.status === "voided").length,
      declined_count: this.redemptions.filter((r) => r.status === "declined").length,
      open_flags: this.flags.filter((f) => f.status === "open").length,
      topups_cents: this.fundings.reduce((sum, f) => sum + f.amount_cents, 0),
      topups_count: this.fundings.length,
      per_txn_cap_cents: this.cfg.perTxnCapCents,
      by_merchant: byMerchant,
      by_hour: [...byHour.entries()].sort().map(([hour, cents]) => ({ hour, redeemed_cents: cents })),
    };
  }

  allowanceList() {
    return [...this.allowances.values()].map((a) => ({
      allowance_id: a.allowance_id,
      pass_ref: passRef(a.household_id),
      category: a.category,
      amount_cents: a.amount_cents,
      remaining_cents: a.remaining_cents,
      redeemed_cents: this.redeemedFor(a.allowance_id),
      voided_cents: a.voided_cents ?? 0,
      status: a.status,
      valid_to: a.valid_to,
    }));
  }

  payableFor(merchant_id: string) {
    const captured = this.redemptions.filter((r) => r.merchant_id === merchant_id && r.status === "captured");
    const paidIds = new Set(this.batches.filter((b) => b.merchant_id === merchant_id && b.status === "paid").flatMap((b) => b.redemption_ids));
    const paid = captured.filter((r) => paidIds.has(r.redemption_id)).reduce((s, r) => s + r.amount_cents, 0);
    const total = captured.reduce((s, r) => s + r.amount_cents, 0);
    return {
      payable_cents: total - paid,
      paid_cents: paid,
      captured_cents: total,
      batches: this.batches.filter((b) => b.merchant_id === merchant_id),
    };
  }

  transactionsFor(merchant_id: string, limit = 50) {
    const now = this.nowMs();
    return this.redemptions
      .filter((r) => r.merchant_id === merchant_id && r.status !== "authorized")
      .slice()
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
      .slice(0, limit)
      .map((r) => ({
        redemption_id: r.redemption_id,
        status: r.status,
        amount_cents: r.amount_cents,
        requested_cents: r.requested_cents,
        decline_reason: r.decline_reason,
        cashier: r.cashier,
        at: r.at,
        receipt_no: r.receipt_no,
        pass_ref: r.pass_ref,
        void_deadline: r.void_deadline,
        can_void: r.status === "captured" && !!r.void_deadline && now <= Date.parse(r.void_deadline),
      }));
  }

  householdView(household_id: string) {
    const allowances = [...this.allowances.values()].filter((a) => a.household_id === household_id);
    const ids = new Set(allowances.map((a) => a.allowance_id));
    const recent = this.redemptions
      .filter((r) => ids.has(r.allowance_id) && (r.status === "captured" || r.status === "voided"))
      .slice()
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
      .slice(0, 20)
      .map((r) => ({ ...r, merchant_name: this.merchants.get(r.merchant_id)?.name, store: this.merchants.get(r.merchant_id)?.store }));
    return { allowances, recent };
  }

  // ---------------------------------------------------------------- government actions
  pauseMerchant(merchant_id: string, paused = true) {
    const m = this.merchant(merchant_id);
    m.status = paused ? "paused" : "active";
    this.log(paused ? "merchant_paused" : "merchant_resumed", { merchant_id });
    this.events.emit("change", { type: "merchant", merchant_id, status: m.status });
    return m;
  }

  /**
   * Government top-up (simulated funds). Idempotent per key; adds to issued and remaining
   * together so issued = redeemed + remaining + voided still holds. Creates an allowance
   * in the category when the household has no active one.
   */
  fund(req: FundRequest): FundResult {
    if (typeof req.idempotency_key !== "string" || req.idempotency_key.length < 8 || req.idempotency_key.length > 128) {
      throw new LedgerError(400, "bad_idempotency_key", "idempotency_key (8-128 chars) is required");
    }
    if (!isCents(req.amount_cents) || req.amount_cents < 100 || req.amount_cents > MAX_TOPUP_CENTS) {
      throw new LedgerError(400, "bad_amount", `Enter an amount from $1.00 to ${fmt(MAX_TOPUP_CENTS)}.`);
    }
    if (!CATEGORIES.includes(req.category)) throw new LedgerError(400, "bad_category", CATEGORY_ERROR);
    if (typeof req.household_id !== "string" || !req.household_id) throw new LedgerError(400, "bad_household", "Look up a pass first.");
    const officer = String(req.officer ?? "").slice(0, 80) || "Program officer";
    const reason = String(req.reason ?? "").trim().slice(0, 200) || "Evacuation support top-up";
    const fingerprint = `${req.household_id}|${req.category}|${req.amount_cents}`;
    const key = `gov:${req.idempotency_key}`;
    const prior = this.fundIdem.get(key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new LedgerError(409, "idempotency_conflict", "This request id was already used for a different top-up.");
      return { ...prior.result, replayed: true };
    }
    const now = this.nowMs();
    if (!req.confirm_duplicate) {
      const dup = this.fundings.find(
        (f) => f.household_id === req.household_id && f.category === req.category && f.amount_cents === req.amount_cents && now - Date.parse(f.at) < DUPLICATE_WINDOW_MS,
      );
      if (dup) {
        throw new LedgerError(409, "possible_duplicate", `The same ${fmt(req.amount_cents)} ${req.category} top-up was added less than a minute ago. Confirm to add it again.`);
      }
    }
    let a = [...this.allowances.values()].find((x) => x.household_id === req.household_id && x.category === req.category && x.status === "active" && !this.allowanceProblem(x));
    const created = !a;
    if (!a) {
      a = {
        allowance_id: newId("al"),
        household_id: req.household_id,
        category: req.category,
        amount_cents: 0,
        remaining_cents: 0,
        voided_cents: 0,
        valid_from: new Date(now - 60_000).toISOString(),
        valid_to: new Date(now + 30 * 24 * 3600 * 1000).toISOString(),
        issued_by: "Program office (simulated)",
        status: "active",
      };
      this.allowances.set(a.allowance_id, a);
    }
    // Synchronous: issued and remaining move together, no await in between.
    a.amount_cents += req.amount_cents;
    a.remaining_cents += req.amount_cents;
    const funding: Funding = {
      funding_id: newId("fund"),
      allowance_id: a.allowance_id,
      household_id: req.household_id,
      pass_ref: passRef(req.household_id),
      category: req.category,
      amount_cents: req.amount_cents,
      officer,
      reason,
      idempotency_key: req.idempotency_key,
      created_allowance: created,
      at: new Date(now).toISOString(),
    };
    this.fundings.push(funding);
    this.log("allowance_funded", { ...funding, household_id: undefined });
    const result: FundResult = {
      status: "funded",
      replayed: false,
      funding,
      allowance: { allowance_id: a.allowance_id, category: a.category, amount_cents: a.amount_cents, remaining_cents: a.remaining_cents, status: a.status },
    };
    this.fundIdem.set(key, { fingerprint, result });
    this.events.emit("feed", this.fundingFeedItem(funding));
    this.events.emit("change", { type: "funding", allowance_id: a.allowance_id, pass_ref: funding.pass_ref });
    const what = `The program office added ${fmt(req.amount_cents)} to your ${req.category} allowance (simulated). Available now: ${fmt(a.remaining_cents)}.`;
    this.effect(() => this.pass.activity(req.household_id, "Program office (simulated)", what, "government"));
    this.effect(() => this.pass.walletRefresh(req.household_id));
    return result;
  }

  /**
   * Fund the allowances an emergency dispatch set for one household, in one synchronous step.
   * Idempotent per program, household and category: a retry replays the original funding, and a
   * retry with a different amount is refused rather than silently changing the money.
   */
  dispatchFund(req: DispatchFundRequest) {
    const id = /^[A-Za-z0-9_.:-]{3,80}$/;
    if (typeof req.program_id !== "string" || !id.test(req.program_id)) throw new LedgerError(400, "bad_program", "program_id is required");
    if (typeof req.household_id !== "string" || !id.test(req.household_id)) throw new LedgerError(400, "bad_household", "household_id is required");
    if (!Array.isArray(req.allocations) || req.allocations.length === 0 || req.allocations.length > CATEGORIES.length) {
      throw new LedgerError(400, "bad_allocations", "Send one to six allocations.");
    }
    const seen = new Set<Category>();
    for (const a of req.allocations) {
      if (!CATEGORIES.includes(a?.category)) throw new LedgerError(400, "bad_category", CATEGORY_ERROR);
      if (seen.has(a.category)) throw new LedgerError(400, "duplicate_category", `Only one ${a.category} allocation per household.`);
      seen.add(a.category);
      if (!isCents(a.amount_cents) || a.amount_cents < 100 || a.amount_cents > MAX_DISPATCH_CENTS) {
        throw new LedgerError(400, "bad_amount", `Each allocation must be from $1.00 to ${fmt(MAX_DISPATCH_CENTS)}.`);
      }
    }
    const keyOf = (c: Category) => `dispatch:${req.program_id}:${req.household_id}:${c}`;
    for (const a of req.allocations) {
      const prior = this.fundIdem.get(keyOf(a.category));
      if (prior && prior.fingerprint !== `${req.household_id}|${a.category}|${a.amount_cents}`) {
        throw new LedgerError(409, "idempotency_conflict", `This household's ${a.category} allocation was already funded with a different amount.`);
      }
    }
    const officer = String(req.officer ?? "").slice(0, 80) || "Emergency dispatch";
    const reason = String(req.reason ?? "").trim().slice(0, 200) || `Emergency dispatch ${req.program_id}`;
    const now = this.nowMs();
    const out: (FundResult["allowance"] & { funding_id: string; replayed: boolean })[] = [];
    const fresh: Funding[] = [];
    // Synchronous from here: every allocation lands together or none do.
    for (const alloc of req.allocations) {
      const key = keyOf(alloc.category);
      const fingerprint = `${req.household_id}|${alloc.category}|${alloc.amount_cents}`;
      const prior = this.fundIdem.get(key);
      if (prior) {
        const a = this.allowances.get(prior.result.allowance.allowance_id);
        out.push({ ...prior.result.allowance, remaining_cents: a?.remaining_cents ?? 0, status: a?.status ?? prior.result.allowance.status, funding_id: prior.result.funding.funding_id, replayed: true });
        continue;
      }
      let a = [...this.allowances.values()].find(
        (x) => x.household_id === req.household_id && x.category === alloc.category && x.status === "active" && !this.allowanceProblem(x),
      );
      const created = !a;
      if (!a) {
        a = {
          allowance_id: newId("al"),
          household_id: req.household_id,
          category: alloc.category,
          amount_cents: 0,
          remaining_cents: 0,
          voided_cents: 0,
          valid_from: new Date(now - 60_000).toISOString(),
          valid_to: new Date(now + DISPATCH_VALID_DAYS * 24 * 3600 * 1000).toISOString(),
          issued_by: "Emergency dispatch (simulated)",
          status: "active",
          program_id: req.program_id,
        };
        this.allowances.set(a.allowance_id, a);
      }
      a.amount_cents += alloc.amount_cents;
      a.remaining_cents += alloc.amount_cents;
      const funding: Funding = {
        funding_id: newId("fund"),
        allowance_id: a.allowance_id,
        household_id: req.household_id,
        pass_ref: passRef(req.household_id),
        category: alloc.category,
        amount_cents: alloc.amount_cents,
        officer,
        reason,
        idempotency_key: key,
        created_allowance: created,
        at: new Date(now).toISOString(),
        program_id: req.program_id,
      };
      this.fundings.push(funding);
      fresh.push(funding);
      const allowance = { allowance_id: a.allowance_id, category: a.category, amount_cents: a.amount_cents, remaining_cents: a.remaining_cents, status: a.status };
      this.fundIdem.set(key, { fingerprint, result: { status: "funded", replayed: false, funding, allowance } });
      out.push({ ...allowance, funding_id: funding.funding_id, replayed: false });
    }
    if (fresh.length) {
      this.log("dispatch_funded", { program_id: req.program_id, pass_ref: passRef(req.household_id), fundings: fresh.map((f) => f.funding_id) });
      for (const f of fresh) this.events.emit("feed", this.fundingFeedItem(f));
      this.events.emit("change", { type: "funding", pass_ref: passRef(req.household_id) });
      const list = fresh.map((f) => `${f.category} ${fmt(f.amount_cents)}`).join(", ");
      const what = `Emergency support was added to your pass (simulated): ${list}.`;
      this.effect(() => this.pass.activity(req.household_id, "Emergency dispatch (simulated)", what, "government"));
      this.effect(() => this.pass.walletRefresh(req.household_id));
    }
    return { status: "funded" as const, household_id: req.household_id, pass_ref: passRef(req.household_id), replayed: fresh.length === 0, allocations: out };
  }

  /** Balances and service use for dispatched households, for the program ledger in App. */
  dispatchLedger(household_ids: string[]) {
    const wanted = new Set(household_ids);
    const byHousehold = new Map<string, { allowances: ReturnType<Ledger["passView"]>["allowances"]; uses: FeedItem[] }>();
    for (const h of wanted) byHousehold.set(h, { allowances: [], uses: [] });
    for (const a of this.allowances.values()) {
      const entry = byHousehold.get(a.household_id);
      if (!entry) continue;
      entry.allowances.push({
        allowance_id: a.allowance_id,
        category: a.category,
        amount_cents: a.amount_cents,
        remaining_cents: a.remaining_cents,
        redeemed_cents: this.redeemedFor(a.allowance_id),
        voided_cents: a.voided_cents ?? 0,
        status: a.status,
        valid_to: a.valid_to,
      });
    }
    const allowanceHousehold = new Map([...this.allowances.values()].filter((a) => wanted.has(a.household_id)).map((a) => [a.allowance_id, a.household_id]));
    for (const r of this.redemptions) {
      const h = allowanceHousehold.get(r.allowance_id);
      if (!h || (r.status !== "captured" && r.status !== "voided")) continue;
      byHousehold.get(h)!.uses.push(this.feedItem(r));
    }
    return {
      households: [...byHousehold.entries()].map(([household_id, v]) => ({
        household_id,
        pass_ref: passRef(household_id),
        allowances: v.allowances,
        uses: v.uses.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
      })),
    };
  }

  /** Government lookup by pass code (QR or short code). Returns null when the pass is unknown. */
  async resolvePass(code: string): Promise<ResolveResult | null> {
    if (typeof code !== "string" || code.trim().length < 4 || code.length > 512) return null;
    try {
      const r = await this.pass.resolve(code.trim());
      if (r) this.firstNames.set(r.household_id, r.first_name);
      return r;
    } catch {
      return null;
    }
  }

  /** What a program officer sees for one pass: pseudonymous ref, balances by category, top-up history. */
  passView(household_id: string) {
    const allowances = [...this.allowances.values()]
      .filter((a) => a.household_id === household_id)
      .map((a) => ({
        allowance_id: a.allowance_id,
        category: a.category,
        amount_cents: a.amount_cents,
        remaining_cents: a.remaining_cents,
        redeemed_cents: this.redeemedFor(a.allowance_id),
        voided_cents: a.voided_cents ?? 0,
        status: a.status,
        valid_to: a.valid_to,
      }));
    const ids = new Set(allowances.map((a) => a.allowance_id));
    const recent = this.redemptions
      .filter((r) => ids.has(r.allowance_id) && (r.status === "captured" || r.status === "voided"))
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
      .slice(0, 10)
      .map((r) => this.feedItem(r));
    const topups = this.fundings.filter((f) => f.household_id === household_id).slice().reverse().map(({ household_id: _h, ...f }) => f);
    return { pass_ref: passRef(household_id), allowances, recent, topups };
  }

  fundingFeedItem(f: Funding): FeedItem {
    return {
      redemption_id: f.funding_id,
      kind: "funding",
      status: "funded",
      merchant_id: "",
      merchant_name: "Program office (simulated)",
      store: f.officer,
      category: f.category,
      amount_cents: f.amount_cents,
      pass_ref: f.pass_ref,
      at: f.at,
    };
  }

  fundingLog(limit = 100) {
    return this.fundings.slice().reverse().slice(0, limit).map(({ household_id: _h, ...f }) => f);
  }

  revokeAllowance(allowance_id: string) {
    const a = this.allowances.get(allowance_id);
    if (!a) throw new LedgerError(404, "not_found", "Allowance not found");
    if (a.status !== "revoked") {
      a.voided_cents = (a.voided_cents ?? 0) + a.remaining_cents;
      a.remaining_cents = 0;
      a.status = "revoked";
      this.log("allowance_revoked", { allowance_id, voided_cents: a.voided_cents });
      this.events.emit("change", { type: "allowance", allowance_id, status: a.status });
      this.effect(() => this.pass.walletRefresh(a.household_id));
    }
    return { allowance_id, status: a.status, voided_cents: a.voided_cents, pass_ref: passRef(a.household_id) };
  }

  runSettlement() {
    const batched = new Set(this.batches.flatMap((b) => b.redemption_ids));
    const created: SettlementBatch[] = [];
    const day = this.nowIso().slice(0, 10).replace(/-/g, "");
    for (const m of this.merchants.values()) {
      const items = this.redemptions.filter((r) => r.merchant_id === m.merchant_id && r.status === "captured" && !batched.has(r.redemption_id));
      if (items.length === 0) continue;
      this.batchSeq += 1;
      const b: SettlementBatch = {
        batch_id: newId("batch"),
        merchant_id: m.merchant_id,
        redemption_ids: items.map((r) => r.redemption_id),
        total_cents: items.reduce((s, r) => s + r.amount_cents, 0),
        status: "pending",
        reference: `SIM-${day}-${String(this.batchSeq).padStart(4, "0")}`,
        created_at: this.nowIso(),
      };
      this.batches.push(b);
      created.push(b);
      this.log("batch_created", { batch_id: b.batch_id, total_cents: b.total_cents });
    }
    this.events.emit("change", { type: "settlement" });
    return created;
  }

  settlementAction(batch_id: string, action: "approve" | "pay") {
    const b = this.batches.find((x) => x.batch_id === batch_id);
    if (!b) throw new LedgerError(404, "not_found", "Batch not found");
    if (action === "approve") {
      if (b.status !== "pending") throw new LedgerError(409, "bad_state", "Only pending batches can be approved.");
      b.status = "approved";
      b.approved_at = this.nowIso();
    } else {
      if (b.status !== "approved") throw new LedgerError(409, "bad_state", "Approve the batch before marking it paid.");
      b.status = "paid";
      b.paid_at = this.nowIso();
    }
    this.log(`batch_${b.status}`, { batch_id });
    this.events.emit("change", { type: "settlement" });
    return b;
  }

  batchesView() {
    return this.batches.map((b) => ({ ...b, merchant_name: this.merchants.get(b.merchant_id)?.name, store: this.merchants.get(b.merchant_id)?.store }));
  }

  exportCsv(): string {
    const rows = [["redemption_id", "at_utc", "status", "merchant", "store", "category", "amount_cents", "amount", "pass_ref", "receipt_no", "decline_reason", "batch_reference"]];
    const batchOf = new Map<string, string>();
    for (const b of this.batches) for (const id of b.redemption_ids) batchOf.set(id, b.reference);
    for (const r of this.redemptions.filter((x) => x.status !== "authorized")) {
      const it = this.feedItem(r);
      rows.push([
        r.redemption_id, r.at, r.status, it.merchant_name, it.store, it.category, String(r.amount_cents),
        (r.amount_cents / 100).toFixed(2), r.pass_ref, r.receipt_no ?? "", r.decline_reason ?? "", batchOf.get(r.redemption_id) ?? "",
      ]);
    }
    return rows.map((row) => row.map(csvCell).join(",")).join("\n") + "\n";
  }
}

function csvCell(v: string): string {
  let s = v;
  if (/^[=+\-@]/.test(s)) s = `'${s}`; // spreadsheet formula injection guard
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
