import { test, expect } from '@playwright/test';
import { url, phone, desktop, checkPage, passcode } from './helpers.mjs';
import { openResident } from './pass-flow.mjs';
import { offerCameraFrame, measureVisibleBalances } from './live-observation.mjs';

// Writes sales, a decline and a top-up. Never run against shared hosted demo data.
const local = Object.values(url).every(u => /^http:\/\/(localhost|127\.0\.0\.1):\d+\/?$/.test(u));
test.skip(process.env.LANTERN_QA_MUTATE !== '1' || !local,
  'Mutating journey: set LANTERN_QA_MUTATE=1 and point APP_URL, PASS_URL and PAY_URL at a local stack (scripts/run-all-local.sh).');

const PIN = '2468';
const fill = (page, id, value) => page.getByTestId(id).fill(value);
const digits = async (page, value) => {
  for (const d of value) await page.getByRole('button', { name: d, exact: true }).click();
};
// Two clicks in the same task, before React can re-render a disabled button.
// Returns the HTTP status of every POST to `path` in the next 600 ms, showing whether the guard is client or server side.
const doubleSubmit = async (locator, path) => {
  const page = locator.page();
  const sent = [];
  const record = r => { if (r.request().method() === 'POST' && new URL(r.url()).pathname === path) sent.push(r.status()); };
  page.on('response', record);
  await locator.evaluate(el => {
    const target = el.shadowRoot?.querySelector('button') ?? el;
    target.click();
    target.click();
  });
  await page.waitForTimeout(600);
  page.off('response', record);
  return sent;
};

