import { test, expect } from '@playwright/test';
import { expectNoOwnAxeViolations } from './helpers.mjs';

const app = process.env.DISPATCH_PREVIEW_URL || 'http://127.0.0.1:4481';
for (const width of [1440, 390]) {
  test(`explainer connects the truthful dispatch story at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${app}/about`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Help finds the household');
    await expect(page.locator('main')).toContainText('A dispatched pass is the same Lantern Pass record used by the service desk, the phone wallet and the Lantern Pay checkout');
    await expect(page.locator('main')).not.toContainText(/separate demo|do not work in those apps/i);
    await expect(page.locator('.dispatch-footer')).toContainText('not continuous tracking');
    await expect(page.locator('goa-app-header')).toBeVisible();
    await expect(page.getByText('Prototype for a hackathon. Simulated data. Not a Government of Alberta service.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'How Lantern works' })).toHaveAttribute('aria-current', 'page');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expectNoOwnAxeViolations(page);
    if (process.env.DISPATCH_SHOTS) await page.screenshot({ path: `${process.env.DISPATCH_SHOTS}/explainer-${width}.png`, fullPage: true });
    await page.getByRole('button', { name: 'Start with the dispatch portal' }).click();
    await expect(page.getByRole('heading', { name: 'Plan support. Dispatch one pass.' })).toBeVisible();
    await expect(page.locator('goa-app-header')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Government dispatch demo' })).toHaveAttribute('aria-current', 'page');
    await page.getByRole('button', { name: 'Français' }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
    await expect(page.getByText('Cette démonstration est offerte en anglais seulement.')).toBeVisible();
    await expect(page.locator('main')).toHaveAttribute('id', 'main');
    expect(await page.locator('main').evaluate(el => el.closest('[lang]').getAttribute('lang'))).toBe('en');
    await expectNoOwnAxeViolations(page);
  });
}
