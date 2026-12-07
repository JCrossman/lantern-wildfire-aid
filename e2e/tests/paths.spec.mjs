import { test, expect, chromium, webkit } from '@playwright/test';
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

// The default headless shell keeps no visited history, so these use a full browser profile to paint :visited like a real browser.
// PATHS_DIRECTORY_URL adds the separately deployed directory, which links to the app's dispatch page across origins.
const heroes = [['app /paths', `${app}/paths`], ...(process.env.PATHS_DIRECTORY_URL ? [['directory', process.env.PATHS_DIRECTORY_URL]] : [])];
const engines = [['chromium', chromium, { channel: 'chromium' }], ['webkit', webkit, {}]];
for (const [where, heroUrl] of heroes) for (const [engineName, engine, launch] of engines) for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`primary button links stay readable in every state on the ${where} hero in ${engineName} at ${viewport.width}px`, async () => {
    const profile = mkdtempSync(join(tmpdir(), 'lantern-visited-'));
    const context = await engine.launchPersistentContext(profile, { ...launch, viewport });
    try {
      if (process.env.LANTERN_ACCESS_TOKEN && existsSync(gateState)) await context.addCookies(JSON.parse(readFileSync(gateState, 'utf8')).cookies);
      const page = context.pages()[0] ?? await context.newPage();
      const start = page.getByRole('link', { name: 'Start with government dispatch' });
      const readable = async (link, state) => {
        await page.evaluate(() => document.fonts.ready);
        const { contrast, background, label } = await renderedLabelContrast(link);
        expect(contrast, `${state}: ${label} on ${background}`).toBeGreaterThanOrEqual(4.5);
      };
      // Every state the shared primary-link rule covers: at rest, hovered, pressed and keyboard-focused.
      const allStates = async (link, name) => {
        await page.mouse.move(0, 0);
        await readable(link, `${name} visited`);
        await link.hover();
        await readable(link, `${name} hover`);
        await page.mouse.down();
        await readable(link, `${name} active`);
        await page.mouse.move(0, 0);
        await page.mouse.up();
        await link.evaluate(el => el.blur());
      };
      await page.goto(heroUrl);
      await page.mouse.move(0, 0);
      await readable(start, 'unvisited');
      const href = await start.getAttribute('href');
      await start.click();
      await page.waitForURL(/\/dispatch$/);
      await page.goBack();
      await expect(start).toBeVisible();
      // Playwright's WebKit build never paints :visited, so only Chromium proves the visited state; WebKit still covers rest, hover, press and focus.
      const visitedPainted = engineName === 'chromium';
      if (visitedPainted) {
        await page.evaluate(href => document.body.insertAdjacentHTML('beforeend', `<style>#visited-check{position:fixed;inset:0 auto auto 0;padding:12px;background:#fff;color:#000;font:700 32px sans-serif}#visited-check:visited{color:#f00}</style><a id="visited-check" href="${href}">VISITED</a>`), href);
        await expect.poll(async () => (await renderedLabelContrast(page.locator('#visited-check'), 2)).contrast, { message: 'this browser must paint :visited for the check to mean anything' }).toBeLessThan(5);
        await page.locator('#visited-check').evaluate(el => el.remove());
      }
      await allStates(start, 'start');
      // The request continuation buttons share the .primary-link rule; one pointing at the visited page must stay readable too.
      await page.evaluate(href => document.querySelector('main').insertAdjacentHTML('afterbegin', `<a class="primary-link" id="primary-link-check" href="${href}">See what happens next</a>`), href);
      await allStates(page.locator('#primary-link-check'), 'primary-link');
      await page.locator('#primary-link-check').evaluate(el => el.remove());
      for (let i = 0; i < 40 && !(await start.evaluate(el => el === document.activeElement)); i++) await page.keyboard.press(engineName === 'webkit' ? 'Alt+Tab' : 'Tab');
      expect(await start.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none' && parseFloat(getComputedStyle(el).outlineWidth) >= 2)).toBe(true);
      await readable(start, 'start focus');
    } finally {
      await context.close();
      rmSync(profile, { recursive: true, force: true });
    }
  });
}
