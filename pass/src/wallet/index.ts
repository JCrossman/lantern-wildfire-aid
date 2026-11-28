import { Router } from "express";
import type { RefreshResult, WalletAvailability, WalletDeps } from "./types.js";

export type { ApnsClient, PassView, RefreshResult, WalletAvailability, WalletDeps } from "./types.js";

export type WalletRouter = Router & {
  /** Update the pass in both wallets after a charge. Best effort: never throws. */
  refreshPass(householdId: string): Promise<RefreshResult>;
  /** Which native save actions work right now (also served at GET <mount>/availability). */
  availability(): WalletAvailability;
};

let current: WalletRouter | undefined;

/** Interface-first stub: every endpoint answers 501 until the real implementation lands. */
export function createWalletRouter(deps: WalletDeps): WalletRouter {
  void deps;
  const router = Router() as WalletRouter;
  const notBuilt = (_req: unknown, res: { status(n: number): { json(b: unknown): void } }) =>
    res.status(501).json({ error: "wallet_not_implemented" });
  router.get("/availability", (_req, res) => res.json({ apple: false, google: false, problems: [] }));
  router.get(/^\/apple\/([^/]+)\.pkpass$/, notBuilt);
  router.get("/google/:householdId", notBuilt);
  router.post("/refresh", notBuilt);
  router.availability = () => ({ apple: false, google: false, problems: [] });
  router.refreshPass = async () => ({ apple: { devices: 0, pushed: 0 }, google: "skipped" });
  current = router;
  return router;
}

/** Update the pass of one household in both wallets, using the most recently created wallet router. Never throws. */
export async function refreshPass(householdId: string): Promise<RefreshResult> {
  try {
    return current ? await current.refreshPass(householdId) : { apple: { devices: 0, pushed: 0 }, google: "skipped" };
  } catch {
    return { apple: { devices: 0, pushed: 0 }, google: "error" };
  }
}
