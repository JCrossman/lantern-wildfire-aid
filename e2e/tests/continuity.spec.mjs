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

async function letterFixtures(page, beforePass = async () => {}) {
  const programId = 'program_letter_preview_fixture';
  const services = [{ id: 'groceries', label: 'Food & essentials', provider: 'Northfield Market', planned: 21000, allocated: 21000, spent: 0, available: 21000, status: 'active', validTo: '2099-01-01' }];
  const households = ['Samir', 'Elise', 'Lin'].map((firstName, i) => ({
    firstName, rosterId: `PINE-0${i + 1}`, residentToken: `resident_letter_fixture_${i}`, householdId: `hh_d_letter_fixture_${i}`,
    shortCode: `TEST-000${i}`, delivery: 'digital', state: 'ready', passStatus: 'active', services,
  }));
  const residents = households.map((h, i) => ({
    ...h, pin: String(i + 1).repeat(4), pass: { shortCode: h.shortCode, expiresAt: '2099-01-01', status: 'active', replaced: false },
    qrSvg: '<svg xmlns="http://www.w3.org/2000/svg" width="232" height="232"/>', events: [], sources: { pass: 'ok', pay: 'ok' },
  }));
  await page.addInitScript(id => localStorage.setItem('lantern-dispatch-program', id), programId);
  await page.route('**/api/config', route => route.fulfill({ json: { ai_mode: 'rules', pass_url: url.pass, pay_url: url.pay } }));
  await page.route('**/api/dispatch/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path.endsWith('/program') && request.method() === 'GET') return route.fulfill({ json: {
      id: programId, complete: true, households, events: [], sources: { pass: 'ok', pay: 'ok' },
      totals: { planned: 63000, allocated: 63000, spent: 0, available: 63000, byService: services },
    } });
    if (path.includes('/passes/') && request.method() === 'GET') {
      const index = households.findIndex(h => path.endsWith(`/${h.residentToken}`));
      expect(index).toBeGreaterThanOrEqual(0);
      await beforePass(index);
      return route.fulfill({ json: residents[index] });
    }
    if (path.endsWith('/handoff') && request.method() === 'POST') {
      const body = request.postDataJSON(), h = households.find(h => h.residentToken === body.residentToken);
      expect(h).toBeTruthy();
      return route.fulfill({ json: {
        url: body.target === 'claim' ? `${url.pass}/claim/${h.residentToken}` :
          `${url.pay}/#dispatch_code=${h.shortCode}&category=groceries&continuation=${body.continuation}`,
        qrSvg: '<svg xmlns="http://www.w3.org/2000/svg" width="176" height="176"/>',
      } });
    }
    throw new Error(`Unexpected fixture request: ${request.method()} ${path}`);
  });
  return { households, residents, programId };
}

