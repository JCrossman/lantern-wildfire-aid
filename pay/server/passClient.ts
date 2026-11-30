import { PassRefusal, type PassClient, type PinResult, type ResolveOptions, type ResolveResult, type Seed } from "./types.js";

export interface MockPass {
  code: string;
  short_code: string;
  household_id: string;
  first_name: string;
  tier: ResolveResult["tier"];
  status: ResolveResult["status"];
  pin: string;
}

/**
 * In-process stand-in for lantern-pass, used only when the real service is not reachable
 * (PASS_MOCK=auto) or forced (PASS_MOCK=on). Codes are derived from seed households.
 */
export class MockPassService {
  passes: MockPass[] = [];
  private attempts = new Map<string, { fails: number; lockedUntil: number }>();
  activityLog: { household_id: string; actor: string; what: string; at: string }[] = [];
  walletRefreshes: string[] = [];

  constructor(private now: () => Date = () => new Date()) {}

  load(seed: Seed) {
    this.attempts.clear();
    this.activityLog = [];
    this.walletRefreshes = [];
    const withGroceries = new Set(seed.allowances.filter((a) => a.category === "groceries").map((a) => a.household_id));
    this.passes = seed.households.map((h, i) => {
      const n = String(i + 1).padStart(4, "0");
      const name = (h.first_name || "PASS").toUpperCase().replace(/[^A-Z]/g, "").padEnd(4, "X").slice(0, 4);
      return {
        code: `LP1.mock-${Buffer.from(h.household_id).toString("base64url")}`,
        short_code: `${name}-${n}`,
        household_id: h.household_id,
        first_name: h.first_name,
        tier: (h.pass_tier as ResolveResult["tier"]) ?? "signed_in",
        status: "active",
        pin: "1234",
      };
    });
    // Stable demo code for the headline story: the first household named Marguerite
    // (or else the first one with a groceries allowance).
    const demo = this.passes.find((p) => /marguerite/i.test(p.first_name)) ?? this.passes.find((p) => withGroceries.has(p.household_id));
    if (demo) this.passes.push({ ...demo, code: "LP1.demo-marguerite", short_code: "DEMO-0200" });
  }

  /** Same rule as lantern-pass: every mock code is static, so redeeming one needs the holder's PIN. */
  resolve(code: string, opts: ResolveOptions = {}): ResolveResult | null {
    const c = code.trim().toUpperCase();
    const p = this.passes.find((x) => x.code.toUpperCase() === c || x.short_code === c || x.short_code.replace("-", "") === c);
    if (!p) return null;
    const result = { household_id: p.household_id, tier: p.tier, status: p.status, first_name: p.first_name, lang: "en" };
    if ((opts.purpose ?? "redeem") === "lookup" || p.status !== "active") return { ...result, credential: "static" };
    if (!opts.pin) throw new PassRefusal("holder_check");
    const pin = this.verifyPin(p.household_id, opts.pin);
    if (!pin.ok) throw new PassRefusal(pin.locked ? "pin_locked" : "bad_pin", pin.attempts_remaining);
    return { ...result, credential: "static_pin" };
  }

  verifyPin(household_id: string, pin: string): PinResult {
    const p = this.passes.find((x) => x.household_id === household_id);
    const now = this.now().getTime();
    const st = this.attempts.get(household_id) ?? { fails: 0, lockedUntil: 0 };
    if (st.lockedUntil > now) return { ok: false, attempts_remaining: 0, locked: true };
    if (st.lockedUntil && st.lockedUntil <= now) {
      st.fails = 0;
      st.lockedUntil = 0;
    }
    if (p && pin === p.pin) {
      this.attempts.set(household_id, { fails: 0, lockedUntil: 0 });
      return { ok: true, attempts_remaining: 3, locked: false };
    }
    st.fails += 1;
    if (st.fails >= 3) st.lockedUntil = now + 10 * 60 * 1000;
    this.attempts.set(household_id, st);
    return { ok: false, attempts_remaining: Math.max(0, 3 - st.fails), locked: st.fails >= 3 };
  }
}

class Unreachable extends Error {}

export class HttpPassClient implements PassClient {
  private lastMode = "unknown";
  /** Households this process resolved through the mock. Only these may fall back to the mock PIN check. */
  private mockResolved = new Set<string>();

  constructor(
    private baseUrl: string,
    private secret: string,
    private mock: MockPassService,
    private mockMode: "auto" | "on" | "off" = "auto",
    private timeoutMs = 2500,
  ) {}

