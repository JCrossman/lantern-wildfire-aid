import express, { type NextFunction, type Request, type Response, type Router } from "express";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import QRCode from "qrcode";
import { LIVE_LIFETIME_MS, LiveCodes, liveCodeOf, type ConsumeResult } from "./rotation.js";
import { createLimiter, isGuess, LOGIN_FAILURE_LIMIT, LOGIN_WINDOW_MS, passcodeMatches } from "./security.js";
import { appendAccessGrant, type Gate } from "./gate.js";
import { PassStore } from "./store.js";
import { roles, type Allowance, type Household, type PassRecord, type Role, type Service, type Tier } from "./types.js";

interface Session { householdId?: string; role?: Role; readOnly?: boolean; passId?: string; expires: number }
/** A short-lived handoff from the owner's signed-in screen to one phone. claim holds the SHA-256 of the secret given to the one phone that opened it. */
interface InstallTransfer { householdId: string; passId: string; expires: number; handle: string; status: "waiting" | "opened" | "downloaded"; ended?: "replaced" | "cancelled"; claim?: string }
interface DeskCheck { householdId: string; passId: string; role: Role; desk: string; expires: number }
type Credential = "one_time" | "static_pin";
interface Options {
  store: PassStore;
  serviceSecret?: string;
  appUrl?: string;
  payUrl?: string;
  passUrl?: string;
  demoAuth?: boolean;
  /** Desk sign-in stays closed when this is not set. */
  deskPasscode?: string;
  seedDir?: string;
  fetcher?: typeof fetch;
  walletRouter?: Router & { availability?: () => { apple: boolean; google: boolean }; refreshPass?: (householdId: string) => Promise<unknown> };
  staticDir?: string;
  /** Shared access gate; mounted after the canonical-host guard and before every other route. */
  gate?: Gate;
}
const roleService: Record<Role, Service> = { reception: "lodging", food: "food", funding: "funding", pharmacy: "pharmacy", tracing: "safe_checkin" };
const text = (value: unknown, max = 160): value is string => typeof value === "string" && value.length > 0 && value.length <= max;
const isRole = (value: unknown): value is Role => roles.some(role => role === value);
/** Paths an issued Wallet pass needs without a browser: Apple's PassKit web service, the logo Google fetches, and the health probe. */
export const passGateExempt = (method: string, pathname: string) =>
  pathname.startsWith("/api/wallet/apple/v1/") || (method === "GET" && ["/api/wallet/availability", "/api/wallet/assets/logo.png"].includes(pathname));
const isTier = (value: unknown): value is Tier => ["guest", "signed_in", "desk_verified"].includes(String(value));
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const liveFailure: Record<Extract<ConsumeResult, { ok: false }>["reason"], [number, string]> = {
  unknown: [404, "This code was not found. Ask the holder to show the live code on their pass again."],
  expired: [410, "This code has expired. Ask the holder for the next code on their pass."],
  used: [409, "This code was already used. Ask the holder for the next code on their pass."],
  changed: [409, "This pass was replaced or closed. Ask reception for help."],
};
const holderCheck = { holder_check: "pin", error: "This is a printed, saved or Wallet pass. Ask the holder to enter their PIN." };

