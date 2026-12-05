import { test, expect } from '@playwright/test';
import { passcode, setChecked, url } from './helpers.mjs';

const app = process.env.DISPATCH_PREVIEW_URL || url.app;
const local = [app, url.pass, url.pay].every(u => /^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/.test(u));
const writesAllowed = local || process.env.LANTERN_QA_MUTATE === '1';
const shots = process.env.CONTINUITY_SHOTS;
const digits = async (page, value) => { for (const digit of value) await page.getByRole('button', { name: digit, exact: true }).click(); };
const snapshot = async (page, name) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
};
const sections = ['1. Select the affected area', 'Response budget', '2. Review households and support', 'Program visibility', '3. Dispatch the support, not another form'];
const expectGovernmentOrder = async page => {
  const headings = page.locator('main h3.dispatch-container-heading');
  await expect(headings).toHaveText(sections);
  for (const heading of await headings.all()) await expect(heading).toBeVisible();
  await expect.poll(() => headings.evaluateAll(all => {
    const [review, visibility, dispatch] = all.slice(2).map(h => h.getBoundingClientRect().top);
    return review < visibility && visibility < dispatch;
  }), { message: 'Review, then Program visibility, then Dispatch, top to bottom' }).toBe(true);
};
const orderSnapshot = async (page, name) => {
  if (!shots) return;
  const clip = await page.evaluate(([first, last]) => {
    const box = text => [...document.querySelectorAll('main h3.dispatch-container-heading')].find(h => h.textContent.trim() === text).closest('goa-container').getBoundingClientRect();
    const top = box(first).top + scrollY - 16, bottom = box(last).bottom + scrollY + 16;
    return { x: 0, y: Math.max(0, top), width: innerWidth, height: bottom - Math.max(0, top) };
  }, ['Program visibility', sections.at(-1)]);
  await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true, clip });
};

for (const width of [1440, 390]) {
  test(`government sections put program visibility before dispatch at ${width}px`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    try {
      const page = await context.newPage();
      await page.goto(`${app}/dispatch`);
      await expectGovernmentOrder(page);
      await orderSnapshot(page, `order-before-dispatch-${width}`);
    } finally { await context.close(); }
  });
}