for (const width of [1440, 390]) {
  test(`table letters browse in a dialog without leaving Government at ${width}px`, async ({ page }) => {
    test.skip(!local, 'Letter fixtures never access live records.');
    await page.setViewportSize({ width, height: 900 });
    const { households, residents, programId } = await letterFixtures(page);
    await page.goto(`${app}/dispatch`);
    await expectGovernmentOrder(page);
    const table = page.getByRole('region', { name: 'Dispatched households', exact: true });
    const trigger = table.getByRole('button', { name: 'View letter', exact: true }).first();
    await trigger.scrollIntoViewIfNeeded();
    await trigger.focus();
    const scroll = await page.evaluate(() => scrollY);
    const history = await page.evaluate(() => window.history.length);
    await page.keyboard.press('Enter');
    const modal = page.locator('goa-modal').filter({ has: page.getByRole('dialog') });
    await expect(page.getByRole('dialog', { name: 'Samir · PINE-01', exact: true })).toBeVisible();
    await expect(modal.getByRole('button', { name: 'Previous household', exact: true })).toBeDisabled();
    const previousBox = await modal.getByRole('button', { name: 'Previous household', exact: true }).boundingBox();
    const nextBox = await modal.getByRole('button', { name: 'Next household', exact: true }).boundingBox();
    expect(previousBox.y).toBeCloseTo(nextBox.y, 0);
    let currentIndex = 0;
    for (const index of [0, 1, 2, 1, 0]) {
      if (index !== currentIndex) {
        await modal.getByRole('button', { name: index > currentIndex ? 'Next household' : 'Previous household', exact: true }).click();
      }
      currentIndex = index;
      await expect(modal.locator('.dispatch-letter-navigation [role="status"]')).toHaveText(`Letter ${index + 1} of 3`);
      await expect(modal.locator('.dispatch-pass-codes dd').nth(0)).toHaveText(households[index].shortCode);
      await expect(modal.locator('.dispatch-pass-codes dd').nth(1)).toHaveText(residents[index].pin);
      await expect(modal.locator('.dispatch-phone')).toContainText('Apple Wallet or Google Wallet');
      await expect(modal.getByRole('link', { name: 'Open on this device', exact: true })).toHaveAttribute('href', `${url.pass}/claim/${households[index].residentToken}`);
      await expect(modal.locator('.dispatch-partner-qr figcaption')).toHaveText('For partners to scan');
      await expect(modal.getByRole('link', { name: 'Next: try this pass at checkout', exact: true })).toHaveAttribute('href', new RegExp(`dispatch_code=${households[index].shortCode}`));
      await expect(page.locator('.dispatch-print-root')).toHaveCount(1);
      await expect(page.locator('.dispatch-print-root .dispatch-pass-codes dd').nth(0)).toHaveText(households[index].shortCode);
      expect(await modal.locator('.dispatch-resident').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      if (index === 1) await snapshot(page, `letter-dialog-${width}`);
      if (index === 2) await expect(modal.getByRole('button', { name: 'Next household', exact: true })).toBeDisabled();
    }
    await page.evaluate(() => { window.__printCount = 0; window.print = () => { window.__printCount++; }; });
    await modal.getByRole('button', { name: 'Print letter', exact: true }).click();
    expect(await page.evaluate(() => window.__printCount)).toBe(1);
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.dispatch-print-root')).toBeVisible();
    await expect(page.locator('.dispatch-app')).toBeHidden();
    await page.emulateMedia({ media: 'screen' });
    for (let i = 0; i < 15; i++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.closest('goa-modal')?.open)).toBe('true');
    }
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(page.locator('.dispatch-print-root')).toHaveCount(0);
    expect(await page.evaluate(() => scrollY)).toBeCloseTo(scroll, 0);
    expect(await page.evaluate(() => window.history.length)).toBe(history);
    await expect(page.getByRole('heading', { name: 'Government planning', exact: true })).toBeVisible();
    await expectGovernmentOrder(page);
    await trigger.click();
    await expect(modal.locator('.dispatch-pass-codes dd').nth(0)).toHaveText(households[0].shortCode);
    await modal.getByTestId('modal-close-button').click();
    await expect(trigger).toBeFocused();
    await expect(page.locator('.dispatch-print-root')).toHaveCount(0);
    // The guided action still changes to Resident, not to the table's preview dialog.
    await page.getByRole('button', { name: "Next: open Lin's pass", exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Your household. One pass.', exact: true })).toBeFocused();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('main .dispatch-pass-codes dd').nth(0)).toHaveText(households[2].shortCode);
    await expect(page.locator('.dispatch-print-root')).toHaveCount(1);
    expect(await page.evaluate(() => localStorage.getItem('lantern-dispatch-program'))).toBe(programId);
    await page.goto(`${app}/dispatch/pass/${households[0].residentToken}`);
    await expect(page.locator('main .dispatch-pass-codes dd').nth(0)).toHaveText(households[0].shortCode);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
}

test('letter navigation clears old credentials during loading and ignores a late household response', async ({ page }) => {
  test.skip(!local, 'Letter fixtures never access live records.');
  let release, reached;
  const blocked = new Promise(resolve => { release = resolve; });
  const requested = new Promise(resolve => { reached = resolve; });
  await letterFixtures(page, async index => { if (index === 1) { reached(); await blocked; } });
  await page.goto(`${app}/dispatch`);
  await page.getByRole('region', { name: 'Dispatched households', exact: true }).getByRole('button', { name: 'View letter', exact: true }).first().click();
  const modal = page.locator('goa-modal').filter({ has: page.getByRole('dialog') });
  await expect(modal.locator('.dispatch-pass-codes dd').nth(1)).toHaveText('1111');
  await modal.getByRole('button', { name: 'Next household', exact: true }).click();
  await requested;
  await expect(modal).toContainText('Loading the household pass');
  await expect(modal.locator('.dispatch-pass, .dispatch-phone, .dispatch-next')).toHaveCount(0);
  await expect(page.locator('.dispatch-print-root')).toHaveCount(0);
  await modal.getByRole('button', { name: 'Previous household', exact: true }).click();
  await expect(modal.locator('.dispatch-pass-codes dd').nth(1)).toHaveText('1111');
  const response = page.waitForResponse(r => r.url().endsWith('/passes/resident_letter_fixture_1'));
  release();
  await response;
  await expect(modal.locator('.dispatch-pass-codes dd').nth(1)).toHaveText('1111');
  await expect(page.locator('.dispatch-print-root .dispatch-pass-codes dd').nth(1)).toHaveText('1111');
  await modal.getByRole('button', { name: 'Next household', exact: true }).click();
  await expect(modal.locator('.dispatch-pass-codes dd').nth(1)).toHaveText('2222');
  await page.keyboard.press('Escape');
  await expect(page.locator('.dispatch-print-root')).toHaveCount(0);
});
