// The wallet service: configuration, the signed passes, the PassKit web service's state and balance refresh. The Express
// routes (index.ts) are a thin layer over this. Nothing here logs a value: failures are reported as fixed reason codes.
import { apnsClient } from "./apns.js";
import { buildApplePass, type ApplePassOptions } from "./apple.js";
import { availability, walletConfig, type WalletConfig } from "./config.js";
import { GoogleWallet } from "./google-api.js";
import { googleSaveUrl } from "./google.js";
import { Registrations } from "./registrations.js";
import { applePassToken, checkPassToken, passToken } from "./tokens.js";
import type { ApnsClient, PassView, RefreshResult, WalletAvailability, WalletDeps } from "./types.js";

export class WalletService {
  readonly config: WalletConfig;
  readonly mountPath: string;
  readonly registrations: Registrations;
  private readonly started: number;
  private apns?: ApnsClient;
  private google?: GoogleWallet;

  constructor(readonly deps: WalletDeps) {
    this.baseUrl = deps.baseUrl.replace(/\/+$/, "");
    this.mountPath = (deps.mountPath ?? "/api/wallet").replace(/\/+$/, "");
    this.config = walletConfig(deps.env ?? process.env, { baseUrl: this.baseUrl, now: this.now() });
    this.registrations = new Registrations(deps.stateFile);
    this.started = Math.floor(this.now().getTime() / 1000) * 1000;
    if (this.config.google) this.google = new GoogleWallet(this.config.google, this.logoUrl(), deps.fetch ?? fetch, () => this.now());
  }

  readonly baseUrl: string;

  now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  availability(): WalletAvailability {
    return availability(this.config, this.now());
  }

  /** The public logo the wallet router serves (index.ts `/assets/logo.png`); Google fetches it when a pass is saved. */
  private logoUrl(): string {
    return `${this.baseUrl}${this.mountPath}/assets/logo.png`;
  }

  /** PassKit web service root that Wallet is told about. */
  private webServiceUrl(): string {
    return `${this.baseUrl}${this.mountPath}/apple`;
  }

  updatedAt(serial: string): number {
    return this.registrations.updatedAt(serial, this.started);
  }

  /** The live web pass link for a household, only if the caller supplied an https one. */
  private webPass(householdId: string): string | undefined {
    try {
      const url = this.deps.webPassUrl?.(householdId);
      return url && /^https:\/\//.test(url) && url.length <= 512 ? url : undefined;
    } catch {
      return undefined;
    }
  }

  async applePass(view: PassView, serial: string): Promise<Buffer | undefined> {
    const apple = this.config.apple;
    if (!apple || !this.availability().apple) return undefined;
    const options: ApplePassOptions = {
      passTypeId: apple.passTypeId,
      teamId: apple.teamId,
      serial,
      webService: { url: this.webServiceUrl(), token: passToken(this.config.tokenKey, serial) },
      webPassUrl: this.webPass(serial),
      now: this.now(),
    };
    return buildApplePass(view, options, apple);
  }

  async googleSaveUrl(view: PassView, householdId: string): Promise<string | undefined> {
    if (!this.config.google || !this.google) return undefined;
    const result = await this.google.update(view, householdId, this.webPass(householdId));
    if (result !== "updated" && result !== "not_saved") {
      console.warn("Lantern Wallet save:", result);
      return undefined;
    }
    return googleSaveUrl(view, this.config.google, householdId, this.baseUrl, this.logoUrl(), this.now(), this.webPass(householdId));
  }

  /** `Authorization: ApplePass <token>` for exactly this serial. */
  authorizedApple(authorization: string | undefined, serial: string): boolean {
    const token = applePassToken(authorization);
    return Boolean(token && checkPassToken(this.config.tokenKey, serial, token));
  }

  get passTypeId(): string | undefined {
    return this.config.apple?.passTypeId;
  }

  private apnsFor(): ApnsClient | undefined {
    const apple = this.config.apple;
    if (!apple) return undefined;
    this.apns ??= this.deps.apns ?? apnsClient({ certPem: apple.certPem, keyPem: apple.keyPem, topic: apple.passTypeId });
    return this.apns;
  }

  /** After a charge: tell both wallets the pass changed. Best effort, never throws, reports counts and codes only. */
  async refresh(householdId: string): Promise<RefreshResult> {
    const result: RefreshResult = { apple: { devices: 0, pushed: 0 }, google: "skipped" };
    const outcomes: Record<string, number> = {};
    try {
      if (this.config.apple) {
        this.registrations.touch(householdId, this.now().getTime(), this.started);
        const devices = this.registrations.devices(householdId);
        const apns = this.apnsFor();
        result.apple.devices = devices.length;
        if (apns) {
          for (const device of devices) {
            const outcome = await apns.push(device.pushToken).catch(() => "retry" as const);
            outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
            if (outcome === "sent") result.apple.pushed++;
            else if (outcome === "unregistered") this.registrations.unregister(householdId, device.deviceId);
          }
        }
      }
    } catch {
      // Best effort.
    }
    try {
      if (this.google) {
        const view = await this.deps.getPassView(householdId);
        result.google = view ? await this.google.update(view, householdId, this.webPass(householdId)) : "skipped";
      }
    } catch {
      result.google = "error";
    }
    // Counts and fixed codes only, so an operator can see a refresh ran and what APNs said; never an id or token.
    console.info("Lantern Wallet refresh:", JSON.stringify({ devices: result.apple.devices, apns: outcomes, google: result.google }));
    return result;
  }

  close(): void {
    this.apns?.close();
  }
}

export const createWalletService = (deps: WalletDeps): WalletService => new WalletService(deps);
