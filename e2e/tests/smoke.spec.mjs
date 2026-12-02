import { test, expect } from '@playwright/test';
import { assertService, checkError, checkPage, desktop, passcode, phone, url } from './helpers.mjs';

for (const [service, path, device] of [
  ['app', '/', phone], ['app', '/board', desktop], ['app', '/board', phone], ['pass', '/signin', phone],
  ['pass', '/desk', desktop], ['pass', '/scan', phone], ['pass', '/p/DEMO-0000', phone],
  ['pay', '/', phone], ['pay', '/gov', desktop],
]) {
  test(`${service} ${path}: page, prototype label and WCAG checks (${device === phone ? 'phone' : 'desktop'})`, async ({ browser, request }, testInfo) => {
    await assertService(request, service);
    const ctx = await browser.newContext(device);
    try {
      const page = await ctx.newPage();
      const uncaught = [];
      page.on('pageerror', err => uncaught.push(err.name));
      const response = await page.goto(`${url[service]}${path}`, { waitUntil: 'domcontentloaded' });
      expect(response.status()).toBe(200);
      await checkPage(page, `${service}-${path.replaceAll('/', '_')}`, testInfo);
      if (service === 'app' && path === '/board') {
        await page.getByLabel('Coordinator passcode').fill(passcode('COORDINATOR_PASSCODE'));
        await page.getByRole('button', { name: 'Enter as demo coordinator' }).click();
        await expect(page.getByRole('heading', { name: 'Next actions' })).toBeVisible();
        await checkPage(page, 'coordinator-workspace', testInfo);
        if (device === phone) {
          const records = page.getByRole('region', { name: 'All records', exact: true });
          await records.focus();
          await page.keyboard.press('Tab');
          await page.keyboard.press('Shift+Tab');
          await expect(records).toBeFocused();
          const before = await records.evaluate(el => el.scrollLeft);
          await page.keyboard.press('ArrowRight');
          await expect.poll(() => records.evaluate(el => el.scrollLeft), 'records scroll with the keyboard').toBeGreaterThan(before);
        }
      }
      if (service === 'pass' && path === '/signin') {
        await page.getByRole('button', { name: 'Sign in to your pass' }).click();
        await expect(page.getByRole('heading', { name: /Your pass,/ })).toBeVisible();
        await checkPage(page, 'resident-signed-in', testInfo);
      }
      expect(uncaught).toEqual([]);
    } finally { await ctx.close(); }
  });
}

for (const service of ['app', 'pass', 'pay']) {
  test(`${service}: unauthenticated or invalid requests have no stack trace`, async ({ request }) => {
    await assertService(request, service);
    const base = url[service];
    await checkError(await request.get(`${base}/api/no-such-lantern-resource`), [404]);
    if (service === 'pay') {
      await checkError(await request.get(`${base}/api/ledger/households/demo/allowances`), [401, 403]);
      await checkError(await request.get(`${base}/api/gov/summary`), [401, 403]);
    } else if (service === 'pass') {
      await checkError(await request.post(`${base}/api/internal/resolve`, { data: {} }), [401, 403]);
      await checkError(await request.get(`${base}/api/pass/demo`), [401, 403]);
    }
  });
}
