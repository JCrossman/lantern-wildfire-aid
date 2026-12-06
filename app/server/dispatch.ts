// Emergency dispatch: the government screen selects synthetic households and support, and this service turns that into
// real Lantern records. Each household gets a pass in Lantern Pass and funded allowances in Lantern Pay, so the same QR
// works at the Pass service desk and the Pay cashier. Dispatch records are durable (Postgres in Azure); nothing is
// deleted automatically. Residents are fictional: no real record lookup, messages, EMS dispatch or money.
import express, { type Request, type Response } from "express";
import { randomBytes, randomInt } from "node:crypto";
import QRCode from "qrcode";
import { z } from "zod";
import { allHouseholds, allocation, PROGRAM_HEADER, services, serviceForCategory, zones, type Household, type Service } from "../shared/dispatch-model.js";
import { MemoryDocStore, Persister, PersistError, type DocStore } from "./durable.js";
import { createLimiter } from "./security.js";

export { PROGRAM_HEADER };
export const DISPATCH_FORMAT = "lantern-app-dispatch/1";
export const PROGRAM_NAME = "Pine Valley wildfire support (synthetic)";
export const DISPATCH_LIMITS = {
  /** Records are never deleted; past this the service refuses new dispatches explicitly. */
  households: 3000,
  /** New programs per connection per 10 minutes; demo rooms often share one address. */
  programsPerConnection: 120,
  /** Households dispatched at once against Pass and Pay. */
  concurrency: 4,
  timeoutMs: 8000,
};
const serviceIds = services.map(s => s.id) as [Service, ...Service[]];
const tokenPattern = /^[A-Za-z0-9_-]{20,40}$/;
const token = () => randomBytes(18).toString("base64url");
const householdIdFor = () => "hh_d_" + Array.from({ length: 16 }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[randomInt(36)]).join("");
const pin = () => String(randomInt(10_000)).padStart(4, "0");
const nowIso = (now: () => number) => new Date(now()).toISOString();
const categoryOf = (service: Service) => services.find(s => s.id === service)!.category;

type Stage = "pending" | "pass_issued" | "ready";
type HouseholdRecord = {
  rosterId: string; householdId: string; firstName: string; residentToken: string; pin: string; claimSecret: string;
  /** Non-medical profile sent to Lantern Pass, frozen at dispatch so a retry replays exactly. */
  profile: { people: number; pets: number; lang: "en" | "fr"; accessibility: string[]; regionFrom: string };
  delivery: "digital" | "assisted"; days: number; services: Service[]; amounts: Partial<Record<Service, number>>;
  stage: Stage; error?: { step: "pass" | "funding"; message: string; at: string };
  pass?: { id: string; code: string; shortCode: string; expiresAt: string };
  createdAt: string; updatedAt: string;
};
type ProgramRecord = {
  id: string; name: string; createdAt: string; updatedAt: string; households: HouseholdRecord[];
  /** The browser's key for the request that created this program, so a resent request replays it instead of dispatching again. */
  requestId?: string;
};
export type DispatchDoc = { format: typeof DISPATCH_FORMAT; programs: ProgramRecord[] };

export type SourceState = { pass: "ok" | "unavailable"; pay: "ok" | "unavailable"; message?: string };
export type ServiceBalance = {
  id: Service; label: string; provider: string; planned: number;
  /** Null when Lantern Pay has no allowance yet, or could not be reached. */
  allocated: number | null; spent: number | null; available: number | null; status?: string; validTo?: string;
};
export type ProgramEvent = { at: string; rosterId: string; shortCode?: string; service?: Service; serviceLabel: string; provider: string; amount: number; status: "captured" | "reversed" };
export type ProgramHousehold = {
  rosterId: string; firstName: string; householdId: string; delivery: HouseholdRecord["delivery"]; residentToken: string;
  state: Stage; error?: HouseholdRecord["error"]; shortCode?: string; passStatus?: string; replaced?: boolean; services: ServiceBalance[];
};
export type ProgramView = {
  id: string; name: string; createdAt: string; complete: boolean; households: ProgramHousehold[]; events: ProgramEvent[]; sources: SourceState;
  totals: { planned: number; allocated: number | null; spent: number | null; available: number | null;
    byService: { id: Service; label: string; planned: number; allocated: number | null; spent: number | null; available: number | null }[] };
};
export type ResidentView = {
  rosterId: string; firstName: string; delivery: HouseholdRecord["delivery"]; state: Stage; error?: HouseholdRecord["error"];
  pass: { shortCode: string; expiresAt: string; status: string; replaced: boolean } | null;
  /** The pass QR (the Lantern Pass code itself), hidden once the pass was replaced at a service desk. */
  qrSvg: string | null; pin: string; services: ServiceBalance[];
  events: { at: string; actor: string; what: string }[]; sources: SourceState;
};

