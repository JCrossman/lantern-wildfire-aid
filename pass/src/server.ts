import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { PassStore } from "./store.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const seedDir = process.env.SEED_DIR ?? resolve(root, "../story/data");
const store = new PassStore(seedDir, process.env.DATA_FILE ?? resolve(root, ".data/pass.json"));
const { app } = createApp({
  store, seedDir,
  serviceSecret: process.env.SERVICE_SECRET,
  appUrl: process.env.APP_URL,
  payUrl: process.env.PAY_URL,
  passUrl: process.env.PASS_URL,
  demoAuth: process.env.DEMO_AUTH_ENABLED !== "false",
  staticDir: existsSync(resolve(root, "dist")) ? resolve(root, "dist") : undefined,
});
const port = Number(process.env.PORT ?? 4002);
app.listen(port, "0.0.0.0", () => { console.log(`Lantern Pass listening on port ${port} (simulated services)`); });
