import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 4023);
const BASE = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  retries: 0,
  // Every spec shares one in-memory server and its fictional ledger, so run them one at a time.
  workers: 1,
  reporter: [["list"]],
  use: { baseURL: BASE, trace: "retain-on-failure" },
  projects: [{ name: "phone", use: { ...devices["Pixel 7"] } }],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: "node dist/server/index.js",
        url: `${BASE}/healthz`,
        reuseExistingServer: false,
        env: { PORT: String(PORT), PASS_MOCK: "on", SERVICE_SECRET: "e2e-secret", NODE_ENV: "test" },
      },
});
