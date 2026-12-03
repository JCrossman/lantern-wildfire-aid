import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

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
