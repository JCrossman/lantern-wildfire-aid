// A generic square-QR pass allows at most four secondary/auxiliary fields combined.
// The last two of six possible categories use header slots; no balance depends on a hidden back field.
import type { AppleConfig } from "./config.js";
import { DISCLAIMER, ORGANIZATION, PASS_TITLE, PRIVACY, frontEntitlements, money, orderedBalances, serviceName, statusName, totalBalance, whereToSpend, whereToUse } from "./content.js";
import { appleIcon, appleLogo } from "./images.js";
import { buildPkpass } from "./pkpass.js";
import type { PassView } from "./types.js";

export const appleMediaType = "application/vnd.apple.pkpass";

export interface ApplePassOptions {
  passTypeId: string;
  teamId: string;
  /** The pass's serial: the household id, an opaque id that is never in the QR. */
  serial: string;
  /** PassKit web service; both are left out when the base URL is not https (Wallet would reject the pass). */
  webService?: { url: string; token: string };
  /** The household's live web pass, linked from the back. */
  webPassUrl?: string;
  now: Date;
}

/** W3C date-time without milliseconds, as Wallet expects. */
export const w3c = (instant: Date): string => instant.toISOString().replace(/\.\d{3}Z$/, "Z");

// Lantern's colours: dark navy with white values, light-amber labels (all above 4.5:1 on the navy).
const colours = { background: "rgb(14, 44, 79)", foreground: "rgb(255, 255, 255)", label: "rgb(255, 214, 120)" };

export function applePassJson(view: PassView, options: ApplePassOptions): Record<string, unknown> {
  const balances = orderedBalances(view);
  const primary = balances.length
    ? {
        key: "balance",
        label: "DEMO TOTAL LEFT / CATEGORY LIMITS",
        value: money(totalBalance(view)),
        changeMessage: "Your category-restricted total is now %@",
      }
    : { key: "status", label: "DEMO FUNDS", value: "No funded support", changeMessage: "Your pass was updated" };

  const monetary = balances.map(b => ({
    key: `remaining-${b.category}`, label: `${serviceName(b.category)} left`.toUpperCase(), value: money(b.remaining_cents),
    changeMessage: `${serviceName(b.category)} balance is now %@`,
  }));
  const fields = [
    ...monetary.slice(0, 4),
    ...frontEntitlements(view, Math.max(0, 4 - monetary.length)).map((e) => ({
      key: `svc-${e.service}`,
      label: `${serviceName(e.service)} service`.toUpperCase(),
      value: statusName(e.status),
      changeMessage: `${serviceName(e.service)}: %@`,
    })),
  ];

  const back = [
    { key: "disclaimer", label: "Prototype", value: DISCLAIMER },
    ...(options.webPassUrl
      ? [{ key: "live", label: "Live balances", value: options.webPassUrl, attributedValue: `<a href="${options.webPassUrl}">Open my live balances</a>` }]
      : []),
    ...view.balances.map((b) => ({
      key: `balance-${b.category}`,
      label: `${serviceName(b.category)} left`,
      value: `${money(b.remaining_cents)}. ${whereToSpend(b.category)}`,
      changeMessage: `${serviceName(b.category)} balance is now %@`,
    })),
    ...view.entitlements
      .filter((e) => !view.balances.some((b) => b.category === e.service))
      .map((e) => ({ key: `where-${e.service}`, label: serviceName(e.service), value: `${statusName(e.status)}. ${whereToUse(e.service)}` })),
    { key: "short-code", label: "Printed code", value: view.short_code },
    { key: "privacy", label: "Privacy", value: PRIVACY },
    { key: "updated", label: "Updated", value: w3c(options.now) },
  ].map((field) => ({ ...field, dataDetectorTypes: field.key === "live" ? ["PKDataDetectorTypeLink"] : [] }));

  return {
    formatVersion: 1,
    passTypeIdentifier: options.passTypeId,
    teamIdentifier: options.teamId,
    serialNumber: options.serial,
    ...(options.webService ? { webServiceURL: options.webService.url, authenticationToken: options.webService.token } : {}),
    organizationName: ORGANIZATION,
    description: `${PASS_TITLE} (prototype)`,
    logoText: view.first_name,
    backgroundColor: colours.background,
    foregroundColor: colours.foreground,
    labelColor: colours.label,
    sharingProhibited: true,
    relevantDate: w3c(options.now),
    // The ONLY thing in the barcode is the opaque code. The short code is printed under it for the cashier to type.
    barcodes: [{ format: "PKBarcodeFormatQR", message: view.code, messageEncoding: "iso-8859-1", altText: view.short_code }],
    generic: {
      headerFields: monetary.slice(4).map((field, index) => ({ ...field, label: serviceName(balances[index + 4]!.category).toUpperCase() })),
      primaryFields: [primary],
      secondaryFields: fields.slice(0, 2),
      auxiliaryFields: fields.slice(2),
      backFields: back,
    },
  };
}

export async function buildApplePass(view: PassView, options: ApplePassOptions, signer: AppleConfig): Promise<Buffer> {
  const files: Record<string, Buffer> = { "pass.json": Buffer.from(JSON.stringify(applePassJson(view, options))) };
  [29, 58, 87].forEach((size, i) => { files[`icon${i ? `@${i + 1}x` : ""}.png`] = appleIcon(size); });
  [50, 100, 150].forEach((size, i) => { files[`logo${i ? `@${i + 1}x` : ""}.png`] = appleLogo(size); });
  return buildPkpass(files, signer, options.now);
}
