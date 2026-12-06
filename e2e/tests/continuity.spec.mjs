import { test, expect } from '@playwright/test';
import { gateState, passcode, setChecked, url } from './helpers.mjs';

const app = process.env.DISPATCH_PREVIEW_URL || url.app;
const local = [app, url.pass, url.pay].every(u => /^http:\/\/(localhost|127\.0\.0\.1|(?:pass|pay)\.localhost):\d+\/?$/.test(u));
const writesAllowed = local || process.env.LANTERN_QA_MUTATE === '1';
const shots = process.env.CONTINUITY_SHOTS;
const isolatedContext = (browser, width) => browser.newContext({
  viewport: { width, height: 900 }, storageState: process.env.LANTERN_ACCESS_TOKEN ? gateState : undefined,
});
const digits = async (page, value) => { for (const digit of value) await page.getByRole('button', { name: digit, exact: true }).click(); };
const snapshot = async (page, name) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
};
const sections = ['1. Select the affected area', 'Response budget', '2. Review households and support', 'Program visibility', '3. Dispatch the support, not another form'];

for (const width of [1440, 390]) {
  test(`targeted state: live lodging balance and reception payment distinction at ${width}px`, async ({ page, browser }) => {
    test.skip(!local, 'Creates and spends only disposable local data.');
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 900 });
    const issued = await page.request.post(`${app}/api/dispatch/programs`, { data: {
      days: 3, delivery: 'digital', households: [{ householdId: 'PINE-01', services: ['lodging', 'groceries'] }],
    } });
    expect(issued.status()).toBe(201);
    const household = (await issued.json()).program.households[0];
    await page.goto(`${app}/dispatch/pass/${household.residentToken}?next=checkout`);
    const pin = (await page.locator('main .dispatch-pass-codes dd').nth(1).innerText()).trim();
    const picker = page.getByRole('combobox', { name: 'Support to try', exact: true });
    await picker.selectOption('lodging');
    await expect(picker.locator('option:checked')).toHaveText('Lodging · $540.00');
    await picker.focus();
    const deskContext = await isolatedContext(browser, width);
    try {
      const desk = await deskContext.newPage();
      await desk.goto(`${url.pass}/desk`);
      await desk.getByRole('button', { name: 'Use this role', exact: true }).click();
      await desk.getByRole('textbox', { name: 'Pass code', exact: true }).fill(household.shortCode);
      await desk.getByRole('button', { name: 'Check pass', exact: true }).click();
      await desk.getByRole('button', { name: 'Open lodging checkout', exact: true }).click();
      await desk.getByTestId('merchant-cashier').fill('Targeted lodging fixture');
      await desk.getByTestId('merchant-passcode').fill(passcode('MERCHANT_PASSCODE'));
      await desk.getByTestId('merchant-signin').click();
      await desk.getByTestId('merchant-check').click();
      await expect(desk.getByTestId('merchant-available')).toHaveText('$540.00');
      await desk.getByTestId('merchant-enter-total').click();
      await expect(desk.locator('#total-h')).toBeFocused();
      await desk.keyboard.type('5000');
      await expect(desk.getByTestId('merchant-total')).toHaveText('$50.00');
      await desk.getByTestId('merchant-continue').click();
      await digits(desk, pin);
      await desk.getByTestId('merchant-confirm').click();
      await expect(desk.getByTestId('merchant-remaining')).toHaveText('$490.00');
      const receipt = await desk.getByTestId('merchant-receipt').innerText();
      await expect(picker.locator('option:checked')).toHaveText('Lodging · $490.00', { timeout: 15_000 });
      await expect(picker).toBeFocused();
      await expect(page.locator('main .dispatch-pass').getByRole('row', { name: /Lodging/ })).toContainText('$490.00');
      if (shots) await page.screenshot({ path: `${shots}/current-balance-${width}.png`, fullPage: true,
        mask: [page.locator('.dispatch-pass-codes'), page.locator('.dispatch-partner-qr')] });
      await desk.getByLabel('Approved (simulated)', { exact: true }).getByRole('button', { name: 'Back to the service desk', exact: true }).click();
      await desk.getByRole('button', { name: 'Use this role', exact: true }).click();
      await desk.getByRole('button', { name: 'Check pass', exact: true }).click();
      const result = desk.locator('.desk-result');
      await expect(result).toContainText('In progress');
      await expect(result).toContainText('Checking this pass records a desk check, not a support claim or payment.');
      await expect(result).toContainText('Any provider payment is recorded separately in Lantern Pay.');
      await expect(result).toContainText('This desk cannot see its receipt or amount');
      await expect(result).not.toContainText('No desk claim or charge has been made');
      await expect(result).not.toContainText(receipt);
      await expect(result).not.toContainText('$50.00');
      await expect(result).not.toContainText('$490.00');
      await result.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
      await snapshot(desk, `desk-payment-distinction-${width}`);
      expect(await desk.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      // A failed balance read must not keep an old amount presented as available checkout support.
      const pattern = `**/api/dispatch/passes/${household.residentToken}`;
      await page.route(pattern, route => route.fulfill({ status: 503, json: { error: 'Targeted balance outage' } }));
      await expect(page.getByText('Current balances are unavailable.', { exact: false })).toBeVisible({ timeout: 15_000 });
      await expect(picker).toHaveCount(0);
      await expect(page.getByRole('link', { name: 'Next: try this pass at checkout', exact: true })).toHaveCount(0);
      await page.unroute(pattern);
      await expect(picker.locator('option:checked')).toHaveText('Lodging · $490.00', { timeout: 15_000 });
    } finally { await deskContext.close(); }
  });
}

