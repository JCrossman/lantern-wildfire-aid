import { createHash } from "node:crypto";
import type { Role } from "./types.js";

export interface Session { householdId?: string; role?: Role; readOnly?: boolean; passId?: string; expires: number }
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

/** Browser sessions keyed by a hash of the cookie value, so persisted state never holds a usable token. */
export class SessionStore {
  private map = new Map<string, Session>();
  /** Durable mode: called on every change so the caller can commit it. */
  onChange?: () => void;
  get(token: string) { return this.map.get(hash(token)); }
  set(token: string, session: Session) { this.map.set(hash(token), session); this.onChange?.(); }
  delete(token: string) { if (this.map.delete(hash(token))) this.onChange?.(); }
  prune(now: number) {
    let changed = false;
    for (const [key, session] of this.map) if (session.expires <= now) { this.map.delete(key); changed = true; }
    if (changed) this.onChange?.();
  }
  clear() { this.map.clear(); this.onChange?.(); }
  export(now: number): [string, Session][] { return [...this.map].filter(([, s]) => s.expires > now); }
  import(entries: [string, Session][] | undefined) { this.map = new Map(entries ?? []); }
}
