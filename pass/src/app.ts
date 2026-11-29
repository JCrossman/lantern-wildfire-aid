import express, { type NextFunction, type Request, type Response, type Router } from "express";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import QRCode from "qrcode";
import { createLimiter, isGuess, LOGIN_FAILURE_LIMIT, LOGIN_WINDOW_MS, passcodeMatches } from "./security.js";
import { PassStore } from "./store.js";
import { roles, type Allowance, type Household, type Role, type Service, type Tier } from "./types.js";

interface Session { householdId?: string; role?: Role; readOnly?: boolean; passId?: string; expires: number }
interface InstallTransfer { householdId: string; passId: string; expires: number }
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
}
const roleService: Record<Role, Service> = { reception: "lodging", food: "food", funding: "funding", pharmacy: "pharmacy", tracing: "safe_checkin" };
const text = (value: unknown, max = 160): value is string => typeof value === "string" && value.length > 0 && value.length <= max;
const isRole = (value: unknown): value is Role => roles.some(role => role === value);
const isTier = (value: unknown): value is Tier => ["guest", "signed_in", "desk_verified"].includes(String(value));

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
  const installLifetime = 5 * 60000;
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
  function session(req: Request) {
    const token = req.headers.cookie?.split(";").map(c => c.trim()).find(c => c.startsWith("lantern_pass_session="))?.slice("lantern_pass_session=".length);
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
    return !!transfer && transfer.expires > store.now() && store.active(transfer.householdId)?.id === transfer.passId;
  }
  function transferFor(token: unknown) {
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
    const hash = createHash("sha256").update(token).digest("hex");
    const transfer = installTransfers.get(hash);
    if (currentTransfer(transfer)) return transfer;
    installTransfers.delete(hash);
    return undefined;
  }
  function transferCookie(req: Request) {
    return req.headers.cookie?.split(";").map(value => value.trim()).find(value => value.startsWith(`${installCookie}=`))?.slice(installCookie.length + 1);
  }
  function walletOwner(req: Request, householdId: string) {
    const transfer = installRequests.get(req);
    return owner(req, householdId) || (currentTransfer(transfer) && transfer.householdId === householdId);
  }
  function activePass(code: unknown, res: Response) {
    if (!text(code, 128)) { res.status(400).json({ error: "Enter the pass code." }); return; }
    const pass = store.find(code);
    if (!pass) { res.status(404).json({ error: "Pass not found. Check the code or ask reception for help." }); return; }
    if (store.status(pass) !== "active") { res.status(409).json({ error: `This pass is ${store.status(pass)}. Ask reception for help.`, status: store.status(pass) }); return; }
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
  app.post("/api/printed/unlock", (req, res) => {
    const pass = activePass(req.body.code, res);
    if (!pass) return;
    const result = store.verifyPin(pass.household_id, req.body.pin);
    if (!result.ok) { res.status(result.locked ? 429 : 401).json({ ...result, error: result.locked ? "Try again in 10 minutes, or ask reception for help." : "That PIN did not match. Try again." }); return; }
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
    const pass = activePass(req.body.code, res);
    if (!pass) return;
    const h = store.household(pass.household_id)!;
    store.log(h, role, `${role} desk (simulated)`, `${role[0].toUpperCase() + role.slice(1)} desk checked your pass.`);
    const view = store.scope(h, role);
    if (role === "reception") { res.json({ ...view, lodging: await lodging(h) }); return; }
    res.json(view);
  }));
  app.post("/api/desk/upgrade", (req, res) => {
    if (session(req)?.role !== "reception") { res.status(403).json({ error: "Only reception can verify a pass." }); return; }
    const pass = activePass(req.body.code, res);
    if (!pass) return;
    const h = store.household(pass.household_id)!;
    h.pass_tier = "desk_verified";
    pass.tier = "desk_verified";
    store.log(h, "reception", "Reception desk (simulated)", "Reception verified your pass. Your code and PIN stay the same.");
    res.json({ ok: true, tier: pass.tier, simulated: true });
  });
  app.post("/api/desk/claim", (req, res) => {
    const role = session(req)!.role!;
    const pass = activePass(req.body.code, res);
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
    if (!text(req.body.code, 128)) { res.status(400).json({ error: "A pass code is required." }); return; }
    const pass = store.find(req.body.code);
    if (!pass) { res.status(404).json({ error: "Pass not found." }); return; }
    const h = store.household(pass.household_id)!;
    store.log(h, "service", "Lantern service", "A service checked your pass.");
    res.json({ household_id: h.household_id, tier: pass.tier, status: store.status(pass), first_name: h.first_name, lang: h.lang });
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
    store.reset(); sessions.clear(); authCodes.clear(); accessTokens.clear(); ledgerCache.clear(); installTransfers.clear();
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
    for (const [hash, transfer] of installTransfers) if (!currentTransfer(transfer)) installTransfers.delete(hash);
    const token = randomBytes(32).toString("base64url");
    const transfer = { householdId: id, passId: pass.id, expires: store.now() + installLifetime };
    installTransfers.set(createHash("sha256").update(token).digest("hex"), transfer);
    // A fragment keeps the bearer out of HTTP request URLs and access logs.
    const installUrl = `${new URL("/wallet/install", passUrl).href}#${token}`;
    res.status(201).json({ install_url: installUrl, expires_at: new Date(transfer.expires).toISOString(), qr_svg: await QRCode.toString(installUrl, { type: "svg", margin: 4, errorCorrectionLevel: "M" }) });
  }));
  app.post("/api/wallet/install/exchange", (req, res) => {
    const token = req.body.token === undefined ? transferCookie(req) : req.body.token;
    const transfer = transferFor(token);
    if (!transfer) { res.status(410).json({ error: "This installation QR expired or the pass changed. Ask the owner to show a new installation QR." }); return; }
    if (!options.walletRouter?.availability?.().apple) { res.status(503).json({ error: "Apple Wallet is temporarily unavailable. Try again or use the web pass." }); return; }
    res.cookie(installCookie, token, { httpOnly: true, sameSite: "lax", secure: passUrl.startsWith("https:"), path: installCookiePath, maxAge: transfer.expires - store.now() });
    res.json({ expires_at: new Date(transfer.expires).toISOString() });
  });
  app.get("/api/wallet/install/apple.pkpass", (req, res, next) => {
    const transfer = transferFor(transferCookie(req));
    if (!transfer) {
      res.clearCookie(installCookie, { path: installCookiePath });
      res.redirect(303, "/wallet/install?expired=1"); return;
    }
    if (!options.walletRouter) { res.status(503).json({ error: "Apple Wallet is unavailable." }); return; }
    installRequests.set(req, transfer);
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
