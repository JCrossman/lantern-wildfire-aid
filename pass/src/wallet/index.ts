// Lantern Pass wallet module: Apple Wallet (.pkpass) and Google Wallet passes for a household, with balance refresh.
//
//   app.use("/api/wallet", createWalletRouter({ baseUrl, getPassView, serviceSecret, authorize }));
//   await refreshPass(householdId);                     // after the Pay service captures a charge; never throws
//
// The QR on both passes holds ONLY the LP1 code. Native saving is offered only when Lantern's own signing configuration is
// present and valid (see config.ts and README.md); until then `availability()` says so and the UI keeps to the web pass.
import express, { Router, type NextFunction, type Request, type Response } from "express";
import { appleMediaType } from "./apple.js";
import { googleLogo } from "./images.js";
import type { Registrations } from "./registrations.js";
import { createWalletService, type WalletService } from "./service.js";
import { sameSecret } from "./tokens.js";
import type { PassView, RefreshResult, WalletAvailability, WalletDeps } from "./types.js";

export type { ApnsClient, PassView, RefreshResult, WalletAvailability, WalletDeps } from "./types.js";

export type WalletRouter = Router & {
  /** Update the pass in both wallets after a charge. Best effort: never throws. */
  refreshPass(householdId: string): Promise<RefreshResult>;
  /** Which native save actions work right now, with fixed reason codes for the operator (GET <mount>/availability serves only the flags). */
  availability(): WalletAvailability;
  /** Apple device registrations, so a durable store can persist them. */
  registrations: Registrations;
};

const idPattern = /^[A-Za-z0-9._~-]{1,128}$/;
const devicePattern = /^[A-Za-z0-9._-]{1,128}$/;
const pushTokenPattern = /^[A-Za-z0-9]{8,256}$/;
const empty = (): RefreshResult => ({ apple: { devices: 0, pushed: 0 }, google: "skipped" });

let current: WalletRouter | undefined;

const noStore = (res: Response) => res.set("Cache-Control", "no-store");

async function allowed(deps: WalletDeps, req: Request, householdId: string): Promise<boolean> {
  if (!deps.authorize) return true;
  try {
    return Boolean(await deps.authorize(req, householdId));
  } catch {
    return false;
  }
}

type ViewResult = { kind: "ok"; view: PassView } | { kind: "missing" } | { kind: "unavailable" };

// A throwing getPassView means the live ledger is not available: say so (503) rather than "not found", and never build a pass from stale funds.
async function viewOf(deps: WalletDeps, householdId: string): Promise<ViewResult> {
  try {
    const view = await deps.getPassView(householdId);
    return view ? { kind: "ok", view } : { kind: "missing" };
  } catch {
    return { kind: "unavailable" };
  }
}