export class DispatchError extends Error {
  constructor(readonly status: number, message: string, readonly body: Record<string, unknown> = {}) { super(message); }
}
class DownstreamError extends Error {
  constructor(readonly service: "Lantern Pass" | "Lantern Pay", message: string) { super(`${service}: ${message}`); }
}

export type DispatchConnections = {
  passUrl?: string; payUrl?: string; serviceSecret?: string;
  fetch?: typeof fetch; timeoutMs?: number;
};

function client(service: "Lantern Pass" | "Lantern Pay", base: string | undefined, secret: string | undefined, fetchImpl: typeof fetch, timeoutMs: number) {
  return async <T>(path: string, body: unknown): Promise<{ status: number; body: T & { error?: string; message?: string } }> => {
    if (!base || !secret) throw new DownstreamError(service, "not connected. Set its URL and the shared service secret.");
    let res: globalThis.Response;
    try {
      res = await fetchImpl(new URL(path, base), {
        method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
        headers: { "content-type": "application/json", "x-lantern-service-secret": secret },
      });
    } catch (e) {
      throw new DownstreamError(service, e instanceof Error && e.name === "TimeoutError" ? "did not answer in time." : "could not be reached.");
    }
    const parsed = await res.json().catch(() => ({})) as T & { error?: string; message?: string };
    if (res.status >= 500) throw new DownstreamError(service, parsed.message ?? `is unavailable (HTTP ${res.status}).`);
    return { status: res.status, body: parsed };
  };
}

const issueSchema = z.object({
  requestId: z.string().regex(tokenPattern, "Invalid dispatch request key.").optional(),
  days: z.number().int().min(1).max(7),
  delivery: z.enum(["digital", "assisted"]),
  households: z.array(z.object({ householdId: z.string().max(20), services: z.array(z.enum(serviceIds)).min(1, "Choose at least one funded service for every selected household.").max(serviceIds.length) }))
    .min(1, "Select at least one household.").max(allHouseholds.length),
});
const handoffSchema = z.object({
  target: z.enum(["claim", "letter", "desk", "cashier", "checkout"]),
  residentToken: z.string().max(60).optional(),
  service: z.enum(serviceIds).optional(),
  continuation: z.string().regex(tokenPattern).optional(),
  returnView: z.enum(["impact", "resident"]).optional(),
});

function accessibilityFor(h: Household) {
  const needs = new Set(h.needs);
  return [...(needs.has("mobility") ? ["Step-free access"] : []), ...(needs.has("mobility") || needs.has("evacuation") ? ["Assisted transport"] : [])];
}

