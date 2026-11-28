import { createApp } from "./api.js";
import { loadSeed, Store } from "./store.js";

const ai = {
  endpoint: process.env.AZURE_OPENAI_ENDPOINT,
  key: process.env.AZURE_OPENAI_API_KEY,
  deployment: process.env.AZURE_OPENAI_DEPLOYMENT,
  clientId: process.env.AZURE_CLIENT_ID,
};
const store = await loadSeed(new Store(ai), process.env.SEED_DIR);
const app = createApp(store, {
  ai, seedDir: process.env.SEED_DIR, serviceSecret: process.env.SERVICE_SECRET,
  passUrl: process.env.PASS_URL, payUrl: process.env.PAY_URL, production: process.env.NODE_ENV === "production",
});
const port = Number(process.env.PORT ?? 4001);
app.listen(port, "0.0.0.0", () => console.info(`Lantern matching service listening on port ${port}. Simulated data only.`));
