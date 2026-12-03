import { defineConfig } from '@playwright/test';

const gateState = new URL('./.auth/gate-state.json', import.meta.url).pathname;

export default defineConfig({
  testDir: './tests',
  // Behind the shared access gate: set LANTERN_ACCESS_TOKEN and every context starts signed in.
  globalSetup: './gate-setup.mjs',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  retries: 0,
  workers: 3,
  reporter: 'list',
  use: {
    browserName: 'chromium',
    storageState: process.env.LANTERN_ACCESS_TOKEN ? gateState : undefined,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
    actionTimeout: 10_000,
    navigationTimeout: 45_000,
  },
});
