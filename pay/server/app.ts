import cookieParser from "cookie-parser";
import express, { type NextFunction, type Request, type Response } from "express";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { durableMiddleware, sha256, type Persister } from "./durable.js";
import type { Gate } from "./gate.js";
import { CATEGORIES, CATEGORY_ERROR, Ledger, LedgerError, type ChargeRequest, type LedgerState } from "./ledger.js";
import type { Category } from "./types.js";
import type { MockPassService } from "./passClient.js";
import { loadSeed, PAY_ROOT } from "./seed.js";

export interface AppOptions {
  ledger: Ledger;
  mock: MockPassService;
  serviceSecret?: string;
  seedDir?: string;
  merchantPasscode?: string;
  govPasscode?: string;
  secureCookies?: boolean;
  staticDir?: string;
  /** Trusted App destination, never supplied by a checkout URL. */
  dispatchUrl?: string;
  deskUrl?: string;
  /** Shared access gate; it runs before every page, asset and API route. */
  gate?: Gate;
  /** Sign-in sessions; persisted with the ledger in durable mode. */
  sessions?: SessionStore;
  /** Durable mode: every API response waits for its ledger change to commit. */
  persister?: Persister<PayState>;
}

type MerchantSession = { role: "merchant"; merchant_id: string; cashier: string };
type GovSession = { role: "gov"; officer: string };
type StoredSession = (MerchantSession | GovSession) & { at: number };

/** Everything Pay persists: the ledger plus signed-in cashier and officer sessions. */
export interface PayState {
  ledger: LedgerState;
  sessions: [string, StoredSession][];
}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/** Sessions keyed by a hash of the cookie value, so stored state never holds a usable token. */
export class SessionStore {
  private map = new Map<string, StoredSession>();
  constructor(private now: () => number = () => Date.now()) {}
  create(s: MerchantSession | GovSession): string {
    const token = randomBytes(24).toString("base64url");
    this.map.set(sha256(token), { ...s, at: this.now() });
    return token;
  }
  get(token: string | undefined): MerchantSession | GovSession | undefined {
    if (!token) return undefined;
    const s = this.map.get(sha256(token));
    if (!s || this.now() - s.at > SESSION_TTL_MS) return undefined;
    return s;
  }
  delete(token: string | undefined) {
    if (token) this.map.delete(sha256(token));
  }
  clear() {
    this.map.clear();
  }
  export(): [string, StoredSession][] {
    const now = this.now();
    return [...this.map.entries()].filter(([, s]) => now - s.at <= SESSION_TTL_MS);
  }
  import(entries: [string, StoredSession][]) {
    this.map = new Map(entries ?? []);
  }
}
type GovLookup = { id: string; token: string; household_id: string; first_name: string; at: number };

export const M_COOKIE = "lp_merchant";
export const G_COOKIE = "lp_gov";

