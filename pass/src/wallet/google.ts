// Google Wallet: a generic pass class and object with the same fields as the Apple pass. The QR holds ONLY the LP1 code.
// "Add to Google Wallet" is a signed JWT link; balance changes are PATCHed through the Wallet Objects API.
import { createSign } from "node:crypto";
import type { GoogleConfig } from "./config.js";
import { allowanceCategories } from "../types.js";
import { DISCLAIMER, PASS_TITLE, PRIVACY, money, orderedBalances, serviceName, statusName, totalBalance, whereToSpend, whereToUse } from "./content.js";
import type { PassView } from "./types.js";

export const googleSaveOrigin = "https://pay.google.com/gp/v/save/";

const text = (value: string) => ({ defaultValue: { language: "en-CA", value } });
const b64 = (data: string | Buffer) => Buffer.from(data).toString("base64url");

export const googleClassId = (config: GoogleConfig) => `${config.issuerId}.lantern_pass_v1`;
export const googleObjectId = (config: GoogleConfig, householdId: string) =>
  `${config.issuerId}.lantern_${householdId.replace(/[^A-Za-z0-9._-]/g, "_")}`;

export const googleClass = (config: GoogleConfig) => ({
  id: googleClassId(config),
  classTemplateInfo: {
    cardTemplateOverride: {
      cardRowTemplateInfos: [allowanceCategories.slice(0, 3), allowanceCategories.slice(3)].map(row => ({
        threeItems: Object.fromEntries(row.map((category, index) => [
          ["startItem", "middleItem", "endItem"][index]!,
          { firstValue: { fields: [{ fieldPath: `object.textModulesData['balance-${category}']` }] } },
        ])),
      })),
    },
  },
});

export function googleObject(view: PassView, config: GoogleConfig, householdId: string, logoUrl: string, webPassUrl?: string): Record<string, unknown> {
  const balances = orderedBalances(view);
  const services = view.entitlements.filter(e => !balances.some(b => b.category === e.service));
  const modules = [
    ...balances.map(b => ({ id: `balance-${b.category}`, header: `${serviceName(b.category)} left`, body: money(b.remaining_cents) })),
    { id: "spending", header: "Category-restricted support", body: "Each amount can only be spent in its labelled category.\n" + balances.map(b => `${serviceName(b.category)}: ${whereToSpend(b.category)}`).join("\n") },
    ...(services.length ? [{ id: "services", header: "Services (not cash)", body: services.map(e => `${serviceName(e.service)}: ${statusName(e.status)}. ${whereToUse(e.service)}`).join("\n") }] : []),
    { id: "privacy", header: "Privacy", body: PRIVACY },
    { id: "prototype", header: "Prototype", body: DISCLAIMER },
  ];
  return {
    id: googleObjectId(config, householdId),
    classId: googleClassId(config),
    state: "ACTIVE",
    hexBackgroundColor: "#0e2c4f",
    logo: { sourceUri: { uri: logoUrl }, contentDescription: text("Lantern") },
    cardTitle: text(`${PASS_TITLE} - demo`),
    header: text(balances.length ? `${money(totalBalance(view))} total left` : "No funded support"),
    subheader: text(`${view.first_name} / category limits apply`),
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
      genericClasses: [googleClass(config)],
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
