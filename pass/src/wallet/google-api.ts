// Google Wallet Objects API, best effort. The class is created once if it is missing; an object is only ever PATCHed (the
// user adds it from the save link, so a 404 just means nobody has saved this pass yet).
import type { GoogleConfig } from "./config.js";
import { googleClass, googleClassId, googleObject, googleObjectId, serviceAssertion } from "./google.js";
import type { PassView, RefreshResult } from "./types.js";

const api = "https://walletobjects.googleapis.com/walletobjects/v1";
const tokenUrl = "https://oauth2.googleapis.com/token";

export class GoogleWallet {
  private token?: { value: string; expires: number };
  private classReady = false;

  constructor(
    private readonly config: GoogleConfig,
    private readonly logoUrl: string,
    private readonly request: typeof fetch,
    private readonly now: () => Date,
  ) {}

  private async accessToken(force = false): Promise<string | undefined> {
    const at = this.now().getTime();
    if (!force && this.token && this.token.expires > at + 60_000) return this.token.value;
    const response = await this.request(tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: serviceAssertion(this.config, this.now()),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return undefined;
    const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof body.access_token !== "string") return undefined;
    this.token = { value: body.access_token, expires: at + (typeof body.expires_in === "number" ? body.expires_in : 3000) * 1000 };
    return this.token.value;
  }

  private async call(method: string, path: string, body?: unknown): Promise<Response | undefined> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.accessToken(attempt > 0);
      if (!token) return undefined;
      const response = await this.request(`${api}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status !== 401) return response;
    }
    return undefined;
  }

  private async ensureClass(): Promise<boolean> {
    if (this.classReady) return true;
    const id = googleClassId(this.config);
    const found = await this.call("GET", `/genericClass/${encodeURIComponent(id)}`);
    if (found?.status === 404) {
      const created = await this.call("POST", "/genericClass", googleClass(this.config));
      if (created?.ok) return (this.classReady = true);
      if (created?.status !== 409) return false;
    } else if (!found?.ok) return false;
    // The save JWT does not replace the template on an already-existing class.
    const updated = await this.call("PATCH", `/genericClass/${encodeURIComponent(id)}`, { classTemplateInfo: googleClass(this.config).classTemplateInfo });
    return (this.classReady = Boolean(updated?.ok));
  }

  async update(view: PassView, householdId: string, webPassUrl?: string): Promise<RefreshResult["google"]> {
    try {
      if (!(await this.ensureClass())) return "rejected";
      const object = googleObject(view, this.config, householdId, this.logoUrl, webPassUrl);
      const response = await this.call("PATCH", `/genericObject/${encodeURIComponent(googleObjectId(this.config, householdId))}`, object);
      if (!response) return "rejected";
      if (response.ok) return "updated";
      if (response.status === 404) return "not_saved";
      return response.status === 429 || response.status >= 500 ? "error" : "rejected";
    } catch {
      return "error";
    }
  }
}
