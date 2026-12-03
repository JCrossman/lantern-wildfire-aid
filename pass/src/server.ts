import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp, passGateExempt } from "./app.js";
import { storeFromEnv } from "./durable.js";
import { createGate, gateConfigFromEnv } from "./gate.js";
import { bootPassPersistence } from "./persistence.js";
import { SessionStore } from "./sessions.js";
import { PassStore } from "./store.js";
import { createWalletRouter, type PassView } from "./wallet/index.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const seedDir = process.env.SEED_DIR ?? resolve(root, "../story/data");
const stateFile = process.env.DATA_FILE ?? resolve(root, ".data/pass.json");
const walletFile = resolve(root, ".data/wallet-registrations.json");
// With DATABASE_URL, Postgres is the source of truth and the files are only read once, as a lossless import.
const docStore = storeFromEnv(process.env);
const store = new PassStore(seedDir, docStore ? undefined : stateFile);
const sessions = new SessionStore();
const passUrl = process.env.PASS_URL ?? "http://localhost:4002";
const gateConfig = gateConfigFromEnv(process.env, process.env.SERVICE_SECRET);
const walletRouter = createWalletRouter({
  baseUrl: passUrl,
  serviceSecret: process.env.SERVICE_SECRET,
  authorize: (req, householdId) => service.walletOwner(req, householdId),
  stateFile: docStore ? undefined : walletFile,
  webPassUrl: id => `${passUrl}/pass/${encodeURIComponent(id)}`,
  getPassView: async (householdId): Promise<PassView | null> => {
    const household = store.household(householdId);
    const pass = store.active(householdId);
    if (!household || !pass) return null;
    const funds = await service.ledger(household);
    if (funds.source !== "live") throw new Error("Live balances are unavailable; use the web pass for status.");
    if (store.active(householdId)?.id !== pass.id) return null;
    const active = funds.allowances.filter(a => a.status === "active" && Date.parse(a.valid_from) <= store.now() && Date.parse(a.valid_to) > store.now());
    const categories = [...new Set(active.map(a => a.category))];
    return { first_name: household.first_name, code: pass.code, short_code: pass.short_code, balances: categories.map(category => ({ category, remaining_cents: active.filter(a => a.category === category).reduce((sum, a) => sum + a.remaining_cents, 0) })), entitlements: household.entitlements.map(e => ({ service: e.service, status: e.status })) };
  },
});
const durable = docStore ? await bootPassPersistence(docStore, { store, registrations: walletRouter.registrations, sessions }, { state: stateFile, wallet: walletFile }) : null;
durable?.persister.start(2000);
const service = createApp({
  store, seedDir, sessions,
  durable: durable?.persister,
  serviceSecret: process.env.SERVICE_SECRET,
  appUrl: process.env.APP_URL,
  payUrl: process.env.PAY_URL,
  passUrl: process.env.PASS_URL,
  demoAuth: process.env.DEMO_AUTH_ENABLED !== "false",
  walletRouter,
  gate: gateConfig ? createGate({ ...gateConfig, exempt: passGateExempt }) : undefined,
  staticDir: existsSync(resolve(root, "dist")) ? resolve(root, "dist") : undefined,
});
const port = Number(process.env.PORT ?? 4002);
const server = service.app.listen(port, "0.0.0.0", () => {
  console.log(`Lantern Pass listening on port ${port} (simulated services, access gate ${gateConfig ? "on" : "off"})`);
  console.log(`storage: ${durable ? `postgres, ${durable.origin}` : `file ${stateFile}`}`);
});
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    server.close();
    void (durable?.persister.stop() ?? Promise.resolve()).finally(() => (docStore?.close() ?? Promise.resolve()).finally(() => process.exit(0)));
  });
}
