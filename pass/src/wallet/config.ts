// Lantern wallet configuration, operator-provided through WALLET_* variables. The Apple pass certificate is bound to a
// Pass Type ID and Team ID the owner already holds, so Lantern may run under them; the pass content, serials, Google
// class namespace and token key (WALLET_TOKEN_KEY) are always Lantern's own and never shared with another product.
// A platform is offered only when every credential it needs is present and valid. Anything missing, malformed, expired
// or mismatched turns that platform off with a fixed reason code (never a value). Nothing here ever stops the app starting.
import { X509Certificate, createPrivateKey, randomBytes, type KeyObject } from "node:crypto";
import type { WalletAvailability } from "./types.js";

export interface AppleConfig {
  passTypeId: string;
  teamId: string;
  certPem: string;
  /** Unencrypted PKCS #8, the one form the pass signature (WebCrypto) and APNs (TLS) both read. */
  keyPem: string;
  wwdrPem: string;
  validTo: Date;
}
export interface GoogleConfig {
  issuerId: string;
  clientEmail: string;
  privateKey: KeyObject;
  keyId?: string;
}
export interface WalletConfig {
  apple?: AppleConfig;
  google?: GoogleConfig;
  /** HMAC key for pass tokens (WALLET_TOKEN_KEY, base64url of 32 bytes). Never reuse another product's. */
  tokenKey: Buffer;
  problems: WalletAvailability["problems"];
}

const optional = (value: string | undefined): string | undefined =>
  value === undefined || value.trim() === "" ? undefined : value.trim();

class Problem extends Error {}
const fail = (reason: string): never => {
  throw new Problem(reason);
};

/** A PEM as given, or base64 of one (a one-line secret). */
export function pemText(value: string): string | undefined {
  const text = value.startsWith("-----BEGIN ") ? value : Buffer.from(value, "base64").toString("utf8");
  return text.startsWith("-----BEGIN ") && text.length <= 16_384 ? text : undefined;
}

function subjectFields(subject: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const line of subject.split("\n")) {
    const at = line.indexOf("=");
    if (at > 0) fields.set(line.slice(0, at), line.slice(at + 1));
  }
  return fields;
}

function appleConfig(env: NodeJS.ProcessEnv, now: Date): AppleConfig | undefined {
  const passTypeId = optional(env.WALLET_APPLE_PASS_TYPE_ID);
  if (!passTypeId) return undefined;
  if (!/^pass\.[A-Za-z0-9][A-Za-z0-9.-]{0,150}$/.test(passTypeId)) fail("pass_type_id_invalid");
  const teamId = optional(env.WALLET_APPLE_TEAM_ID) ?? fail("team_id_missing");
  if (!/^[A-Z0-9]{10}$/.test(teamId)) fail("team_id_invalid");
  const certPem = pemText(optional(env.WALLET_APPLE_PASS_CERT) ?? fail("certificate_missing")) ?? fail("certificate_invalid");
  const keyText = pemText(optional(env.WALLET_APPLE_PASS_KEY) ?? fail("key_missing")) ?? fail("key_invalid");
  const wwdrPem = pemText(optional(env.WALLET_APPLE_WWDR_CERT) ?? fail("wwdr_missing")) ?? fail("wwdr_invalid");
  let cert: X509Certificate, wwdr: X509Certificate, key: KeyObject;
  try { cert = new X509Certificate(certPem); } catch { return fail("certificate_invalid"); }
  try { wwdr = new X509Certificate(wwdrPem); } catch { return fail("wwdr_invalid"); }
  try {
    key = createPrivateKey({ key: keyText, passphrase: optional(env.WALLET_APPLE_PASS_KEY_PASSPHRASE) });
  } catch { return fail("key_invalid"); }
  if (!cert.checkPrivateKey(key)) fail("key_mismatch");
  if (!wwdr.ca || !cert.checkIssued(wwdr) || !cert.verify(wwdr.publicKey)) fail("wwdr_not_issuer");
  const subject = subjectFields(cert.subject);
  if (subject.get("UID") !== passTypeId) fail("certificate_wrong_pass_type");
  if (subject.get("OU") !== teamId) fail("certificate_wrong_team");
  const validTo = new Date(cert.validTo);
  if (!(new Date(cert.validFrom) <= now && now < validTo)) fail("certificate_expired");
  if (!(new Date(wwdr.validFrom) <= now && now < new Date(wwdr.validTo))) fail("wwdr_expired");
  return { passTypeId, teamId, certPem, keyPem: key.export({ type: "pkcs8", format: "pem" }).toString(), wwdrPem, validTo };
}