for (const width of [1440, 390]) {
  test(`next steps carry one newly dispatched household through checkout and back at ${width}px`, async ({ browser }) => {
    test.skip(!writesAllowed, 'Uses a new isolated synthetic dispatch; live execution requires explicit approval.');
    test.setTimeout(180_000);
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    try {
      const page = await context.newPage();
      await page.goto(`${app}/dispatch`);
      await expect(page.getByRole('link', { name: 'Next: try this pass at checkout' })).toHaveCount(0);
      await page.getByRole('button', { name: 'Generate synthetic households', exact: true }).click();
      await page.getByRole('button', { name: 'Review dispatch · 6 households', exact: true }).click();
      await setChecked(page.getByRole('checkbox', { name: /I reviewed these synthetic allocations/ }));
      await page.getByRole('button', { name: 'Dispatch 6 passes', exact: true }).click();
      const next = page.getByRole('button', { name: "Next: open Maya's pass", exact: true });
      await expect(next).toBeVisible({ timeout: 60_000 });
      await expect(page.locator('#dispatch-next-heading')).toBeFocused();
      await expectGovernmentOrder(page);
      expect(await page.evaluate(() => {
        const visibility = [...document.querySelectorAll('main h3.dispatch-container-heading')].find(h => h.textContent.trim() === 'Program visibility');
        return !!(visibility.compareDocumentPosition(document.getElementById('dispatch-next-heading')) & Node.DOCUMENT_POSITION_FOLLOWING);
      })).toBe(true);
      await page.getByRole('button', { name: 'View letter', exact: true }).last().focus();
      await page.keyboard.press('Tab');
      await expect(next).toBeFocused();
      await snapshot(page, `next-after-dispatch-${width}`);
      await orderSnapshot(page, `order-after-dispatch-${width}`);
      const programId = await page.evaluate(() => localStorage.getItem('lantern-dispatch-program'));
      const before = await (await page.request.get(`${app}/api/dispatch/program`, { headers: { 'x-dispatch-program': programId } })).json();
      expect(before.households.every(h => /^hh_d_/.test(h.householdId))).toBe(true);
      const household = before.households.find(h => h.rosterId === 'PINE-01');
      await next.click();
      await expect(page.getByRole('heading', { name: 'Your household. One pass.' })).toBeFocused();
      const letter = page.locator('main .dispatch-pass');
      await expect(letter).toContainText("Maya's household support");
      const code = (await letter.locator('.dispatch-pass-codes dd').nth(0).innerText()).trim();
      const pin = (await letter.locator('.dispatch-pass-codes dd').nth(1).innerText()).trim();
      expect(code).toBe(household.shortCode);
      // Phone first: the household's own setup code leads the letter; the partner scan code is labelled as such.
      const phoneStart = page.locator('main .dispatch-phone');
      await expect(phoneStart.getByRole('heading', { name: 'Open this pass in Lantern Pass on a phone', exact: true })).toBeVisible();
      await expect(phoneStart).toContainText('Apple Wallet or Google Wallet');
      await expect(phoneStart.getByRole('img', { name: /^Phone setup QR code/ })).toBeVisible();
      const phoneLink = phoneStart.getByRole('link', { name: 'Open on this device', exact: true });
      expect(new URL(await phoneLink.getAttribute('href')).origin).toBe(new URL(url.pass).origin);
      await expect(letter.locator('.dispatch-partner-qr figcaption')).toHaveText('For partners to scan');
      await expect(letter.getByRole('img', { name: `Lantern Pass QR code for pass ${code}`, exact: true })).toBeVisible();
      await expect(letter).toContainText('Pharmacy, lodging, grocery store or service-desk staff scan this code');
      expect(await page.evaluate(() => {
        const phone = document.querySelector('main .dispatch-phone'), pass = document.querySelector('main .dispatch-pass');
        return !!(phone.compareDocumentPosition(pass) & Node.DOCUMENT_POSITION_FOLLOWING) && phone.getBoundingClientRect().bottom <= pass.getBoundingClientRect().top;
      })).toBe(true);
      await snapshot(page, `letter-top-${width}`);
      const checkoutLink = page.getByRole('link', { name: 'Next: try this pass at checkout', exact: true });
      await expect(checkoutLink).toBeVisible();
      const handoff = new URL(await checkoutLink.getAttribute('href'));
      const params = new URLSearchParams(handoff.hash.slice(1));
      expect(params.get('dispatch_code')).toBe(code);
      expect(params.get('category')).toBe('groceries');
      expect([...params.keys()].sort()).toEqual(['category', 'continuation', 'dispatch_code']);
      await checkoutLink.scrollIntoViewIfNeeded();
      await snapshot(page, `next-resident-${width}`);
      const opened = context.waitForEvent('page');
      await checkoutLink.click();
      const cashier = await opened;
      await expect(cashier.getByRole('heading', { name: 'Cashier sign in', exact: true })).toBeVisible();
      await expect.poll(() => cashier.evaluate(() => document.querySelector('form goa-dropdown')?.value ?? '')).not.toBe('');
      await cashier.reload();
      await expect(cashier.getByRole('heading', { name: 'Cashier sign in', exact: true })).toBeVisible();
      await expect.poll(() => cashier.evaluate(() => document.querySelector('form goa-dropdown')?.value ?? '')).not.toBe('');
      expect(cashier.url()).not.toContain('dispatch_code');
      await cashier.getByTestId('merchant-cashier').fill('Continuity review');
      await cashier.getByTestId('merchant-passcode').fill(passcode('MERCHANT_PASSCODE'));
      await cashier.getByTestId('merchant-signin').click();
      await expect(cashier.getByTestId('merchant-code')).toHaveValue(code);
      await cashier.getByRole('button', { name: "Check this household's pass", exact: true }).click();
      await expect(cashier.getByTestId('merchant-available')).toHaveText('$210.00');
      await cashier.getByRole('button', { name: 'Try a $10.00 demo purchase', exact: true }).click();
      await digits(cashier, pin);
      await cashier.getByTestId('merchant-confirm').click();
      await expect(cashier.getByTestId('merchant-remaining')).toHaveText('$200.00');
      const back = cashier.getByRole('button', { name: 'See the government update', exact: true });
      await expect(back).toBeVisible();
      await back.scrollIntoViewIfNeeded();
      await snapshot(cashier, `next-approved-${width}`);
      await back.click();
      await expect(cashier.locator('#impact-heading')).toHaveText('The same support. Now visible to government.');
      await expect(cashier.locator('#impact-heading')).toBeFocused();
      await expect(cashier.locator('.dispatch-impact > section')).toContainText(code);
      await expect(cashier.locator('.dispatch-impact > section')).toContainText('$10.00');
      await expect(cashier.locator('.dispatch-impact h3.dispatch-container-heading')).toHaveText('Program visibility');
      await expect(cashier.locator('main h3.dispatch-container-heading')).toHaveCount(1);
      const after = await (await cashier.request.get(`${app}/api/dispatch/program`, { headers: { 'x-dispatch-program': programId } })).json();
      expect(after.households.map(h => h.householdId)).toEqual(before.households.map(h => h.householdId));
      expect(after.events).toHaveLength(1);
      expect(after.totals.spent).toBe(1000);
      await snapshot(cashier, `next-government-${width}`);
      await cashier.reload();
      await expect(cashier.locator('#impact-heading')).toContainText('Now visible to government');
      await cashier.getByRole('button', { name: "See remaining support", exact: true }).click();
      await expect(cashier.locator('main .dispatch-pass')).toContainText(code);
      await expect(cashier.locator('main .dispatch-pass').getByRole('row', { name: /Food & essentials/ })).toContainText('$200.00');
      expect(await cashier.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    } finally { await context.close(); }
  });
}

test('unready, expired and unavailable households never get an invalid next step', async ({ page }) => {
  test.skip(!local, 'State fixtures stay local; no live records are altered.');
  const token = 'resident_test_bookmark_123', programId = 'program_test_bookmark_123';
  const services = [{ id: 'groceries', label: 'Food & essentials', provider: 'Northfield Market', planned: 21000, allocated: 21000, spent: 0, available: 21000, status: 'active', validTo: '2099-01-01' }];
  let state = 'pass_issued', status = 'active', source = 'ok';
  await page.addInitScript(id => localStorage.setItem('lantern-dispatch-program', id), programId);
  await page.route('**/api/dispatch/program', route => route.fulfill({ json: {
    id: programId, complete: state === 'ready', households: [{ rosterId: 'PINE-01', firstName: 'Maya', householdId: 'hh_d_fixture', delivery: 'digital', residentToken: token, state, shortCode: 'ABCD-2345', passStatus: status, services }],
    events: [], sources: { pass: source, pay: source }, totals: { planned: 21000, allocated: 21000, spent: 0, available: 21000, byService: services },
  } }));
  await page.route('**/api/dispatch/passes/*', route => route.fulfill({ json: {
    rosterId: 'PINE-01', firstName: 'Maya', delivery: 'digital', state, pass: { shortCode: 'ABCD-2345', expiresAt: '2099-01-01', status, replaced: false },
    qrSvg: '<svg xmlns="http://www.w3.org/2000/svg"/>', pin: '1234', services, events: [], sources: { pass: source, pay: source },
  } }));
  await page.goto(`${app}/dispatch`);
  await expect(page.getByRole('button', { name: 'Retry incomplete households' })).toBeVisible();
  await expect(page.getByRole('button', { name: "Next: open Maya's pass" })).toHaveCount(0);
  state = 'ready'; status = 'expired';
  await page.reload();
  await expect(page.getByRole('button', { name: 'Check the household letter' })).toBeVisible();
  await page.getByRole('button', { name: 'Check the household letter' }).click();
  await expect(page.getByRole('heading', { name: 'This pass has expired', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Next: try this pass at checkout' })).toHaveCount(0);
  await expect(page.locator('main .dispatch-pass .dispatch-qr')).toHaveCount(0);
  await expect(page.locator('main .dispatch-phone')).toHaveCount(0);
  status = 'unknown'; source = 'unavailable';
  await page.reload();
  await page.getByRole('tab', { name: 'Resident', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'This pass cannot be used right now', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Next: try this pass at checkout' })).toHaveCount(0);
  await expect(page.locator('main .dispatch-phone')).toHaveCount(0);
});
