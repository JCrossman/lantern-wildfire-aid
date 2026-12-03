import { createApp } from "./api.js";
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
const app = createApp(store, {
  ai, seedDir: process.env.SEED_DIR, serviceSecret: process.env.SERVICE_SECRET,
  coordinatorPasscode, intakeLimit: positive(process.env.INTAKE_LIMIT_PER_ADDRESS), aiCallsPerHour: positive(process.env.AI_CALLS_PER_HOUR),
  passUrl: process.env.PASS_URL, payUrl: process.env.PAY_URL, production: process.env.NODE_ENV === "production",
  gate: gateConfig ? createGate(gateConfig) : undefined,
});
const port = Number(process.env.PORT ?? 4001);
app.listen(port, "0.0.0.0", () => console.info(`Lantern matching service listening on port ${port}. Simulated data only. Access gate ${gateConfig ? "on" : "off"}.`));
