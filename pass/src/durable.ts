/**
 * Durable service state shared by Lantern App, Pass and Pay.
 *
 * Each service keeps its working state in memory (so request handlers stay synchronous where
 * they need to be) and persists a versioned JSON document to Postgres. A response is only sent
 * after the state it reflects has committed; if a commit fails the service reloads the last
 * committed document and the request answers 503 so the caller can retry with the same
 * idempotency key. Keep this file identical across the three services.
 */
import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import pg from "pg";

export interface StoredDoc<T = unknown> {
  version: number;
  doc: T;
  meta: Record<string, unknown>;
  updated_at: string;
}

export interface DocStore {
  readonly kind: "postgres" | "memory";
  init(): Promise<void>;
  read<T>(key: string): Promise<StoredDoc<T> | null>;
  /** Current committed version, 0 when the document does not exist. */
  version(key: string): Promise<number>;
  /** Optimistic write: succeeds only when the stored version still equals expectVersion. */
  write(key: string, doc: unknown, meta: Record<string, unknown>, expectVersion: number): Promise<number>;
  close(): Promise<void>;
}

export class VersionConflict extends Error {
  constructor(key: string, expected: number) {
    super(`document ${key} changed since version ${expected}`);
  }
}

export class PersistError extends Error {
  readonly status = 503;
  readonly code = "state_not_saved";
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** In-process store for tests. Two app instances sharing one store behave like a restart. */
export class MemoryDocStore implements DocStore {
  readonly kind = "memory" as const;
  private rows = new Map<string, { version: number; json: string; meta: string; updated_at: string }>();
  /** Test hooks: fail the next N writes / reads. */
  failWrites = 0;
  failReads = 0;
  writes = 0;