function googleConfig(env: NodeJS.ProcessEnv): GoogleConfig | undefined {
  // Off unless the operator turns it on: an issuer in demo mode only lets listed test users save the pass.
  if (optional(env.WALLET_GOOGLE_ENABLED)?.toLowerCase() !== "true") return undefined;
  const issuerId = optional(env.WALLET_GOOGLE_ISSUER_ID) ?? fail("issuer_id_missing");
  if (!/^[0-9]{6,25}$/.test(issuerId)) fail("issuer_id_invalid");
  const raw = optional(env.WALLET_GOOGLE_SERVICE_ACCOUNT) ?? fail("service_account_missing");
  let parsed: { type?: unknown; client_email?: unknown; private_key?: unknown; private_key_id?: unknown };
  try {
    parsed = JSON.parse(raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8"));
  } catch { return fail("service_account_invalid"); }
  if (parsed.type !== "service_account" || typeof parsed.client_email !== "string" || typeof parsed.private_key !== "string") {
    return fail("service_account_invalid");
  }
  if (!/^[a-z0-9-]{1,63}@[a-z0-9-]{1,63}\.iam\.gserviceaccount\.com$/.test(parsed.client_email)) fail("service_account_invalid");
  let privateKey: KeyObject;
  try { privateKey = createPrivateKey(parsed.private_key); } catch { return fail("service_account_key_invalid"); }
  if (privateKey.asymmetricKeyType !== "rsa") fail("service_account_key_invalid");
  const keyId = typeof parsed.private_key_id === "string" && /^[0-9a-f]{40}$/.test(parsed.private_key_id) ? parsed.private_key_id : undefined;
  return { issuerId, clientEmail: parsed.client_email, privateKey, keyId };
}

function attempt<T>(platform: "apple" | "google", problems: WalletConfig["problems"], read: () => T | undefined): T | undefined {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof Problem)) throw error;
    problems.push({ platform, reason: error.message });
    return undefined;
  }
}

export function walletConfig(env: NodeJS.ProcessEnv, options: { baseUrl: string; now?: Date }): WalletConfig {
  const now = options.now ?? new Date();
  const problems: WalletConfig["problems"] = [];
  let apple = attempt("apple", problems, () => appleConfig(env, now));
  let google = attempt("google", problems, () => googleConfig(env));
  const keyText = optional(env.WALLET_TOKEN_KEY);
  const key = keyText ? Buffer.from(keyText, "base64url") : undefined;
  const keyValid = Boolean(key && key.length === 32 && key.toString("base64url") === keyText);
  // Outside production a per-process key is fine: installed passes just stop updating after a restart.
  const usable = keyValid || (!keyText && env.NODE_ENV !== "production");
  const off = (reason: string) => {
    if (apple) problems.push({ platform: "apple", reason });
    if (google) problems.push({ platform: "google", reason });
    apple = undefined;
    google = undefined;
  };
  if (!usable) off(keyText ? "token_key_invalid" : "token_key_missing");
  // Both wallets need a public https address: Apple's web service and QR page, Google's logo and origin.
  if (!/^https:\/\//.test(options.baseUrl)) {
    if (apple) problems.push({ platform: "apple", reason: "base_url_not_https" });
    if (google) problems.push({ platform: "google", reason: "base_url_not_https" });
    apple = undefined;
    google = undefined;
  }
  return { apple, google, tokenKey: keyValid ? key! : randomBytes(32), problems };
}

export function availability(config: WalletConfig, now = new Date()): WalletAvailability {
  return {
    apple: Boolean(config.apple && now < config.apple.validTo),
    google: Boolean(config.google),
    problems: config.problems,
  };
}