test('resident, cashier and program office stay in step through sale, decline and top-up', async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const startedAt = new Date().toISOString();
  const residentCtx = await browser.newContext(phone);
  const vendorCtx = await browser.newContext(phone);
  const officeCtx = await browser.newContext(desktop);
  try {
    const resident = await residentCtx.newPage();
    const pass = await openResident(resident, PIN);

    const feed = await officeCtx.newPage();
    await feed.goto(`${url.pay}/gov`);
    await fill(feed, 'gov-officer', 'Sam');
    await fill(feed, 'gov-passcode', passcode('GOV_PASSCODE'));
    await feed.getByTestId('gov-signin').click();
    await expect(feed.getByTestId('gov-invariant')).toContainText('Ledger balances');
    await expect(feed.locator('.lp-live')).toHaveText('Live');
    await checkPage(feed, 'office-feed-desktop', testInfo);

    const funds = await officeCtx.newPage();
    await funds.goto(`${url.pay}/gov/funds`);
    await fill(funds, 'gov-lookup-code', pass.code);
    await funds.getByTestId('gov-lookup-submit').click();
    await expect(funds.getByTestId('gov-balance-groceries')).toHaveText('$200.00');
    await checkPage(funds, 'office-funds-desktop', testInfo);

    const vendor = await vendorCtx.newPage();
    await vendor.goto(`${url.pay}/`);
    await offerCameraFrame(vendor, pass.qr);
    await fill(vendor, 'merchant-cashier', 'Alex');
    await fill(vendor, 'merchant-passcode', passcode('MERCHANT_PASSCODE'));
    await vendor.getByTestId('merchant-signin').click();
    const available = vendor.getByTestId('merchant-available');
    await expect(available, 'merchant camera must decode the resident QR').toHaveText('$200.00');
    await checkPage(vendor, 'vendor-ready-phone', testInfo);

    // Sale of $43.18, submitted twice in one tick.
    await vendor.getByTestId('merchant-enter-total').click();
    await digits(vendor, '4318');
    await expect(vendor.getByTestId('merchant-total')).toHaveText('$43.18');
    await vendor.getByTestId('merchant-continue').click();
    await digits(vendor, PIN);
    await checkPage(vendor, 'vendor-pin-phone', testInfo);
    let start = performance.now();
    const salePosts = doubleSubmit(vendor.getByTestId('merchant-confirm'), '/api/merchant/charge');
    await measureVisibleBalances(start, [
      ['vendor result', vendor.getByTestId('merchant-remaining')],
      ['resident', pass.balance],
      ['office lookup', funds.getByTestId('gov-balance-groceries')],
    ], '$156.82', testInfo, 'sale');
    await expect(vendor.getByTestId('merchant-receipt')).toHaveText(/^LP-/);
    await expect(feed.getByTestId('gov-feed-item').first()).toContainText('$43.18');
    await checkPage(vendor, 'vendor-approved-phone', testInfo);

    // $190 is declined; nothing moves.
    await vendor.getByTestId('merchant-next').click();
    await expect(available).toHaveText('$156.82');
    await vendor.getByTestId('merchant-enter-total').click();
    await digits(vendor, '19000');
    await vendor.getByTestId('merchant-continue').click();
    await digits(vendor, PIN);
    await vendor.getByTestId('merchant-confirm').click();
    await expect(vendor.getByTestId('decline-message')).toContainText('Up to $156.82 is available.');
    await expect(feed.getByTestId('gov-feed-item').first()).toContainText('Declined');
    await checkPage(vendor, 'vendor-declined-phone', testInfo);
    await expect(pass.balance).toHaveText('$156.82');

    // Office adds $100 (double submit) while the cashier holds the pass open.
    await vendor.getByTestId('merchant-next').click();
    await expect(available).toHaveText('$156.82');
    await fill(funds, 'gov-fund-amount', '100');
    start = performance.now();
    const fundPosts = doubleSubmit(funds.getByTestId('gov-fund-submit'), '/api/gov/fund');
    await measureVisibleBalances(start, [
      ['office lookup', funds.getByTestId('gov-balance-groceries')],
      ['resident', pass.balance],
      ['vendor open pass', available],
    ], '$256.82', testInfo, 'top-up');
    await expect(funds.getByTestId('gov-fund-result')).toContainText('$256.82');

    // Ledger audit for this run only.
    const ref = (await (await feed.request.get(`${url.pay}/api/gov/feed`)).json()).items
      .find(i => i.at >= startedAt && i.amount_cents === 4318)?.pass_ref;
    expect(ref, 'sale appears in the office feed').toBeTruthy();
    const items = (await (await feed.request.get(`${url.pay}/api/gov/feed`)).json()).items
      .filter(i => i.at >= startedAt && i.pass_ref === ref);
    const fundings = (await (await feed.request.get(`${url.pay}/api/gov/fundings`)).json()).fundings
      .filter(f => f.at >= startedAt && f.pass_ref === ref);
    const summary = {
      double_submit_posts: { sale: await salePosts, top_up: await fundPosts },
      items: items.map(i => ({ status: i.status, amount_cents: i.amount_cents, reason: i.decline_reason ?? null, at: i.at })),
      fundings: fundings.map(f => ({ amount_cents: f.amount_cents, at: f.at })),
    };
    await testInfo.attach('ledger-audit', { body: JSON.stringify(summary, null, 2), contentType: 'application/json' });
    console.log(`ledger audit: ${JSON.stringify(summary)}`);
    expect(items.filter(i => i.status === 'captured' && i.amount_cents === 4318), 'exactly one sale despite double submit').toHaveLength(1);
    expect(items.filter(i => i.status === 'declined' && i.amount_cents === 19000), 'exactly one decline').toHaveLength(1);
    expect(items.find(i => i.status === 'declined')?.decline_reason).toBe('insufficient');
    expect(fundings.filter(f => f.amount_cents === 10000), 'exactly one top-up despite double submit').toHaveLength(1);
    await expect(feed.getByTestId('gov-invariant')).toContainText('Ledger balances');
  } finally {
    await Promise.all([residentCtx.close(), vendorCtx.close(), officeCtx.close()]);
  }
});
