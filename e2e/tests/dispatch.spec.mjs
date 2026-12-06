import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { expectNoOwnAxeViolations as noAxeViolations, noAccess, passcode, phone, setChecked, url } from './helpers.mjs';
import { offerCameraFrame } from './live-observation.mjs';

const app = process.env.DISPATCH_PREVIEW_URL || url.app;
const shots = process.env.DISPATCH_SHOTS;
// Dispatch writes new fictional households, passes and allowances. Locally that is fine; elsewhere it needs explicit consent.
const local = [app, url.pass, url.pay].every(u => /^http:\/\/(localhost|127\.0\.0\.1|(?:pass|pay)\.localhost):\d+\/?$/.test(u));
const mutating = local || process.env.LANTERN_QA_MUTATE === '1';
// Path to a script that can stop and start the local services (`svc.sh stop|start app|pass|pay`).
const services = process.env.DISPATCH_SERVICES;
test.use({ hasTouch: true });

const roster = page => page.getByRole('region', { name: 'Synthetic household roster' }).locator('tbody tr');
const notice = page => page.locator('.dispatch-notices [role=status]');
const tab = (page, name) => page.getByRole('tab', { name, exact: true });
const ledger = (page, term) => page.locator('.dispatch-ledger > div').filter({ hasText: term }).locator('dd');
const fitsWidth = async page => expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
const digits = async (page, value) => { for (const d of value) await page.getByRole('button', { name: d, exact: true }).click(); };
// Nothing a partner or desk sees may reveal reported health needs, names or roster ids.
const medical = /oxygen|concentrator|refrigerat|medication|wheelchair|walker|powered|mobility|EMS/;
const sensitive = new RegExp(`${medical.source}|Maya|PINE-0`, 'i');