  mode() {
    return this.mockMode === "on" ? "mock" : this.lastMode;
  }

  private async call(method: string, path: string, body?: unknown): Promise<Response> {
    try {
      const res = await fetch(new URL(path, this.baseUrl), {
        method,
        headers: { "content-type": "application/json", "x-lantern-service-secret": this.secret },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (res.status >= 500) throw new Unreachable(`pass ${res.status}`);
      this.lastMode = "live";
      return res;
    } catch (e) {
      throw e instanceof Unreachable ? e : new Unreachable(String(e));
    }
  }

  private async withFallback<T>(live: () => Promise<T>, fallback: () => T): Promise<T> {
    if (this.mockMode === "on") return fallback();
    try {
      return await live();
    } catch (e) {
      if (this.mockMode === "auto" && e instanceof Unreachable) {
        this.lastMode = "mock";
        return fallback();
      }
      throw e;
    }
  }

  resolve(code: string, opts: ResolveOptions = {}) {
    return this.withFallback(
      async () => {
        const body = { code, purpose: opts.purpose ?? "redeem", ...(opts.consumer ? { consumer: opts.consumer } : {}), ...(opts.pin ? { pin: opts.pin } : {}) };
        const res = await this.call("POST", "/api/internal/resolve", body);
        const j = (await res.json().catch(() => ({}))) as Partial<ResolveResult> & { code_status?: string; attempts_remaining?: number };
        if (res.ok) {
          this.mockResolved.delete(String(j.household_id));
          return j as ResolveResult;
        }
        if (res.status === 428) throw new PassRefusal("holder_check");
        if (res.status === 401) throw new PassRefusal("bad_pin", Number(j.attempts_remaining ?? 0));
        if (res.status === 429) throw new PassRefusal("pin_locked", 0);
        if (j.code_status === "used") throw new PassRefusal("code_used");
        if (j.code_status === "expired") throw new PassRefusal("code_expired");
        if (j.code_status === "changed") throw new PassRefusal("revoked");
        return null;
      },
      () => {
        const r = this.mock.resolve(code, opts);
        if (r) this.mockResolved.add(r.household_id);
        return r;
      },
    );
  }

  async verifyPin(household_id: string, pin: string) {
    const mock = () => this.mock.verifyPin(household_id, pin);
    if (this.mockMode === "on") return mock();
    try {
      const res = await this.call("POST", "/api/internal/verify-pin", { household_id, pin });
      if (!res.ok) return { ok: false, attempts_remaining: 0, locked: false };
      const j = (await res.json()) as PinResult;
      return { ok: j.ok === true, attempts_remaining: Number(j.attempts_remaining ?? 0), locked: j.locked === true };
    } catch (e) {
      // A household lantern-pass resolved must never be checked against the mock's demo PIN.
      if (this.mockMode === "auto" && e instanceof Unreachable && this.mockResolved.has(household_id)) {
        this.lastMode = "mock";
        return mock();
      }
      if (e instanceof Unreachable) return { ok: false, attempts_remaining: 0, locked: false };
      throw e;
    }
  }

  async activity(household_id: string, actor: string, what: string, role = "merchant") {
    await this.withFallback(
      async () => {
        await this.call("POST", "/api/internal/activity", { household_id, role, actor, what });
      },
      () => {
        this.mock.activityLog.push({ household_id, actor, what, at: new Date().toISOString() });
      },
    );
  }

  async walletRefresh(household_id: string) {
    await this.withFallback(
      async () => {
        await this.call("POST", "/api/wallet/refresh", { household_id });
      },
      () => {
        this.mock.walletRefreshes.push(household_id);
      },
    );
  }
}

/** Pure in-process client (tests and PASS_MOCK=on). */
export class MockPassClient implements PassClient {
  constructor(public svc: MockPassService, public delayMs = 0) {}
  private wait() {
    return this.delayMs ? new Promise((r) => setTimeout(r, this.delayMs)) : Promise.resolve();
  }
  mode() {
    return "mock";
  }
  async resolve(code: string, opts?: ResolveOptions) {
    await this.wait();
    return this.svc.resolve(code, opts);
  }
  async verifyPin(household_id: string, pin: string) {
    await this.wait();
    return this.svc.verifyPin(household_id, pin);
  }
  async activity(household_id: string, actor: string, what: string, role = "merchant") {
    this.svc.activityLog.push({ household_id, actor, what, at: new Date().toISOString() });
  }
  async walletRefresh(household_id: string) {
    this.svc.walletRefreshes.push(household_id);
  }
}