export function createDispatchService({ store = new MemoryDocStore(), connections = {}, now = Date.now, log = (m: string) => console.info(m) }: {
  store?: DocStore; connections?: DispatchConnections; now?: () => number; log?: (message: string) => void;
} = {}) {
  let doc: DispatchDoc = { format: DISPATCH_FORMAT, programs: [] };
  const persister = new Persister<DispatchDoc>(store, "app", () => doc, loaded => {
    if (loaded?.format !== DISPATCH_FORMAT || !Array.isArray(loaded.programs)) throw new Error("Unrecognised dispatch document format.");
    doc = loaded;
  }, { meta: () => ({ service: "lantern-app", format: DISPATCH_FORMAT }), log: m => log(`[dispatch] ${m}`) });
  const fetchImpl = connections.fetch ?? fetch;
  const timeoutMs = connections.timeoutMs ?? DISPATCH_LIMITS.timeoutMs;
  const pass = client("Lantern Pass", connections.passUrl, connections.serviceSecret, fetchImpl, timeoutMs);
  const pay = client("Lantern Pay", connections.payUrl, connections.serviceSecret, fetchImpl, timeoutMs);

  let loading: Promise<void> | null = null;
  let origin = "not loaded";
  /** Loads the committed document once; a failed load is retried by the next request. */
  const ready = () => loading ??= (async () => {
    await store.init();
    if (await persister.load()) origin = `loaded v${persister.version}`;
    else origin = `${await persister.create()} v${persister.version}`;
    log(`[dispatch] records ${store.kind}, ${origin}`);
  })().catch(e => {
    loading = null;
    log(`[dispatch] records could not be loaded: ${e instanceof Error ? e.message : String(e)}`);
    throw new DispatchError(503, "Dispatch records are unavailable right now. Try again in a moment.");
  });

  // Every change commits before the next one starts, so a failed write only ever rolls back its own change.
  let queue: Promise<unknown> = Promise.resolve();
  const commit = (mutate: () => void) => {
    const run = queue.then(async () => {
      if (!persister.healthy && !(await persister.reload())) throw new PersistError("Dispatch records are unavailable.");
      mutate();
      persister.markDirty();
      await persister.flush();
    });
    queue = run.catch(() => {});
    return run;
  };

  const findProgram = (id: string | undefined) => id && tokenPattern.test(id) ? doc.programs.find(p => p.id === id) : undefined;
  const program = (id: string | undefined) => {
    const found = findProgram(id);
    if (!found) throw new DispatchError(404, "This dispatch program was not found. Start a new dispatch.");
    return found;
  };
  const record = (programId: string, householdId: string) => findProgram(programId)?.households.find(h => h.householdId === householdId);
  const byResident = (residentToken: string) => {
    for (const p of doc.programs) for (const h of p.households) if (h.residentToken === residentToken) return { program: p, household: h };
    return undefined;
  };
  const householdCount = () => doc.programs.reduce((sum, p) => sum + p.households.length, 0);

  function drafts(p: ProgramRecord | undefined, input: z.infer<typeof issueSchema>) {
    const ids = input.households.map(h => h.householdId);
    if (new Set(ids).size !== ids.length || ids.some(id => p?.households.some(h => h.rosterId === id))) throw new DispatchError(409, "A selected household was already dispatched in this program.");
    if (householdCount() + ids.length > DISPATCH_LIMITS.households) throw new DispatchError(503, "Lantern has reached its dispatch record capacity. Ask the operator to archive past programs; no records were deleted.");
    const at = nowIso(now);
    return input.households.map(({ householdId, services: chosen }): HouseholdRecord => {
      const template = allHouseholds.find(h => h.id === householdId);
      if (!template) throw new DispatchError(400, "Unknown synthetic household.");
      const unique = serviceIds.filter(id => chosen.includes(id));
      // Amounts are always recomputed here from the synthetic profile; the browser never sets them.
      const amounts = allocation(template, input.days, unique);
      const empty = unique.filter(id => amounts[id] <= 0);
      if (empty.length) throw new DispatchError(400, `${template.firstName} (${template.id}) has no ${services.find(s => s.id === empty[0])!.label.toLowerCase()} amount: the synthetic profile has no pets. Remove that service.`);
      return {
        rosterId: template.id, householdId: householdIdFor(), firstName: template.firstName, residentToken: token(), pin: pin(), claimSecret: randomBytes(32).toString("base64url"),
        profile: { people: template.people, pets: template.pets, lang: /French/.test(template.language) ? "fr" : "en", accessibility: accessibilityFor(template), regionFrom: `${zones.find(z => z.id === template.zone)!.name}, fictional Pine Valley` },
        delivery: input.delivery, days: input.days, services: unique, amounts: Object.fromEntries(unique.map(id => [id, amounts[id]])),
        stage: "pending", createdAt: at, updatedAt: at,
      };
    });
  }

  const failed = async (programId: string, householdId: string, step: "pass" | "funding", e: unknown) => {
    const message = e instanceof DownstreamError ? e.message : e instanceof PersistError ? "The result could not be saved. Retry to finish this household." : "Unexpected error.";
    log(`[dispatch] ${step} step incomplete for ${householdId}: ${message}`);
    await commit(() => {
      const h = record(programId, householdId);
      if (h) { h.error = { step, message, at: nowIso(now) }; h.updatedAt = nowIso(now); }
    }).catch(() => {});
  };

  /** Moves one household forward. Pass and Pay are idempotent on the household id, so a retry never duplicates a pass or funding. */
  async function advance(programId: string, householdId: string) {
    let h = record(programId, householdId);
    const p = findProgram(programId);
    if (!h || !p) return;
    if (h.stage === "pending") {
      try {
        const r = await pass<{ pass?: { id: string; code: string; short_code: string; expires_at: string } }>("/api/internal/dispatch/households", {
          household_id: h.householdId, program_id: p.id, program_name: p.name, first_name: h.firstName, lang: h.profile.lang,
          size: h.profile.people, pets: h.profile.pets, accessibility: h.profile.accessibility, region_from: h.profile.regionFrom,
          services: h.services.map(categoryOf), pin: h.pin, claim_secret: h.claimSecret,
        });
        const issued = r.body.pass;
        if ((r.status !== 200 && r.status !== 201) || !issued?.code) throw new DownstreamError("Lantern Pass", r.body.error ?? `refused the pass (HTTP ${r.status}).`);
        await commit(() => {
          const cur = record(programId, householdId)!;
          cur.pass = { id: issued.id, code: issued.code, shortCode: issued.short_code, expiresAt: issued.expires_at };
          cur.stage = "pass_issued"; cur.error = undefined; cur.updatedAt = nowIso(now);
        });
      } catch (e) { await failed(programId, householdId, "pass", e); return; }
    }
    h = record(programId, householdId);
    if (h?.stage !== "pass_issued") return;
    try {
      const r = await pay<{ status?: string }>("/api/internal/dispatch/fund", {
        program_id: p.id, household_id: h.householdId, officer: "Emergency dispatch (synthetic)", reason: `${p.name}: ${h.days}-day support`,
        allocations: h.services.map(id => ({ category: categoryOf(id), amount_cents: h!.amounts[id] })),
      });
      if (r.status !== 200 || r.body.status !== "funded") throw new DownstreamError("Lantern Pay", r.body.message ?? r.body.error ?? `refused the funding (HTTP ${r.status}).`);
      await commit(() => {
        const cur = record(programId, householdId)!;
        cur.stage = "ready"; cur.error = undefined; cur.updatedAt = nowIso(now);
      });
    } catch (e) { await failed(programId, householdId, "funding", e); }
  }

  // One run per program at a time; a second dispatch or retry for the same program waits for the first to finish.
  const runs = new Map<string, Promise<unknown>>();
  function run(programId: string, select: () => string[]) {
    const work = (runs.get(programId) ?? Promise.resolve()).then(async () => {
      const ids = select();
      const pending = [...ids];
      await Promise.all(Array.from({ length: Math.min(DISPATCH_LIMITS.concurrency, pending.length) }, async () => {
        for (let id = pending.shift(); id; id = pending.shift()) await advance(programId, id);
      }));
      return ids;
    });
    const settled = work.catch(() => {});
    runs.set(programId, settled);
    void settled.then(() => { if (runs.get(programId) === settled) runs.delete(programId); });
    return work;
  }

  async function sources(records: HouseholdRecord[]) {
    const ids = records.filter(h => h.pass).map(h => h.householdId);
    type PassStatus = { household_id: string; found: boolean; pass?: { status: string; short_code: string; expires_at: string; replaced: boolean }; events?: { at: string; role: string; actor: string; what: string }[] };
    type PayLedger = { household_id: string; allowances: { category: string; amount_cents: number; remaining_cents: number; redeemed_cents: number; status: string; valid_to: string }[];
      uses: { status: string; merchant_name: string; store: string; category: string; amount_cents: number; at: string }[] };
    const state: SourceState = { pass: "ok", pay: "ok" };
    const problems: string[] = [];
    const ask = async <T>(call: () => Promise<{ status: number; body: { households?: T[]; error?: string } }>, which: "pass" | "pay") => {
      if (!ids.length) return [] as T[];
      try {
        const r = await call();
        if (r.status !== 200 || !Array.isArray(r.body.households)) throw new DownstreamError(which === "pass" ? "Lantern Pass" : "Lantern Pay", r.body.error ?? `answered HTTP ${r.status}.`);
        return r.body.households;
      } catch (e) {
        state[which] = "unavailable";
        problems.push(e instanceof Error ? e.message : String(e));
        return [] as T[];
      }
    };
    const [statuses, ledgers] = await Promise.all([
      ask<PassStatus>(() => pass("/api/internal/dispatch/status", { household_ids: ids }), "pass"),
      ask<PayLedger>(() => pay("/api/internal/dispatch/ledger", { household_ids: ids }), "pay"),
    ]);
    if (problems.length) state.message = `${problems.join(" ")} Figures from that service are not shown rather than guessed.`;
    return { state, status: new Map(statuses.map(s => [s.household_id, s])), ledger: new Map(ledgers.map(l => [l.household_id, l])) };
  }

  function balances(h: HouseholdRecord, ledger: { allowances: { category: string; amount_cents: number; remaining_cents: number; redeemed_cents: number; status: string; valid_to: string }[] } | undefined, payOk: boolean): ServiceBalance[] {
    return h.services.map(id => {
      const s = services.find(candidate => candidate.id === id)!;
      const a = payOk ? ledger?.allowances.find(x => x.category === s.category) : undefined;
      return { id, label: s.label, provider: s.provider, planned: h.amounts[id] ?? 0,
        allocated: a ? a.amount_cents : null, spent: a ? a.redeemed_cents : null, available: a ? a.remaining_cents : null, status: a?.status, validTo: a?.valid_to };
    });
  }

  async function view(p: ProgramRecord): Promise<ProgramView> {
    const { state, status, ledger } = await sources(p.households);
    const households = p.households.map((h): ProgramHousehold => {
      const s = status.get(h.householdId);
      return {
        rosterId: h.rosterId, firstName: h.firstName, householdId: h.householdId, delivery: h.delivery, residentToken: h.residentToken,
        state: h.stage, error: h.error, shortCode: s?.pass?.short_code ?? h.pass?.shortCode, passStatus: s?.pass?.status, replaced: s?.pass?.replaced,
        services: balances(h, ledger.get(h.householdId), state.pay === "ok"),
      };
    });
    const events = p.households.flatMap(h => (ledger.get(h.householdId)?.uses ?? []).map((u): ProgramEvent => {
      const s = serviceForCategory(u.category);
      return { at: u.at, rosterId: h.rosterId, shortCode: h.pass?.shortCode, service: s?.id, serviceLabel: s?.label ?? u.category,
        provider: [u.merchant_name, u.store].filter(Boolean).join(" · "), amount: u.amount_cents, status: u.status === "voided" ? "reversed" : "captured" };
    })).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const payKnown = state.pay === "ok";
    const byService = services.map(s => {
      const rows = households.flatMap(h => h.services.filter(b => b.id === s.id));
      const sum = (key: "allocated" | "spent" | "available") => payKnown ? rows.reduce((acc, b) => acc + (b[key] ?? 0), 0) : null;
      return { id: s.id, label: s.label, planned: rows.reduce((acc, b) => acc + b.planned, 0), allocated: sum("allocated"), spent: sum("spent"), available: sum("available") };
    });
    const add = (key: "planned" | "allocated" | "spent" | "available") => key !== "planned" && !payKnown ? null : byService.reduce((acc, s) => acc + (s[key] ?? 0), 0);
    return {
      id: p.id, name: p.name, createdAt: p.createdAt, complete: p.households.every(h => h.stage === "ready"), households, events, sources: state,
      totals: { planned: add("planned")!, allocated: add("allocated"), spent: add("spent"), available: add("available"), byService },
    };
  }

  async function resident(residentToken: string): Promise<ResidentView> {
    const found = tokenPattern.test(residentToken) ? byResident(residentToken) : undefined;
    if (!found) throw new DispatchError(404, "This household pass link is not recognised. Check the link on the household letter.");
    const h = found.household;
    const { state, status, ledger } = await sources([h]);
    const s = status.get(h.householdId);
    const replaced = s?.pass?.replaced ?? false;
    return {
      rosterId: h.rosterId, firstName: h.firstName, delivery: h.delivery, state: h.stage, error: h.error, pin: h.pin, sources: state,
      pass: h.pass ? { shortCode: s?.pass?.short_code ?? h.pass.shortCode, expiresAt: s?.pass?.expires_at ?? h.pass.expiresAt, status: s?.pass?.status ?? "unknown", replaced } : null,
      qrSvg: h.pass && !replaced ? await QRCode.toString(h.pass.code, { type: "svg", margin: 4, errorCorrectionLevel: "M" }) : null,
      services: balances(h, ledger.get(h.householdId), state.pay === "ok"),
      events: (s?.events ?? []).map(e => ({ at: e.at, actor: e.actor, what: e.what })),
    };
  }

  return {
    ready, persister, storage: () => ({ kind: store.kind, origin, healthy: persister.healthy }),
    /** Creates the program and its household records, commits them, then issues passes and funds allowances. */
    async dispatch(programId: string | undefined, input: z.infer<typeof issueSchema>) {
      await ready();
      const created = (key: string | undefined) => programId === undefined && key ? doc.programs.find(p => p.requestId === key) : undefined;
      // A resent create (for example after a lost response) finishes the original program; it never issues a second set of passes.
      const replay = async (p: ProgramRecord) => {
        await run(p.id, () => findProgram(p.id)?.households.filter(h => h.stage !== "ready").map(h => h.householdId) ?? []);
        return { programId: p.id, householdIds: p.households.map(h => h.householdId) };
      };
      const earlier = created(input.requestId);
      if (earlier) return replay(earlier);
      const existing = programId === undefined ? undefined : program(programId);
      const records = drafts(existing, input);
      const id = existing?.id ?? token();
      const at = nowIso(now);
      let raced: ProgramRecord | undefined;
      try {
        await commit(() => {
          raced = created(input.requestId);
          if (raced) return;
          const p = findProgram(id);
          if (p?.households.some(h => records.some(r => r.rosterId === h.rosterId))) throw new DispatchError(409, "A selected household was already dispatched in this program.");
          if (p) { p.households.push(...records); p.updatedAt = at; }
          else doc.programs.push({ id, name: PROGRAM_NAME, createdAt: at, updatedAt: at, households: records, ...(input.requestId ? { requestId: input.requestId } : {}) });
        });
      } catch (e) {
        if (e instanceof DispatchError) throw e;
        throw new DispatchError(503, "The dispatch could not be saved, so nothing was issued or funded. Try again.");
      }
      if (raced) return replay(raced);
      const householdIds = records.map(r => r.householdId);
      await run(id, () => householdIds);
      return { programId: id, householdIds };
    },
    async retry(programId: string | undefined) {
      await ready();
      const id = program(programId).id;
      const householdIds = await run(id, () => findProgram(id)?.households.filter(h => h.stage !== "ready").map(h => h.householdId) ?? []);
      return { programId: id, householdIds };
    },
    async view(programId: string | undefined) { await ready(); return view(program(programId)); },
    async resident(residentToken: string) { await ready(); return resident(residentToken); },
    async residentLink(householdId: string) {
      await ready();
      const household = doc.programs.flatMap(p => p.households).find(h => h.householdId === householdId);
      return household ? { householdId, residentToken: household.residentToken } : null;
    },
    async claimUrl(residentToken: string | undefined) {
      await ready();
      const found = residentToken && tokenPattern.test(residentToken) ? byResident(residentToken) : undefined;
      if (!found?.household.pass) throw new DispatchError(404, "This household does not have a Lantern Pass yet.");
      if (!connections.passUrl) throw new DispatchError(503, "Lantern Pass is not connected.");
      // The claim secret travels in the URL fragment, which browsers never send to a server or log.
      return `${connections.passUrl.replace(/\/$/, "")}/claim#${found.household.claimSecret}`;
    },
    async residentExists(residentToken: string | undefined) { await ready(); return !!(residentToken && tokenPattern.test(residentToken) && byResident(residentToken)); },
    connections,
  };
}
export type DispatchService = ReturnType<typeof createDispatchService>;

