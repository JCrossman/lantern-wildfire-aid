import { test, expect, chromium } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateState, renderedLabelContrast } from './helpers.mjs';

const app = process.env.PATHS_PREVIEW_URL || 'http://localhost:4481';
for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`paths are accessible and navigable at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const config = await (await page.request.get(`${app}/api/config`)).json();
    const expectedPaths = [
      ['Ask for or offer help', new URL('/', app).href],
      ['Open your pass', `${config.pass_url}/signin`],
      ['Coordinator', new URL('/board', app).href],
      ['Service desk', `${config.pass_url}/desk`],
      ['Merchant cashier', `${config.pay_url}/`],
      ['Program office', `${config.pay_url}/gov`],
    ];
    await page.goto(`${app}/paths`);
    await expect(page.getByRole('heading', { name: 'Help finds the household. One pass carries it.' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Start with government dispatch' })).toHaveAttribute('href', '/dispatch');
    const links = page.locator('.path-list a');
    await expect(links).toHaveCount(6);
    for (const [label, destination] of expectedPaths) {
      const link = page.getByRole('link', { name: label, exact: true });
      await expect(link).toBeVisible();
      expect(new URL(await link.getAttribute('href'), app).href).toBe(destination);
    }
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to content / Aller au contenu' })).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const accessibility = await new AxeBuilder({ page }).include('main').analyze();
    expect(accessibility.violations).toEqual([]);
    if (viewport.width === 1440 && process.env.PATHS_SCREENSHOT) {
      await page.screenshot({ path: process.env.PATHS_SCREENSHOT, fullPage: true });
    }
    await page.getByRole('button', { name: 'Français' }).click();
    await expect(page.getByRole('heading', { name: "L'aide trouve le ménage. Un laissez-passer l'accompagne." })).toBeVisible();
    await expect(page.locator('.path-list a')).toHaveCount(6);
    await page.getByRole('link', { name: "Demander ou offrir de l'aide" }).click();
    await expect(page.getByRole('textbox', { name: 'Your message' })).toBeVisible();
  });
}

// The default headless shell keeps no visited history, so this uses a full Chromium profile to paint :visited like a real browser.
for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`the dispatch start button stays readable once visited at ${viewport.width}px`, async () => {
    const profile = mkdtempSync(join(tmpdir(), 'lantern-visited-'));
    const context = await chromium.launchPersistentContext(profile, { channel: 'chromium', viewport });
    try {
      if (process.env.LANTERN_ACCESS_TOKEN && existsSync(gateState)) await context.addCookies(JSON.parse(readFileSync(gateState, 'utf8')).cookies);
      const page = context.pages()[0] ?? await context.newPage();
      const start = page.getByRole('link', { name: 'Start with government dispatch' });
      const readable = async () => expect((await renderedLabelContrast(start)).contrast).toBeGreaterThanOrEqual(4.5);
      await page.goto(`${app}/paths`);
      await page.mouse.move(0, 0);
      await readable();
      await start.click();
      await page.waitForURL(/\/dispatch$/);
      await page.goBack();
      await expect(start).toBeVisible();
      await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<style>#visited-check{position:fixed;inset:0 auto auto 0;padding:12px;background:#fff;color:#000;font:700 32px sans-serif}#visited-check:visited{color:#f00}</style><a id="visited-check" href="/dispatch">VISITED</a>'));
      await expect.poll(async () => (await renderedLabelContrast(page.locator('#visited-check'), 2)).contrast, { message: 'this browser must paint :visited for the check to mean anything' }).toBeLessThan(5);
      await page.locator('#visited-check').evaluate(el => el.remove());
      await readable();
      await start.hover();
      await readable();
      await page.mouse.move(0, 0);
      for (let i = 0; i < 40 && !(await start.evaluate(el => el === document.activeElement)); i++) await page.keyboard.press('Tab');
      expect(await start.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none' && parseFloat(getComputedStyle(el).outlineWidth) >= 2)).toBe(true);
      await readable();
    } finally {
      await context.close();
      rmSync(profile, { recursive: true, force: true });
    }
  });
}