test('targeted state: similar requests keep distinct references and update consent without reload', async ({ page: board, browser }) => {
  test.skip(!local, 'Creates only disposable local intake and consent records.');
  test.setTimeout(120_000);
  const offer = await board.request.post(`${app}/api/intake`, { data: { text: 'I can host 8 people and 4 pets in Edmonton in a ground-floor room with a ramp.' } });
  expect(offer.status()).toBe(201);
  const offered = await offer.json();
  expect((await board.request.post(`${app}/api/intake/${offered.id}/confirm`, {
    headers: { 'x-lantern-intake-token': offered.intake_token }, data: {},
  })).status()).toBe(200);
  const contexts = await Promise.all([isolatedContext(browser, 390), isolatedContext(browser, 1440)]);
  try {
    const residents = [], references = [];
    for (const context of contexts) {
      const resident = await context.newPage();
      await resident.goto(`${app}/`);
      await resident.getByRole('textbox', { name: 'Your message', exact: true }).fill('I need a wheelchair-accessible room in Edmonton for 2 people and 1 dog.');
      await resident.getByRole('button', { name: 'Send', exact: true }).click();
      await resident.getByRole('button', { name: 'Confirm request', exact: true }).click();
      await expect(resident.locator('.request-reference span')).toHaveCount(1);
      references.push((await resident.locator('.request-reference span').innerText()).trim());
      residents.push(resident);
    }
    expect(references[0]).not.toBe(references[1]);
    await residents[1].getByRole('link', { name: 'View your request status', exact: true }).click();
    await expect(residents[1].locator('.request-reference span')).toHaveText(references[1]);
    await board.setViewportSize({ width: 1440, height: 1000 });
    await board.goto(`${app}/board`);
    await board.getByLabel('Coordinator passcode', { exact: true }).fill(passcode('COORDINATOR_PASSCODE'));
    await board.getByRole('button', { name: 'Enter as demo coordinator', exact: true }).click();
    const candidate = ref => board.locator('.action-list > li').filter({ has: board.getByText(ref, { exact: true }) });
    for (const ref of references) {
      await expect(candidate(ref)).toHaveCount(1);
      await expect(board.getByRole('region', { name: 'All records', exact: true })).toContainText(ref);
    }
    await residents[0].getByRole('button', { name: 'Start a new conversation', exact: true }).focus();
    await candidate(references[0]).getByRole('button', { name: 'Record household consent', exact: true }).click();
    await expect(residents[0].locator('.pill')).toHaveText('Waiting for provider agreement', { timeout: 15_000 });
    await expect(residents[0].getByRole('button', { name: 'Start a new conversation', exact: true })).toBeFocused();
    await expect(residents[0].locator('.pass-preview')).toContainText('Your agreement is recorded (simulated).');
    await expect(residents[1].locator('.pill')).toHaveText('Waiting for both agreements');
    await candidate(references[1]).getByRole('button', { name: 'Record host consent', exact: true }).click();
    await expect(residents[1].locator('.pill')).toHaveText('Waiting for your agreement', { timeout: 15_000 });
    await expect(residents[1].locator('.pass-preview')).toContainText("The provider's agreement is recorded (simulated).");
    await expect(candidate(references[1])).toContainText('Waiting for household agreement');
    await snapshot(residents[0], 'request-waiting-provider-390');
    await snapshot(residents[1], 'request-waiting-household-1440');
    await candidate(references[0]).getByRole('button', { name: 'Record host consent', exact: true }).click();
    await expect(residents[0].locator('.pill')).toHaveText('Confirmed', { timeout: 15_000 });
    await expect(residents[0].locator('.pass-preview')).toContainText('You both agreed');
    await expect(residents[1].locator('.pill')).toHaveText('Waiting for your agreement');
    await expect(residents[0].locator('.next-steps')).toContainText('The agreements are recorded.');
    await expect(residents[0].locator('.next-steps')).toContainText('No booking or payment has been made.');
    await snapshot(residents[0], 'request-confirmed-390');
    await candidate(references[1]).scrollIntoViewIfNeeded();
    await snapshot(board, 'coordinator-request-references-1440');
    await board.setViewportSize({ width: 390, height: 900 });
    await candidate(references[1]).scrollIntoViewIfNeeded();
    await snapshot(board, 'coordinator-request-references-390');
    expect(await board.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    // Keep the exact request and consent during an interrupted refresh, then recover automatically.
    const pattern = `**/api/intake/${references[1]}/outcome`;
    await residents[1].route(pattern, route => route.fulfill({ status: 503, json: { error: 'Targeted status outage' } }));
    await expect(residents[1].getByRole('status')).toContainText('Updates paused.', { timeout: 15_000 });
    await expect(residents[1].locator('.pill')).toHaveText('Waiting for your agreement');
    await residents[1].unroute(pattern);
    await expect(residents[1].getByRole('status')).toContainText('Status updates automatically', { timeout: 15_000 });
    for (let i = 0; i < residents.length; i++) {
      await expect(residents[i].locator('.request-reference span')).toHaveText(references[i]);
      expect(await residents[i].evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    }
  } finally { await Promise.all(contexts.map(context => context.close())); }
});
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
      let page = await context.newPage();
      await page.goto(`${app}/dispatch`);
      await expect(page.getByRole('link', { name: 'Next: try this pass at checkout' })).toHaveCount(0);
      await expect(page.getByRole('checkbox', { name: 'Include PINE-01', exact: true })).toBeChecked();
      await page.getByRole('button', { name: 'Review selected households', exact: true }).click();
      await expect(page.locator('#household-review-heading')).toBeFocused();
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
      await expect(phoneStart).toContainText('Apple Wallet and Google Wallet are offered when available');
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
      const holderOpened = context.waitForEvent('page');
      await phoneLink.click();
      const holder = await holderOpened;
      await expect(holder.locator('.pass-strip')).toContainText(code);
      await holder.getByRole('button', { name: 'Choose support for checkout', exact: true }).click();
      await expect(holder.locator('#checkout-next-heading')).toBeFocused();
      await expect(holder.locator('main .dispatch-phone')).toHaveCount(0);
      expect(await holder.evaluate(() => document.querySelector('#checkout-next-heading').getBoundingClientRect().bottom < innerHeight)).toBe(true);
      await expect(holder.locator('main .dispatch-pass')).toContainText(code);
      page = holder;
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
      await expect(cashier.locator('#ready-h')).toBeFocused();
      expect(await cashier.evaluate(() => document.querySelector('#ready-h').getBoundingClientRect().top >
        document.querySelector('goa-workspace-layout header').getBoundingClientRect().bottom)).toBe(true);
      await expect(cashier.locator('main')).toHaveCount(1);
      await cashier.getByRole('button', { name: 'Try a $10.00 demo purchase', exact: true }).click();
      await digits(cashier, pin);
      const attempts = [];
      await cashier.route('**/api/merchant/charge', async route => {
        attempts.push(route.request().postDataJSON().idempotency_key);
        if (attempts.length === 1) {
          const saved = await route.fetch();
          expect(saved.status()).toBe(200);
          expect((await saved.json()).status).toBe('captured');
          return route.abort('connectionreset');
        }
        return route.continue();
      });
      await cashier.getByTestId('merchant-confirm').click();
      await expect(cashier.getByRole('heading', { name: 'Check the payment result', exact: true })).toBeVisible();
      await expect(cashier.getByTestId('decline-message')).toContainText("We couldn't confirm the payment result.");
      await cashier.getByRole('button', { name: 'Try again', exact: true }).click();
      await expect(cashier.getByTestId('merchant-remaining')).toHaveText('$200.00');
      expect(attempts).toHaveLength(2);
      expect(attempts[0]).toBeTruthy();
      expect(attempts[1]).toBe(attempts[0]);
      await expect(cashier.locator('.lp-dl').first()).toContainText('Continuity review');
      await expect(cashier.getByRole('button', { name: 'Print or save receipt' })).toBeVisible();
      await cashier.emulateMedia({ media: 'print' });
      await expect(cashier.locator('.lp-print-root')).toBeVisible();
      await expect(cashier.locator('goa-workspace-layout')).toBeHidden();
      await expect(cashier.locator('.lp-print-root')).toContainText('Continuity review');
      await cashier.emulateMedia({ media: 'screen' });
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

test('a separately delivered phone letter returns from Pass and checkout to the same household', async ({ page, context }) => {
  test.skip(!local, 'Creates only a disposable local household.');
  await page.setViewportSize({ width: 390, height: 844 });
  const issued = await page.request.post(`${app}/api/dispatch/programs`, { data: {
    days: 3, delivery: 'digital', households: [{ householdId: 'PINE-01', services: ['groceries'] }],
  } });
  expect(issued.status()).toBe(201);
  const household = (await issued.json()).program.households[0];
  await page.goto(`${app}/dispatch/pass/${household.residentToken}`);
  const pin = (await page.locator('main .dispatch-pass-codes dd').nth(1).innerText()).trim();
  const holderOpened = context.waitForEvent('page');
  await page.getByRole('link', { name: 'Open on this device', exact: true }).click();
  const holder = await holderOpened;
  await holder.setViewportSize({ width: 390, height: 844 });
  await expect(holder.locator('.pass-strip')).toContainText(household.shortCode);
  await holder.getByRole('button', { name: 'Choose support for checkout', exact: true }).click();
  await expect(holder.locator('#checkout-next-heading')).toBeFocused();
  const checkout = holder.getByRole('link', { name: 'Next: try this pass at checkout', exact: true });
  expect(new URLSearchParams(new URL(await checkout.getAttribute('href')).hash.slice(1)).get('return_view')).toBe('resident');
  const cashierOpened = context.waitForEvent('page');
  await checkout.click();
  const cashier = await cashierOpened;
  await cashier.setViewportSize({ width: 390, height: 844 });
  await cashier.getByTestId('merchant-cashier').fill('Resident return fixture');
  await cashier.getByTestId('merchant-passcode').fill(passcode('MERCHANT_PASSCODE'));
  await cashier.getByTestId('merchant-signin').click();
  await cashier.getByRole('button', { name: "Check this household's pass", exact: true }).click();
  await cashier.getByRole('button', { name: 'Try a $10.00 demo purchase', exact: true }).click();
  await digits(cashier, pin);
  await cashier.getByTestId('merchant-confirm').click();
  await expect(cashier.getByTestId('merchant-remaining')).toHaveText('$200.00');
  await cashier.getByRole('button', { name: 'See the household update', exact: true }).click();
  await expect(cashier).toHaveURL(`${app}/dispatch/pass/${household.residentToken}?used=1`);
  await expect(cashier.locator('main .dispatch-pass-codes dd').first()).toHaveText(household.shortCode);
  await expect(cashier.locator('main .dispatch-pass').getByRole('row', { name: /Food & essentials/ })).toContainText('$200.00');
  await expect(cashier.getByRole('heading', { name: 'Back with the same household', exact: true })).toBeVisible();
  expect(await cashier.evaluate(() => localStorage.getItem('lantern-dispatch-program'))).toBeNull();
});

test('native support selectors stay within the phone after resizing', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${app}/dispatch`);
  await page.getByRole('combobox', { name: 'Support period', exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  const days = page.getByRole('combobox', { name: 'Support period', exact: true });
  await days.selectOption('2');
  await expect(days).toHaveValue('2');
  const bounds = await days.boundingBox();
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
});

for (const [role, category, width] of [['reception', 'lodging', 1440], ['pharmacy', 'pharmacy', 390]]) {
  test(`${role} hands funded support to matching checkout, recovers and reopens its receipt at ${width}px`, async ({ page }) => {
    test.skip(!local, 'Creates and spends only a disposable local household.');
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 900 });
    const issued = await page.request.post(`${app}/api/dispatch/programs`, { data: {
      days: 3, delivery: 'digital', households: [{ householdId: 'PINE-01', services: ['lodging', 'health'] }],
    } });
    expect(issued.status()).toBe(201);
    const household = (await issued.json()).program.households[0];
    await page.goto(`${app}/dispatch/pass/${household.residentToken}`);
    const pin = (await page.locator('main .dispatch-pass-codes dd').nth(1).innerText()).trim();
    await page.goto(`${url.pass}/desk`);
    await page.getByLabel('Choose a role', { exact: true }).selectOption(role);
    await page.getByRole('button', { name: 'Use this role', exact: true }).click();
    await page.getByRole('textbox', { name: 'Pass code', exact: true }).fill(household.shortCode);
    await page.getByRole('button', { name: 'Check pass', exact: true }).click();
    await expect(page.locator('.desk-result h2')).toBeFocused();
    await expect(page.getByRole('button', { name: 'Record support provided', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: `Open ${category} checkout`, exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Cashier sign in', exact: true })).toBeVisible();
    await page.getByTestId('merchant-cashier').fill(`${role} recovery fixture`);
    await page.getByTestId('merchant-passcode').fill(passcode('MERCHANT_PASSCODE'));
    await page.getByTestId('merchant-signin').click();
    await expect(page.getByTestId('merchant-code')).toHaveValue(household.shortCode);
    await page.getByTestId('merchant-check').click();
    const before = await page.getByTestId('merchant-available').innerText();
    await page.getByTestId('merchant-enter-total').click();
    await expect(page.getByText('Use number keys or the keypad.', { exact: false })).toBeVisible();
    await expect(page.locator('#total-h')).toBeFocused();
    await page.keyboard.type('1000');
    await expect(page.getByTestId('merchant-total')).toHaveText('$10.00');
    await page.reload();
    await expect(page.getByText('Checkout restarted.', { exact: false })).toBeVisible();
    await expect(page.getByRole('link', { name: 'View transactions', exact: true })).toBeVisible();
    await page.getByTestId('merchant-check').click();
    await expect(page.getByTestId('merchant-available')).toHaveText(before);
    await page.getByRole('button', { name: 'Try a $10.00 demo purchase', exact: true }).click();
    await digits(page, pin);
    await page.getByTestId('merchant-confirm').click();
    await expect(page.getByTestId('merchant-remaining')).toHaveText(category === 'lodging' ? '$530.00' : '$110.00');
    const receipt = (await page.getByTestId('merchant-receipt').innerText()).trim();
    await page.getByRole('navigation', { name: 'Merchant pages' }).getByRole('link', { name: 'Transactions', exact: true }).click();
    const open = page.getByRole('button', { name: `View receipt ${receipt}`, exact: true });
    await open.click();
    const dialog = page.getByRole('dialog');
    const modal = page.locator('goa-modal').filter({ has: dialog });
    await expect(dialog).toBeVisible();
    await expect(modal).toContainText(`${role} recovery fixture`);
    await expect(modal).toContainText('$10.00');
    await expect(modal.getByRole('button', { name: 'Print or save receipt', exact: true })).toBeVisible();
    await snapshot(page, `reopened-receipt-${width}`);
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.lp-print-root')).toBeVisible();
    await expect(page.locator('.lp-print-root')).toContainText(receipt);
    await expect(page.locator('goa-workspace-layout')).toBeHidden();
    await page.emulateMedia({ media: 'screen' });
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(open).toBeFocused();
    await expect(page.locator('.lp-print-root')).toHaveCount(0);
    const row = page.getByRole('row').filter({ has: open });
    for (const cell of await row.getByRole('cell').all()) {
      const bounds = await cell.boundingBox();
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    }
    await snapshot(page, `transactions-recovery-${width}`);
    await page.getByRole('button', { name: 'Back to the service desk', exact: true }).click();
    await expect(page.getByText('Back from checkout.', { exact: false })).toBeVisible();
    await expect(page.getByLabel('Choose a role', { exact: true })).toHaveValue(role);
    await page.getByRole('button', { name: 'Use this role', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Pass code', exact: true })).toHaveValue(household.shortCode);
    await page.getByRole('button', { name: 'Check pass', exact: true }).click();
    await expect(page.getByRole('button', { name: `Open ${category} checkout`, exact: true })).toBeVisible();
    if (role === 'reception') await expect(page.locator('.desk-result')).toContainText('In progress');
    await snapshot(page, `desk-return-${width}`);
  });
}

test('a wrong-store choice returns to support selection for the same resident, not phone setup', async ({ page, context }) => {
  test.skip(!local, 'Creates only a disposable local household.');
  await page.setViewportSize({ width: 390, height: 844 });
  const issued = await page.request.post(`${app}/api/dispatch/programs`, { data: {
    days: 3, delivery: 'digital', households: [{ householdId: 'PINE-01', services: ['groceries', 'health'] }],
  } });
  expect(issued.status()).toBe(201);
  const household = (await issued.json()).program.households[0];
  await page.goto(`${app}/dispatch/pass/${household.residentToken}?next=checkout`);
  const opened = context.waitForEvent('page');
  await page.getByRole('link', { name: 'Next: try this pass at checkout', exact: true }).click();
  const cashier = await opened;
  await expect(cashier.getByRole('combobox', { name: 'Store', exact: true })).toHaveValue(/./);
  const pharmacy = await cashier.getByRole('combobox', { name: 'Store', exact: true }).locator('option').filter({ hasText: 'Riverbend Pharmacy, Edmonton Downtown' }).getAttribute('value');
  await cashier.getByRole('combobox', { name: 'Store', exact: true }).selectOption(pharmacy);
  await cashier.getByTestId('merchant-cashier').fill('Support recovery fixture');
  await cashier.getByTestId('merchant-passcode').fill(passcode('MERCHANT_PASSCODE'));
  await cashier.getByTestId('merchant-signin').click();
  await expect(cashier.getByRole('heading', { name: 'Use a groceries checkout', exact: true })).toBeVisible();
  await cashier.getByRole('button', { name: 'Change the support to try', exact: true }).last().click();
  await expect(cashier).toHaveURL(`${app}/dispatch/pass/${household.residentToken}?next=checkout`);
  await expect(cashier.locator('main .dispatch-phone')).toHaveCount(0);
  await cashier.getByRole('combobox', { name: 'Support to try', exact: true }).selectOption('health');
  const checkout = cashier.getByRole('link', { name: 'Next: try this pass at checkout', exact: true });
  await expect(checkout).toHaveAttribute('href', /category=pharmacy/);
  expect(new URLSearchParams(new URL(await checkout.getAttribute('href')).hash.slice(1)).get('dispatch_code')).toBe(household.shortCode);
});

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
      await expect(modal.locator('.dispatch-phone')).toContainText('Apple Wallet and Google Wallet are offered when available');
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
