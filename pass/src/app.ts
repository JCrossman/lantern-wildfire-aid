import express, { type NextFunction, type Request, type Response, type Router } from "express";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import QRCode from "qrcode";
import { durableMiddleware, type Persister } from "./durable.js";
import type { PassDoc } from "./persistence.js";
import { appendAccessGrant, type Gate } from "./gate.js";
import { SessionStore, type Session } from "./sessions.js";
import { dispatchServices, PassStore, type DispatchService } from "./store.js";
import { roles, type Allowance, type Household, type Role, type Service, type Tier } from "./types.js";

/** A short-lived handoff from the owner's signed-in screen to one phone. claim holds the SHA-256 of the secret given to the one phone that opened it. */
interface InstallTransfer { householdId: string; passId: string; platform: WalletPlatform; expires: number; handle: string; status: "waiting" | "opened" | "downloaded"; ended?: "replaced" | "cancelled"; claim?: string }
type WalletPlatform = "apple" | "google";
interface Options {
  store: PassStore;
  serviceSecret?: string;
  appUrl?: string;
  payUrl?: string;
  passUrl?: string;
  demoAuth?: boolean;
  seedDir?: string;
  fetcher?: typeof fetch;
  walletRouter?: Router & { availability?: () => { apple: boolean; google: boolean }; refreshPass?: (householdId: string) => Promise<unknown> };
  staticDir?: string;
  /** Shared access gate; mounted after the canonical-host guard and before every other route. */
  gate?: Gate;
  /** Browser sessions; durable mode passes one that it persists. */
  sessions?: SessionStore;
  /** Durable mode: every API response waits until the state it reflects is committed. */
  durable?: Persister<PassDoc>;
}
/** Access needs a dispatch may share with a reception desk. Service-relevant only; medical details never reach Lantern Pass. */
export const dispatchAccessibility = ["Step-free access", "Assisted transport"] as const;
const dispatchHouseholdId = /^hh_d_[a-z0-9]{12,32}$/;
const programId = /^[A-Za-z0-9_-]{1,64}$/;
const isDispatchService = (value: unknown): value is DispatchService => dispatchServices.some(service => service === value);
const roleService: Record<Role, Service> = { reception: "lodging", food: "food", funding: "funding", pharmacy: "pharmacy", tracing: "safe_checkin" };
const text = (value: unknown, max = 160): value is string => typeof value === "string" && value.length > 0 && value.length <= max;
const isRole = (value: unknown): value is Role => roles.some(role => role === value);
/** Paths an issued Wallet pass needs without a browser: Apple's PassKit web service, the logo Google fetches, and the health probe. */
export const passGateExempt = (method: string, pathname: string) =>
  pathname.startsWith("/api/wallet/apple/v1/") || (method === "GET" && ["/api/wallet/availability", "/api/wallet/assets/logo.png"].includes(pathname));
const isTier = (value: unknown): value is Tier => ["guest", "signed_in", "desk_verified"].includes(String(value));

