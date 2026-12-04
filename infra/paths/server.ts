// Static server for the Paths directory image. Node 24 runs it directly (type stripping), so it uses erasable
// TypeScript only. `./gate.ts` is app/server/gate.ts, copied in by infra/templates/Dockerfile.paths.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";
import { createGate, gateConfigFromEnv } from "./gate.ts";

const ROOT = resolve(process.env.PATHS_ROOT || "/srv/paths");
const ASSETS = resolve(ROOT, "assets");
const PORT = Number(process.env.PORT) || 8080;
const production = process.env.NODE_ENV === "production";
const gateConfig = gateConfigFromEnv(process.env);
const gate = gateConfig ? createGate(gateConfig) : null;

const TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

function text(req: IncomingMessage, res: ServerResponse, status: number, body: string, type = "text/plain; charset=utf-8") {
  res.statusCode = status;
  res.setHeader("Content-Type", type);
  res.setHeader("Content-Length", Buffer.byteLength(body));
  res.setHeader("Cache-Control", "no-store");
  res.end(req.method === "HEAD" ? undefined : body);
}

async function sendFile(req: IncomingMessage, res: ServerResponse, file: string, type: string, cacheControl: string) {
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return text(req, res, 404, "Not found");
  res.statusCode = 200;
  res.setHeader("Content-Type", type);
  res.setHeader("Content-Length", info.size);
  res.setHeader("Cache-Control", cacheControl);
  if (req.method === "HEAD") return void res.end();
  createReadStream(file).on("error", () => res.destroy()).pipe(res);
}

/** Maps `/assets/...` to a file inside ASSETS, or null for anything that could escape it. */
function assetFile(pathname: string): string | null {
  let decoded: string;
  try { decoded = decodeURIComponent(pathname.slice("/assets/".length)); } catch { return null; }
  if (!decoded || decoded.includes("\0") || decoded.includes("\\") || decoded.split("/").some((part) => part === ".." || part === ".")) return null;
  const file = resolve(ASSETS, decoded);
  return file.startsWith(ASSETS + sep) ? file : null;
}

async function serve(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    return text(req, res, 405, "Method not allowed");
  }
  // The raw path, deliberately not normalised: dot segments must 404 rather than resolve.
  const pathname = (req.url || "/").split("?", 1)[0];
  if (pathname === "/healthz") return text(req, res, 200, JSON.stringify({ ok: true, service: "lantern-paths" }), "application/json; charset=utf-8");
  if (pathname === "/" || pathname === "/index.html") return sendFile(req, res, resolve(ROOT, "index.html"), "text/html; charset=utf-8", "no-cache");
  if (pathname.startsWith("/assets/")) {
    const file = assetFile(pathname);
    if (file) return sendFile(req, res, file, TYPES[extname(file).toLowerCase()] ?? "application/octet-stream", "public, max-age=31536000, immutable");
  }
  text(req, res, 404, "Not found");
}

const server = createServer((req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  if (production) res.setHeader("Strict-Transport-Security", "max-age=31536000");
  const fail = (error: unknown) => {
    console.error(error);
    if (!res.headersSent) text(req, res, 500, "Server error");
    else res.destroy();
  };
  const next = (error?: unknown) => (error ? fail(error) : void serve(req, res).catch(fail));
  if (gate) gate.middleware(req, res, next);
  else next();
});

server.listen(PORT, () => console.log(`Paths directory serving ${ROOT} on port ${PORT}${gate ? " behind the access gate" : " without an access gate"}`));
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => server.close(() => process.exit(0)));