  async init() {}
  async read<T>(key: string): Promise<StoredDoc<T> | null> {
    if (this.failReads > 0) {
      this.failReads--;
      throw new Error("simulated read failure");
    }
    const r = this.rows.get(key);
    return r ? { version: r.version, doc: JSON.parse(r.json) as T, meta: JSON.parse(r.meta), updated_at: r.updated_at } : null;
  }
  async version(key: string) {
    return this.rows.get(key)?.version ?? 0;
  }
  async write(key: string, doc: unknown, meta: Record<string, unknown>, expectVersion: number) {
    await Promise.resolve();
    if (this.failWrites > 0) {
      this.failWrites--;
      throw new Error("simulated write failure");
    }
    const cur = this.rows.get(key)?.version ?? 0;
    if (cur !== expectVersion) throw new VersionConflict(key, expectVersion);
    this.rows.set(key, { version: cur + 1, json: JSON.stringify(doc), meta: JSON.stringify(meta), updated_at: new Date().toISOString() });
    this.writes++;
    return cur + 1;
  }
  async close() {}
}

function poolConfig(url: string): pg.PoolConfig {
  const u = new URL(url);
  const mode = u.searchParams.get("sslmode");
  u.searchParams.delete("sslmode");
  const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(u.hostname);
  const ssl = mode === "disable" || (local && mode !== "require") ? false : { rejectUnauthorized: true };
  return { connectionString: u.toString(), ssl, max: 4, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000, statement_timeout: 10_000 };
}

export class PgDocStore implements DocStore {
  readonly kind = "postgres" as const;
  private pool: pg.Pool;
  constructor(url: string) {
    this.pool = new pg.Pool(poolConfig(url));
    this.pool.on("error", (e) => console.error(`[durable] idle client error: ${e.message}`));
  }
  async init() {
    // json, not jsonb: documents round-trip byte for byte, keeping the key order that recency (e.g. Wallet devices) relies on.
    await this.pool.query(
      `CREATE TABLE IF NOT EXISTS lantern_documents (
         key text PRIMARY KEY,
         version bigint NOT NULL,
         doc json NOT NULL,
         meta jsonb NOT NULL DEFAULT '{}'::jsonb,
         updated_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
  }
  async read<T>(key: string): Promise<StoredDoc<T> | null> {
    const r = await this.pool.query("SELECT version, doc, meta, updated_at FROM lantern_documents WHERE key = $1", [key]);
    if (!r.rowCount) return null;
    const row = r.rows[0];
    return { version: Number(row.version), doc: row.doc as T, meta: row.meta ?? {}, updated_at: new Date(row.updated_at).toISOString() };
  }
  async version(key: string) {
    const r = await this.pool.query("SELECT version FROM lantern_documents WHERE key = $1", [key]);
    return r.rowCount ? Number(r.rows[0].version) : 0;
  }
  async write(key: string, doc: unknown, meta: Record<string, unknown>, expectVersion: number) {
    const json = JSON.stringify(doc);
    const m = JSON.stringify(meta);
    const r =
      expectVersion === 0
        ? await this.pool.query(
            "INSERT INTO lantern_documents (key, version, doc, meta) VALUES ($1, 1, $2::json, $3::jsonb) ON CONFLICT (key) DO NOTHING RETURNING version",
            [key, json, m],
          )
        : await this.pool.query(
            "UPDATE lantern_documents SET version = version + 1, doc = $2::json, meta = $3::jsonb, updated_at = now() WHERE key = $1 AND version = $4 RETURNING version",
            [key, json, m, expectVersion],
          );
    if (!r.rowCount) throw new VersionConflict(key, expectVersion);
    return Number(r.rows[0].version);
  }
  async close() {
    await this.pool.end();
  }
}

export function storeFromEnv(env: NodeJS.ProcessEnv): DocStore | null {
  const url = env.DATABASE_URL?.trim();
  return url ? new PgDocStore(url) : null;
}

export interface PersisterOptions {
  meta?: () => Record<string, unknown>;
  log?: (msg: string) => void;
  /** Minimum gap between version checks against the database (other replicas). */
  freshnessMs?: number;
}

/**
 * Owns one document. Call markDirty() after any mutation; flush() commits everything changed so
 * far. Side effects that must not happen unless the mutation commits go through afterCommit().
 */
export class Persister<T> {
  gen = 0;
  savedGen = 0;
  version = 0;
  epoch = 0;
  healthy = true;
  private flushing: Promise<void> | null = null;
  private effects: { gen: number; fn: () => void }[] = [];
  private lastFresh = 0;
  private freshCheck: Promise<void> | null = null;
  private reloading: Promise<boolean> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly log: (msg: string) => void;

  constructor(
    readonly store: DocStore,
    readonly key: string,
    private snapshot: () => T,
    private restore: (doc: T) => void,
    private opts: PersisterOptions = {},
  ) {
    this.log = opts.log ?? ((m) => console.log(`[durable:${key}] ${m}`));
  }

  get dirty() {
    return this.gen > this.savedGen;
  }

  /** Load the committed document into memory; returns null when none exists yet. */
  async load(): Promise<StoredDoc<T> | null> {
    const d = await this.store.read<T>(this.key);
    if (d) {
      this.restore(d.doc);
      this.version = d.version;
    }
    this.lastFresh = Date.now();
    return d;
  }

  /** Commit the current in-memory state as the first version (after seeding or importing). */
  async create(): Promise<"created" | "loaded"> {
    try {
      this.version = await this.store.write(this.key, this.snapshot(), this.metaNow(), 0);
      this.savedGen = this.gen;
      return "created";
    } catch (e) {
      if (!(e instanceof VersionConflict)) throw e;
      // Another replica created it first: theirs wins.
      await this.load();
      this.savedGen = this.gen;
      return "loaded";
    }
  }

  markDirty() {
    this.gen++;
  }

  /** Run fn only once the current mutation has committed; dropped if the state is rolled back. */
  afterCommit(fn: () => void) {
    this.markDirty();
    this.effects.push({ gen: this.gen, fn });
  }

  private metaNow() {
    return { ...(this.opts.meta?.() ?? {}), saved_at: new Date().toISOString() };
  }

  async flush(): Promise<void> {
    const target = this.gen;
    const epoch = this.epoch;
    while (this.savedGen < target) {
      if (this.epoch !== epoch) throw new PersistError("State was reloaded before this change saved.");
      this.flushing ??= this.writeOnce().finally(() => {
        this.flushing = null;
      });
      await this.flushing;
    }
    if (this.epoch !== epoch) throw new PersistError("State was reloaded before this change saved.");
  }

  private async writeOnce() {
    const g = this.gen;
    const doc = this.snapshot();
    try {
      this.version = await this.store.write(this.key, doc, this.metaNow(), this.version);
      this.savedGen = Math.max(this.savedGen, g);
      this.healthy = true;
      const ready = this.effects.filter((e) => e.gen <= g);
      this.effects = this.effects.filter((e) => e.gen > g);
      for (const e of ready) {
        try {
          e.fn();
        } catch (err) {
          this.log(`after-commit effect failed: ${String(err)}`);
        }
      }
    } catch (e) {
      this.log(`write failed (${e instanceof VersionConflict ? "conflict" : "error"}): ${String((e as Error)?.message ?? e)}`);
      await this.reload();
      throw new PersistError("The change could not be saved. Please try again.");
    }
  }

  /** Discard unsaved memory and restore the last committed document. */
  reload(): Promise<boolean> {
    this.reloading ??= (async () => {
      try {
        const d = await this.store.read<T>(this.key);
        this.epoch++;
        this.effects = [];
        if (d) {
          this.restore(d.doc);
          this.version = d.version;
        }
        this.savedGen = this.gen;
        this.healthy = true;
        this.lastFresh = Date.now();
        this.log(`reloaded committed state v${this.version}`);
        return true;
      } catch (e) {
        this.healthy = false;
        this.log(`reload failed; refusing requests until storage recovers: ${String((e as Error)?.message ?? e)}`);
        return false;
      } finally {
        this.reloading = null;
      }
    })();
    return this.reloading;
  }

  /** Pick up a newer version written by another replica (only when nothing local is pending). */
  async ensureFresh(): Promise<void> {
    if (Date.now() - this.lastFresh < (this.opts.freshnessMs ?? 1000)) return;
    this.freshCheck ??= (async () => {
      try {
        const v = await this.store.version(this.key);
        this.lastFresh = Date.now();
        if (v > this.version && !this.dirty && !this.flushing) await this.reload();
      } catch (e) {
        this.log(`freshness check failed: ${String((e as Error)?.message ?? e)}`);
      } finally {
        this.freshCheck = null;
      }
    })();
    await this.freshCheck;
  }

  /** Background commit for mutations that happen outside a request. */
  start(intervalMs = 2000) {
    this.timer ??= setInterval(() => {
      if (!this.healthy) void this.reload();
      else if (this.dirty) this.flush().catch(() => {});
    }, intervalMs);
    this.timer.unref?.();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.dirty && this.healthy) await this.flush().catch(() => {});
  }
}

type Req = IncomingMessage & { method?: string; originalUrl?: string; url?: string };
type Next = (err?: unknown) => void;

export interface DurableMiddlewareOptions {
  /** Requests that read or change durable state. Default: everything under /api. */
  applies?: (path: string, method: string) => boolean;
  /** Treat these mutating requests as state changes even if the handler did not mark dirty. */
  autoDirty?: (path: string, method: string, status: number) => boolean;
}

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Holds each response until the state it reflects has committed. Works with Express 4 and 5.
 * Streaming responses (headers already sent) are never altered; they flush in the background.
 */
export function durableMiddleware(p: Persister<unknown>, o: DurableMiddlewareOptions = {}) {
  const applies = o.applies ?? ((path: string) => path.startsWith("/api/"));
  const autoDirty = o.autoDirty ?? ((_path: string, method: string, status: number) => !READ_METHODS.has(method) && status < 500);
  return async (req: Req, res: ServerResponse, next: Next) => {
    const path = (req.originalUrl ?? req.url ?? "/").split("?")[0];
    const method = (req.method ?? "GET").toUpperCase();
    if (!applies(path, method)) return next();
    if (!p.healthy && !(await p.reload())) {
      res.statusCode = 503;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.setHeader("cache-control", "no-store");
      res.setHeader("retry-after", "5");
      res.end(JSON.stringify({ error: "storage_unavailable", message: "Lantern can't reach its records right now. Please try again in a moment." }));
      return;
    }
    await p.ensureFresh();
    const epoch0 = p.epoch;
    const gen0 = p.gen;
    const end = res.end.bind(res) as (...a: unknown[]) => ServerResponse;
    const fail = () => {
      if (res.headersSent) return end();
      res.statusCode = 503;
      res.removeHeader("set-cookie");
      res.removeHeader("content-length");
      res.removeHeader("etag");
      res.removeHeader("location");
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.setHeader("cache-control", "no-store");
      res.setHeader("retry-after", "2");
      return end(JSON.stringify({ error: "state_not_saved", message: "That change could not be saved. Please try again." }));
    };
    let ended = false;
    (res as { end: unknown }).end = (...args: unknown[]) => {
      if (ended) return res;
      ended = true;
      if (res.headersSent) {
        if (p.dirty) p.flush().catch(() => {});
        return end(...args);
      }
      if (autoDirty(path, method, res.statusCode)) p.markDirty();
      if (p.epoch !== epoch0 && (p.gen !== gen0 || !READ_METHODS.has(method))) {
        fail();
        return res;
      }
      if (!p.dirty) return end(...args);
      p.flush().then(
        () => end(...args),
        () => fail(),
      );
      return res;
    };
    next();
  };
}
