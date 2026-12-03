// Demo dispatch passes held in this App's memory, so government, resident and provider screens can run on
// different devices. Everything is synthetic: no resident lookup, messages, Lantern Pass or Pay records, or money.
import express, { type Request, type Response } from "express";
import { randomBytes, randomInt } from "node:crypto";
import QRCode from "qrcode";
import { z } from "zod";
import { allHouseholds, allocation, money, PROGRAM_HEADER, SCAN_PREFIX, services, total, type Service } from "../shared/dispatch-model.js";
import { createLimiter } from "./security.js";

// Programs created per connection per 10 minutes. Generous because demo rooms often share one network address; the program cap bounds memory.
export const DISPATCH_LIMITS = { programs: 500, passesPerProgram: 15, eventsPerProgram: 500, ttlMs: 48 * 60 * 60_000, programsPerConnection: 120 };
export { PROGRAM_HEADER, SCAN_PREFIX };
const CODE_ALPHABET = "ACDEFGHJKMNPQRTUVWXY3479";
const serviceIds = services.map(s => s.id) as [Service, ...Service[]];
const token = () => randomBytes(18).toString("base64url");
const tokenPattern = /^[A-Za-z0-9_-]{20,40}$/;

type DispatchPass = {
  householdId: string; firstName: string; code: string; residentToken: string; scanToken: string;
  delivery: "digital" | "assisted"; issuedAt: string; amounts: Record<Service, number>;
};
type DispatchEvent = { id: string; code: string; service: Service; provider: string; amount: number; at: string };
type Program = { id: string; touchedAt: number; passes: DispatchPass[]; events: DispatchEvent[] };
type Found = { program: Program; pass: DispatchPass };

export type ServiceBalance = { id: Service; label: string; provider: string; allocated: number; spent: number; available: number };
export type ProgramView = {
  passes: { householdId: string; firstName: string; code: string; delivery: DispatchPass["delivery"]; issuedAt: string; residentToken: string; services: ServiceBalance[] }[];
  events: (Omit<DispatchEvent, "id"> & { serviceLabel: string })[];
  totals: { issued: number; spent: number; available: number; byService: Omit<ServiceBalance, "provider">[] };
};
export type ResidentView = {
  householdId: string; firstName: string; code: string; delivery: DispatchPass["delivery"]; issuedAt: string;
  services: ServiceBalance[]; events: { provider: string; serviceLabel: string; amount: number; at: string }[]; qrSvg: string;
};
export type ScanView = { code: string; service: Service; serviceLabel: string; provider: string; allocated: number; available: number };

const issueSchema = z.object({
  days: z.number().int().min(1).max(7),
  delivery: z.enum(["digital", "assisted"]),
  households: z.array(z.object({ householdId: z.string().max(20), services: z.array(z.enum(serviceIds)).max(serviceIds.length) }))
    .min(1).max(DISPATCH_LIMITS.passesPerProgram),
});
const scanSchema = z.object({ value: z.string().trim().min(4).max(120), service: z.enum(serviceIds) });
const redeemSchema = scanSchema.extend({ amount: z.string().trim(), holderConfirmed: z.boolean().optional() });
const handoffSchema = z.object({ target: z.enum(["provider", "pass"]), residentToken: z.string().max(60).optional() });

