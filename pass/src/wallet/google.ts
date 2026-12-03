// Google Wallet: a generic pass class and object with the same fields as the Apple pass. The QR holds ONLY the LP1 code.
// "Add to Google Wallet" is a signed JWT link; balance changes are PATCHed through the Wallet Objects API.
import { createSign } from "node:crypto";
import type { GoogleConfig } from "./config.js";
import { DISCLAIMER, PASS_TITLE, PRIVACY, frontEntitlements, headlineBalance, money, serviceName, statusName, whereToSpend, whereToUse } from "./content.js";
import type { PassView } from "./types.js";

export const googleSaveOrigin = "https://pay.google.com/gp/v/save/";

const text = (value: string) => ({ defaultValue: { language: "en-CA", value } });
const b64 = (data: string | Buffer) => Buffer.from(data).toString("base64url");

export const googleClassId = (config: GoogleConfig) => `${config.issuerId}.lantern_pass_v1`;
export const googleObjectId = (config: GoogleConfig, householdId: string) =>
  `${config.issuerId}.lantern_${householdId.replace(/[^A-Za-z0-9._-]/g, "_")}`;

export function googleObject(view: PassView, config: GoogleConfig, householdId: string, logoUrl: string, webPassUrl?: string): Record<string, unknown> {
  const headline = headlineBalance(view);
  const modules = [
    ...(headline ? [{ id: "balance", header: `${serviceName(headline.category)} allowance left`, body: money(headline.remaining_cents) }] : []),
    { id: "holder", header: "Name", body: view.first_name },
    ...frontEntitlements(view, 2).map((e) => ({ id: `svc-${e.service}`, header: serviceName(e.service), body: statusName(e.status) })),
    ...view.balances.map((b) => ({ id: `where-${b.category}`, header: `Where to use: ${serviceName(b.category)}`, body: whereToSpend(b.category) })),
    ...view.entitlements
      .filter((e) => !view.balances.some((b) => b.category === e.service))
      .map((e) => ({ id: `where-${e.service}`, header: `Where to use: ${serviceName(e.service)}`, body: `${statusName(e.status)}. ${whereToUse(e.service)}` })),
    { id: "privacy", header: "Privacy", body: PRIVACY },
    { id: "prototype", header: "Prototype", body: DISCLAIMER },
  ];
  return {
    id: googleObjectId(config, householdId),
    classId: googleClassId(config),
    state: "ACTIVE",
    hexBackgroundColor: "#0e2c4f",
    logo: { sourceUri: { uri: logoUrl }, contentDescription: text("Lantern") },
    cardTitle: text(PASS_TITLE),
    header: text(headline ? `${money(headline.remaining_cents)} ${serviceName(headline.category).toLowerCase()} left` : view.first_name),
    subheader: text(view.first_name),
    // The ONLY thing in the barcode is the opaque code; the short code is printed under it.
    barcode: { type: "QR_CODE", value: view.code, alternateText: view.short_code },
    textModulesData: modules,
    ...(webPassUrl ? { linksModuleData: { uris: [{ id: "live", uri: webPassUrl, description: "Open my live balances" }] } } : {}),
  };
}

export function signJwt(privateKey: GoogleConfig["privateKey"], header: Record<string, unknown>, claims: Record<string, unknown>): string {
  const input = `${b64(JSON.stringify(header))}.${b64(JSON.stringify(claims))}`;
  return `${input}.${createSign("RSA-SHA256").update(input).sign(privateKey).toString("base64url")}`;
}

const header = (config: GoogleConfig) => ({ alg: "RS256", typ: "JWT", ...(config.keyId ? { kid: config.keyId } : {}) });

/** The "Add to Google Wallet" link for one pass. The JWT carries the object, so it is as private as the pass itself.
 * `logoUrl` must be a URL the wallet router really serves: Google refuses the whole save if it cannot fetch the logo. */
export function googleSaveUrl(view: PassView, config: GoogleConfig, householdId: string, baseUrl: string, logoUrl: string, now: Date, webPassUrl?: string): string {
  const claims = {
    iss: config.clientEmail,
    aud: "google",
    typ: "savetowallet",
    iat: Math.floor(now.getTime() / 1000),
    origins: [new URL(baseUrl).origin],
    payload: {
      genericClasses: [{ id: googleClassId(config) }],
      genericObjects: [googleObject(view, config, householdId, logoUrl, webPassUrl)],
    },
  };
  return `${googleSaveOrigin}${signJwt(config.privateKey, header(config), claims)}`;
}

export const serviceAssertion = (config: GoogleConfig, now: Date): string =>
  signJwt(config.privateKey, header(config), {
    iss: config.clientEmail,
    scope: "https://www.googleapis.com/auth/wallet_object.issuer",
    aud: "https://oauth2.googleapis.com/token",
    iat: Math.floor(now.getTime() / 1000),
    exp: Math.floor(now.getTime() / 1000) + 3000,
  });