export function createWalletRouter(deps: WalletDeps): WalletRouter {
  const service: WalletService = createWalletService(deps);
  const router = Router() as WalletRouter;
  router.use(express.json({ limit: "8kb" }));

  router.get("/availability", (_req, res) => {
    const { apple, google } = service.availability();
    noStore(res).json({ apple, google });
  });

  // Public, no personal data: the picture Google shows on the pass.
  router.get("/assets/logo.png", (_req, res) => {
    res.set("Cache-Control", "public, max-age=86400").type("image/png").send(googleLogo());
  });

  // ---- Resident downloads (guarded by the household session through deps.authorize) ----
  router.get(/^\/apple\/([^/]+)\.pkpass$/, async (req, res) => {
    const householdId = req.params[0] ?? "";
    if (!idPattern.test(householdId)) return void res.status(400).json({ error: "bad_household" });
    if (!(await allowed(deps, req, householdId))) return void res.status(403).json({ error: "forbidden" });
    if (!service.availability().apple) return void noStore(res).status(503).json({ error: "apple_wallet_unavailable" });
    const loaded = await viewOf(deps, householdId);
    if (loaded.kind === "unavailable") return void noStore(res).set("Retry-After", "30").status(503).json({ error: "balance_unavailable" });
    if (loaded.kind === "missing") return void res.status(404).json({ error: "pass_not_found" });
    try {
      const pass = await service.applePass(loaded.view, householdId);
      if (!pass) return void noStore(res).status(503).json({ error: "apple_wallet_unavailable" });
      noStore(res).set("Content-Disposition", 'attachment; filename="lantern-pass.pkpass"').type(appleMediaType).send(pass);
    } catch {
      res.status(500).json({ error: "apple_pass_failed" });
    }
  });

  router.get("/google/:householdId", async (req, res) => {
    const householdId = req.params.householdId ?? "";
    if (!idPattern.test(householdId)) return void res.status(400).json({ error: "bad_household" });
    if (!(await allowed(deps, req, householdId))) return void res.status(403).json({ error: "forbidden" });
    if (!service.availability().google) return void noStore(res).status(503).json({ error: "google_wallet_unavailable" });
    const loaded = await viewOf(deps, householdId);
    if (loaded.kind === "unavailable") return void noStore(res).set("Retry-After", "30").status(503).json({ error: "balance_unavailable" });
    if (loaded.kind === "missing") return void res.status(404).json({ error: "pass_not_found" });
    try {
      const saveUrl = await service.googleSaveUrl(loaded.view, householdId);
      if (!saveUrl) return void noStore(res).status(503).json({ error: "google_wallet_unavailable" });
      if (req.query.redirect === "1") return void noStore(res).redirect(302, saveUrl);
      noStore(res).json({ save_url: saveUrl });
    } catch {
      res.status(500).json({ error: "google_pass_failed" });
    }
  });

  // ---- Balance refresh, called by Lantern Pass after a charge (service secret) ----
  router.post("/refresh", async (req, res) => {
    if (!deps.serviceSecret) return void res.status(404).json({ error: "not_found" });
    if (!sameSecret(deps.serviceSecret, req.get("x-lantern-service-secret"))) return void res.status(401).json({ error: "unauthorized" });
    const householdId = (req.body as { household_id?: unknown } | undefined)?.household_id;
    if (typeof householdId !== "string" || !idPattern.test(householdId)) return void res.status(400).json({ error: "bad_household" });
    noStore(res).json(await router.refreshPass(householdId));
  });

  // ---- Apple's PassKit web service. Wallet calls it with `Authorization: ApplePass <token>` for exactly one pass. ----
  const apple = Router();
  const ours = (req: Request): boolean => service.availability().apple && req.params.passTypeId === service.passTypeId;

  // One line per Wallet call, e.g. "GET passes 200", so an operator can see whether a device fetched an update.
  // Method, route kind and status only: never a device id, serial, token or body.
  apple.use((req, res, next) => {
    const kind = /^\/v1\/(devices|passes|log)(\/|$)/.exec(req.path)?.[1] ?? "other";
    res.on("finish", () => console.info("Lantern Wallet PassKit:", req.method, kind, res.statusCode));
    next();
  });

  apple.post("/v1/devices/:deviceId/registrations/:passTypeId/:serial", (req, res) => {
    const { deviceId = "", serial = "" } = req.params;
    if (!ours(req) || !idPattern.test(serial) || !devicePattern.test(deviceId)) return void res.status(404).end();
    if (!service.authorizedApple(req.get("authorization"), serial)) return void res.status(401).end();
    const pushToken = (req.body as { pushToken?: unknown } | undefined)?.pushToken;
    if (typeof pushToken !== "string" || !pushTokenPattern.test(pushToken)) return void res.status(400).end();
    res.status(service.registrations.register(serial, deviceId, pushToken) ? 201 : 200).end();
  });

  apple.delete("/v1/devices/:deviceId/registrations/:passTypeId/:serial", (req, res) => {
    const { deviceId = "", serial = "" } = req.params;
    if (!ours(req) || !idPattern.test(serial) || !devicePattern.test(deviceId)) return void res.status(404).end();
    if (!service.authorizedApple(req.get("authorization"), serial)) return void res.status(401).end();
    service.registrations.unregister(serial, deviceId);
    res.status(200).end();
  });

  // Apple sends no token on this one; it only ever names serials the device itself registered.
  apple.get("/v1/devices/:deviceId/registrations/:passTypeId", (req, res) => {
    const { deviceId = "" } = req.params;
    if (!ours(req) || !devicePattern.test(deviceId)) return void res.status(404).end();
    const given = req.query.passesUpdatedSince;
    const since = typeof given === "string" && /^\d{1,15}$/.test(given) ? Number(given) : undefined;
    const changed = service.registrations.changedFor(deviceId, since, service.updatedAt(""));
    if (!changed) return void res.status(204).end();
    noStore(res).json({ serialNumbers: changed.serials, lastUpdated: String(changed.lastUpdated) });
  });

  apple.get("/v1/passes/:passTypeId/:serial", async (req, res) => {
    const serial = req.params.serial ?? "";
    if (!ours(req) || !idPattern.test(serial)) return void res.status(404).end();
    if (!service.authorizedApple(req.get("authorization"), serial)) return void res.status(401).end();
    const updated = service.updatedAt(serial);
    const since = Date.parse(req.get("if-modified-since") ?? "");
    if (Number.isFinite(since) && since >= updated) return void res.status(304).end();
    const loaded = await viewOf(deps, serial);
    if (loaded.kind === "unavailable") return void res.set("Retry-After", "30").status(503).end();
    if (loaded.kind === "missing") return void res.status(404).end();
    try {
      const pass = await service.applePass(loaded.view, serial);
      if (!pass) return void res.status(404).end();
      res.set("Last-Modified", new Date(updated).toUTCString()).type(appleMediaType).send(pass);
    } catch {
      res.status(500).end();
    }
  });

  // Wallet's own error log. Accepted and dropped: its text is not ours to store or print.
  apple.post("/v1/log", (_req, res) => void res.status(200).end());

  router.use("/apple", apple);

  router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(error);
    const status = (error as { status?: unknown } | undefined)?.status;
    res.status(typeof status === "number" && status >= 400 && status < 500 ? status : 500).json({ error: "bad_request" });
  });

  router.availability = () => service.availability();
  router.registrations = service.registrations;
  router.refreshPass = async (householdId) => {
    try {
      return await service.refresh(householdId);
    } catch {
      return { ...empty(), google: "error" };
    }
  };
  current = router;
  return router;
}

/** Update the pass of one household in both wallets, using the most recently created wallet router. Never throws. */
export async function refreshPass(householdId: string): Promise<RefreshResult> {
  try {
    return current ? await current.refreshPass(householdId) : empty();
  } catch {
    return { ...empty(), google: "error" };
  }
}
