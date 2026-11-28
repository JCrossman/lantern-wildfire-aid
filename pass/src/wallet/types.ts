import type { Request } from "express";

/** What the wallet needs to know about one household's pass. Contains no more than the pass may show. */
export interface PassView {
  first_name: string;
  /** `LP1.<base64url opaque>`: the ONLY thing the QR barcode holds. */
  code: string;
  /** Printed fallback `XXXX-XXXX`, shown under the QR. */
  short_code: string;
  /** Integer cents only. `category` is e.g. "groceries" | "pharmacy" | "fuel". */
  balances: { category: string; remaining_cents: number }[];
  /** `service` is an EntitlementService, `status` an EntitlementStatus (docs/contract.md). */
  entitlements: { service: string; status: string }[];
}

export interface WalletDeps {
  /** Public https base URL of lantern-pass, no trailing slash (e.g. https://lantern-pass.<aca-domain>). */
  baseUrl: string;
  /** Resolve a household's pass view; null when the household or pass does not exist or is revoked. */
  getPassView(householdId: string): Promise<PassView | null>;
  /** Where the router is mounted; Apple is told `${baseUrl}${mountPath}/apple` as its web service. Default `/api/wallet`. */
  mountPath?: string;
  /** When set, the router also serves `POST /refresh {household_id}` guarded by header `x-lantern-service-secret`. */
  serviceSecret?: string;
  /** Guard for the two resident download endpoints (household session). Return false to answer 403. Default: allow. */
  authorize?: (req: Request, householdId: string) => boolean | Promise<boolean>;
  /** Defaults to process.env. Only WALLET_* variables are read (see README.md). */
  env?: NodeJS.ProcessEnv;
  /** The household's live web pass, shown as a "Live balances" link on the back of both passes. https only; it must carry no personal details. */
  webPassUrl?: (householdId: string) => string | undefined;
  /** Optional JSON file that keeps Apple device registrations across restarts (best effort). */
  stateFile?: string;
  /** Test seams. */
  now?: () => Date;
  fetch?: typeof fetch;
  apns?: ApnsClient;
}

export interface ApnsClient {
  push(pushToken: string): Promise<"sent" | "unregistered" | "retry" | "rejected">;
  close(): void;
}

/** Which native "Add to Wallet" actions can work right now. The UI hides a button when its flag is false. */
export interface WalletAvailability {
  apple: boolean;
  google: boolean;
  /** Fixed reason codes only, never values (e.g. "certificate_missing"). */
  problems: { platform: "apple" | "google"; reason: string }[];
}

export interface RefreshResult {
  apple: { devices: number; pushed: number };
  google: "updated" | "not_saved" | "rejected" | "skipped" | "error";
}