class DispatchError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function createDispatchStore({ now = Date.now }: { now?: () => number } = {}) {
  const programs = new Map<string, Program>();
  const byResident = new Map<string, Found>();
  const byScan = new Map<string, Found>();
  const byCode = new Map<string, Found>();
  const forget = (program: Program) => {
    programs.delete(program.id);
    for (const pass of program.passes) { byResident.delete(pass.residentToken); byScan.delete(pass.scanToken); byCode.delete(pass.code); }
  };
  const sweep = () => { for (const program of [...programs.values()]) if (program.touchedAt + DISPATCH_LIMITS.ttlMs < now()) forget(program); };
  const live = (found: Found | undefined) => found && programs.get(found.program.id) === found.program && found.program.touchedAt + DISPATCH_LIMITS.ttlMs >= now() ? found : undefined;
  const spent = (program: Program, pass: DispatchPass, service: Service) =>
    program.events.filter(e => e.code === pass.code && e.service === service).reduce((sum, e) => sum + e.amount, 0);
  const balance = (program: Program, pass: DispatchPass, service: typeof services[number]): ServiceBalance => {
    const used = spent(program, pass, service.id);
    return { id: service.id, label: service.label, provider: service.provider, allocated: pass.amounts[service.id], spent: used, available: pass.amounts[service.id] - used };
  };
  const funded = (program: Program, pass: DispatchPass) => services.filter(s => pass.amounts[s.id] > 0).map(s => balance(program, pass, s));
  const newCode = (householdId: string) => {
    for (;;) {
      const suffix = Array.from({ length: 4 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
      const code = `DEMO-${householdId}-${suffix}`;
      if (!byCode.has(code)) return code;
    }
  };
  /** Accepts a scanned QR value or a typed pass code, in any case and spacing. */
  const lookup = (value: string) => {
    const trimmed = value.trim();
    if (trimmed.startsWith(SCAN_PREFIX)) return live(byScan.get(trimmed.slice(SCAN_PREFIX.length)));
    const typed = trimmed.toUpperCase().replace(/\s+/g, "");
    return live(byCode.get(typed.startsWith("DEMO-") ? typed : `DEMO-${typed}`));
  };
  const program = (id: string | undefined) => {
    const found = id && tokenPattern.test(id) ? programs.get(id) : undefined;
    if (!found || found.touchedAt + DISPATCH_LIMITS.ttlMs < now()) throw new DispatchError(404, "This demo program has ended. Start a new dispatch.");
    found.touchedAt = now();
    return found;
  };
  return {
    size: () => programs.size,
    createProgram() {
      sweep();
      while (programs.size >= DISPATCH_LIMITS.programs) forget([...programs.values()].reduce((a, b) => a.touchedAt <= b.touchedAt ? a : b));
      const created: Program = { id: token(), touchedAt: now(), passes: [], events: [] };
      programs.set(created.id, created);
      return created.id;
    },
    deleteProgram(id: string | undefined) { forget(program(id)); },
    view(id: string | undefined): ProgramView {
      const p = program(id);
      const byService = services.map(s => {
        const issued = p.passes.reduce((sum, pass) => sum + pass.amounts[s.id], 0);
        const used = p.passes.reduce((sum, pass) => sum + spent(p, pass, s.id), 0);
        return { id: s.id, label: s.label, allocated: issued, spent: used, available: issued - used };
      });
      const issued = byService.reduce((sum, s) => sum + s.allocated, 0);
      const used = byService.reduce((sum, s) => sum + s.spent, 0);
      return {
        passes: p.passes.map(pass => ({ householdId: pass.householdId, firstName: pass.firstName, code: pass.code, delivery: pass.delivery, issuedAt: pass.issuedAt, residentToken: pass.residentToken, services: funded(p, pass) })),
        events: p.events.map(({ id: _id, ...e }) => ({ ...e, serviceLabel: services.find(s => s.id === e.service)!.label })),
        totals: { issued, spent: used, available: issued - used, byService },
      };
    },
    issue(id: string | undefined, input: z.infer<typeof issueSchema>) {
      const p = program(id);
      const ids = input.households.map(h => h.householdId);
      if (new Set(ids).size !== ids.length || ids.some(h => p.passes.some(pass => pass.householdId === h))) throw new DispatchError(409, "A selected household already has a demo pass.");
      if (p.passes.length + ids.length > DISPATCH_LIMITS.passesPerProgram) throw new DispatchError(400, `A demo program holds at most ${DISPATCH_LIMITS.passesPerProgram} passes. Reset the demo to start again.`);
      // Amounts are always recomputed here from the synthetic profile; the browser never sets them.
      const drafts = input.households.map(h => {
        const household = allHouseholds.find(candidate => candidate.id === h.householdId);
        if (!household) throw new DispatchError(400, "Unknown synthetic household.");
        const amounts = allocation(household, input.days, h.services);
        if (total(amounts) <= 0) throw new DispatchError(400, "Every selected household needs at least one funded service.");
        return { household, amounts };
      });
      const issuedAt = new Date(now()).toISOString();
      for (const { household, amounts } of drafts) {
        const pass: DispatchPass = { householdId: household.id, firstName: household.firstName, code: newCode(household.id), residentToken: token(), scanToken: token(), delivery: input.delivery, issuedAt, amounts };
        p.passes.push(pass);
        const found = { program: p, pass };
        byResident.set(pass.residentToken, found); byScan.set(pass.scanToken, found); byCode.set(pass.code, found);
      }
      return drafts.length;
    },
    async resident(residentToken: string): Promise<ResidentView> {
      const found = live(byResident.get(residentToken));
      if (!found) throw new DispatchError(404, "This demo pass is not available. It may have been reset or expired.");
      const { program: p, pass } = found;
      return {
        householdId: pass.householdId, firstName: pass.firstName, code: pass.code, delivery: pass.delivery, issuedAt: pass.issuedAt,
        services: funded(p, pass),
        events: p.events.filter(e => e.code === pass.code).map(e => ({ provider: e.provider, serviceLabel: services.find(s => s.id === e.service)!.label, amount: e.amount, at: e.at })),
        qrSvg: await QRCode.toString(SCAN_PREFIX + pass.scanToken, { type: "svg", margin: 4, errorCorrectionLevel: "M" }),
      };
    },
    /** Providers see only the pass reference and the one service they offer: no name, needs or location. */
    scan(value: string, service: Service): ScanView | undefined {
      const found = lookup(value);
      if (!found) return undefined;
      const b = balance(found.program, found.pass, services.find(s => s.id === service)!);
      return { code: found.pass.code, service, serviceLabel: b.label, provider: b.provider, allocated: b.allocated, available: b.available };
    },
    redeem(value: string, service: Service, dollars: string, holderConfirmed: boolean | undefined) {
      const found = lookup(value);
      if (!found) return undefined;
      if (holderConfirmed !== true) throw new DispatchError(400, "Confirm the pass holder is present before recording a service.");
      if (!/^\d{1,6}(?:\.\d{1,2})?$/.test(dollars)) throw new DispatchError(400, "Enter a positive amount with up to two decimal places.");
      const amount = Math.round(Number(dollars) * 100);
      if (amount <= 0) throw new DispatchError(400, "Enter an amount greater than zero.");
      const { program: p, pass } = found;
      const s = services.find(candidate => candidate.id === service)!;
      const available = pass.amounts[service] - spent(p, pass, service);
      if (pass.amounts[service] <= 0) throw new DispatchError(400, `This demo pass has no ${s.label.toLowerCase()} support.`);
      if (amount > available) throw new DispatchError(400, `Not recorded. Only ${money(available)} is available for this service.`);
      if (p.events.length >= DISPATCH_LIMITS.eventsPerProgram) throw new DispatchError(400, "This demo program has reached its event limit. Reset the demo to start again.");
      p.events.push({ id: token(), code: pass.code, service, provider: s.provider, amount, at: new Date(now()).toISOString() });
      p.touchedAt = now();
      return this.scan(value, service)!;
    },
    residentExists: (residentToken: string) => !!live(byResident.get(residentToken)),
  };
}

export function createDispatchRouter({ store = createDispatchStore(), publicUrl, handoff = url => url, now = Date.now }: {
  store?: ReturnType<typeof createDispatchStore>; publicUrl?: string;
  /** Lets the access gate attach a short-lived grant to links opened on another device. */
  handoff?: (url: string) => string; now?: () => number;
} = {}) {
  const router = express.Router();
  const created = createLimiter({ limit: DISPATCH_LIMITS.programsPerConnection, windowMs: 10 * 60_000, now });
  const misses = createLimiter({ limit: 30, windowMs: 10 * 60_000, now });
  const programId = (req: Request) => req.get(PROGRAM_HEADER);
  const invalid = (res: Response, error: z.ZodError) => res.status(400).json({ error: error.issues[0]?.message ?? "Invalid demo request." });
  const missed = (req: Request, res: Response) => {
    misses.hit(req.ip ?? "unknown");
    res.status(404).json({ error: "No demo pass matches this code. Check the code, or scan the QR again." });
  };
  const limited = (req: Request, res: Response) => {
    const wait = misses.retryAfter(req.ip ?? "unknown");
    if (wait) res.set("Retry-After", String(wait)).status(429).json({ error: "Too many unknown codes. Wait a few minutes, then try again." });
    return wait > 0;
  };

  router.post("/programs", (req, res) => {
    const key = req.ip ?? "unknown";
    const wait = created.retryAfter(key);
    if (wait) { res.set("Retry-After", String(wait)).status(429).json({ error: "Too many demo programs from this connection. Wait a few minutes." }); return; }
    created.hit(key);
    res.status(201).json({ programId: store.createProgram() });
  });
  router.get("/program", (req, res) => { res.json(store.view(programId(req))); });
  router.delete("/program", (req, res) => { store.deleteProgram(programId(req)); res.status(204).end(); });
  router.post("/program/passes", (req, res) => {
    const parsed = issueSchema.safeParse(req.body);
    if (!parsed.success) { invalid(res, parsed.error); return; }
    const count = store.issue(programId(req), parsed.data);
    res.status(201).json({ issued: count, program: store.view(programId(req)) });
  });
  router.get("/passes/:residentToken", async (req, res) => {
    res.json(await store.resident(String(req.params.residentToken)));
  });
  router.post("/scan", (req, res) => {
    if (limited(req, res)) return;
    const parsed = scanSchema.safeParse(req.body);
    if (!parsed.success) { invalid(res, parsed.error); return; }
    const found = store.scan(parsed.data.value, parsed.data.service);
    if (!found) { missed(req, res); return; }
    res.json(found);
  });
  router.post("/redeem", (req, res) => {
    if (limited(req, res)) return;
    const parsed = redeemSchema.safeParse(req.body);
    if (!parsed.success) { invalid(res, parsed.error); return; }
    const result = store.redeem(parsed.data.value, parsed.data.service, parsed.data.amount, parsed.data.holderConfirmed);
    if (!result) { missed(req, res); return; }
    res.status(201).json(result);
  });
  /** A QR that opens the provider scanner or a resident pass on another device; it carries no pass balance or scan token. */
  router.post("/handoff", async (req, res) => {
    const parsed = handoffSchema.safeParse(req.body);
    if (!parsed.success) { invalid(res, parsed.error); return; }
    const { target, residentToken } = parsed.data;
    if (target === "pass" && !(residentToken && store.residentExists(residentToken))) { res.status(404).json({ error: "This demo pass is not available." }); return; }
    const base = (publicUrl ?? `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");
    const url = handoff(target === "provider" ? `${base}/dispatch/provider` : `${base}/dispatch/pass/${residentToken}`);
    res.json({ url, qrSvg: await QRCode.toString(url, { type: "svg", margin: 4, errorCorrectionLevel: "M" }) });
  });
  router.use((error: unknown, _req: Request, res: Response, next: express.NextFunction) => {
    if (error instanceof DispatchError) { res.status(error.status).json({ error: error.message }); return; }
    next(error);
  });
  return router;
}
