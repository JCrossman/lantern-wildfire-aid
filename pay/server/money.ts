import { createHash, randomBytes } from "node:crypto";

export function fmt(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100).toLocaleString("en-CA");
  return `${sign}$${dollars}.${String(abs % 100).padStart(2, "0")}`;
}

export function isCents(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n);
}

const B32 = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function randomCode(len: number): string {
  const bytes = randomBytes(len);
  let out = "";
  for (let i = 0; i < len; i++) out += B32[bytes[i] % B32.length];
  return out;
}

/** Pseudonymous 3-character reference for a household. Never the id itself. */
export function passRef(household_id: string): string {
  const h = createHash("sha256").update(`lantern-pay:${household_id}`).digest();
  return [h[0], h[1], h[2]].map((b) => B32[b % B32.length]).join("");
}

export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(8).toString("hex")}`;
}
