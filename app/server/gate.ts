// Shared access gate for the four demo sites. The Paths image copies this file unchanged and runs it with
// Node's type stripping, so it must use erasable TypeScript only and import nothing but node: builtins.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

export const ACCESS_PATH = "/__lantern/access";
export const COOKIE_NAME = "lantern_access";
export const GRANT_PARAM = "lantern_access";
export const COOKIE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
export const GRANT_TTL_SECONDS = 120;
export const MIN_GATE_KEY_LENGTH = 32;
const MAX_FORM_BYTES = 4096;
const IP_FAILURE_LIMIT = 10;
const IP_WINDOW_MS = 15 * 60_000;
const GLOBAL_FAILURE_LIMIT = 300;
const GLOBAL_WINDOW_MS = 60 * 60_000;

export type GateConfig = {
  /** Shared human access token; compared after trimming and lowercasing. */
  token: string;
  /** Random secret used to sign cookies and grants. */
  key: string;
  /** Origin of the hub (App) site. Without one, every site shows the token form itself. */
  hub?: string;
  /** Origins of the four sites. `return` URLs must be on one of them or on the current site. */
  origins: string[];
  /** Requests carrying this value in `x-lantern-service-secret` bypass the gate. */
  serviceSecret?: string;
  /** Extra public paths for one service. Only called for paths without dot segments. */
  exempt?: (method: string, pathname: string) => boolean;
  production?: boolean;
  /** Defaults to true in production; otherwise cookies are Secure only on HTTPS requests. */
  secureCookies?: boolean;
  /** Clock in milliseconds, for tests. */
  now?: () => number;
};

export type GateNext = (err?: unknown) => void;
export type Gate = {
  middleware: (req: IncomingMessage, res: ServerResponse, next: GateNext) => void;
  issueGrant: (destinationUrl: string, ttlSeconds?: number) => string;
  isHub: (host: string | undefined) => boolean;
};

type Kind = "cookie" | "grant";
type RequestFacts = { host: string; https: boolean; origin: string; url: URL; pathname: string; canonical: boolean };

const normalizeToken = (value: string) => value.trim().toLowerCase();
const sha256 = (value: string) => createHash("sha256").update(value).digest();
const sameSecret = (supplied: string, expected: string) => timingSafeEqual(sha256(supplied), sha256(expected));
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

