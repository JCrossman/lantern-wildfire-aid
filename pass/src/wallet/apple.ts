// Apple Wallet: a `generic` pass titled Lantern Pass. The QR holds ONLY the LP1 code. The front shows the first name, the
// groceries allowance remaining and the first ready services; the back says where to use each service and carries the
// prototype disclaimer. The pass asks our PassKit web service for fresh balances (see service.ts and webservice.ts).
import type { AppleConfig } from "./config.js";
import { DISCLAIMER, ORGANIZATION, PASS_TITLE, PRIVACY, frontEntitlements, headlineBalance, money, serviceName, statusName, whereToSpend, whereToUse } from "./content.js";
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
  const headline = headlineBalance(view);
  const primary = headline
    ? {
        key: "balance",
        label: `${serviceName(headline.category)} allowance left`.toUpperCase(),
        value: money(headline.remaining_cents),
        changeMessage: `${serviceName(headline.category)} balance is now %@`,
      }
    : { key: "status", label: PASS_TITLE.toUpperCase(), value: "Ready", changeMessage: "Your pass was updated" };

  const secondary = [
    { key: "holder", label: "NAME", value: view.first_name },
    ...frontEntitlements(view, 2).map((e) => ({
      key: `svc-${e.service}`,
      label: serviceName(e.service).toUpperCase(),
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
    logoText: PASS_TITLE,
    backgroundColor: colours.background,
    foregroundColor: colours.foreground,
    labelColor: colours.label,
    sharingProhibited: true,
    relevantDate: w3c(options.now),
    // The ONLY thing in the barcode is the opaque code. The short code is printed under it for the cashier to type.
    barcodes: [{ format: "PKBarcodeFormatQR", message: view.code, messageEncoding: "iso-8859-1", altText: view.short_code }],
    generic: {
      headerFields: [{ key: "prototype", label: "", value: "PROTOTYPE" }],
      primaryFields: [primary],
      secondaryFields: secondary,
      auxiliaryFields: [],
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