function safeEq(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function cleanName(v: unknown, max = 40): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/[^\p{L}\p{N} .'-]/gu, "").trim().slice(0, max);
  return s.length ? s : null;
}

export function reseed(opts: Pick<AppOptions, "ledger" | "mock" | "seedDir">) {
  const { seed, sources } = loadSeed(opts.seedDir);
  opts.ledger.load(seed);
  opts.mock.load(seed);
  return sources;
}

export function createApp(opts: AppOptions) {
  const { ledger, mock } = opts;
  const merchantPasscode = opts.merchantPasscode ?? "2468";
  const govPasscode = opts.govPasscode ?? "1357";
  const sessions = opts.sessions ?? new SessionStore();
  const lookups = new Map<string, GovLookup>();
  const LOOKUP_TTL = 60 * 60 * 1000;
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  if (opts.gate) app.use(opts.gate.middleware);
  // Program ledger reads are POSTs (they carry household ids) but never change state, so they must not write a new ledger version.
  const readOnlyPost = new Set(["/api/internal/dispatch/ledger"]);
  if (opts.persister) {
    app.use(
      durableMiddleware(opts.persister as Persister<unknown>, {
        autoDirty: (path, method, status) => !["GET", "HEAD", "OPTIONS"].includes(method) && status < 500 && !readOnlyPost.has(path),
      }),
    );
  }
  app.use(express.json({ limit: "64kb" }));
  app.use(cookieParser());
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Permissions-Policy", "camera=(self), microphone=(), geolocation=()");
    next();
  });

  const cookieOpts = { httpOnly: true, sameSite: "strict" as const, secure: opts.secureCookies ?? false, path: "/", maxAge: 12 * 60 * 60 * 1000 };

  function newSession(s: MerchantSession | GovSession) {
    return sessions.create(s);
  }

  function merchantOnly(req: Request, res: Response, next: NextFunction) {
    const s = sessions.get(req.cookies?.[M_COOKIE]);
    if (!s || s.role !== "merchant") return res.status(401).json({ error: "merchant_login_required", message: "Please sign in as a cashier." });
    res.locals.m = s;
    next();
  }
  function govOnly(req: Request, res: Response, next: NextFunction) {
    const s = sessions.get(req.cookies?.[G_COOKIE]);
    if (!s || s.role !== "gov") return res.status(401).json({ error: "gov_login_required", message: "Please sign in as a program officer." });
    res.locals.g = s;
    res.locals.gtoken = req.cookies?.[G_COOKIE];
    next();
  }
  function serviceOnly(req: Request, res: Response, next: NextFunction) {
    const secret = opts.serviceSecret;
    const got = req.get("x-lantern-service-secret") ?? "";
    if (!secret) return res.status(503).json({ error: "service_secret_not_configured" });
    if (!safeEq(got, secret)) return res.status(401).json({ error: "bad_service_secret" });
    next();
  }

  // -------------------------------------------------------------- health / admin
  app.get("/healthz", (_req, res) => {
    res.json({
      ok: true,
      service: "lantern-pay",
      invariant_ok: ledger.totals().invariant_ok,
      storage: opts.persister ? (opts.persister.healthy ? "durable" : "unavailable") : "memory",
    });
  });
  app.post("/api/admin/reset", serviceOnly, (_req, res) => {
    if (opts.persister) {
      return res.status(409).json({ error: "reset_disabled", message: "This ledger is durable; resetting it would delete issued allowances and transactions." });
    }
    sessions.clear();
    const sources = reseed(opts);
    res.json({ ok: true, sources: Object.fromEntries(Object.entries(sources).map(([k, v]) => [k, v.includes("seed-stub") ? "stub" : "story/data"])), ...ledger.totals() });
  });
  app.use("/api/internal", serviceOnly);
  // Emergency dispatch (App): fund a newly issued household's allowances, idempotently.
  app.post("/api/internal/dispatch/fund", (req, res, next) => {
    try {
      const b = req.body ?? {};
      res.json(
        ledger.dispatchFund({
          program_id: b.program_id,
          household_id: b.household_id,
          allocations: Array.isArray(b.allocations) ? b.allocations.map((a: { category?: unknown; amount_cents?: unknown }) => ({ category: a?.category, amount_cents: a?.amount_cents })) : b.allocations,
          officer: typeof b.officer === "string" ? b.officer : undefined,
          reason: typeof b.reason === "string" ? b.reason : undefined,
        }),
      );
    } catch (e) {
      next(e);
    }
  });
  // Program ledger: balances and service use for a set of dispatched households.
  app.post("/api/internal/dispatch/ledger", (req, res) => {
    const ids = Array.isArray(req.body?.household_ids) ? req.body.household_ids.filter((x: unknown): x is string => typeof x === "string").slice(0, 1000) : [];
    res.setHeader("cache-control", "no-store");
    res.json(ledger.dispatchLedger(ids));
  });
  app.use("/api/ledger", serviceOnly);
  app.get("/api/ledger/households/:id/allowances", (req, res) => {
    res.json(ledger.householdView(String(req.params.id)));
  });

  // -------------------------------------------------------------- merchant
  app.get("/api/dispatch/journey", (_req, res) => {
    res.json({ returnUrl: opts.dispatchUrl ?? null, deskReturnUrl: opts.deskUrl ?? null });
  });
  app.get("/api/merchant/merchants", (_req, res) => {
    res.json({
      merchants: [...ledger.merchants.values()].map((m) => ({ merchant_id: m.merchant_id, name: m.name, store: m.store, category: m.category })),
    });
  });
  app.post("/api/merchant/login", (req, res) => {
    const { merchant_id, passcode } = req.body ?? {};
    const cashier = cleanName(req.body?.cashier);
    const m = typeof merchant_id === "string" ? ledger.merchants.get(merchant_id) : undefined;
    if (!m || !cashier || typeof passcode !== "string" || !safeEq(passcode, merchantPasscode)) {
      return res.status(401).json({ error: "bad_login", message: "That store, name or passcode didn't match. Please check and try again." });
    }
    res.cookie(M_COOKIE, newSession({ role: "merchant", merchant_id: m.merchant_id, cashier }), cookieOpts);
    res.json({ merchant_id: m.merchant_id, name: m.name, store: m.store, category: m.category, cashier });
  });
  app.post("/api/merchant/logout", (req, res) => {
    sessions.delete(req.cookies?.[M_COOKIE]);
    res.clearCookie(M_COOKIE, { path: "/" });
    res.json({ ok: true });
  });
  app.use("/api/merchant", merchantOnly);
  app.get("/api/merchant/me", (_req, res) => {
    const s = res.locals.m as MerchantSession;
    const m = ledger.merchant(s.merchant_id);
    res.json({ merchant_id: m.merchant_id, name: m.name, store: m.store, category: m.category, status: m.status, cashier: s.cashier, cap_cents: ledger.cap(m.category) });
  });
  app.post("/api/merchant/scan", async (req, res, next) => {
    try {
      const s = res.locals.m as MerchantSession;
      const expectedCode = req.body?.expected_code;
      if (expectedCode !== undefined && typeof expectedCode !== "string") {
        throw new LedgerError(400, "invalid_journey_pass", "Return to the household letter and open checkout again.");
      }
      res.json(await ledger.scan(s, String(req.body?.code ?? ""), expectedCode));
    } catch (e) {
      next(e);
    }
  });
  app.post("/api/merchant/charge", async (req, res, next) => {
    try {
      const s = res.locals.m as MerchantSession;
      const b = req.body ?? {};
      const body: ChargeRequest = {
        redemption_context_id: String(b.redemption_context_id ?? ""),
        total_cents: b.total_cents,
        idempotency_key: b.idempotency_key,
        pin: typeof b.pin === "string" ? b.pin : "",
        use_available: b.use_available === true,
      };
      res.json(await ledger.charge(s, body));
    } catch (e) {
      next(e);
    }
  });
  app.post("/api/merchant/void", (req, res, next) => {
    try {
      res.json(ledger.void(res.locals.m as MerchantSession, String(req.body?.redemption_id ?? "")));
    } catch (e) {
      next(e);
    }
  });
  app.get("/api/merchant/scan/:id", (req, res, next) => {
    try {
      res.setHeader("cache-control", "no-store");
      res.json(ledger.contextView(res.locals.m as MerchantSession, String(req.params.id)));
    } catch (e) {
      next(e);
    }
  });
  app.get("/api/merchant/payable", (_req, res) => {
    const s = res.locals.m as MerchantSession;
    res.json(ledger.payableFor(s.merchant_id));
  });
  app.get("/api/merchant/transactions", (_req, res) => {
    const s = res.locals.m as MerchantSession;
    res.json({ transactions: ledger.transactionsFor(s.merchant_id) });
  });

  // -------------------------------------------------------------- government
  app.post("/api/gov/login", (req, res) => {
    const officer = cleanName(req.body?.officer);
    const passcode = req.body?.passcode;
    if (!officer || typeof passcode !== "string" || !safeEq(passcode, govPasscode)) {
      return res.status(401).json({ error: "bad_login", message: "That name or passcode didn't match. Please try again." });
    }
    res.cookie(G_COOKIE, newSession({ role: "gov", officer }), cookieOpts);
    res.json({ officer });
  });
  app.post("/api/gov/logout", (req, res) => {
    sessions.delete(req.cookies?.[G_COOKIE]);
    res.clearCookie(G_COOKIE, { path: "/" });
    res.json({ ok: true });
  });
  app.use("/api/gov", govOnly);
  app.get("/api/gov/me", (_req, res) => res.json({ officer: (res.locals.g as GovSession).officer }));
  app.get("/api/gov/summary", (_req, res) => res.json(ledger.summary()));
  app.get("/api/gov/allowances", (_req, res) => res.json({ allowances: ledger.allowanceList() }));
  app.get("/api/gov/flags", (_req, res) => res.json({ flags: ledger.flags.slice().reverse() }));
  app.post("/api/gov/flags/:id/review", (req, res, next) => {
    try {
      res.json(ledger.reviewFlag(String(req.params.id)));
    } catch (e) {
      next(e);
    }
  });
  app.get("/api/gov/feed", (req, res) => {
    if (!(req.get("accept") ?? "").includes("text/event-stream")) {
      return res.json({ items: ledger.feed(50) });
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
    res.write(`retry: 3000\nevent: hello\ndata: {}\n\n`);
    const onFeed = (item: unknown) => res.write(`event: redemption\ndata: ${JSON.stringify(item)}\n\n`);
    const onChange = (c: unknown) => res.write(`event: change\ndata: ${JSON.stringify(c)}\n\n`);
    const onFlag = (f: unknown) => res.write(`event: flag\ndata: ${JSON.stringify(f)}\n\n`);
    ledger.events.on("feed", onFeed);
    ledger.events.on("change", onChange);
    ledger.events.on("flag", onFlag);
    const ping = setInterval(() => res.write(`: ping\n\n`), 15000);
    req.on("close", () => {
      clearInterval(ping);
      ledger.events.off("feed", onFeed);
      ledger.events.off("change", onChange);
      ledger.events.off("flag", onFlag);
    });
  });
  // Look up one pass by its QR or short code, then add simulated funds to it.
  function lookupFor(req: Request, res: Response): GovLookup {
    const l = lookups.get(String(req.params.id ?? req.body?.lookup_id ?? ""));
    if (!l || l.token !== res.locals.gtoken || Date.now() - l.at > LOOKUP_TTL) {
      throw new LedgerError(404, "lookup_expired", "Look up the pass again.");
    }
    return l;
  }
  app.post("/api/gov/lookup", async (req, res, next) => {
    try {
      const r = await ledger.resolvePass(String(req.body?.code ?? ""));
      if (!r) return res.status(404).json({ error: "unknown_pass", message: "We couldn't find that pass. Check the code and try again." });
      const l: GovLookup = { id: randomBytes(12).toString("base64url"), token: res.locals.gtoken, household_id: r.household_id, first_name: r.first_name, at: Date.now() };
      lookups.set(l.id, l);
      res.json({ lookup_id: l.id, first_name: l.first_name, pass_status: r.status, tier: r.tier, ...ledger.passView(r.household_id) });
    } catch (e) {
      next(e);
    }
  });
  app.get("/api/gov/lookup/:id", (req, res, next) => {
    try {
      const l = lookupFor(req, res);
      res.setHeader("cache-control", "no-store");
      res.json({ lookup_id: l.id, first_name: l.first_name, ...ledger.passView(l.household_id) });
    } catch (e) {
      next(e);
    }
  });
  app.post("/api/gov/fund", (req, res, next) => {
    try {
      const b = req.body ?? {};
      let household_id: string;
      let category = b.category as Category;
      if (typeof b.allowance_id === "string" && b.allowance_id) {
        const a = ledger.allowances.get(b.allowance_id);
        if (!a) throw new LedgerError(404, "not_found", "Allowance not found");
        household_id = a.household_id;
        category = (b.category ?? a.category) as Category;
      } else {
        household_id = lookupFor(req, res).household_id;
      }
      if (!CATEGORIES.includes(category)) throw new LedgerError(400, "bad_category", CATEGORY_ERROR);
      const result = ledger.fund({
        household_id,
        category,
        amount_cents: b.amount_cents,
        idempotency_key: b.idempotency_key,
        officer: (res.locals.g as GovSession).officer,
        reason: typeof b.reason === "string" ? b.reason : undefined,
        confirm_duplicate: b.confirm_duplicate === true,
      });
      const { household_id: _h, ...funding } = result.funding;
      res.status(result.replayed ? 200 : 201).json({ ...result, funding, totals: ledger.totals() });
    } catch (e) {
      next(e);
    }
  });
  app.get("/api/gov/fundings", (_req, res) => res.json({ fundings: ledger.fundingLog() }));
  app.get("/api/gov/settlement", (_req, res) => res.json({ batches: ledger.batchesView() }));
  app.post("/api/gov/settlement/run", (_req, res) => res.json({ created: ledger.runSettlement(), batches: ledger.batchesView() }));
  app.post("/api/gov/settlement/:batchId/:action", (req, res, next) => {
    try {
      const action = String(req.params.action);
      if (action !== "approve" && action !== "pay") return res.status(404).json({ error: "not_found" });
      res.json(ledger.settlementAction(String(req.params.batchId), action));
    } catch (e) {
      next(e);
    }
  });
  app.post("/api/gov/merchants/:id/pause", (req, res, next) => {
    try {
      res.json(ledger.pauseMerchant(String(req.params.id), req.body?.paused !== false));
    } catch (e) {
      next(e);
    }
  });
  app.post("/api/gov/allowances/:id/revoke", (req, res, next) => {
    try {
      res.json(ledger.revokeAllowance(String(req.params.id)));
    } catch (e) {
      next(e);
    }
  });
  app.get("/api/gov/export.csv", (_req, res) => {
    res.setHeader("content-type", "text/csv; charset=utf-8");
    res.setHeader("content-disposition", `attachment; filename="lantern-pay-redemptions-simulated.csv"`);
    res.send(ledger.exportCsv());
  });

  app.use("/api", (_req, res) => res.status(404).json({ error: "not_found" }));

  // -------------------------------------------------------------- static web app
  const staticDir = opts.staticDir ?? join(PAY_ROOT, "dist/web");
  if (existsSync(staticDir)) {
    app.use(express.static(staticDir, { index: false, maxAge: "1h" }));
    app.use((req, res, next) => {
      if (req.method !== "GET") return next();
      res.setHeader("cache-control", "no-cache");
      res.sendFile("index.html", { root: staticDir });
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof LedgerError) return res.status(err.status).json({ error: err.code, message: err.message });
    console.error(err);
    res.status(500).json({ error: "server_error", message: "Something went wrong. Please try again." });
  });

  return app;
}