export function readCookie(cookieHeader: string | undefined, name: string): string | undefined {
  for (const part of cookieHeader?.split(";") ?? []) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/** Drops every `lantern_access` parameter from a query string (with or without its leading `?`). */
function withoutGrant(search: string): string {
  const kept = search.replace(/^\?/, "").split("&").filter((part) => {
    const name = part.split("=", 1)[0];
    let decoded = name;
    try { decoded = decodeURIComponent(name.replace(/\+/g, " ")); } catch { /* keep the raw name */ }
    return part !== "" && decoded !== GRANT_PARAM;
  });
  return kept.length ? `?${kept.join("&")}` : "";
}

/** Adds a grant to a URL, replacing any earlier one, before the fragment and after the existing query. */
export function appendAccessGrant(url: string, grant: string): string {
  const hashAt = url.indexOf("#");
  const beforeHash = hashAt < 0 ? url : url.slice(0, hashAt);
  const hash = hashAt < 0 ? "" : url.slice(hashAt);
  const queryAt = beforeHash.indexOf("?");
  const path = queryAt < 0 ? beforeHash : beforeHash.slice(0, queryAt);
  const rest = withoutGrant(queryAt < 0 ? "" : beforeHash.slice(queryAt));
  return `${path}${rest ? `${rest}&` : "?"}${GRANT_PARAM}=${encodeURIComponent(grant)}${hash}`;
}

/** Fixed-window failure counter held in memory; each service runs a single replica. */
function createCounter(limit: number, windowMs: number, now: () => number, maxKeys = 10_000) {
  const windows = new Map<string, { count: number; until: number }>();
  const current = (key: string) => {
    const found = windows.get(key);
    if (found && found.until > now()) return found;
    windows.delete(key);
    return undefined;
  };
  return {
    retryAfter(key: string) {
      const found = current(key);
      return found && found.count >= limit ? Math.max(1, Math.ceil((found.until - now()) / 1000)) : 0;
    },
    hit(key: string) {
      let found = current(key);
      if (!found) {
        if (windows.size >= maxKeys) for (const other of windows.keys()) current(other);
        if (windows.size >= maxKeys) windows.delete(windows.keys().next().value!);
        found = { count: 0, until: now() + windowMs };
        windows.set(key, found);
      }
      found.count++;
    },
  };
}

/** Gate settings from the environment. Production refuses to start without a token and key; local runs without a token get no gate. */
export function gateConfigFromEnv(env: Record<string, string | undefined> = process.env, serviceSecret?: string): GateConfig | null {
  const production = env.NODE_ENV === "production";
  const token = env.LANTERN_ACCESS_TOKEN?.trim() ?? "";
  const key = env.LANTERN_GATE_KEY?.trim() ?? "";
  if (production && (!token || !key)) throw new Error("LANTERN_ACCESS_TOKEN and LANTERN_GATE_KEY must be set in production.");
  if (production && key.length < MIN_GATE_KEY_LENGTH) throw new Error(`LANTERN_GATE_KEY must be at least ${MIN_GATE_KEY_LENGTH} characters.`);
  if (!token) return null;
  return {
    token,
    key: key || randomBytes(32).toString("base64url"),
    hub: env.LANTERN_GATE_HUB?.trim() || undefined,
    origins: (env.LANTERN_GATE_ORIGINS ?? "").split(",").map((origin) => origin.trim()).filter(Boolean),
    serviceSecret: serviceSecret ?? (env.SERVICE_SECRET || undefined),
    production,
  };
}

const CSS = "*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px 16px;font:16px/1.5 system-ui,-apple-system,\"Segoe UI\",Roboto,sans-serif;color:#1b1b1b;background:#f3f3f3}"
  + "main{width:100%;max-width:380px;background:#fff;border:1px solid #c8c8c8;border-radius:8px;padding:24px}h1{font-size:1.5rem;line-height:1.25;margin:0 0 8px}p{margin:0 0 16px}"
  + "label{display:block;font-weight:600;margin:0 0 4px}input{display:block;width:100%;min-height:44px;margin:0 0 16px;padding:8px 12px;font:inherit;color:inherit;background:#fff;border:1px solid #6b6b6b;border-radius:4px}"
  + "button{width:100%;min-height:44px;padding:8px 16px;font:inherit;font-weight:600;color:#fff;background:#1b1b1b;border:0;border-radius:4px;cursor:pointer}"
  + "a{color:#0b57d0}:focus-visible{outline:3px solid #0b57d0;outline-offset:2px}.error{color:#a4161a;font-weight:600}";

function page(body: string, nonce: string, script = "") {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<meta name="robots" content="noindex"><title>Access required</title><style>${CSS}</style></head><body>${body}`
    + `${script ? `<script nonce="${nonce}">${script}</script>` : ""}</body></html>`;
}

function formBody(returnTo: string, message: string) {
  return `<h1>Access required</h1><p>Enter the access token you were given.</p>`
    + (message ? `<p class="error" role="alert">${escapeHtml(message)}</p>` : "")
    + `<form method="post" action="${ACCESS_PATH}"><label for="token">Access token</label>`
    + `<input id="token" name="token" type="password" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="256" required>`
    + `<input id="return" name="return" type="hidden" value="${escapeHtml(returnTo)}"><button type="submit">Continue</button></form>`;
}

// The browser never sends the fragment, so the form page adds it back to the return URL (e.g. `#token` links).
const COPY_HASH_SCRIPT = `var r=document.getElementById("return");if(location.hash&&r.value.indexOf("#")<0)r.value+=location.hash;`;
const BASE_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

export function createGate(config: GateConfig): Gate {
  const token = normalizeToken(config.token ?? "");
  if (!token) throw new Error("The access gate needs a token.");
  if (!config.key) throw new Error("The access gate needs a signing key.");
  const now = config.now ?? Date.now;
  const hubOrigin = config.hub ? new URL(config.hub).origin : undefined;
  const hubHost = config.hub ? new URL(config.hub).host : undefined;
  const allowed = new Set(config.origins.map((origin) => new URL(origin).origin));
  if (hubOrigin) allowed.add(hubOrigin);
  const formAction = ["'self'", ...allowed].join(" ");
  const signingKey = createHmac("sha256", config.key).update("lantern-gate-v1\0" + token).digest();
  const mac = (payload: string) => createHmac("sha256", signingKey).update(payload).digest("base64url");
  const failuresByAddress = createCounter(IP_FAILURE_LIMIT, IP_WINDOW_MS, now);
  const failuresOverall = createCounter(GLOBAL_FAILURE_LIMIT, GLOBAL_WINDOW_MS, now, 1);

  const sign = (t: Kind, aud: string, ttlSeconds: number) => {
    const payload = Buffer.from(JSON.stringify({ v: 1, t, aud, exp: Math.floor(now() / 1000) + ttlSeconds })).toString("base64url");
    return `${payload}.${mac(payload)}`;
  };
  const verify = (value: string | null | undefined, t: Kind, aud: string) => {
    if (!value || !aud || value.length > 1024) return false;
    const dot = value.indexOf(".");
    if (dot <= 0) return false;
    const payload = value.slice(0, dot);
    const expected = Buffer.from(mac(payload));
    const given = Buffer.from(value.slice(dot + 1));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
    try {
      const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      return claims.v === 1 && claims.t === t && claims.aud === aud && typeof claims.exp === "number" && claims.exp * 1000 > now();
    } catch {
      return false;
    }
  };
  const issueGrant = (destinationUrl: string, ttlSeconds = GRANT_TTL_SECONDS) => sign("grant", new URL(destinationUrl).host, ttlSeconds);
  const isHub = (host: string | undefined) => hubHost === undefined || (host ?? "").toLowerCase() === hubHost;

  function facts(req: IncomingMessage): RequestFacts {
    const rawHost = (header(req, "host") ?? "").toLowerCase();
    const host = /^[a-z0-9.:[\]-]+$/.test(rawHost) ? rawHost : "";
    const proto = header(req, "x-forwarded-proto")?.split(",")[0].trim().toLowerCase();
    const https = proto ? proto === "https" : Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
    const raw = req.url || "/";
    let url: URL;
    try { url = new URL(raw, "http://gate.invalid"); } catch { url = new URL("http://gate.invalid/"); }
    // Paths with dot segments, backslashes or absolute forms never match public exemptions.
    const canonical = raw.split(/[?#]/, 1)[0] === url.pathname;
    return { host, https, origin: host ? `${https ? "https" : "http"}://${host}` : "", url, pathname: url.pathname, canonical };
  }

  const selfUrl = (info: RequestFacts) => `${info.origin}/${info.pathname.replace(/^\/+/, "")}${info.url.search}`;
  const hasCookie = (req: IncomingMessage, info: RequestFacts) => verify(readCookie(header(req, "cookie"), COOKIE_NAME), "cookie", info.host);
  const hasServiceSecret = (req: IncomingMessage) => {
    const supplied = header(req, "x-lantern-service-secret");
    return Boolean(config.serviceSecret && supplied && sameSecret(supplied, config.serviceSecret));
  };

  function safeReturn(value: unknown, info: RequestFacts): string {
    if (typeof value === "string" && value.length <= 2048) {
      try {
        const url = new URL(value);
        if (allowed.has(url.origin) || url.origin === info.origin) return url.href;
      } catch { /* fall through to this site's home page */ }
    }
    return `${info.origin}/`;
  }

  const destination = (target: string, info: RequestFacts) => {
    const host = new URL(target).host;
    return host === info.host ? target : appendAccessGrant(target, sign("grant", host, GRANT_TTL_SECONDS));
  };

  function send(req: IncomingMessage, res: ServerResponse, status: number, type: string, body: string, csp = "default-src 'none'; frame-ancestors 'none'") {
    res.statusCode = status;
    for (const [name, value] of Object.entries(BASE_HEADERS)) res.setHeader(name, value);
    res.setHeader("Content-Security-Policy", csp);
    res.setHeader("Content-Type", type);
    res.setHeader("Content-Length", Buffer.byteLength(body));
    res.end(req.method === "HEAD" ? undefined : body);
  }
  const sendJson = (req: IncomingMessage, res: ServerResponse, status: number, error: string) =>
    send(req, res, status, "application/json; charset=utf-8", JSON.stringify({ error }));
  function sendPage(req: IncomingMessage, res: ServerResponse, status: number, body: string, script = "") {
    const nonce = randomBytes(16).toString("base64");
    const csp = `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; form-action ${formAction}; base-uri 'none'; frame-ancestors 'none'`;
    send(req, res, status, "text/html; charset=utf-8", page(body, nonce, script), csp);
  }
  const sendForm = (req: IncomingMessage, res: ServerResponse, status: number, returnTo: string, message = "", copyHash = false) =>
    sendPage(req, res, status, `<main>${formBody(returnTo, message)}</main>`, copyHash ? COPY_HASH_SCRIPT : "");
  function redirect(req: IncomingMessage, res: ServerResponse, location: string) {
    res.setHeader("Location", location);
    send(req, res, 303, "text/plain; charset=utf-8", "");
  }
  function setCookie(res: ServerResponse, info: RequestFacts) {
    const secure = config.secureCookies ?? (Boolean(config.production) || info.https);
    const value = sign("cookie", info.host, COOKIE_MAX_AGE_SECONDS);
    res.setHeader("Set-Cookie", `${COOKIE_NAME}=${value}; Path=/; Max-Age=${COOKIE_MAX_AGE_SECONDS}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`);
  }

  function readForm(req: IncomingMessage): Promise<URLSearchParams | number> {
    const type = (header(req, "content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (type !== "application/x-www-form-urlencoded") return Promise.resolve(415);
    // Express apps may already have parsed the body.
    const parsed = (req as { body?: unknown }).body;
    if (req.readableEnded && parsed && typeof parsed === "object") {
      const form = new URLSearchParams();
      for (const [name, value] of Object.entries(parsed)) if (typeof value === "string") form.set(name, value);
      return Promise.resolve(form);
    }
    if (Number(header(req, "content-length")) > MAX_FORM_BYTES) return Promise.resolve(413);
    return new Promise((resolve) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let done = false;
      const finish = (result: URLSearchParams | number) => { if (!done) { done = true; resolve(result); } };
      req.on("data", (chunk: Buffer) => {
        if (done) return;
        size += chunk.length;
        if (size > MAX_FORM_BYTES) finish(413);
        else chunks.push(chunk);
      });
      req.on("end", () => finish(new URLSearchParams(Buffer.concat(chunks).toString("utf8"))));
      req.on("error", () => finish(400));
      req.on("close", () => finish(400));
    });
  }

  async function access(req: IncomingMessage, res: ServerResponse, method: string, info: RequestFacts) {
    if (method === "GET" || method === "HEAD") {
      const target = safeReturn(info.url.searchParams.get("return"), info);
      if (hasCookie(req, info)) return redirect(req, res, destination(target, info));
      return sendForm(req, res, 200, target);
    }
    if (method !== "POST") {
      res.setHeader("Allow", "GET, HEAD, POST");
      return sendJson(req, res, 405, "Method not allowed.");
    }
    const form = await readForm(req);
    if (typeof form === "number") {
      if (form === 413) res.setHeader("Connection", "close");
      return sendJson(req, res, form, form === 415 ? "Send the access form." : "The access form could not be read.");
    }
    const target = safeReturn(form.get("return"), info);
    // The ingress proxy appends the caller's address; earlier entries are whatever the caller sent.
    const address = header(req, "x-forwarded-for")?.split(",").pop()?.trim() || req.socket?.remoteAddress || "unknown";
    const tooMany = (wait: number) => {
      res.setHeader("Retry-After", String(wait));
      return sendForm(req, res, 429, target, "Too many attempts. Try again later.");
    };
    const addressWait = failuresByAddress.retryAfter(address);
    if (addressWait > 0) return tooMany(addressWait);
    const supplied = normalizeToken(form.get("token") ?? "");
    if (!supplied || !sameSecret(supplied, token)) {
      // The overall limit slows guessing spread across many addresses without locking out the right token.
      const overallWait = failuresOverall.retryAfter("all");
      if (overallWait > 0) return tooMany(overallWait);
      if (supplied) {
        failuresByAddress.hit(address);
        failuresOverall.hit("all");
      }
      return sendForm(req, res, 401, target, "That access token did not work.");
    }
    setCookie(res, info);
    redirect(req, res, destination(target, info));
  }

  function middleware(req: IncomingMessage, res: ServerResponse, next: GateNext) {
    const method = (req.method ?? "GET").toUpperCase();
    const read = method === "GET" || method === "HEAD";
    const info = facts(req);
    if (read && info.canonical && info.pathname === "/healthz") return next();
    if (hasServiceSecret(req)) return next();
    if (info.canonical && config.exempt?.(method, info.pathname)) return next();
    if (!info.host) return sendJson(req, res, 400, "A valid Host header is required.");
    if (info.pathname === ACCESS_PATH) {
      access(req, res, method, info).catch(next);
      return;
    }
    const signedIn = hasCookie(req, info);
    if (info.url.searchParams.has(GRANT_PARAM)) {
      // Relative, with a single leading slash so the target can never become another host.
      const location = `/${info.pathname.replace(/^\/+/, "")}${withoutGrant(info.url.search)}`;
      if (verify(info.url.searchParams.get(GRANT_PARAM), "grant", info.host)) {
        setCookie(res, info);
        return redirect(req, res, location);
      }
      if (signedIn) return redirect(req, res, location);
      // Never bounce an expired grant back to the hub, which could loop.
      return sendForm(req, res, read ? 200 : 401, `${info.origin}${location}`, "That link has expired. Enter the access token to continue.", true);
    }
    if (signedIn) return next();
    const path = info.pathname.toLowerCase();
    const last = path.slice(path.lastIndexOf("/") + 1);
    const navigation = read && path !== "/api" && !path.startsWith("/api/") && (!last.includes(".") || last.endsWith(".html"));
    if (!navigation) return sendJson(req, res, 401, "Access token required.");
    const here = selfUrl(info);
    if (isHub(info.host)) return sendForm(req, res, 200, here, "", true);
    const hubAccess = `${hubOrigin}${ACCESS_PATH}?return=`;
    const script = `location.replace(${JSON.stringify(hubAccess).replace(/</g, "\\u003c")}+encodeURIComponent(location.href));`;
    const fallback = `<noscript><main>${formBody(here, "")}<p><a href="${escapeHtml(hubAccess + encodeURIComponent(here))}">Continue on the main site</a></p></main></noscript>`;
    sendPage(req, res, 200, fallback, script);
  }

  return { middleware, issueGrant, isHub };
}
