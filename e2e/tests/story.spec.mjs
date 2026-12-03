import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const app = process.env.DISPATCH_PREVIEW_URL || 'http://127.0.0.1:4481';
for (const width of [1440, 390]) {
  test(`explainer connects the truthful local story at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${app}/about`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Help finds the household');
    await expect(page.locator('main')).toContainText('Dispatch codes do not work in those apps');
    await expect(page.locator('footer')).toContainText('not continuous tracking');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    if (process.env.DISPATCH_SHOTS) await page.screenshot({ path: `${process.env.DISPATCH_SHOTS}/explainer-${width}.png`, fullPage: true });
    await page.getByRole('link', { name: 'Start with the dispatch portal' }).click();
    await expect(page.getByRole('heading', { name: 'Plan support. Dispatch one pass.' })).toBeVisible();
  });
}