export function createApp(options: Options) {
  const app = express();
  const { store } = options;
  const sessions = options.sessions ?? new SessionStore();
  const authCodes = new Map<string, { householdId: string; redirectUri: string; expires: number }>();
  const accessTokens = new Map<string, Session>();
  const installTransfers = new Map<string, InstallTransfer>();
  const installRequests = new WeakMap<Request, InstallTransfer>();
  const installCookie = "lantern_wallet_install";
  const installCookiePath = "/api/wallet/install";
  const installLifetime = 3 * 60000;
  const installClaimWindow = 2 * 60000;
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
  // Read-only POSTs (the program office polls status) must not rewrite the document; real changes mark it through onChange.
  const readOnlyPost = new Set(["/api/internal/dispatch/status"]);
  if (options.durable) app.use(durableMiddleware(options.durable as Persister<unknown>, { autoDirty: (path, method, status) => !["GET", "HEAD", "OPTIONS"].includes(method) && status < 500 && !readOnlyPost.has(path) }));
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
    sessions.prune(store.now());
    sessions.set(token, { ...value, expires: store.now() + 12 * 3600000 });
    res.cookie("lantern_pass_session", token, { httpOnly: true, sameSite: "lax", secure: passUrl.startsWith("https:"), maxAge: 12 * 3600000, path: "/" });
  }
  function owner(req: Request, householdId: string, write = false) {
    const current = session(req);
    return serviceAllowed(req) || (current?.householdId === householdId && (!write || !current.readOnly) && (!current.readOnly || store.active(householdId)?.id === current.passId));
  }
  const digest = (value: string) => createHash("sha256").update(value).digest("hex");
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
    const secret = req.headers.cookie?.split(";").map(value => value.trim()).find(value => value.startsWith(`${installCookie}=`))?.slice(installCookie.length + 1);
    if (!secret || !/^[A-Za-z0-9_-]{43}$/.test(secret)) return undefined;
    const claim = digest(secret);
    for (const transfer of installTransfers.values()) if (transfer.claim === claim) return currentTransfer(transfer) ? transfer : undefined;
    return undefined;
  }
  function walletOwner(req: Request, householdId: string) {
    const transfer = installRequests.get(req);
    // A claimed phone may fetch only its own household's pass, and only for the Wallet it was issued for.
    return owner(req, householdId) || (currentTransfer(transfer) && !!transfer.claim && transfer.householdId === householdId && req.path.startsWith(`/${transfer.platform}/`));
  }
  const walletName = (platform: WalletPlatform) => platform === "google" ? "Google Wallet" : "Apple Wallet";
  const walletAvailable = (platform: WalletPlatform) => options.walletRouter?.availability?.()[platform] === true;
  /** Where to send a phone whose code ended. The Apple address is unchanged from the Apple-only release. */
  const installExpired = (platform: WalletPlatform) => platform === "google" ? "/wallet/install?expired=1&wallet=google" : "/wallet/install?expired=1";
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
  const wrap = (handler: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => { handler(req, res).catch(next); };
  async function neighbour(url: string): Promise<unknown> {
    if (!options.serviceSecret) throw new Error("Service secret is not configured");
    const response = await fetcher(url, { headers: { "x-lantern-service-secret": options.serviceSecret }, signal: AbortSignal.timeout(2000) });
    if (!response.ok) throw new Error(`Neighbour responded ${response.status}`);
    return response.json();
  }
  /** Lodging status. For a dispatched household it follows the funded lodging balance that Pine Lodge spends through Lantern Pay. */
  async function lodging(h: Household, funds?: Awaited<ReturnType<typeof ledger>>) {
    if (h.dispatch) {
      const entitlement = h.entitlements.find(e => e.service === "lodging");
      if (!entitlement) return { status: "not_eligible", source: "live" };
      const current = funds ?? await ledger(h);
      const lodgingFunds = current.allowances.filter(a => a.category === "lodging");
      const amount = lodgingFunds.reduce((sum, a) => sum + a.amount_cents, 0), remaining = lodgingFunds.reduce((sum, a) => sum + a.remaining_cents, 0);
      if (!lodgingFunds.length || current.source === "unavailable") return { status: entitlement.status, source: current.source === "live" ? "live" : "unavailable" };
      return { status: remaining === 0 ? "done" : remaining < amount ? "in_progress" : "ready", source: current.source };
    }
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
      // A dispatched household's funds exist only in the Lantern Pay ledger: never show example amounts for it.
      if (h.dispatch) return { allowances: [] as Allowance[], recent: [], source: "unavailable", refreshed_at: null };
      const file = options.seedDir ? resolve(options.seedDir, "allowances.json") : "";
      const seeded: Allowance[] = file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
      const allowances = seeded.filter(a => a.household_id === h.household_id);
      if (!seeded.length && h.pass_tier !== "guest") allowances.push({ allowance_id: "illustrative-groceries", household_id: h.household_id, category: "groceries", amount_cents: 20000, remaining_cents: 20000, status: "active", valid_from: new Date(store.now()).toISOString(), valid_to: new Date(store.now() + 7 * 86400000).toISOString(), issued_by: "Government of Alberta (simulated)" });
      return { allowances, recent: [], source: "demo_fallback", refreshed_at: null };
    }
  }

  app.get("/healthz", (_req, res) => {
    const durable = options.durable;
    res.status(durable && !durable.healthy ? 503 : 200).json({ ok: !durable || durable.healthy, service: "lantern-pass", storage: durable ? durable.store.kind : "file" });
  });
  app.get("/favicon.ico", (_req, res) => { res.status(204).end(); });
  app.get("/api/config", (_req, res) => {
    const wallet = options.walletRouter?.availability?.();
    res.json({ simulated: true, demo_auth: options.demoAuth !== false, wallet_available: !!(wallet?.apple || wallet?.google), app_url: options.appUrl ?? "http://localhost:4001", pay_url: options.payUrl ?? "http://localhost:4003" });
  });
  app.get("/api/auth/identities", (_req, res) => {
    if (options.demoAuth === false) { res.status(503).json({ error: "Simulated sign-in is turned off." }); return; }
    res.json({ identities: store.state.identities.map(identity => identity.identity_id === "id_priya" && identity.household_id === "hh_marguerite"
      ? { ...identity, display_name: "Marguerite" } : identity), simulated: true });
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
    if (tier === "signed_in" && !h.dispatch && !store.state.identities.some(i => i.household_id === h.household_id) && !serviceAllowed(req)) { res.status(403).json({ error: "Use simulated sign-in or ask reception to verify your guest pass." }); return; }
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
    const funds = await ledger(h);
    const room = await lodging(h, funds);
    res.json({ household: h, pass: pass ?? null, qr_svg: pass ? await QRCode.toString(pass.code, { type: "svg", margin: 4, errorCorrectionLevel: "M" }) : null, ledger: funds, lodging: room, read_only: session(req)?.readOnly ?? false, simulated: true });
  }));
  app.get("/api/pass/:householdId/letter", wrap(async (req, res) => {
    res.set("Cache-Control", "no-store");
    const id = String(req.params.householdId);
    // A letter can reopen the full holder session, so PIN-only read access must not grant it.
    if (!owner(req, id, true)) { res.status(403).json({ error: "Open the original household letter to continue." }); return; }
    if (!store.household(id)?.dispatch) { res.status(404).json({ error: "This pass has no dispatch letter." }); return; }
    try {
      const base = options.appUrl ?? "http://localhost:4001";
      const value = await neighbour(`${base}/api/internal/dispatch/households/${encodeURIComponent(id)}/letter`);
      if (!value || typeof value !== "object" || !("householdId" in value) || value.householdId !== id || !("residentToken" in value) || typeof value.residentToken !== "string" || !/^[A-Za-z0-9_-]{20,40}$/.test(value.residentToken)) throw new Error("Invalid household letter response");
      let url = new URL(`/dispatch/pass/${value.residentToken}?next=checkout`, base).href;
      if (options.gate) url = appendAccessGrant(url, options.gate.issueGrant(url, 600));
      res.json({ url });
    } catch (error) {
      console.warn("Lantern Pass household letter unavailable:", error instanceof Error ? error.message : "Unknown upstream error");
      res.status(503).json({ error: "Your household letter could not be opened. Try again, or use the letter you received. Your pass and funds are unchanged." });
    }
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

  // A dispatched household opens its pass from the link in its household letter (delivery is simulated). The secret is in the
  // URL fragment, so it never appears in request URLs or logs; only this page's script sends it here.
  app.post("/api/claim", (req, res) => {
    const h = typeof req.body.secret === "string" ? store.claim(req.body.secret) : undefined;
    if (!h) { res.status(410).json({ error: "This link no longer opens a pass. The pass may be closed or expired. Ask reception for help.", status: "expired" }); return; }
    setSession(res, { householdId: h.household_id });
    store.log(h, "holder", "Pass holder", "Opened the pass from the household letter link.");
    res.json({ household_id: h.household_id, redirect: `/pass/${encodeURIComponent(h.household_id)}` });
  });
  app.post("/api/desk/login", (req, res) => {
    if (options.demoAuth === false) { res.status(503).json({ error: "Simulated desk sign-in is turned off." }); return; }
    if (!isRole(req.body.role)) { res.status(400).json({ error: "Choose a desk role." }); return; }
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
    const item = roleService[role];
    let checkout: { url: string; category: string } | undefined;
    if (h.dispatch && isDispatchService(item) && h.entitlements.some(e => e.service === item && e.status !== "not_eligible")) {
      const destination = new URL(options.payUrl ?? "http://localhost:4003");
      destination.hash = new URLSearchParams({ dispatch_code: pass.short_code, category: item, continuation: randomBytes(16).toString("hex"), return_view: "desk" }).toString();
      const url = destination.href;
      checkout = { category: item, url: options.gate ? appendAccessGrant(url, options.gate.issueGrant(url, 600)) : url };
    }
    res.json({ ...view, ...(role === "reception" ? { lodging: await lodging(h) } : {}), ...(checkout ? { checkout } : {}) });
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
    if (h.dispatch && entitlement && isDispatchService(item)) { res.status(409).json({ error: "This support is funded. The partner records it at checkout with Lantern Pay, so the household balance updates. No desk claim was made." }); return; }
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
  // Government emergency dispatch issues one pass per synthetic household. Idempotent on household_id: a retry with the same
  // details returns the existing pass without changing its PIN; different details are refused.
  app.post("/api/internal/dispatch/households", (req, res) => {
    const b = req.body ?? {};
    const services: unknown[] = Array.isArray(b.services) ? b.services : [];
    const accessibility: unknown[] = Array.isArray(b.accessibility) ? b.accessibility : [];
    const valid = dispatchHouseholdId.test(String(b.household_id)) && programId.test(String(b.program_id)) && text(b.program_name, 120) && text(b.first_name, 60)
      && (b.lang === "en" || b.lang === "fr") && Number.isInteger(b.size) && b.size >= 1 && b.size <= 20 && Number.isInteger(b.pets) && b.pets >= 0 && b.pets <= 10
      && text(b.region_from, 120) && services.length >= 1 && services.length <= dispatchServices.length && services.every(isDispatchService) && new Set(services).size === services.length
      && accessibility.length <= dispatchAccessibility.length && accessibility.every(a => dispatchAccessibility.some(allowed => allowed === a)) && new Set(accessibility).size === accessibility.length
      && typeof b.pin === "string" && /^\d{4}$/.test(b.pin) && typeof b.claim_secret === "string" && /^[A-Za-z0-9_-]{43}$/.test(b.claim_secret);
    if (!valid) { res.status(400).json({ error: "Provide a dispatch household id, program, first name, language, size, pets, region, funded services, non-medical access needs, a 4-digit PIN and a claim secret." }); return; }
    const result = store.dispatchHousehold({ household_id: b.household_id, program_id: b.program_id, program_name: b.program_name, first_name: b.first_name, lang: b.lang, size: b.size, pets: b.pets, accessibility: accessibility as string[], region_from: b.region_from, services: services as DispatchService[], pin: b.pin, claim_secret: b.claim_secret });
    if ("conflict" in result) { res.status(409).json({ error: result.conflict, code: "idempotency_conflict" }); return; }
    const { pass } = result;
    res.status(result.replayed ? 200 : 201).json({ status: "issued", replayed: result.replayed, household_id: result.household.household_id, pass: { id: pass.id, code: pass.code, short_code: pass.short_code, expires_at: pass.expires_at, tier: pass.tier, status: store.status(pass) } });
  });
  // What a program office may see: pass state, desk support status and service scan events. Never medical details or location.
  app.post("/api/internal/dispatch/status", (req, res) => {
    const ids: unknown[] = Array.isArray(req.body?.household_ids) ? req.body.household_ids : [];
    if (!ids.length || ids.length > 1000 || !ids.every(id => typeof id === "string" && dispatchHouseholdId.test(id))) { res.status(400).json({ error: "Provide 1 to 1000 dispatch household ids." }); return; }
    res.json({ households: (ids as string[]).map(id => store.dispatchStatus(id)) });
  });
  app.post("/api/admin/reset", serviceOnly, (_req, res) => {
    if (options.durable) { res.status(409).json({ error: "Reset is disabled while Lantern Pass keeps durable records. Issued passes are never wiped automatically." }); return; }
    store.reset(); sessions.clear(); authCodes.clear(); accessTokens.clear(); ledgerCache.clear(); installTransfers.clear();
    res.json({ ok: true, simulated: true });
  });
  app.post("/api/wallet/install-transfers", wrap(async (req, res) => {
    const id = req.body.household_id;
    const current = session(req);
    if (!text(id) || current?.householdId !== id || current.readOnly) {
      res.status(403).json({ error: "Sign in as the pass owner to create an installation QR." }); return;
    }
    const platform = req.body.platform ?? "apple";
    if (platform !== "apple" && platform !== "google") { res.status(400).json({ error: "Choose Apple Wallet or Google Wallet." }); return; }
    const pass = store.active(id);
    if (!pass) { res.status(409).json({ error: "This pass is no longer active." }); return; }
    if (!walletAvailable(platform)) {
      res.status(503).json({ error: `${walletName(platform)} is unavailable. Your web and printed pass still work.` }); return;
    }
    // One live code per household, whichever Wallet it is for.
    for (const [hash, transfer] of installTransfers) {
      if (transfer.expires + installLifetime <= store.now()) installTransfers.delete(hash);
      else if (transfer.householdId === id && !transfer.ended) transfer.ended = "replaced";
    }
    const token = randomBytes(32).toString("base64url");
    const transfer: InstallTransfer = { householdId: id, passId: pass.id, platform, expires: store.now() + installLifetime, handle: randomBytes(16).toString("base64url"), status: "waiting" };
    installTransfers.set(digest(token), transfer);
    // A fragment keeps the bearer out of HTTP request URLs, access logs and link previews. The query only names the Wallet.
    const plainInstallUrl = `${new URL(platform === "google" ? "/wallet/install?wallet=google" : "/wallet/install", passUrl).href}#${token}`;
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
    const ok = (transfer: InstallTransfer) => res.json({ expires_at: new Date(transfer.expires).toISOString(), platform: transfer.platform });
    // An unknown code does not reveal which Wallet it was for.
    const select = (platform?: WalletPlatform) => platform ? `Add to ${walletName(platform)}` : walletAvailable("google") ? "Add to Apple Wallet or Add to Google Wallet" : "Add to Apple Wallet";
    const expired = () => res.status(410).json({ error: `This code expired. On your computer, select ${select()} to show a new code.`, status: "expired" });
    if (req.body.token === undefined) {
      if (mine) ok(mine);
      else expired();
      return;
    }
    const transfer = transferFor(req.body.token);
    if (!transfer) { expired(); return; }
    if (transfer === mine) { ok(transfer); return; }
    if (transfer.claim) { res.status(410).json({ error: `This code was already used on another phone. On your computer, select ${select(transfer.platform)} to show a new code.`, status: "used" }); return; }
    if (!walletAvailable(transfer.platform)) { res.status(503).json({ error: `${walletName(transfer.platform)} is temporarily unavailable. Try again or use the web pass.` }); return; }
    const secret = randomBytes(32).toString("base64url");
    transfer.claim = digest(secret);
    transfer.status = "opened";
    transfer.expires = Math.max(transfer.expires, store.now() + installClaimWindow);
    res.cookie(installCookie, secret, { httpOnly: true, sameSite: "lax", secure: passUrl.startsWith("https:"), path: installCookiePath, maxAge: transfer.expires - store.now() });
    ok(transfer);
  });
  app.get("/api/wallet/install/apple.pkpass", (req, res, next) => {
    const transfer = claimedTransfer(req);
    if (transfer?.platform !== "apple") {
      if (!transfer) res.clearCookie(installCookie, { path: installCookiePath });
      res.redirect(303, installExpired("apple")); return;
    }
    if (!options.walletRouter) { res.status(503).json({ error: "Apple Wallet is unavailable." }); return; }
    installRequests.set(req, transfer);
    res.on("finish", () => { if (res.statusCode === 200) transfer.status = "downloaded"; });
    req.url = `/apple/${encodeURIComponent(transfer.householdId)}.pkpass`;
    options.walletRouter(req, res, next);
  });
  // Sends the claimed Android phone to Google's signed save link for its household's pass. Retries are allowed in the claim window.
  app.get("/api/wallet/install/google", (req, res, next) => {
    const transfer = claimedTransfer(req);
    if (transfer?.platform !== "google") {
      if (!transfer) res.clearCookie(installCookie, { path: installCookiePath });
      res.redirect(303, installExpired("google")); return;
    }
    if (!options.walletRouter) { res.status(503).json({ error: "Google Wallet is unavailable." }); return; }
    installRequests.set(req, transfer);
    res.on("finish", () => { if (res.statusCode === 302) transfer.status = "downloaded"; });
    req.url = `/google/${encodeURIComponent(transfer.householdId)}?redirect=1`;
    req.query = { redirect: "1" };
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
    app.get(["/", "/signin", "/pass/:householdId", "/p/:code", "/desk", "/scan", "/wallet/install", "/claim"], (_req, res) => { res.sendFile(resolve(options.staticDir!, "index.html")); });
  }
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof SyntaxError) { res.status(400).json({ error: "Send valid JSON." }); return; }
    console.error("Lantern Pass request failed:", error.message);
    res.status(500).json({ error: "We could not finish that request. Try again or ask reception for help." });
  });
  return { app, lodging, ledger, owner, walletOwner, serviceOnly };
}
