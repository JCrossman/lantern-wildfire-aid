import { expect } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';

const factory = 'wittywater-928fe7f0.canadacentral.azurecontainerapps.io';
export const url = {
  app: process.env.APP_URL || `https://lantern-app.${factory}`,
  pass: process.env.PASS_URL || 'https://lantern-pass.calmsea-3906c787.canadacentral.azurecontainerapps.io',
  pay: process.env.PAY_URL || `https://lantern-pay.${factory}`,
};
export const notice = 'Prototype for a hackathon. Simulated data. Not a Government of Alberta service.';
export const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
export const desktop = { viewport: { width: 1366, height: 900 } };
const stack = /(?:\bat (?:\S+ \()?\/(?:srv|app|home|Users|usr\/src)\/[^)\n]+:\d+:\d+|node:internal\/|node_modules\/[^" <\n]+:\d+:\d+)/;

export async function assertService(request, service) {
  const res = await request.get(`${url[service]}/healthz`);
  expect(res.status()).toBe(200);
  const health = await res.json();
  expect(health).toMatchObject({ ok: true, service: `lantern-${service}` });
  expect(health.placeholder, `lantern-${service} is still a placeholder`).not.toBe(true);
}

export async function checkPage(page, name, testInfo) {
  await expect(page.getByText(notice, { exact: true }).first(), `${name}: prototype banner`).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  expect(await page.locator('html').getAttribute('lang')).toBeTruthy();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name}: horizontal overflow`).toBe(true);
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const report = violations.map(v => ({
    id: v.id, impact: v.impact, help: v.help, targets: v.nodes.map(n => n.target),
  }));
  await testInfo.attach(`${name}-axe`, { body: JSON.stringify(report, null, 2), contentType: 'application/json' });
  expect.soft(report, `${name}: automated accessibility violations`).toEqual([]);
}

export async function checkError(res, statuses) {
  expect(statuses).toContain(res.status());
  expect(await res.text()).not.toMatch(stack);
}
