import { expect, test } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';

const factory = 'wittywater-928fe7f0.canadacentral.azurecontainerapps.io';
export const url = {
  app: process.env.APP_URL || `https://lantern-app.${factory}`,
  pass: process.env.PASS_URL || 'https://lantern-pass.calmsea-3906c787.canadacentral.azurecontainerapps.io',
  pay: process.env.PAY_URL || `https://lantern-pay.${factory}`,
  paths: process.env.PATHS_URL || `https://lantern-paths.${factory}`,
};
// The sites behind the shared access gate. Set GATE_SITES (comma-separated origins) to check a subset, such as a local stack.
export function gateSites() {
  const given = process.env.GATE_SITES?.split(',').map(s => s.trim()).filter(Boolean);
  const origins = given?.length ? given : [url.app, url.paths, url.pass, url.pay];
  return [...new Set(origins.map(o => new URL(o).origin))];
}
export const gateState = new URL('../.auth/gate-state.json', import.meta.url).pathname;
export const noAccess = { cookies: [], origins: [] };

// Opens `origin` in `page`, entering the access token if the shared gate asks for it.
export async function passGate(page, origin, token) {
  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
  const form = page.locator('input[name=token]');
  await page.waitForFunction(() => document.title !== 'Access required' || !!document.querySelector('input[name=token]'), null, { timeout: 30_000 });
  if (await form.count()) {
    await form.fill(token);
    await page.getByRole('button', { name: 'Continue' }).click();
  }
  await page.waitForFunction(() => document.title !== 'Access required', null, { timeout: 30_000 });
  await expect.poll(() => new URL(page.url()).origin).toBe(origin);
}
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

// GoA checkbox and radio inputs are 0x0 inside their shadow root, so Playwright's check() cannot
// click them. Toggle them as a keyboard user does and assert the resulting state.
export async function setChecked(locator, checked = true) {
  if ((await locator.isChecked()) !== checked) {
    await locator.focus();
    await locator.press('Space');
  }
  await expect(locator).toBeChecked({ checked });
}

// Known defects inside @abgov/web-components 3.2.0 shadow roots, not in Lantern markup:
// goa-icon renders role="img" with an empty label, goa-tabs nests its tabpanel in the tablist, and
// goa-dropdown places its combobox input inside a button. They are recorded as an annotation so they
// stay visible; any other finding, or one of these rules in Lantern's own markup, still fails.
const upstreamGoaRules = new Set(['role-img-alt', 'aria-required-children', 'nested-interactive']);

export async function expectNoOwnAxeViolations(page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  const own = [];
  const upstream = new Set();
  for (const v of violations) for (const node of v.nodes) {
    const shadowHost = Array.isArray(node.target[0]) ? node.target[0][0] : '';
    const host = shadowHost ? await page.evaluate(sel => document.querySelector(sel)?.localName ?? '', shadowHost) : '';
    if (upstreamGoaRules.has(v.id) && host.startsWith('goa-')) upstream.add(`${v.id} in ${host}`);
    else own.push({ id: v.id, target: node.target, html: node.html });
  }
  if (upstream.size) test.info().annotations.push({ type: 'goa-upstream-axe', description: [...upstream].sort().join('; ') });
  expect(own).toEqual([]);
}

// Measures what is actually painted: the strongest contrast between an element's dominant fill and any pixel inside it.
// Browsers hide :visited colours from getComputedStyle, so a rendered check is the only way to catch visited-link styling.
export async function renderedLabelContrast(locator, inset = 6) {
  const png = await locator.screenshot({ animations: 'disabled', caret: 'hide' });
  const scratch = await locator.page().context().newPage();
  try {
    return await scratch.evaluate(async ({ b64, inset }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${b64}`;
      await image.decode();
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(inset, inset, image.width - 2 * inset, image.height - 2 * inset);
      const luminance = rgb => rgb.map(v => v / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      const counts = new Map();
      for (let i = 0; i < data.length; i += 4) {
        const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
        counts.set(key, (counts.get(key) || 0) + 1);
      }
      const rgbOf = key => [key >> 16 & 255, key >> 8 & 255, key & 255];
      const hex = key => `#${key.toString(16).padStart(6, '0')}`;
      const background = [...counts].sort((a, b) => b[1] - a[1])[0][0];
      const base = luminance(rgbOf(background));
      let label = background, contrast = 1;
      for (const key of counts.keys()) {
        const l = luminance(rgbOf(key));
        const ratio = (Math.max(l, base) + 0.05) / (Math.min(l, base) + 0.05);
        if (ratio > contrast) { contrast = ratio; label = key; }
      }
      return { contrast, background: hex(background), label: hex(label) };
    }, { b64: png.toString('base64'), inset });
  } finally {
    await scratch.close();
  }
}
