import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { gateSites, gateState, passGate } from './tests/helpers.mjs';

// With LANTERN_ACCESS_TOKEN set, enter it once and share the resulting cookies with every test.
export default async function signInOnce() {
  const token = process.env.LANTERN_ACCESS_TOKEN;
  if (!token) return;
  mkdirSync(dirname(gateState), { recursive: true, mode: 0o700 });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    for (const origin of gateSites()) {
      await passGate(page, origin, token);
      if (!(await context.cookies(origin)).some(c => c.name === 'lantern_access')) throw new Error(`No access cookie for ${origin}.`);
    }
    await context.storageState({ path: gateState });
  } finally { await browser.close(); }
}
