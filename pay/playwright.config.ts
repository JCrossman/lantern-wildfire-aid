import { defineConfig, devices } from "@playwright/test";
import { currentSeedDir } from "./e2e/seed";

const PORT = Number(process.env.E2E_PORT ?? 4023);
const BASE = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: BASE,
    // A trace records sign-in request bodies, so keep none when real passcodes are supplied.
    trace: process.env.MERCHANT_PASSCODE || process.env.GOV_PASSCODE ? "off" : "retain-on-failure",
  },
  projects: [{ name: "phone", use: { ...devices["Pixel 7"] } }],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: "node dist/server/index.js",
        url: `${BASE}/healthz`,
        reuseExistingServer: false,
        env: { SEED_DIR: currentSeedDir(), PORT: String(PORT), PASS_MOCK: "on", SERVICE_SECRET: "e2e-secret", NODE_ENV: "test", MERCHANT_PASSCODE: process.env.MERCHANT_PASSCODE ?? "e2e-cashier-passcode", GOV_PASSCODE: process.env.GOV_PASSCODE ?? "e2e-officer-passcode" },
      },
});
