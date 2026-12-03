import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const publicUrl = process.env.PUBLIC_PATHS_URL;
const destinations = [
  ['Ask for or offer help', 'https://lantern-app.wittywater-928fe7f0.canadacentral.azurecontainerapps.io/'],
  ['Open your pass', 'https://lantern-pass.calmsea-3906c787.canadacentral.azurecontainerapps.io/signin'],
  ['Coordinator', 'https://lantern-app.wittywater-928fe7f0.canadacentral.azurecontainerapps.io/board'],
  ['Service desk', 'https://lantern-pass.calmsea-3906c787.canadacentral.azurecontainerapps.io/desk'],
  ['Merchant cashier', 'https://lantern-pay.wittywater-928fe7f0.canadacentral.azurecontainerapps.io/'],
  ['Program office', 'https://lantern-pay.wittywater-928fe7f0.canadacentral.azurecontainerapps.io/gov'],
];

test('public directory links to all live portals without using local state', async ({ page }) => {
  test.skip(!publicUrl, 'Set PUBLIC_PATHS_URL to check the published directory.');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(publicUrl);
  await expect(page.getByRole('heading', { name: 'Help finds the household. One pass carries it.' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Start with government dispatch' })).toHaveAttribute('href', 'https://lantern-app.wittywater-928fe7f0.canadacentral.azurecontainerapps.io/dispatch');
  await expect(page.getByRole('link', { name: 'See how Lantern works' })).toHaveAttribute('href', 'https://lantern-app.wittywater-928fe7f0.canadacentral.azurecontainerapps.io/about');
  await expect(page.locator('.paths-section-heading')).toContainText('Coordinator uses the demo code on its sign-in page.');
  await expect(page.locator('footer')).toContainText('Help that finds you.');
  await expect(page.locator('footer')).toContainText('911');
  await expect(page.locator('footer')).toContainText('811');
  await expect(page.locator('footer')).toContainText('Demonstration only.');
  await expect(page.locator('.path-list a')).toHaveCount(destinations.length);
  for (const [label, href] of destinations) {
    await expect(page.getByRole('link', { name: label, exact: true })).toHaveAttribute('href', href);
  }
  expect((await new AxeBuilder({ page }).include('main').analyze()).violations).toEqual([]);
  if (process.env.PATHS_SCREENSHOT) await page.screenshot({ path: process.env.PATHS_SCREENSHOT, fullPage: true });
  await page.getByRole('button', { name: 'Français' }).click();
  await expect(page.getByRole('heading', { name: "L'aide trouve le ménage. Un laissez-passer l'accompagne." })).toBeVisible();
  await expect(page.locator('.paths-section-heading')).toContainText("La coordination utilise le code de démonstration affiché sur sa page.");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
