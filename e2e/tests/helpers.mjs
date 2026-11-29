import { expect } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';

const factory = 'wittywater-928fe7f0.canadacentral.azurecontainerapps.io';
export const url = {
  app: process.env.APP_URL || `https://lantern-app.${factory}`,
  pass: process.env.PASS_URL || 'https://lantern-pass.calmsea-3906c787.canadacentral.azurecontainerapps.io',
  pay: process.env.PAY_URL || `https://lantern-pay.${factory}`,
};
// Sign-in passcodes of the stack under test. They are secrets: pass them in the environment.
export function passcode(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} to the passcode of the stack under test.`);
  return value;
}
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

// GoA buttons first paint in browser-default colours, then transition to GoA blue (~200 ms). Scanning
// mid-transition reports false contrast failures, so wait until shadow-root styles and animations are still.
async function settle(page) {
  await page.evaluate(async () => {
    const roots = (root, out = [root]) => {
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot) roots(el.shadowRoot, out);
      return out;
    };
    const snapshot = () => {
      const all = roots(document);
      const running = all.flatMap(r => r.getAnimations())
        .filter(a => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity).length;
      const colours = all.slice(1).flatMap(r => [...r.querySelectorAll('button, a, .text')])
        .map(e => { const c = getComputedStyle(e); return c.color + c.backgroundColor + c.opacity; }).join();
      return { running, key: colours };
    };
    const tags = new Set([...document.querySelectorAll('*')].map(e => e.localName).filter(n => n.startsWith('goa-')));
    await Promise.race([Promise.all([...tags].map(t => customElements.whenDefined(t))), new Promise(r => setTimeout(r, 2000))]);
    await document.fonts?.ready;
    const deadline = performance.now() + 4000;
    let last = '', stableSince = performance.now();
    while (performance.now() < deadline) {
      await new Promise(r => setTimeout(r, 50));
      const { running, key } = snapshot();
      if (running || key !== last) { last = key; stableSince = performance.now(); continue; }
      if (performance.now() - stableSince >= 350) break;
    }
  });
}

export async function checkPage(page, name, testInfo) {
  await expect(page.getByText(notice, { exact: true }).first(), `${name}: prototype banner`).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  expect(await page.locator('html').getAttribute('lang')).toBeTruthy();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name}: horizontal overflow`).toBe(true);
  await settle(page);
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