async function mapPosition(page, [x, y]) {
  const map = page.getByRole('group', { name: 'Fictional affected-area map', exact: true });
  await map.scrollIntoViewIfNeeded();
  const box = await map.boundingBox();
  return { x: box.x + x / 620 * box.width, y: box.y + y / 440 * box.height };
}
async function draw(page, points, touch = false) {
  await page.getByRole('button', { name: 'Draw boundary', exact: true }).click();
  for (const point of points) {
    const { x, y } = await mapPosition(page, point);
    if (touch) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y);
  }
  await page.getByRole('button', { name: 'Finish boundary', exact: true }).click();
}
async function dispatchPineCrossing(page) {
  await page.goto(`${app}/dispatch`);
  await page.getByRole('button', { name: 'Review selected households' }).click();
  await page.getByRole('button', { name: 'Review dispatch · 6 households' }).click();
  await setChecked(page.getByRole('checkbox', { name: /I reviewed these synthetic allocations/ }));
  await page.getByRole('button', { name: 'Dispatch 6 passes', exact: true }).click();
}
// Opens a handoff QR's link (desk, checkout or the household's own pass) the way a second device would.
async function handoffUrl(scope, title) {
  const card = scope.locator('.dispatch-handoff').filter({ hasText: title });
  await card.getByRole('button', { name: 'Show QR code' }).click();
  await expect(card.locator('img.dispatch-qr')).toBeVisible();
  return card.getByRole('link', { name: 'Open on this device' }).getAttribute('href');
}
// The letter opens with the household's phone setup code already showing.
async function phoneUrl(scope) {
  const start = scope.locator('.dispatch-phone');
  await expect(start.getByRole('img', { name: /^Phone setup QR code/ })).toBeVisible();
  return start.getByRole('link', { name: 'Open on this device', exact: true }).getAttribute('href');
}
const userAgents = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
};
// Testers may hold either kind of phone, so the pass offers every Wallet that is on, on every device.
// A local stack has no Wallet signing keys, so there the page is told both are on; a hosted run uses its real availability.
async function bothWallets(resident, shots) {
  const real = await resident.evaluate(() => fetch('/api/wallet/availability').then(r => r.json()));
  const state = await resident.context().storageState();
  for (const [name, userAgent] of Object.entries(userAgents)) {
    const ctx = await resident.context().browser().newContext({ ...phone, userAgent, storageState: state });
    try {
      const page = await ctx.newPage();
      if (!real.apple || !real.google) await page.route('**/api/wallet/availability', route => route.fulfill({ json: { apple: true, google: true } }));
      await page.goto(resident.url());
      const apple = page.locator('.apple-wallet-action'), google = page.locator('.google-wallet-action');
      await expect(apple.getByRole('img', { name: 'Add to Apple Wallet' })).toBeVisible();
      await expect(google.getByRole('img', { name: 'Add to Google Wallet' })).toBeVisible();
      // Its own phone's Wallet adds directly; the other shows a code to scan with that phone.
      const [direct, handoff] = name === 'iphone' ? [apple, google] : [google, apple];
      expect(await direct.evaluate(e => e.tagName)).toBe('A');
      expect(await handoff.evaluate(e => e.tagName)).toBe('BUTTON');
      await expect(page.locator('.pass-strip')).toContainText('use Apple Wallet on an iPhone or Google Wallet on Android');
      if (shots) await page.locator('.pass-strip').screenshot({ path: `${shots}/pass-wallets-${name}-390.png` });
      if (name === 'android' && real.google) {
        const save = await page.request.get(new URL(await google.getAttribute('href'), page.url()).href, { maxRedirects: 0 });
        expect(save.status()).toBe(302);
        expect(save.headers().location).toMatch(/^https:\/\/pay\.google\.com\/gp\/v\/save\//);
      }
    } finally { await ctx.close(); }
  }
  // A desktop browser offers both, each as a code to scan with the phone that will hold the pass.
  const ctx = await resident.context().browser().newContext({ viewport: { width: 1440, height: 900 }, storageState: state });
  try {
    const page = await ctx.newPage();
    if (!real.apple || !real.google) await page.route('**/api/wallet/availability', route => route.fulfill({ json: { apple: true, google: true } }));
    await page.goto(resident.url());
    for (const action of [page.locator('.apple-wallet-action'), page.locator('.google-wallet-action')]) {
      await expect(action).toBeVisible();
      expect(await action.evaluate(e => e.tagName)).toBe('BUTTON');
    }
    await expect(page.locator('.handoff-hint')).toContainText('Select Apple Wallet or Google Wallet, then scan the code');
    if (shots) await page.locator('.pass-strip').screenshot({ path: `${shots}/pass-wallets-desktop-1440.png` });
  } finally { await ctx.close(); }
}
async function programId(page) { return page.evaluate(() => localStorage.getItem('lantern-dispatch-program')); }
async function program(page) {
  const res = await page.request.get(`${app}/api/dispatch/program`, { headers: { 'x-dispatch-program': await programId(page) } });
  expect(res.ok()).toBe(true);
  return res.json();
}

for (const width of [1440, 390]) {
  test(`drawn and edited boundaries change roster and budget at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${app}/dispatch`);
    await draw(page, [[80, 60], [150, 60], [150, 130], [80, 130]], width === 390);
    await expect(page.locator('.map-selection-status')).toContainText('1 household inside');
    await page.getByRole('button', { name: 'Review selected households' }).click();
    await expect(roster(page)).toHaveCount(1);
    await expect(page.locator('.cost-total')).toContainText('$1,025.00');
    await page.getByRole('button', { name: 'Review dispatch · 1 household' }).click();
    await expect(page.getByRole('heading', { name: 'Confirm the dispatch' })).toBeVisible();
    // Widen the top-right corner: Samir's fixed point now falls inside, and the pending review closes.
    const start = await mapPosition(page, [150, 60]);
    const end = await mapPosition(page, [285, 60]);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 8 });
    await page.mouse.up();
    await expect(roster(page)).toHaveCount(2);
    await expect(page.locator('.cost-total')).toContainText('$2,185.00');
    await expect(page.getByRole('button', { name: 'Review dispatch · 2 households' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Confirm the dispatch' })).toHaveCount(0);
    const boundary = await page.locator('.map-boundary').getAttribute('points');
    await tab(page, 'EMS').click();
    await expect(page.locator('.dispatch-handoffs goa-container')).toHaveCount(2);
    await expect(page.locator('.dispatch-handoffs')).not.toContainText('$');
    await tab(page, 'Government').click();
    await expect(page.locator('.map-boundary')).toHaveAttribute('points', boundary);
    // Keyboard editing moves the same polygon corner.
    const corner = page.getByRole('button', { name: 'Boundary 1 corner 2', exact: true });
    await corner.focus();
    for (let i = 0; i < 7; i++) await page.keyboard.press('Shift+ArrowLeft');
    await expect(roster(page)).toHaveCount(1);
    await expect(page.locator('.cost-total')).toContainText('$1,025.00');
    await draw(page, [[70, 50], [285, 50], [285, 240], [70, 240]], width === 390);
    await expect(roster(page)).toHaveCount(6);
    await expect(page.locator('.cost-total')).toContainText('$6,245.00');
    if (shots) await page.locator('.dispatch-planning').screenshot({ path: `${shots}/boundary-plan-${width}.png` });
    await noAxeViolations(page);
    await draw(page, [[5, 5], [25, 5], [25, 25], [5, 25]], width === 390);
    await expect(page.locator('.map-selection-status')).toContainText('0 households inside');
    await expect(roster(page)).toHaveCount(0);
    await expect(page.locator('.cost-total')).toContainText('$0.00');
    await page.getByRole('button', { name: 'Review selected households' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'No households are inside the boundary' })).toBeVisible();
    await draw(page, [[80, 60], [250, 220], [80, 220], [250, 60]], width === 390);
    await expect(page.getByRole('alert').filter({ hasText: 'Boundary edges cross' })).toBeVisible();
    // A crossing draft is refused but kept, so the corners can be undone instead of redrawn.
    await expect(page.getByRole('button', { name: 'Undo corner' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel drawing' }).click();
    await page.getByRole('button', { name: 'Review dispatch · 0 households' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Include at least one household' })).toBeVisible();
    await page.getByRole('button', { name: 'Draw boundary', exact: true }).click();
    const lone = await mapPosition(page, [300, 300]);
    await page.mouse.click(lone.x, lone.y);
    await page.getByRole('button', { name: 'Finish boundary' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'at least three corners' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel drawing' }).click();
    await page.getByRole('checkbox', { name: 'Pine Crossing', exact: true }).focus();
    await page.keyboard.press('Space');
    await expect(page.locator('.map-selection-status')).toContainText('6 households inside');
    await expect(roster(page)).toHaveCount(6);
    await expect(page.getByRole('alert').filter({ hasText: 'Boundary' })).toHaveCount(0);
    await fitsWidth(page);
  });

}

test('a newly dispatched household uses one pass at the service desk and checkout, and every view agrees', async ({ browser }) => {
  test.skip(!mutating, 'Dispatch issues passes and funds allowances: point it at a local stack or set LANTERN_QA_MUTATE=1.');
  test.setTimeout(240_000);
  const opened = [];
  const device = async (options = {}) => { const ctx = await browser.newContext(options); opened.push(ctx); return ctx.newPage(); };
  try {
    const gov = await device({ viewport: { width: 1440, height: 900 } });
    const external = [];
    // The portal talks only to its own server, which reaches Pass and Pay. GoA's stylesheet loads its official fonts.
    const goaFonts = /^https:\/\/(fonts\.googleapis\.com|fonts\.gstatic\.com|use\.typekit\.net)\//;
    gov.on('request', r => { const u = r.url(); if (!u.startsWith(app) && !u.startsWith('data:') && !goaFonts.test(u)) external.push(u); });
    await gov.goto(`${app}/dispatch`);
    await expect(gov.getByRole('heading', { name: 'Plan support. Dispatch one pass.' })).toBeVisible();
    await gov.getByRole('checkbox', { name: 'Riverbank', exact: true }).focus();
    await gov.keyboard.press('Space');
    await gov.getByRole('button', { name: 'Review selected households' }).click();
    await expect(roster(gov)).toHaveCount(11);
    await expect(gov.locator('#household-review-heading')).toBeFocused();
    await setChecked(gov.getByRole('checkbox', { name: 'Include RIVER-05' }), false);
    await gov.getByRole('button', { name: 'Maya · PINE-01' }).click();
    await setChecked(gov.locator('.dispatch-household').getByRole('checkbox', { name: /^Pet support/ }), false);
    await setChecked(gov.getByRole('radio', { name: 'Assisted / printed letter' }));
    if (shots) { await gov.evaluate(() => window.scrollTo(0, 0)); await gov.screenshot({ path: `${shots}/dispatch-plan-1440.png` }); }
    await gov.getByRole('button', { name: 'Review dispatch · 10 households' }).click();
    await gov.getByRole('button', { name: 'Dispatch 10 passes', exact: true }).click();
    await expect(gov.getByText('Confirm you reviewed these synthetic allocations.')).toBeVisible();
    await setChecked(gov.getByRole('checkbox', { name: /I reviewed these synthetic allocations/ }));
    await gov.getByRole('button', { name: 'Dispatch 10 passes', exact: true }).click();
    await expect(notice(gov)).toContainText('10 households have a Lantern Pass with support funded in Lantern Pay. No messages were sent.', { timeout: 60_000 });
    await expect(gov.getByRole('button', { name: "Next: open Maya's pass" })).toBeVisible();
    const planned = await ledger(gov, 'Dispatched plan · 10 households').textContent();
    await expect(ledger(gov, 'Funded in Lantern Pay')).toHaveText(planned);
    await expect(ledger(gov, 'Used at partners')).toHaveText('$0.00');
    const rows = gov.getByRole('region', { name: 'Dispatched households' }).locator('tbody tr');
    await expect(rows).toHaveCount(10);
    await expect(rows.filter({ hasText: 'Pass issued · funded' })).toHaveCount(10);
    // Each household is a new Lantern Pass record, not a reused demo identity.
    const before = await program(gov);
    expect(new Set(before.households.map(h => h.householdId)).size).toBe(10);
    expect(before.households.every(h => /^[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(h.shortCode))).toBe(true);
    if (shots) await gov.screenshot({ path: `${shots}/dispatch-1440.png`, fullPage: true });
    await noAxeViolations(gov);

    await tab(gov, 'EMS').click();
    await expect(gov.getByRole('heading', { name: 'Support needs for EMS review' })).toBeVisible();
    await expect(gov.getByText('Backup supply and power availability unverified.', { exact: false }).first()).toBeVisible();
    await expect(gov.locator('.dispatch-handoffs')).not.toContainText('$');

    await tab(gov, 'Resident').click();
    const letter = gov.locator('main .dispatch-pass');
    await expect(letter).toContainText("Maya's household support");
    await expect(letter).toContainText('Assisted handoff');
    await expect(letter).not.toContainText('Pet support');
    await expect(letter).not.toContainText('oxygen');
    const food = letter.getByRole('row', { name: /Food & essentials/ });
    await expect(food).toContainText('$210.00');
    const codes = letter.locator('.dispatch-pass-codes dd');
    const shortCode = (await codes.nth(0).textContent()).trim();
    const pin = (await codes.nth(1).textContent()).trim();
    expect(pin).toMatch(/^\d{4}$/);
    await expect(letter.getByRole('img', { name: `Lantern Pass QR code for pass ${shortCode}` })).toBeVisible();
    if (shots) await letter.screenshot({ path: `${shots}/resident-letter-1440.png` });
    await gov.emulateMedia({ media: 'print' });
    await expect(gov.locator('.dispatch-print-root .dispatch-pass')).toBeVisible();
    await expect(gov.locator('goa-app-header')).toBeHidden();
    await gov.emulateMedia({ media: 'screen' });
    const claim = await phoneUrl(gov.locator('main'));
    expect(new URL(claim).origin).toBe(new URL(url.pass).origin);
    await noAxeViolations(gov);

    // The household's own phone: a separate browser with no access cookie and no shared storage.
    const resident = await device({ ...phone, storageState: noAccess });
    await resident.goto(claim);
    await resident.waitForURL(/\/pass\/[^/]+$/);
    const groceries = resident.getByTestId('balance-groceries');
    await expect(groceries).toHaveText('$210.00');
    const passQr = resident.getByRole('img', { name: 'Lantern Pass QR code. It contains only your private pass code.' });
    await expect(passQr).toBeVisible();
    const qr = await passQr.screenshot();
    if (shots) await resident.screenshot({ path: `${shots}/pass-phone-390.png`, fullPage: true });
    await bothWallets(resident, shots);

    // The Provider tab hands staff devices to the existing desk and checkout.
    await tab(gov, 'Provider').click();
    const deskUrl = await handoffUrl(gov.locator('main'), 'Lantern Pass service desk');
    const cashierUrl = await handoffUrl(gov.locator('main'), 'Lantern Pay checkout');

    const desk = await device({ ...phone, storageState: noAccess });
    await desk.goto(deskUrl);
    await desk.getByLabel('Choose a role').selectOption('reception');
    await desk.getByRole('button', { name: 'Use this role' }).click();
    await offerCameraFrame(desk, qr);
    await desk.getByRole('button', { name: 'Scan with camera' }).click();
    const deskCode = desk.getByRole('textbox', { name: 'Pass code', exact: true });
    await expect.poll(() => deskCode.inputValue(), { message: 'The desk camera must decode the phone-rendered pass QR' }).toMatch(/^LP1\./);
    await desk.getByRole('button', { name: 'Check pass' }).click();
    const deskResult = desk.locator('.desk-result');
    await expect(deskResult).toContainText('This check is now visible to the holder.');
    await expect(deskResult).not.toContainText(sensitive);
    if (shots) { await deskResult.scrollIntoViewIfNeeded(); await desk.screenshot({ path: `${shots}/desk-phone-390.png` }); }

    const cashier = await device({ ...phone, storageState: noAccess });
    const stores = cashier.waitForResponse(r => r.url().endsWith('/api/merchant/merchants') && r.ok());
    await cashier.goto(cashierUrl);
    // Over a real network the sign-in form settles after the session check and store list load; typing earlier is lost.
    await stores;
    await expect.poll(() => cashier.evaluate(() => document.querySelector('form goa-dropdown')?.value ?? '')).not.toBe('');
    await offerCameraFrame(cashier, qr);
    await cashier.getByTestId('merchant-cashier').fill('Alex');
    await cashier.getByTestId('merchant-passcode').fill(passcode('MERCHANT_PASSCODE'));
    await cashier.getByTestId('merchant-signin').click();
    const available = cashier.getByTestId('merchant-available');
    await expect(available, 'The checkout camera must decode the same pass QR').toHaveText('$210.00', { timeout: 20_000 });
    // The cashier sees only the first name it hands the PIN pad to; never medical or roster details.
    await expect(cashier.locator('body')).not.toContainText(medical);
    await expect(cashier.locator('body')).not.toContainText(/PINE-0/);
    await cashier.getByTestId('merchant-enter-total').click();
    await digits(cashier, '4318');
    await cashier.getByTestId('merchant-continue').click();
    await digits(cashier, pin);
    await cashier.getByTestId('merchant-confirm').click();
    await expect(cashier.getByTestId('merchant-remaining')).toHaveText('$166.82');
    await expect(cashier.getByTestId('merchant-receipt')).toHaveText(/^LP-/);
    if (shots) await cashier.screenshot({ path: `${shots}/checkout-phone-390.png`, fullPage: true });
    // More than the household has left is declined and moves nothing.
    await cashier.getByTestId('merchant-next').click();
    await expect(available).toHaveText('$166.82');
    await cashier.getByTestId('merchant-enter-total').click();
    await digits(cashier, '19000');
    await cashier.getByTestId('merchant-continue').click();
    await digits(cashier, pin);
    await cashier.getByTestId('merchant-confirm').click();
    await expect(cashier.getByTestId('decline-message')).toContainText('Up to $166.82 is available.');
    // A code that is not a Lantern Pass is refused. The camera now sees nothing, so the cashier types it.
    await cashier.evaluate(() => Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async () => {
        const blank = document.createElement('canvas');
        blank.width = blank.height = 64;
        const ctx = blank.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, 64, 64);
        return blank.captureStream(1);
      },
    }));
    await cashier.getByTestId('merchant-next').click();
    await cashier.getByTestId('merchant-code').fill('ZZZZ-ZZZZ');
    await cashier.getByTestId('merchant-check').click();
    await expect(cashier.getByTestId('decline-message')).toBeVisible();
    await expect(cashier.getByRole('heading', { name: 'Not approved' })).toBeVisible();

    // The household's phone, its letter and the program ledger all show the same use.
    await expect(groceries).toHaveText('$166.82', { timeout: 15_000 });
    if (shots) await resident.screenshot({ path: `${shots}/pass-phone-after-390.png`, fullPage: true });
    await tab(gov, 'Resident').click();
    await expect(gov.locator('main .dispatch-pass').getByRole('row', { name: /Food & essentials/ })).toContainText('$166.82', { timeout: 15_000 });
    await expect(gov.locator('main .dispatch-events li').first()).toBeVisible({ timeout: 15_000 });
    await tab(gov, 'Government').click();
    const events = gov.getByRole('region', { name: 'Recorded service use' });
    await expect(events.locator('tbody tr')).toHaveCount(1, { timeout: 15_000 });
    await expect(events).toContainText(shortCode);
    await expect(events).toContainText('Northfield Market');
    await expect(events).toContainText('$43.18');
    await expect(ledger(gov, 'Used at partners')).toHaveText('$43.18');
    if (shots) await gov.screenshot({ path: `${shots}/program-after-1440.png`, fullPage: true });
    // A reload reads the same program back from the server: nothing was issued, funded or charged twice.
    await gov.reload();
    await expect(ledger(gov, 'Used at partners')).toHaveText('$43.18');
    const after = await program(gov);
    expect(after.households.map(h => h.householdId)).toEqual(before.households.map(h => h.householdId));
    expect(after.totals.allocated).toBe(before.totals.allocated);
    expect(after.totals.spent).toBe(4318);
    expect(after.events).toHaveLength(1);
    await fitsWidth(gov);
    expect(external).toEqual([]);
  } finally { for (const ctx of opened) await ctx.close(); }
});

test('stale programs, unknown passes and a new dispatch are recoverable', async ({ page, browser }) => {
  test.skip(!mutating, 'Dispatch issues passes and funds allowances: point it at a local stack or set LANTERN_QA_MUTATE=1.');
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem('lantern-dispatch-program', 'no-such-program-00000000');
    localStorage.setItem('unrelated-demo', 'keep');
  });
  await page.goto(`${app}/dispatch`);
  await expect(page.getByRole('alert').filter({ hasText: 'The dispatch this browser was showing is not on record here.' })).toBeVisible();
  await tab(page, 'Resident').click();
  await expect(page.getByText('Nothing dispatched yet')).toBeVisible();
  await page.goto(`${app}/dispatch/pass/no-such-pass-000000000000`);
  await expect(page.getByRole('alert')).toContainText('Pass not found.');

  await dispatchPineCrossing(page);
  await expect(notice(page)).toContainText('6 households have a Lantern Pass', { timeout: 60_000 });
  const { households } = await program(page);
  const token = households[0].residentToken;
  await page.getByRole('button', { name: 'Start a new dispatch' }).first().click();
  await expect(page.getByRole('dialog', { name: 'Start a new dispatch?' })).toBeVisible();
  await expect(page.locator('goa-modal')).toContainText('Its 6 passes and their funded support keep working');
  await page.locator('goa-modal').getByRole('button', { name: 'Start a new dispatch' }).click();
  await expect(notice(page)).toContainText('Ready for a new dispatch. The previous dispatch stays on record');
  expect(await programId(page)).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('unrelated-demo'))).toBe('keep');
  await tab(page, 'Resident').click();
  await expect(page.getByText('Nothing dispatched yet')).toBeVisible();
  // The earlier household's letter still works from another browser.
  const other = await (await browser.newContext()).newPage();
  await other.goto(`${app}/dispatch/pass/${token}`);
  await expect(other.getByRole('img', { name: /^Lantern Pass QR code for pass / })).toBeVisible();
  await expect(other.getByRole('row', { name: /Food & essentials/ })).toContainText('$');
  await other.context().close();
});

