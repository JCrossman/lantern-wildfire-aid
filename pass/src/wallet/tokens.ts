// Pass tokens: an HMAC of the serial under WALLET_TOKEN_KEY (Lantern's own key), so nothing secret is stored and a token
// opens exactly one pass. Comparisons are constant-time.
import { createHmac, timingSafeEqual } from "node:crypto";

const label = "lantern-wallet-pass-v1";

export const passToken = (key: Buffer, serial: string): string =>
  createHmac("sha256", key).update(label).update("\0").update(serial).digest("base64url");

export function checkPassToken(key: Buffer, serial: string, token: string): boolean {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
  const expected = Buffer.from(passToken(key, serial));
  const given = Buffer.from(token);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** `Authorization: ApplePass <token>` (Apple's PassKit web service), or undefined. */
export function applePassToken(header: string | undefined): string | undefined {
  const prefix = "ApplePass ";
  if (!header || !header.startsWith(prefix) || header.length > prefix.length + 64) return undefined;
  return header.slice(prefix.length);
}

/** Constant-time string compare for the service secret. */
export function sameSecret(expected: string, given: string | undefined): boolean {
  if (!given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}
