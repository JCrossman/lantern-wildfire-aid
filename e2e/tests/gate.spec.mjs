import { test, expect } from '@playwright/test';
import { desktop, gateSites, noAccess, phone, url } from './helpers.mjs';

const token = process.env.LANTERN_ACCESS_TOKEN;
const shots = process.env.GATE_SHOTS;
test.skip(!token, 'Set LANTERN_ACCESS_TOKEN to check the shared access gate.');
const sites = gateSites();
const has = service => sites.includes(new URL(url[service]).origin);
// Nothing on a gate response may name or style the product, the Government of Alberta or the demo's subject.
const branded = /alberta|abgov|\bgoa\b|goa-|government|wildfire|evacuat|household|dispatch|lantern\b(?!_access)|lantern [a-z]/i;
const visibleText = html => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, ' ');

async function expectUnbranded(response) {
  // The gate's own path names its cookie; that is a route, not product information.
  const html = (await response.text()).replace(/nonce="[^"]*"/g, '').replaceAll('/__lantern/access', '/access');
  expect(html).not.toMatch(/<(img|link|iframe|object|svg)\b|@font-face|url\(/i);
  expect(visibleText(html)).not.toMatch(branded);
  expect(visibleText(html)).not.toMatch(/lantern/i);
  expect(html.replace(/https?:\/\/[^\s"'<>]+/g, '')).not.toMatch(branded);
  expect(response.headers()['content-security-policy']).toContain("default-src 'none'");
  expect(response.headers()['cache-control']).toBe('no-store');
}

for (const origin of sites) {
  test(`${origin}: without access, pages, assets and APIs reveal nothing`, async ({ playwright, request }) => {
    const signedIn = await (await request.get(`${origin}/`)).text();
    const asset = signedIn.match(/(?:src|href)="(\/[^"]+\.(?:js|css))"/)?.[1];
    expect(asset, 'the signed-in page loads a bundle').toBeTruthy();
    expect((await request.get(`${origin}${asset}`)).status()).toBe(200);

    const anonymous = await playwright.request.newContext({ storageState: noAccess, maxRedirects: 0 });
    try {
      for (const path of ['/', '/about', '/dispatch', '/signin', '/gov', '/index.html']) {
        const res = await anonymous.get(`${origin}${path}`);
        expect(res.status(), path).toBe(200);
        await expectUnbranded(res);
      }
      for (const path of [asset, '/favicon.ico', '/manifest.webmanifest', '/api/config', '/api/dispatch/programs/x', '/api/pass/demo', '/api/gov/summary']) {
        const res = await anonymous.get(`${origin}${path}`);
        expect(res.status(), path).toBe(401);
        expect(await res.json()).toEqual({ error: 'Access token required.' });
      }
      const post = await anonymous.post(`${origin}/api/dispatch/programs`, { data: {} });
      expect(post.status()).toBe(401);
      expect((await anonymous.get(`${origin}/healthz`)).status()).toBe(200);
      if (origin === new URL(url.pass).origin) {
        expect((await anonymous.get(`${origin}/api/wallet/availability`)).status()).toBe(200);
      }
    } finally { await anonymous.dispose(); }
  });
}

for (const [name, device] of [['phone', phone], ['desktop', desktop]]) {
  test(`one token entry opens every site (${name})`, async ({ browser }) => {
    test.skip(!has('app') || !has('paths'), 'Needs the app and the paths directory in GATE_SITES.');
    const context = await browser.newContext({ ...device, storageState: noAccess });
    try {
      const page = await context.newPage();
      await page.goto(`${url.paths}/`);
      const field = page.getByLabel('Access token');
      await expect(field).toBeVisible();
      expect(new URL(page.url()).origin, 'the directory sends you to the app to enter the token').toBe(new URL(url.app).origin);
      expect(await page.locator('[class*=goa], goa-app-header, img, svg').count()).toBe(0);
      if (shots) await page.screenshot({ path: `${shots}/gate-${name}.png`, fullPage: true });
      await field.fill('not-the-token');
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page.getByRole('alert')).toHaveText('That access token did not work.');
      await page.getByLabel('Access token').fill(` ${token.toUpperCase()} `);
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page.getByRole('heading', { name: 'Help finds the household. One pass carries it.' })).toBeVisible();
      expect(new URL(page.url()).origin).toBe(new URL(url.paths).origin);
      expect(page.url()).not.toContain('lantern_access');

      const cookies = await context.cookies();
      expect(cookies.filter(c => c.name === 'lantern_access').every(c => c.httpOnly && c.sameSite === 'Lax')).toBe(true);
      expect(cookies.map(c => c.value).join()).not.toContain(token);

      const hops = [['Start with government dispatch', url.app, page => page.getByRole('heading', { level: 1 })]];
      if (has('pass')) hops.push(['Open your pass', url.pass, page => page.getByRole('heading', { level: 1 })]);
      if (has('pay')) hops.push(['Program office', url.pay, page => page.getByRole('heading', { level: 1 })]);
      for (const [label, target, ready] of hops) {
        await page.goto(`${url.paths}/`);
        await page.getByRole('link', { name: label, exact: true }).click();
        await expect.poll(() => new URL(page.url()).origin, label).toBe(new URL(target).origin);
        await expect(ready(page).first()).toBeVisible({ timeout: 20_000 });
        await expect(page.getByLabel('Access token'), `${label} does not ask again`).toHaveCount(0);
        expect(page.url()).not.toContain('lantern_access');
        if (shots) await page.screenshot({ path: `${shots}/gate-${name}-${new URL(target).hostname.split('.')[0]}.png` });
      }
    } finally { await context.close(); }
  });
}

test('an expired or forged handoff link asks for the token instead of looping', async ({ browser }) => {
  const origin = sites.find(o => o !== new URL(url.app).origin) ?? sites[0];
  const context = await browser.newContext({ storageState: noAccess });
  try {
    const page = await context.newPage();
    await page.goto(`${origin}/?lantern_access=forged.value`);
    await expect(page.getByRole('alert')).toHaveText('That link has expired. Enter the access token to continue.');
    await page.getByLabel('Access token').fill(token);
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).not.toHaveTitle('Access required');
    expect(new URL(page.url()).origin).toBe(origin);
    expect(page.url()).not.toContain('lantern_access');
  } finally { await context.close(); }
});
