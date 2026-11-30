import { createHash, randomBytes, randomInt } from "node:crypto";

// Live codes are short-lived, single-use presentation codes. They prove the signed-in holder showed this
// screen just now. They never replace the durable pass: when one expires the holder simply gets the next one.
const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const LIVE_PREFIX = "LT1.";
export const LIVE_LIFETIME_MS = 3 * 60000;
/** A consumer may safely repeat its own use for this long (for example after a dropped response). */
export const USED_RETENTION_MS = 10 * 60000;
const MAX_OUTSTANDING = 4;

export type LiveStatus = "ready" | "used" | "expired" | "replaced";
export type ConsumeResult =
  | { ok: true; householdId: string; passId: string; replay: boolean }
  | { ok: false; reason: "unknown" | "expired" | "used" | "changed" };
interface LiveCode { householdId: string; passId: string; handle: string; issued: number; expires: number; replaced?: boolean; used?: { consumer: string; at: number; where: string } }

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

/** Returns the 10-character live code if the input looks like one (typed, scanned or with the LT1. prefix). */
export function liveCodeOf(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.length > 64) return undefined;
  let value = raw.trim().toUpperCase();
  if (value.startsWith(LIVE_PREFIX)) value = value.slice(LIVE_PREFIX.length);
  value = value.replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");
  return /^[0-9A-HJKMNP-TV-Z]{10}$/.test(value) ? value : undefined;
}

export class LiveCodes {
  private codes = new Map<string, LiveCode>();
  private handles = new Map<string, string>();
  constructor(private now: () => number, private activePassId: (householdId: string) => string | undefined) {}

  issue(householdId: string, passId: string) {
    this.prune();
    const now = this.now();
    const outstanding = [...this.codes.values()]
      .filter(c => c.householdId === householdId && !c.used && !c.replaced && c.expires > now)
      .sort((a, b) => a.issued - b.issued);
    while (outstanding.length >= MAX_OUTSTANDING) outstanding.shift()!.replaced = true;
    let code: string;
    do code = Array.from({ length: 10 }, () => alphabet[randomInt(alphabet.length)]).join("");
    while (this.codes.has(digest(code)));
    const handle = randomBytes(12).toString("base64url");
    const record: LiveCode = { householdId, passId, handle, issued: now, expires: now + LIVE_LIFETIME_MS };
    this.codes.set(digest(code), record);
    this.handles.set(handle, digest(code));
    return { code, display: `${code.slice(0, 5)}-${code.slice(5)}`, value: `${LIVE_PREFIX}${code}`, handle, expires: record.expires };
  }

  /** Atomically marks a live code as used. Synchronous, so two requests can never both win. */
  consume(raw: unknown, consumer: string, where: string): ConsumeResult {
    const record = this.lookup(raw);
    if (!record) return { ok: false, reason: "unknown" };
    if (this.activePassId(record.householdId) !== record.passId) return { ok: false, reason: "changed" };
    const now = this.now();
    if (record.used) {
      if (record.used.consumer === consumer && now - record.used.at <= USED_RETENTION_MS) return { ok: true, householdId: record.householdId, passId: record.passId, replay: true };
      return { ok: false, reason: "used" };
    }
    if (record.replaced || record.expires <= now) return { ok: false, reason: "expired" };
    record.used = { consumer, at: now, where };
    return { ok: true, householdId: record.householdId, passId: record.passId, replay: false };
  }

  /** Reads a live code without using it up. Used only for staff lookups that never release support. */
  peek(raw: unknown) {
    const record = this.lookup(raw);
    if (!record || this.activePassId(record.householdId) !== record.passId) return undefined;
    return { householdId: record.householdId, status: this.statusOf(record) };
  }

  status(handle: string, householdId: string) {
    const hash = this.handles.get(handle);
    const record = hash ? this.codes.get(hash) : undefined;
    if (!record || record.householdId !== householdId) return undefined;
    const status: LiveStatus = this.activePassId(householdId) !== record.passId ? "replaced" : this.statusOf(record);
    return { status, expires_at: new Date(record.expires).toISOString(), ...(record.used ? { used_at: new Date(record.used.at).toISOString(), used_where: record.used.where } : {}) };
  }

  clear() { this.codes.clear(); this.handles.clear(); }

  private statusOf(record: LiveCode): LiveStatus {
    return record.used ? "used" : record.replaced ? "replaced" : record.expires <= this.now() ? "expired" : "ready";
  }
  private lookup(raw: unknown) {
    const code = liveCodeOf(raw);
    return code ? this.codes.get(digest(code)) : undefined;
  }
  private prune() {
    const now = this.now();
    for (const [hash, record] of this.codes) {
      if (Math.max(record.expires, record.used?.at ?? 0) + USED_RETENTION_MS <= now) {
        this.codes.delete(hash);
        this.handles.delete(record.handle);
      }
    }
  }
}