export function createApp(options: Options) {
  const app = express();
  const { store } = options;
  const sessions = new Map<string, Session>();
  const loginFailures = createLimiter({ limit: LOGIN_FAILURE_LIMIT, windowMs: LOGIN_WINDOW_MS, now: () => store.now() });
  const authCodes = new Map<string, { householdId: string; redirectUri: string; expires: number }>();
  const accessTokens = new Map<string, Session>();
  const installTransfers = new Map<string, InstallTransfer>();
  const installRequests = new WeakMap<Request, InstallTransfer>();
  const installCookie = "lantern_wallet_install";
  const installCookiePath = "/api/wallet/install";
  const installLifetime = 3 * 60000;
  const installClaimWindow = 2 * 60000;
  const live = new LiveCodes(() => store.now(), householdId => store.active(householdId)?.id);
  const deskChecks = new Map<string, DeskCheck>();
  const deskCheckLifetime = 10 * 60000;
  const ledgerCache = new Map<string, { allowances: Allowance[]; recent: unknown[]; refreshed_at: string }>();
  const passUrl = options.passUrl ?? "http://localhost:4002";
  const fetcher = options.fetcher ?? fetch;
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  if (process.env.NODE_ENV === "production" && process.env.PASS_URL) {
    const canonicalHost = new URL(process.env.PASS_URL).host;
    app.use((req, res, next) => {
      const healthCheck = req.method === "GET" && ["/healthz", "/api/wallet/availability"].includes(req.path);
      if (!healthCheck && req.get("host") !== canonicalHost) {
        res.status(421).set("Cache-Control", "no-store").json({ error: "Use the main Lantern Pass address." });
        return;
      }
      next();
    });
  }
  if (options.gate) app.use(options.gate.middleware);
  app.use(express.json({ limit: "16kb" }));
  app.use(express.urlencoded({ extended: false, limit: "16kb" }));
  app.use((req, res, next) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Permissions-Policy": "camera=(self), geolocation=()" });
    const origin = req.get("origin");
    if (origin && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      const allowed = new Set([new URL(passUrl).origin, `${req.protocol}://${req.get("host")}`]);
      if (!allowed.has(origin)) { res.status(403).json({ error: "This request must come from Lantern Pass." }); return; }
    }
    next();
  });
  function serviceAllowed(req: Request) {
    const supplied = req.get("x-lantern-service-secret");
    const expected = options.serviceSecret;
    return !!supplied && !!expected && Buffer.byteLength(supplied) === Buffer.byteLength(expected) && timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
  }
  function serviceOnly(req: Request, res: Response, next: NextFunction) {
    if (!options.serviceSecret) { res.status(503).json({ error: "Service authentication is not configured." }); return; }
    if (!serviceAllowed(req)) { res.status(401).json({ error: "Service authentication is required." }); return; }
    next();
  }
  function cookie(req: Request, name: string) {
    return req.headers.cookie?.split(";").map(c => c.trim()).find(c => c.startsWith(`${name}=`))?.slice(name.length + 1);
  }
  function session(req: Request) {
    const token = cookie(req, "lantern_pass_session");
    const current = token ? sessions.get(token) : undefined;
    if (current && current.expires > store.now()) return current;
    if (token) sessions.delete(token);
    return undefined;
  }
  function setSession(res: Response, value: Omit<Session, "expires">) {
    const token = randomBytes(32).toString("base64url");
    for (const [key, current] of sessions) if (current.expires <= store.now()) sessions.delete(key);
    sessions.set(token, { ...value, expires: store.now() + 12 * 3600000 });
    res.cookie("lantern_pass_session", token, { httpOnly: true, sameSite: "lax", secure: passUrl.startsWith("https:"), maxAge: 12 * 3600000, path: "/" });
  }
  function owner(req: Request, householdId: string, write = false) {
    const current = session(req);
    return serviceAllowed(req) || (current?.householdId === householdId && (!write || !current.readOnly) && (!current.readOnly || store.active(householdId)?.id === current.passId));
  }
  function currentTransfer(transfer: InstallTransfer | undefined): transfer is InstallTransfer {
    return !!transfer && !transfer.ended && transfer.expires > store.now() && store.active(transfer.householdId)?.id === transfer.passId;
  }
  function transferFor(token: unknown) {
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
    const transfer = installTransfers.get(digest(token));
    return currentTransfer(transfer) ? transfer : undefined;
  }
  function transferByHandle(handle: string) {
    for (const transfer of installTransfers.values()) if (transfer.handle === handle) return transfer;
    return undefined;
  }
  /** The transfer this phone claimed, if any. The cookie holds a claim secret, never the QR token. */
  function claimedTransfer(req: Request) {
    const secret = cookie(req, installCookie);
    if (!secret || !/^[A-Za-z0-9_-]{43}$/.test(secret)) return undefined;
    const claim = digest(secret);
    for (const transfer of installTransfers.values()) if (transfer.claim === claim) return currentTransfer(transfer) ? transfer : undefined;
    return undefined;
  }
  function walletOwner(req: Request, householdId: string) {
    const transfer = installRequests.get(req);
    return owner(req, householdId) || (currentTransfer(transfer) && !!transfer.claim && transfer.householdId === householdId);
  }
  function installOwner(req: Request, res: Response) {
    const transfer = typeof req.params.handle === "string" ? transferByHandle(req.params.handle) : undefined;
    const current = session(req);
    if (!transfer || current?.householdId !== transfer.householdId || current.readOnly) { res.status(404).json({ error: "This installation code has ended.", status: "expired" }); return; }
    return transfer;
  }
  function activePass(code: unknown, res: Response) {
    if (!text(code, 128)) { res.status(400).json({ error: "Enter the pass code." }); return; }
    const pass = store.find(code);
    if (!pass) { res.status(404).json({ error: "Pass not found. Check the code or ask reception for help." }); return; }
    if (store.status(pass) !== "active") { res.status(409).json({ error: `This pass is ${store.status(pass)}. Ask reception for help.`, status: store.status(pass) }); return; }
    return pass;
  }
  function pinFailure(res: Response, result: ReturnType<PassStore["verifyPin"]>) {
    res.status(result.locked ? 429 : 401).json({ ...result, error: result.locked ? "The PIN is paused for 10 minutes after 3 tries. Ask reception for help." : "That PIN did not match. Try again." });
  }
  /**
   * One rule for every place that releases support: a live code is used up here and now, or a static code
   * (printed, saved or Wallet) needs the holder's PIN. A static code alone never opens anything.
   */
  function present(req: Request, res: Response, consumer: string, where: string): { pass: PassRecord; credential: Credential; replay: boolean } | undefined {
    const code = req.body.code;
    if (!text(code, 128)) { res.status(400).json({ error: "Enter the pass code." }); return; }
    if (liveCodeOf(code)) {
      const used = live.consume(code, consumer, where);
      if (!used.ok) { const [status, error] = liveFailure[used.reason]; res.status(status).json({ error, code_status: used.reason }); return; }
      return { pass: store.active(used.householdId)!, credential: "one_time", replay: used.replay };
    }
    const pass = activePass(code, res);
    if (!pass) return;
    if (req.body.pin === undefined || req.body.pin === "") { res.status(428).json(holderCheck); return; }
    const result = store.verifyPin(pass.household_id, req.body.pin);
    if (!result.ok) { pinFailure(res, result); return; }
    return { pass, credential: "static_pin", replay: false };
  }
  function deskKey(req: Request) { return `desk:${digest(cookie(req, "lantern_pass_session") ?? "")}`; }
  function deskCheck(req: Request, res: Response) {
    const id = req.body.check_id;
    if (!text(id, 64)) { res.status(400).json({ error: "Check the pass first, then record support." }); return; }
    const check = deskChecks.get(id);
    if (!check || check.expires <= store.now() || check.desk !== deskKey(req) || check.role !== session(req)?.role) {
      deskChecks.delete(id);
      res.status(410).json({ error: "This check has ended. Check the pass again.", check: "expired" }); return;
    }
    const pass = store.active(check.householdId);
    if (pass?.id !== check.passId) { deskChecks.delete(id); res.status(409).json({ error: "This pass was replaced or closed. Ask reception for help." }); return; }
    return pass;
  }
  const wrap = (handler: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => { handler(req, res).catch(next); };
  async function neighbour(url: string): Promise<unknown> {
    if (!options.serviceSecret) throw new Error("Service secret is not configured");
    const response = await fetcher(url, { headers: { "x-lantern-service-secret": options.serviceSecret }, signal: AbortSignal.timeout(2000) });
    if (!response.ok) throw new Error(`Neighbour responded ${response.status}`);
    return response.json();
  }
  async function lodging(h: Household) {
    try {
      const value = await neighbour(`${options.appUrl ?? "http://localhost:4001"}/api/households/${encodeURIComponent(h.household_id)}/summary`);
      if (!value || typeof value !== "object" || !("lodging" in value) || !value.lodging || typeof value.lodging !== "object" || !("status" in value.lodging) || typeof value.lodging.status !== "string") throw new Error("Invalid lodging response");
      const slice = value.lodging;
      return { status: slice.status, ...("host_first_name" in slice && typeof slice.host_first_name === "string" ? { host_first_name: slice.host_first_name } : {}), source: "live" };
    } catch (error) {
      console.warn("Lantern Pass lodging unavailable:", error instanceof Error ? error.message : "Unknown upstream error");
      return { status: h.entitlements.find(e => e.service === "lodging")?.status ?? "not_eligible", source: "demo_fallback" };
    }
  }
  async function ledger(h: Household) {
    try {
      const value = await neighbour(`${options.payUrl ?? "http://localhost:4003"}/api/ledger/households/${encodeURIComponent(h.household_id)}/allowances`);
      if (!value || typeof value !== "object" || !("allowances" in value) || !Array.isArray(value.allowances)) throw new Error("Invalid ledger response");
      if (!value.allowances.every(a => a && typeof a === "object" && a.household_id === h.household_id && Number.isSafeInteger(a.amount_cents) && Number.isSafeInteger(a.remaining_cents) && a.remaining_cents >= 0 && a.remaining_cents <= a.amount_cents)) throw new Error("Invalid allowance values");
      const snapshot = { allowances: value.allowances as Allowance[], recent: "recent" in value && Array.isArray(value.recent) ? value.recent : [], refreshed_at: new Date(store.now()).toISOString() };
      ledgerCache.set(h.household_id, snapshot);
      return { ...snapshot, source: "live" };
    } catch (error) {
      console.warn("Lantern Pass ledger unavailable:", error instanceof Error ? error.message : "Unknown upstream error");
      const previous = ledgerCache.get(h.household_id);
      if (previous) return { ...previous, source: "stale" };
      const file = options.seedDir ? resolve(options.seedDir, "allowances.json") : "";
      const seeded: Allowance[] = file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
      const allowances = seeded.filter(a => a.household_id === h.household_id);
      if (!seeded.length && h.pass_tier !== "guest") allowances.push({ allowance_id: "illustrative-groceries", household_id: h.household_id, category: "groceries", amount_cents: 20000, remaining_cents: 20000, status: "active", valid_from: new Date(store.now()).toISOString(), valid_to: new Date(store.now() + 7 * 86400000).toISOString(), issued_by: "Government of Alberta (simulated)" });
      return { allowances, recent: [], source: "demo_fallback", refreshed_at: null };
    }
  }

  app.get("/healthz", (_req, res) => { res.json({ ok: true, service: "lantern-pass" }); });
  app.get("/favicon.ico", (_req, res) => { res.status(204).end(); });
  app.get("/api/config", (_req, res) => {
    const wallet = options.walletRouter?.availability?.();
    res.json({ simulated: true, demo_auth: options.demoAuth !== false, wallet_available: !!(wallet?.apple || wallet?.google), app_url: options.appUrl ?? "http://localhost:4001", pay_url: options.payUrl ?? "http://localhost:4003" });
  });
  app.get("/api/auth/identities", (_req, res) => {
    if (options.demoAuth === false) { res.status(503).json({ error: "Simulated sign-in is turned off." }); return; }
    res.json({ identities: store.state.identities, simulated: true });
  });
  app.post("/api/auth/demo", (req, res) => {
    if (options.demoAuth === false) { res.status(503).json({ error: "Simulated sign-in is turned off." }); return; }
    const identity = store.state.identities.find(i => i.identity_id === req.body.identity_id);
    if (!identity) { res.status(400).json({ error: "Choose a demo identity." }); return; }
    setSession(res, { householdId: identity.household_id });
    res.json({ household_id: identity.household_id, redirect: `/pass/${encodeURIComponent(identity.household_id)}`, simulated: true });
  });
  app.get("/api/auth/session", (req, res) => { res.json(session(req) ?? {}); });
  app.post("/api/auth/logout", (req, res) => {
    const token = req.headers.cookie?.split(";").map(c => c.trim()).find(c => c.startsWith("lantern_pass_session="))?.slice("lantern_pass_session=".length);
    if (token) sessions.delete(token);
    res.clearCookie("lantern_pass_session", { path: "/" });
    res.json({ ok: true });
  });
  app.get("/oidc/authorize", (req, res) => {
    if (options.demoAuth === false) { res.status(503).json({ error: "Simulated sign-in is turned off." }); return; }
    const redirectUri = String(req.query.redirect_uri ?? `${passUrl}/oidc/callback`);
    const allowed = [new URL("/oidc/callback", passUrl).href, ...(process.env.OIDC_REDIRECT_URIS?.split(",") ?? [])];
    if (!allowed.includes(redirectUri) || req.query.response_type !== "code") { res.status(400).json({ error: "Use response_type=code and a registered demo redirect URI." }); return; }
    const current = session(req);
    if (!current?.householdId || current.readOnly) { res.redirect(`/signin?return_to=${encodeURIComponent(req.originalUrl)}`); return; }
    const code = randomBytes(24).toString("base64url");
    authCodes.set(code, { householdId: current.householdId, redirectUri, expires: store.now() + 60000 });
    const target = new URL(redirectUri);
    target.searchParams.set("code", code);
    if (typeof req.query.state === "string") target.searchParams.set("state", req.query.state);
    res.redirect(target.href);
  });
  app.post("/oidc/token", (req, res) => {
    if (options.demoAuth === false) { res.status(503).json({ error: "Simulated sign-in is turned off." }); return; }
    const authorization = authCodes.get(req.body.code);
    if (!authorization || authorization.expires <= store.now() || req.body.grant_type !== "authorization_code" || authorization.redirectUri !== req.body.redirect_uri) { res.status(400).json({ error: "invalid_grant" }); return; }
    authCodes.delete(req.body.code);
    const accessToken = randomBytes(32).toString("base64url");
    accessTokens.set(accessToken, { householdId: authorization.householdId, expires: store.now() + 3600000 });
    res.json({ access_token: accessToken, token_type: "Bearer", expires_in: 3600, simulated: true });
  });
  app.get("/oidc/userinfo", (req, res) => {
    if (options.demoAuth === false) { res.status(503).json({ error: "Simulated sign-in is turned off." }); return; }
    const current = accessTokens.get(req.get("authorization")?.replace(/^Bearer /, "") ?? "");
    if (!current?.householdId || current.expires <= store.now()) { res.status(401).json({ error: "invalid_token" }); return; }
    const household = store.household(current.householdId)!;
    res.json({ sub: household.household_id, given_name: household.first_name, locale: household.lang, simulated: true });
  });
  app.get("/oidc/callback", (req, res) => {
    const current = session(req);
    if (!current?.householdId) { res.redirect("/signin"); return; }
    authCodes.delete(String(req.query.code));
    res.redirect(`/pass/${encodeURIComponent(current.householdId)}`);
  });

  app.post("/api/pass", (req, res) => {
    const { household_id, tier, pin } = req.body;
    if (!isTier(tier) || !text(pin, 4) || !/^\d{4}$/.test(pin)) { res.status(400).json({ error: "Choose a pass type and a 4-digit PIN." }); return; }
    let h = text(household_id) ? store.household(household_id) : undefined;
    const current = session(req);
    if (!household_id && tier === "guest") {
      if (!text(req.body.first_name, 60)) { res.status(400).json({ error: "Enter a first name for your guest pass." }); return; }
      h = { household_id: randomBytes(16).toString("hex"), first_name: req.body.first_name, lang: "en", size: 1, pets: 0, accessibility: [], region_from: "", region_to: null, pass_tier: "guest", entitlements: [{ service: "food", status: "ready", claimed_count: 0, consented_to_roles: ["food"] }, { service: "info", status: "ready", claimed_count: 0, consented_to_roles: [] }], medication_list: [], safe_checkin: { consented: false, audience: [], region: null }, activity_log: [] };
      store.state.households.push(h);
      setSession(res, { householdId: h.household_id });
    } else if (!h) { res.status(404).json({ error: "Household not found." }); return; }
    else if (!owner(req, h.household_id, true) && current?.role !== "reception") { res.status(403).json({ error: "Sign in to manage your own pass." }); return; }
    if (tier === "desk_verified" && current?.role !== "reception" && !serviceAllowed(req)) { res.status(403).json({ error: "Reception must verify this pass." }); return; }
    if (tier === "signed_in" && !store.state.identities.some(i => i.household_id === h.household_id) && !serviceAllowed(req)) { res.status(403).json({ error: "Use simulated sign-in or ask reception to verify your guest pass." }); return; }
    const pass = store.issue(h, tier, pin);
    res.status(201).json({ code: pass.code, short_code: pass.short_code, household_id: h.household_id, id: pass.id, tier: pass.tier });
  });
  app.post("/api/pass/:id/revoke", (req, res) => {
    const pass = store.state.passes.find(p => p.id === req.params.id || p.code === req.params.id);
    if (!pass) { res.status(404).json({ error: "Pass not found." }); return; }
    if (!owner(req, pass.household_id, true) && session(req)?.role !== "reception") { res.status(403).json({ error: "Sign in to close your pass." }); return; }
    pass.status = "revoked";
    store.log(store.household(pass.household_id)!, "holder", "Pass holder", "Closed this pass. It can no longer be used.");
    res.json({ ok: true });
  });
  app.get("/api/pass/:householdId", wrap(async (req, res) => {
    const id = String(req.params.householdId);
    if (!owner(req, id)) { res.status(401).json({ error: "Sign in to see your pass." }); return; }
    const h = store.household(id);
    if (!h) { res.status(404).json({ error: "Household not found." }); return; }
    const pass = store.active(id);
    const [funds, room] = await Promise.all([ledger(h), lodging(h)]);
    res.json({ household: h, pass: pass ?? null, qr_svg: pass ? await QRCode.toString(pass.code, { type: "svg", margin: 4, errorCorrectionLevel: "M" }) : null, ledger: funds, lodging: room, read_only: session(req)?.readOnly ?? false, simulated: true });
  }));
  // The holder asks for a fresh one-time code whenever they need to show it. Read-only printed-pass sessions may too:
  // they already proved the PIN.
  app.post("/api/pass/:householdId/use-code", wrap(async (req, res) => {
    const id = String(req.params.householdId);
    if (!owner(req, id)) { res.status(401).json({ error: "Sign in to see your pass." }); return; }
    const pass = store.active(id);
    if (!pass) { res.status(409).json({ error: "This pass is no longer active." }); return; }
    const issued = live.issue(id, pass.id);
    res.status(201).json({ code: issued.display, value: issued.value, handle: issued.handle, expires_at: new Date(issued.expires).toISOString(), lifetime_seconds: LIVE_LIFETIME_MS / 1000, qr_svg: await QRCode.toString(issued.value, { type: "svg", margin: 4, errorCorrectionLevel: "M" }) });
  }));
  app.get("/api/pass/:householdId/use-code/:handle", (req, res) => {
    const id = String(req.params.householdId);
    if (!owner(req, id)) { res.status(401).json({ error: "Sign in to see your pass." }); return; }
    const state = live.status(String(req.params.handle), id);
    if (!state) { res.status(404).json({ error: "This code is no longer available. Get the next code.", status: "expired" }); return; }
    res.json(state);
  });
  app.post("/api/printed/unlock", (req, res) => {
    const pass = activePass(req.body.code, res);
    if (!pass) return;
    const result = store.verifyPin(pass.household_id, req.body.pin);
    if (!result.ok) { pinFailure(res, result); return; }
    setSession(res, { householdId: pass.household_id, readOnly: true, passId: pass.id });
    store.log(store.household(pass.household_id)!, "holder", "Printed pass", "Opened the read-only pass using the PIN.");
    res.json({ ok: true, redirect: `/pass/${encodeURIComponent(pass.household_id)}` });
  });

  app.post("/api/desk/login", (req, res) => {
    if (options.demoAuth === false) { res.status(503).json({ error: "Simulated desk sign-in is turned off." }); return; }
    if (!options.deskPasscode) { res.status(503).json({ error: "Desk sign-in is not set up." }); return; }
    const address = req.ip ?? "unknown";
    const wait = loginFailures.retryAfter(address);
    if (wait) { res.set("Retry-After", String(wait)).status(429).json({ error: "Too many sign-in attempts. Wait 15 minutes and try again." }); return; }
    if (!isRole(req.body.role)) { res.status(400).json({ error: "Choose a desk role." }); return; }
    if (!passcodeMatches(req.body.passcode, options.deskPasscode)) {
      if (isGuess(req.body.passcode)) loginFailures.hit(address);
      res.status(401).json({ error: "That desk passcode did not match. Try again." }); return;
    }
    setSession(res, { role: req.body.role });
    res.json({ role: req.body.role, simulated: true });
  });
  app.use("/api/desk", (req, res, next) => {
    const current = session(req);
    if (!current?.role) { res.status(401).json({ error: "Sign in to your desk first." }); return; }
    if (req.body.role !== current.role) { res.status(403).json({ error: "Your desk cannot use another role." }); return; }
    next();
  });
  app.post("/api/desk/verify", wrap(async (req, res) => {
    const role = session(req)!.role!;
    const desk = deskKey(req);
    const presented = present(req, res, desk, `${role} desk`);
    if (!presented) return;
    const { pass, credential, replay } = presented;
    const h = store.household(pass.household_id)!;
    if (!replay) store.log(h, role, `${role} desk (simulated)`, `${role[0].toUpperCase() + role.slice(1)} desk checked your pass.`);
    for (const [key, check] of deskChecks) if (check.expires <= store.now()) deskChecks.delete(key);
    const checkId = randomBytes(18).toString("base64url");
    const expires = store.now() + deskCheckLifetime;
    deskChecks.set(checkId, { householdId: h.household_id, passId: pass.id, role, desk, expires });
    const check = { check_id: checkId, check_expires_at: new Date(expires).toISOString(), credential };
    const view = store.scope(h, role);
    if (role === "reception") { res.json({ ...view, lodging: await lodging(h), ...check }); return; }
    res.json({ ...view, ...check });
  }));
  app.post("/api/desk/upgrade", (req, res) => {
    if (session(req)?.role !== "reception") { res.status(403).json({ error: "Only reception can verify a pass." }); return; }
    const pass = deskCheck(req, res);
    if (!pass) return;
    const h = store.household(pass.household_id)!;
    h.pass_tier = "desk_verified";
    pass.tier = "desk_verified";
    store.log(h, "reception", "Reception desk (simulated)", "Reception verified your pass. Your code and PIN stay the same.");
    res.json({ ok: true, tier: pass.tier, simulated: true });
  });
  app.post("/api/desk/claim", (req, res) => {
    const role = session(req)!.role!;
    const pass = deskCheck(req, res);
    if (!pass) return;
    const item = roleService[role];
    if (req.body.item !== item) { res.status(403).json({ error: "This item belongs to another desk." }); return; }
    const h = store.household(pass.household_id)!;
    const entitlement = h.entitlements.find(e => e.service === item);
    if (!entitlement || entitlement.status === "not_eligible" || (role === "funding" && pass.tier === "guest")) { res.status(403).json({ error: "This support is not allocated. Ask reception for help." }); return; }
    if ((role === "pharmacy" && !entitlement.consented_to_roles.includes(role)) || (role === "tracing" && !h.safe_checkin.consented)) { res.status(403).json({ error: "The holder has not agreed to share this information." }); return; }
    const key = `${h.household_id}:${item}`;
    if (store.state.claims.includes(key) || entitlement.claimed_count > 0) { res.status(409).json({ error: "This support has already been recorded. No second claim was made." }); return; }
    store.state.claims.push(key);
    entitlement.claimed_count++;
    entitlement.status = "done";
    store.log(h, role, `${role} desk (simulated)`, `${role[0].toUpperCase() + role.slice(1)} desk recorded ${item.replaceAll("_", " ")} support.`);
    res.json({ ok: true, item, claimed_count: entitlement.claimed_count });
  });

  app.use("/api/internal", serviceOnly);
  app.post("/api/internal/resolve", (req, res) => {
    const { code, purpose = "redeem", consumer } = req.body;
    if (!text(code, 128)) { res.status(400).json({ error: "A pass code is required." }); return; }
    if (purpose !== "redeem" && purpose !== "lookup") { res.status(400).json({ error: "purpose must be redeem or lookup." }); return; }
    const reply = (pass: PassRecord, credential: Credential | "static", extra: Record<string, unknown> = {}) => {
      const h = store.household(pass.household_id)!;
      if (!extra.replay) store.log(h, "service", "Lantern service", purpose === "lookup" ? "A program officer looked up your pass." : "A service checked your pass.");
      res.json({ household_id: h.household_id, tier: pass.tier, status: store.status(pass), first_name: h.first_name, lang: h.lang, credential, ...extra });
    };
    // Program officers look a pass up to help the holder; a lookup never releases support, so it never uses up a live code.
    if (purpose === "lookup") {
      if (liveCodeOf(code)) {
        const seen = live.peek(code);
        if (!seen) { res.status(404).json({ error: "Pass not found.", code_status: "unknown" }); return; }
        reply(store.active(seen.householdId)!, "one_time", { code_status: seen.status }); return;
      }
      const pass = store.find(code);
      if (!pass) { res.status(404).json({ error: "Pass not found." }); return; }
      reply(pass, "static"); return;
    }
    const who = `svc:${text(consumer, 120) ? consumer : "service"}`;
    if (liveCodeOf(code)) {
      const used = live.consume(code, who, "service");
      if (!used.ok) { const [status, error] = liveFailure[used.reason]; res.status(status).json({ error, code_status: used.reason }); return; }
      reply(store.active(used.householdId)!, "one_time", { replay: used.replay }); return;
    }
    const pass = store.find(code);
    if (!pass) { res.status(404).json({ error: "Pass not found." }); return; }
    if (store.status(pass) !== "active") { reply(pass, "static"); return; }
    if (req.body.pin === undefined || req.body.pin === "") { res.status(428).json(holderCheck); return; }
    const result = store.verifyPin(pass.household_id, req.body.pin);
    if (!result.ok) { pinFailure(res, result); return; }
    reply(pass, "static_pin");
  });
  app.post("/api/internal/verify-pin", (req, res) => {
    if (!text(req.body.household_id)) { res.status(400).json({ error: "A household reference is required." }); return; }
    res.json(store.verifyPin(req.body.household_id, req.body.pin));
  });
  app.get("/api/internal/households/:id/summary", wrap(async (req, res) => {
    const h = store.household(String(req.params.id));
    if (!h) { res.status(404).json({ error: "Household not found." }); return; }
    res.json({ household_id: h.household_id, first_name: h.first_name, size: h.size, pets: h.pets, accessibility: h.accessibility, lodging: await lodging(h) });
  }));
  app.post("/api/internal/activity", (req, res) => {
    const { household_id, role, actor, what } = req.body;
    if (!text(household_id) || !text(role, 40) || !text(actor, 100) || !text(what, 500)) { res.status(400).json({ error: "Provide household_id, role, actor and what." }); return; }
    const h = store.household(household_id);
    if (!h) { res.status(404).json({ error: "Household not found." }); return; }
    store.log(h, role, actor, what);
    res.status(201).json({ ok: true });
  });
  app.post("/api/admin/reset", serviceOnly, (_req, res) => {
    store.reset(); sessions.clear(); authCodes.clear(); accessTokens.clear(); ledgerCache.clear(); installTransfers.clear(); live.clear(); deskChecks.clear();
    res.json({ ok: true, simulated: true });
  });
  app.post("/api/wallet/install-transfers", wrap(async (req, res) => {
    const id = req.body.household_id;
    const current = session(req);
    if (!text(id) || current?.householdId !== id || current.readOnly) {
      res.status(403).json({ error: "Sign in as the pass owner to create an installation QR." }); return;
    }
    const pass = store.active(id);
    if (!pass) { res.status(409).json({ error: "This pass is no longer active." }); return; }
    if (!options.walletRouter?.availability?.().apple) {
      res.status(503).json({ error: "Apple Wallet is unavailable. Your web and printed pass still work." }); return;
    }
    for (const [hash, transfer] of installTransfers) {
      if (transfer.expires + installLifetime <= store.now()) installTransfers.delete(hash);
      else if (transfer.householdId === id && !transfer.ended) transfer.ended = "replaced";
    }
    const token = randomBytes(32).toString("base64url");
    const transfer: InstallTransfer = { householdId: id, passId: pass.id, expires: store.now() + installLifetime, handle: randomBytes(16).toString("base64url"), status: "waiting" };
    installTransfers.set(digest(token), transfer);
    // A fragment keeps the bearer out of HTTP request URLs, access logs and link previews.
    const plainInstallUrl = `${new URL("/wallet/install", passUrl).href}#${token}`;
    // The phone has no access cookie yet: a grant valid as long as the code lets it through the gate once.
    const installUrl = options.gate ? appendAccessGrant(plainInstallUrl, options.gate.issueGrant(plainInstallUrl, installLifetime / 1000)) : plainInstallUrl;
    res.status(201).json({ install_url: installUrl, handle: transfer.handle, expires_at: new Date(transfer.expires).toISOString(), qr_svg: await QRCode.toString(installUrl, { type: "svg", margin: 4, errorCorrectionLevel: "M" }) });
  }));
  // Owner-only progress for the computer that shows the code. It never reveals the token or the phone.
  app.get("/api/wallet/install-transfers/:handle", (req, res) => {
    const transfer = installOwner(req, res);
    if (!transfer) return;
    const status = transfer.ended ?? (currentTransfer(transfer) ? transfer.status : "expired");
    res.json({ status, expires_at: new Date(transfer.expires).toISOString() });
  });
  app.post("/api/wallet/install-transfers/:handle/cancel", (req, res) => {
    const transfer = installOwner(req, res);
    if (!transfer) return;
    // Cancel ends only an unclaimed code. A phone that already claimed it keeps its short window; closing the pass stops it.
    if (!transfer.claim) transfer.ended ??= "cancelled";
    res.json({ status: transfer.ended ?? (currentTransfer(transfer) ? transfer.status : "expired") });
  });
  // The first phone to open the link claims it; others get "used". Opening or previewing the link uses nothing:
  // the token is in the URL fragment and only the install page's script sends it here.
  app.post("/api/wallet/install/exchange", (req, res) => {
    const mine = claimedTransfer(req);
    const ok = (transfer: InstallTransfer) => res.json({ expires_at: new Date(transfer.expires).toISOString() });
    if (req.body.token === undefined) {
      if (mine) ok(mine);
      else res.status(410).json({ error: "This code expired. On your computer, select Add to Apple Wallet to show a new code.", status: "expired" });
      return;
    }
    const transfer = transferFor(req.body.token);
    if (!transfer) { res.status(410).json({ error: "This code expired. On your computer, select Add to Apple Wallet to show a new code.", status: "expired" }); return; }
    if (transfer === mine) { ok(transfer); return; }
    if (transfer.claim) { res.status(410).json({ error: "This code was already used on another phone. On your computer, select Add to Apple Wallet to show a new code.", status: "used" }); return; }
    if (!options.walletRouter?.availability?.().apple) { res.status(503).json({ error: "Apple Wallet is temporarily unavailable. Try again or use the web pass." }); return; }
    const secret = randomBytes(32).toString("base64url");
    transfer.claim = digest(secret);
    transfer.status = "opened";
    transfer.expires = Math.max(transfer.expires, store.now() + installClaimWindow);
    res.cookie(installCookie, secret, { httpOnly: true, sameSite: "lax", secure: passUrl.startsWith("https:"), path: installCookiePath, maxAge: transfer.expires - store.now() });
    ok(transfer);
  });
  app.get("/api/wallet/install/apple.pkpass", (req, res, next) => {
    const transfer = claimedTransfer(req);
    if (!transfer) {
      res.clearCookie(installCookie, { path: installCookiePath });
      res.redirect(303, "/wallet/install?expired=1"); return;
    }
    if (!options.walletRouter) { res.status(503).json({ error: "Apple Wallet is unavailable." }); return; }
    installRequests.set(req, transfer);
    res.on("finish", () => { if (res.statusCode === 200) transfer.status = "downloaded"; });
    req.url = `/apple/${encodeURIComponent(transfer.householdId)}.pkpass`;
    options.walletRouter(req, res, next);
  });
  if (options.walletRouter) {
    app.use("/api/wallet", options.walletRouter);
  } else {
    app.get("/api/wallet/availability", (_req, res) => { res.json({ apple: false, google: false, problems: [{ platform: "all", reason: "Wallet setup is in progress." }] }); });
    app.use("/api/wallet", (_req, res) => { res.status(503).json({ error: "Wallet setup is still in progress. Your web and printed pass work now.", configured: false }); });
  }
  app.use("/api", (_req, res) => { res.status(404).json({ error: "This endpoint was not found." }); });
  if (options.staticDir) {
    app.use(express.static(options.staticDir, { index: false }));
    app.get(["/", "/signin", "/pass/:householdId", "/p/:code", "/desk", "/scan", "/wallet/install"], (_req, res) => { res.sendFile(resolve(options.staticDir!, "index.html")); });
  }
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof SyntaxError) { res.status(400).json({ error: "Send valid JSON." }); return; }
    console.error("Lantern Pass request failed:", error.message);
    res.status(500).json({ error: "We could not finish that request. Try again or ask reception for help." });
  });
  return { app, lodging, ledger, owner, walletOwner, serviceOnly };
}
