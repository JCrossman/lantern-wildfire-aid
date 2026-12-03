import { createApp } from "./api.js";
import { createDispatchService } from "./dispatch.js";
import { MemoryDocStore, storeFromEnv } from "./durable.js";
import { createGate, gateConfigFromEnv } from "./gate.js";
import { passcodeFromEnv } from "./security.js";
import { loadSeed, Store } from "./store.js";

const ai = {
  endpoint: process.env.AZURE_OPENAI_ENDPOINT,
  key: process.env.AZURE_OPENAI_API_KEY,
  deployment: process.env.AZURE_OPENAI_DEPLOYMENT,
  clientId: process.env.AZURE_CLIENT_ID,
};
const coordinatorPasscode = passcodeFromEnv("COORDINATOR_PASSCODE");
const positive = (value: string | undefined) => { const n = Number(value); return Number.isSafeInteger(n) && n > 0 ? n : undefined; };
const gateConfig = gateConfigFromEnv(process.env, process.env.SERVICE_SECRET);
const store = await loadSeed(new Store(ai), process.env.SEED_DIR);
const production = process.env.NODE_ENV === "production";
// Dispatch records are the source of truth for issued passes; production refuses to start without durable storage.
const records = storeFromEnv(process.env);
if (!records && production) {
  console.error("DATABASE_URL is required in production: Lantern App keeps emergency dispatch records in Postgres.");
  process.exit(1);
}
const dispatch = createDispatchService({
  store: records ?? new MemoryDocStore(),
  connections: { passUrl: process.env.PASS_URL, payUrl: process.env.PAY_URL, serviceSecret: process.env.SERVICE_SECRET },
});
// A storage outage at boot is logged and retried on the next dispatch request rather than crashing the whole App.
await dispatch.ready().catch(() => {});
const app = createApp(store, {
  ai, seedDir: process.env.SEED_DIR, serviceSecret: process.env.SERVICE_SECRET,
  coordinatorPasscode, intakeLimit: positive(process.env.INTAKE_LIMIT_PER_ADDRESS), aiCallsPerHour: positive(process.env.AI_CALLS_PER_HOUR),
  passUrl: process.env.PASS_URL, payUrl: process.env.PAY_URL, production,
  gate: gateConfig ? createGate(gateConfig) : undefined, dispatch: { service: dispatch },
});
const port = Number(process.env.PORT ?? 4001);
app.listen(port, "0.0.0.0", () => console.info(`Lantern matching service listening on port ${port}. Simulated data only. Access gate ${gateConfig ? "on" : "off"}. Dispatch records: ${dispatch.storage().kind}.`));
