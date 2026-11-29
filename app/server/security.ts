// Sign-in and rate-limit helpers. Each service builds on its own, so app, pass and pay each carry a copy of this file.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const MIN_PASSCODE_LENGTH = 12;
/** Matches the length limit of the sign-in fields. */
export const MAX_PASSCODE_LENGTH = 128;
// High enough that a few mistyped or hostile attempts on a shared network do not lock staff out;
// passcodes of 12 or more random characters are still far out of reach of guessing.
export const LOGIN_FAILURE_LIMIT = 30;
export const LOGIN_WINDOW_MS = 15 * 60_000;

/** Passcodes come only from the environment. Production refuses to start without a strong one; local runs get a random one. */
export function passcodeFromEnv(name: string, env: Record<string, string | undefined> = process.env, log: (line: string) => void = console.log): string {
  const value = env[name]?.trim();
  if (value && value.length > MAX_PASSCODE_LENGTH) throw new Error(`${name} must be at most ${MAX_PASSCODE_LENGTH} characters.`);
  if (env.NODE_ENV === "production") {
    if (!value || value.length < MIN_PASSCODE_LENGTH) throw new Error(`${name} must be set to at least ${MIN_PASSCODE_LENGTH} characters.`);
    return value;
  }
  if (value) return value;
  const generated = randomBytes(12).toString("base64url");
  log(`${name} is not set. Passcode for this local run only: ${generated}`);
  return generated;
}

const digest = (value: string) => createHash("sha256").update(value).digest();
/** Only a submitted but wrong passcode counts as a guess; blank or malformed requests do not. */
export const isGuess = (supplied: unknown) => typeof supplied === "string" && supplied.length > 0;
export const passcodeMatches = (supplied: unknown, expected: string) => typeof supplied === "string" && timingSafeEqual(digest(supplied), digest(expected));

/** Fixed-window counter held in memory, which is enough for services that run as a single replica. */
export function createLimiter({ limit, windowMs, now = Date.now, maxKeys = 10_000 }: { limit: number; windowMs: number; now?: () => number; maxKeys?: number }) {
  const windows = new Map<string, { count: number; until: number }>();
  const current = (key: string) => {
    const found = windows.get(key);
    if (found && found.until > now()) return found;
    windows.delete(key);
    return undefined;
  };
  return {
    /** Seconds to wait before this key may act again; 0 when it is under the limit. */
    retryAfter(key: string) {
      const found = current(key);
      return found && found.count >= limit ? Math.ceil((found.until - now()) / 1000) : 0;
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
    clear() { windows.clear(); },
  };
}
