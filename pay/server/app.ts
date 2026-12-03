import cookieParser from "cookie-parser";
import express, { type NextFunction, type Request, type Response } from "express";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Gate } from "./gate.js";
import { createLimiter, isGuess, LOGIN_FAILURE_LIMIT, LOGIN_WINDOW_MS, passcodeMatches } from "./security.js";
import { CATEGORIES, Ledger, LedgerError, type ChargeRequest } from "./ledger.js";
import type { Category } from "./types.js";
import type { MockPassService } from "./passClient.js";
import { loadSeed, PAY_ROOT } from "./seed.js";

export interface AppOptions {
  ledger: Ledger;
  mock: MockPassService;
  serviceSecret?: string;
  seedDir?: string;
  /** Cashier and officer sign-in stay closed when their passcode is not set. */
  merchantPasscode?: string;
  govPasscode?: string;
  secureCookies?: boolean;
  staticDir?: string;
  /** Shared access gate; it runs before every page, asset and API route. */
  gate?: Gate;
}

type MerchantSession = { role: "merchant"; merchant_id: string; cashier: string };
type GovSession = { role: "gov"; officer: string };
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
  const { merchantPasscode, govPasscode } = opts;
  // One counter for both sign-ins, so switching between them does not buy more guesses.
  const loginFailures = createLimiter({ limit: LOGIN_FAILURE_LIMIT, windowMs: LOGIN_WINDOW_MS });
  const sessions = new Map<string, MerchantSession | GovSession>();
  const lookups = new Map<string, GovLookup>();
  const LOOKUP_TTL = 60 * 60 * 1000;
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  if (opts.gate) app.use(opts.gate.middleware);
  app.use(express.json({ limit: "16kb" }));
  app.use(cookieParser());
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Permissions-Policy", "camera=(self), microphone=(), geolocation=()");
    next();
  });

  // Browser writes must come from Pay's own pages, so another site cannot spend a visitor's sign-in attempts.
  app.use((req, res, next) => {
    const origin = req.get("origin");
    if (origin && !["GET", "HEAD", "OPTIONS"].includes(req.method) && (!URL.canParse(origin) || new URL(origin).host !== req.get("host"))) {
      return res.status(403).json({ error: "cross_origin", message: "This action must start from Lantern Pay." });
    }
    next();
  });

  const cookieOpts = { httpOnly: true, sameSite: "strict" as const, secure: opts.secureCookies ?? false, path: "/", maxAge: 12 * 60 * 60 * 1000 };

  function newSession(s: MerchantSession | GovSession) {
    const token = randomBytes(24).toString("base64url");
    sessions.set(token, s);
    return token;
  }

  function merchantOnly(req: Request, res: Response, next: NextFunction) {
    const s = sessions.get(req.cookies?.[M_COOKIE] ?? "");
    if (!s || s.role !== "merchant") return res.status(401).json({ error: "merchant_login_required", message: "Please sign in as a cashier." });
    res.locals.m = s;
    next();
  }
  function govOnly(req: Request, res: Response, next: NextFunction) {
    const s = sessions.get(req.cookies?.[G_COOKIE] ?? "");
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

  function loginGate(req: Request, res: Response, next: NextFunction) {
    const wait = loginFailures.retryAfter(req.ip ?? "unknown");
    if (wait) return res.set("Retry-After", String(wait)).status(429).json({ error: "too_many_attempts", message: "Too many sign-in attempts. Please wait 15 minutes and try again." });
    next();
  }
  const notSetUp = { error: "login_not_configured", message: "Sign-in is not set up for this service." };

  // -------------------------------------------------------------- health / admin
  app.get("/healthz", (_req, res) => {
    res.json({ ok: true, service: "lantern-pay", invariant_ok: ledger.totals().invariant_ok });
  });
  app.post("/api/admin/reset", serviceOnly, (_req, res) => {
    sessions.clear();
    const sources = reseed(opts);
    res.json({ ok: true, sources: Object.fromEntries(Object.entries(sources).map(([k, v]) => [k, v.includes("seed-stub") ? "stub" : "story/data"])), ...ledger.totals() });
  });
  app.use("/api/internal", serviceOnly);
  app.use("/api/ledger", serviceOnly);
  app.get("/api/ledger/households/:id/allowances", (req, res) => {
    res.json(ledger.householdView(String(req.params.id)));
  });

  // -------------------------------------------------------------- merchant
  app.get("/api/merchant/merchants", (_req, res) => {
    res.json({
      merchants: [...ledger.merchants.values()].map((m) => ({ merchant_id: m.merchant_id, name: m.name, store: m.store, category: m.category })),
    });
  });
  app.post("/api/merchant/login", loginGate, (req, res) => {
    if (!merchantPasscode) return res.status(503).json(notSetUp);
    const { merchant_id, passcode } = req.body ?? {};
    const cashier = cleanName(req.body?.cashier);
    const m = typeof merchant_id === "string" ? ledger.merchants.get(merchant_id) : undefined;
    const right = passcodeMatches(passcode, merchantPasscode);
    if (!right && isGuess(passcode)) loginFailures.hit(req.ip ?? "unknown");
    if (!m || !cashier || !right) {
      return res.status(401).json({ error: "bad_login", message: "That store, name or passcode didn't match. Please check and try again." });
    }
    res.cookie(M_COOKIE, newSession({ role: "merchant", merchant_id: m.merchant_id, cashier }), cookieOpts);
    res.json({ merchant_id: m.merchant_id, name: m.name, store: m.store, category: m.category, cashier });
  });
  app.post("/api/merchant/logout", (req, res) => {
    sessions.delete(req.cookies?.[M_COOKIE] ?? "");
    res.clearCookie(M_COOKIE, { path: "/" });
    res.json({ ok: true });
  });
  app.use("/api/merchant", merchantOnly);
  app.get("/api/merchant/me", (_req, res) => {
    const s = res.locals.m as MerchantSession;
    const m = ledger.merchant(s.merchant_id);
    res.json({ merchant_id: m.merchant_id, name: m.name, store: m.store, category: m.category, status: m.status, cashier: s.cashier, cap_cents: ledger.cfg.perTxnCapCents });
  });
  app.post("/api/merchant/scan", async (req, res, next) => {
    try {
      const s = res.locals.m as MerchantSession;
      res.json(await ledger.scan(s, String(req.body?.code ?? ""), typeof req.body?.pin === "string" ? req.body.pin : undefined));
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
  app.post("/api/gov/login", loginGate, (req, res) => {
    if (!govPasscode) return res.status(503).json(notSetUp);
    const officer = cleanName(req.body?.officer);
    const passcode = req.body?.passcode;
    const right = passcodeMatches(passcode, govPasscode);
    if (!right && isGuess(passcode)) loginFailures.hit(req.ip ?? "unknown");
    if (!officer || !right) {
      return res.status(401).json({ error: "bad_login", message: "That name or passcode didn't match. Please try again." });
    }
    res.cookie(G_COOKIE, newSession({ role: "gov", officer }), cookieOpts);
    res.json({ officer });
  });
  app.post("/api/gov/logout", (req, res) => {
    sessions.delete(req.cookies?.[G_COOKIE] ?? "");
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
      if (!CATEGORIES.includes(category)) throw new LedgerError(400, "bad_category", "Choose groceries, pharmacy or fuel.");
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