test('a dispatch interrupted by Lantern Pay is reported incomplete, then retried without duplicates', async ({ page }) => {
  test.skip(!local || !services, 'Stops Lantern Pay: set DISPATCH_SERVICES to the local service script.');
  test.setTimeout(180_000);
  await page.goto(`${app}/dispatch`);
  await page.getByRole('button', { name: 'Review selected households' }).click();
  execFileSync(services, ['stop', 'pay']);
  try {
    await page.getByRole('button', { name: 'Review dispatch · 6 households' }).click();
    await setChecked(page.getByRole('checkbox', { name: /I reviewed these synthetic allocations/ }));
    await page.getByRole('button', { name: 'Dispatch 6 passes', exact: true }).click();
    const callout = page.locator('goa-callout').filter({ hasText: 'households are not ready yet' });
    await expect(callout).toContainText('6 of 6 households are not ready yet', { timeout: 60_000 });
    await expect(callout).toContainText('pass issued, support not funded');
    await expect(notice(page)).not.toContainText('have a Lantern Pass');
    await expect(ledger(page, 'Funded in Lantern Pay')).not.toHaveText(await ledger(page, 'Dispatched plan · 6 households').textContent());
    const partial = await program(page);
    expect(partial.complete).toBe(false);
    if (shots) await page.screenshot({ path: `${shots}/dispatch-incomplete-1440.png`, fullPage: true });
    // Retrying while Pay is still down changes nothing and still says so.
    await page.getByRole('button', { name: 'Retry incomplete households' }).click();
    await expect(callout).toContainText('6 of 6 households are not ready yet');
    execFileSync(services, ['start', 'pay']);
    await page.getByRole('button', { name: 'Retry incomplete households' }).click();
    await expect(notice(page)).toContainText('Every household in this dispatch now has a Lantern Pass with funded support. Nothing was issued or funded twice.', { timeout: 60_000 });
    const done = await program(page);
    expect(done.complete).toBe(true);
    expect(done.households.map(h => h.householdId)).toEqual(partial.households.map(h => h.householdId));
    expect(done.households.map(h => h.shortCode)).toEqual(partial.households.map(h => h.shortCode));
    expect(done.totals.allocated).toBe(done.totals.planned);
    // Retrying a complete dispatch is a no-op.
    const again = await page.request.post(`${app}/api/dispatch/program/retry`, { headers: { 'x-dispatch-program': await programId(page) } });
    expect(again.ok()).toBe(true);
    expect((await again.json()).program.totals.allocated).toBe(done.totals.planned);
  } finally { execFileSync(services, ['start', 'pay']); }
});
