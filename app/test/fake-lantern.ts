// In-process stand-ins for Lantern Pass and Lantern Pay's internal dispatch endpoints, following their contracts:
// issuance and funding are idempotent on the household id, and status/ledger reads never change anything.
import { createDispatchService, type DispatchConnections } from "../server/dispatch.js";
import { MemoryDocStore } from "../server/durable.js";

export const PASS_URL = "https://pass.example";
export const PAY_URL = "https://pay.example";
export const SECRET = "service-secret-for-tests";

type Issued = { body: Record<string, unknown>; pass: { id: string; code: string; short_code: string; expires_at: string; tier: string; status: string } };
type Allowance = { allowance_id: string; category: string; amount_cents: number; remaining_cents: number; redeemed_cents: number; voided_cents: number; status: string; valid_to: string };
type Use = { redemption_id: string; kind: string; status: "captured" | "voided"; merchant_id: string; merchant_name: string; store: string; category: string; amount_cents: number; pass_ref: string; at: string };

export function fakeLantern() {
  const passes = new Map<string, Issued>();
  const funded = new Map<string, { allocations: { category: string; amount_cents: number }[]; allowances: Allowance[]; uses: Use[] }>();
  const calls: { service: "pass" | "pay"; path: string; body: Record<string, unknown> }[] = [];
  const down = { pass: false, pay: false, passReads: false, payReads: false };
  /** Fail the next N calls to a path with HTTP 503. */
  const failNext = new Map<string, number>();
  let serial = 0;

  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const service = url.origin === PASS_URL ? "pass" : url.origin === PAY_URL ? "pay" : null;
    if (!service) throw new TypeError("fetch failed");
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    const headers = new Headers(init?.headers);
    calls.push({ service, path: url.pathname, body });
    if (headers.get("x-lantern-service-secret") !== SECRET) return json(401, { error: "unauthorized" });
    const read = url.pathname.endsWith("/status") || url.pathname.endsWith("/ledger");
    if (down[service] || (read && down[service === "pass" ? "passReads" : "payReads"])) throw new TypeError("fetch failed");
    const pending = failNext.get(url.pathname) ?? 0;
    if (pending > 0) { failNext.set(url.pathname, pending - 1); return json(503, { error: "state_not_saved", message: "is unavailable (simulated)." }); }

    if (url.pathname === "/api/internal/dispatch/households") {
      const id = String(body.household_id);
      const existing = passes.get(id);
      if (existing) {
        const { household_id: _a, ...was } = existing.body, { household_id: _b, ...now } = body;
        if (JSON.stringify(was) !== JSON.stringify(now)) return json(409, { error: "household_conflict" });
        return json(200, { status: "issued", replayed: true, household_id: id, pass: existing.pass });
      }
      serial++;
      const pass = { id: `pass_${serial}`, code: `LP1.${"x".repeat(20)}${String(serial).padStart(6, "0")}`, short_code: `LP-${String(1000 + serial)}`, expires_at: "2027-01-31T00:00:00.000Z", tier: "standard", status: "active" };
      passes.set(id, { body, pass });
      return json(201, { status: "issued", replayed: false, household_id: id, pass });
    }
    if (url.pathname === "/api/internal/dispatch/status") {
      return json(200, { households: (body.household_ids as string[]).map(id => {
        const p = passes.get(id);
        return p ? { household_id: id, found: true, program_id: p.body.program_id, pass: { status: p.pass.status, tier: p.pass.tier, short_code: p.pass.short_code, expires_at: p.pass.expires_at, replaced: p.pass.status === "replaced" },
          support: [], events: [{ at: "2026-12-03T12:00:00.000Z", role: "system", actor: "Emergency dispatch", what: "Pass issued" }] } : { household_id: id, found: false };
      }) });
    }
    if (url.pathname === "/api/internal/dispatch/fund") {
      const id = String(body.household_id);
      const allocations = body.allocations as { category: string; amount_cents: number }[];
      const existing = funded.get(id);
      if (existing) {
        if (JSON.stringify(existing.allocations) !== JSON.stringify(allocations)) return json(409, { error: "idempotency_conflict" });
        return json(200, { status: "funded", household_id: id, replayed: true, allocations: existing.allowances });
      }
      const allowances = allocations.map((a, i) => ({ allowance_id: `al_${id}_${i}`, category: a.category, amount_cents: a.amount_cents, remaining_cents: a.amount_cents, redeemed_cents: 0, voided_cents: 0, status: "active", valid_to: "2027-01-31" }));
      funded.set(id, { allocations, allowances, uses: [] });
      return json(200, { status: "funded", household_id: id, replayed: false, allocations: allowances });
    }
    if (url.pathname === "/api/internal/dispatch/ledger") {
      return json(200, { households: (body.household_ids as string[]).filter(id => funded.has(id)).map(id => ({ household_id: id, pass_ref: passes.get(id)?.pass.short_code, allowances: funded.get(id)!.allowances, uses: funded.get(id)!.uses })) });
    }
    return json(404, { error: "not_found" });
  }) as typeof fetch;

  return {
    fetch: fetchImpl, calls, down, failNext, passes, funded,
    connections: { passUrl: PASS_URL, payUrl: PAY_URL, serviceSecret: SECRET, fetch: fetchImpl } satisfies DispatchConnections,
    /** A cashier charge in Lantern Pay against the household's allowance for that category. */
    spend(householdId: string, category: string, cents: number, merchant = "Northfield Market") {
      const h = funded.get(householdId)!;
      const a = h.allowances.find(x => x.category === category)!;
      if (a.remaining_cents < cents) throw new Error("insufficient");
      a.remaining_cents -= cents; a.redeemed_cents += cents;
      h.uses.push({ redemption_id: `r_${h.uses.length}`, kind: "redemption", status: "captured", merchant_id: "m", merchant_name: merchant, store: "", category, amount_cents: cents, pass_ref: passes.get(householdId)!.pass.short_code, at: `2026-12-03T12:0${h.uses.length}:00.000Z` });
    },
  };
}

export function dispatchService(lantern = fakeLantern(), store = new MemoryDocStore()) {
  return { lantern, store, service: createDispatchService({ store, connections: lantern.connections, log: () => {} }) };
}