export function createDispatchRouter({ service = createDispatchService(), publicUrl, handoff = url => url, now = Date.now }: {
  service?: DispatchService; publicUrl?: string;
  /** Lets the access gate attach a short-lived grant to links opened on another device. */
  handoff?: (url: string) => string; now?: () => number;
} = {}) {
  const router = express.Router();
  const created = createLimiter({ limit: DISPATCH_LIMITS.programsPerConnection, windowMs: 10 * 60_000, now });
  const invalid = (res: Response, error: z.ZodError) => res.status(400).json({ error: error.issues[0]?.message ?? "Check the dispatch details." });
  const programId = (req: Request) => req.get(PROGRAM_HEADER);
  /** 201 only when every household in the request has a pass and funded support; otherwise 502 with what is incomplete. */
  const answer = async (res: Response, result: { programId: string; householdIds: string[] }, success: number) => {
    const program = await service.view(result.programId);
    const mine = program.households.filter(h => result.householdIds.includes(h.householdId));
    const incomplete = mine.filter(h => h.state !== "ready");
    if (!incomplete.length) { res.status(success).json({ programId: result.programId, program }); return; }
    const issued = mine.filter(h => h.state !== "pending").length;
    res.status(502).json({
      error: `${incomplete.length} of ${mine.length} households are not ready: ${issued} of ${mine.length} have a pass, ${mine.length - incomplete.length} are funded. Retry the incomplete households; nothing will be duplicated.`,
      programId: result.programId, program,
    });
  };

  router.post("/programs", async (req, res) => {
    const key = req.ip ?? "unknown";
    const wait = created.retryAfter(key);
    if (wait) { res.set("Retry-After", String(wait)).status(429).json({ error: "Too many new dispatch programs from this connection. Wait a few minutes." }); return; }
    const parsed = issueSchema.safeParse(req.body);
    if (!parsed.success) { invalid(res, parsed.error); return; }
    created.hit(key);
    await answer(res, await service.dispatch(undefined, parsed.data), 201);
  });
  router.get("/program", async (req, res) => { res.json(await service.view(programId(req))); });
  router.post("/program/passes", async (req, res) => {
    const parsed = issueSchema.safeParse(req.body);
    if (!parsed.success) { invalid(res, parsed.error); return; }
    await answer(res, await service.dispatch(programId(req) ?? "", parsed.data), 201);
  });
  router.post("/program/retry", async (req, res) => { await answer(res, await service.retry(programId(req)), 200); });
  router.get("/passes/:residentToken", async (req, res) => { res.json(await service.resident(String(req.params.residentToken))); });
  /** A QR that opens a page on another device: the household's own Lantern Pass, its letter, the Pass desk or the Pay cashier. */
  router.post("/handoff", async (req, res) => {
    const parsed = handoffSchema.safeParse(req.body);
    if (!parsed.success) { invalid(res, parsed.error); return; }
    const { target, residentToken, service: chosenService, continuation, returnView } = parsed.data;
    const base = (publicUrl ?? `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");
    const { passUrl, payUrl } = service.connections;
    let url: string;
    if (target === "checkout") {
      if (!residentToken || !chosenService || !continuation) throw new DispatchError(400, "Choose a household and funded support before opening checkout.");
      const resident = await service.resident(residentToken);
      if (resident.sources.pass !== "ok" || resident.sources.pay !== "ok") throw new DispatchError(503, "The pass and balance could not be confirmed. Try again before opening checkout.");
      if (resident.state !== "ready" || resident.pass?.status !== "active" || resident.pass.replaced) throw new DispatchError(409, "This household does not have an active, funded pass. Return to Government to check its dispatch.");
      const funds = resident.services.find(s => s.id === chosenService);
      if (!funds || funds.status !== "active" || !funds.validTo || Date.parse(funds.validTo) <= now() || (funds.available ?? 0) <= 0) throw new DispatchError(409, "That support is not available to spend. Choose another funded service.");
      if (!payUrl) throw new DispatchError(503, "Lantern Pay is not connected.");
      // Only a pass code, service category and browser-local bookmark cross to Pay. Never send a PIN or program credential.
      const fragment = new URLSearchParams({ dispatch_code: resident.pass.shortCode, category: categoryOf(chosenService), continuation });
      if (returnView === "resident") fragment.set("return_view", "resident");
      url = `${payUrl.replace(/\/$/, "")}/#${fragment}`;
    } else if (target === "claim") url = await service.claimUrl(residentToken);
    else if (target === "letter") {
      if (!(await service.residentExists(residentToken))) throw new DispatchError(404, "This household pass link is not recognised.");
      url = `${base}/dispatch/pass/${residentToken}`;
    } else {
      const site = target === "desk" ? passUrl && `${passUrl.replace(/\/$/, "")}/desk` : payUrl && `${payUrl.replace(/\/$/, "")}/`;
      if (!site) throw new DispatchError(503, `${target === "desk" ? "Lantern Pass" : "Lantern Pay"} is not connected.`);
      url = site;
    }
    url = handoff(url);
    res.json({ url, qrSvg: await QRCode.toString(url, { type: "svg", margin: 4, errorCorrectionLevel: "M" }) });
  });
  router.use((error: unknown, _req: Request, res: Response, next: express.NextFunction) => {
    if (error instanceof DispatchError) { res.status(error.status).json({ error: error.message, ...error.body }); return; }
    if (error instanceof PersistError) { res.status(503).json({ error: "Dispatch records could not be saved or read. Try again in a moment." }); return; }
    next(error);
  });
  return router;
}
