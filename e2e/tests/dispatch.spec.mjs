import { test, expect } from '@playwright/test';
import { expectNoOwnAxeViolations as noAxeViolations, setChecked } from './helpers.mjs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const app = process.env.DISPATCH_PREVIEW_URL || 'http://127.0.0.1:4481';
const shots = process.env.DISPATCH_SHOTS;
test.use({ hasTouch: true });

const roster = page => page.getByRole('region', { name: 'Synthetic household roster' }).locator('tbody tr');
const notice = page => page.locator('.dispatch-notices [role=status]');
const tab = (page, name) => page.getByRole('tab', { name, exact: true });
const fitsWidth = async page => expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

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
  await page.getByRole('button', { name: 'Generate synthetic households' }).click();
  await page.getByRole('button', { name: 'Review dispatch · 6 households' }).click();
  await setChecked(page.getByRole('checkbox', { name: /I reviewed these synthetic allocations/ }));
  await page.getByRole('button', { name: 'Dispatch 6 demo passes', exact: true }).click();
  await expect(notice(page)).toContainText('6 demo passes dispatched. No messages were sent.');
}
async function useMoney(page, amount) {
  await page.getByRole('textbox', { name: 'Service amount (CAD)' }).fill(amount);
  await setChecked(page.getByRole('checkbox', { name: /pass holder is present/ }));
  await page.getByRole('button', { name: 'Record demo service' }).click();
}

for (const width of [1440, 390]) {
  test(`drawn and edited boundaries change roster and budget at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${app}/dispatch`);
    await draw(page, [[80, 60], [150, 60], [150, 130], [80, 130]], width === 390);
    await expect(page.locator('.map-selection-status')).toContainText('1 households inside');
    await page.getByRole('button', { name: 'Generate synthetic households' }).click();
    await expect(roster(page)).toHaveCount(1);
    await expect(page.locator('.cost-total')).toContainText('$1,025.00');
    await page.getByRole('button', { name: 'Review dispatch · 1 households' }).click();
    await expect(page.getByRole('heading', { name: 'Confirm the simulated dispatch' })).toBeVisible();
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
    await expect(page.getByRole('heading', { name: 'Confirm the simulated dispatch' })).toHaveCount(0);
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
    await page.getByRole('button', { name: 'Generate synthetic households' }).click();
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

  test(`dispatch, resident pass and provider scan stay in step at ${width}px`, async ({ page }) => {
    const external = [];
    // GoA's design-system stylesheet loads its official fonts; any other off-site request would be a data or service call.
    const goaFonts = /^https:\/\/(fonts\.googleapis\.com|fonts\.gstatic\.com|use\.typekit\.net)\//;
    page.on('request', request => { const url = request.url(); if (!url.startsWith(app) && !url.startsWith('data:') && !goaFonts.test(url)) external.push(url); });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${app}/dispatch`);
    await expect(page.getByRole('heading', { name: 'Plan support. Dispatch one pass.' })).toBeVisible();
    await page.getByRole('checkbox', { name: 'Riverbank', exact: true }).focus();
    await page.keyboard.press('Space');
    await page.getByRole('button', { name: 'Generate synthetic households' }).click();
    await expect(roster(page)).toHaveCount(11);
    await expect(notice(page)).toContainText('Generated 11 fictional households');
    await setChecked(page.getByRole('checkbox', { name: 'Include RIVER-05' }), false);
    await page.getByRole('button', { name: 'Maya · PINE-01' }).click();
    await setChecked(page.locator('.dispatch-household').getByRole('checkbox', { name: /^Pet support/ }), false);
    await setChecked(page.getByRole('radio', { name: 'Assisted / printed pass' }));
    if (shots) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: `${shots}/dispatch-plan-${width}.png` });
    }
    await page.getByRole('button', { name: 'Review dispatch · 10 households' }).click();
    await page.getByRole('button', { name: 'Dispatch 10 demo passes', exact: true }).click();
    await expect(page.getByText('Confirm you reviewed these synthetic allocations.')).toBeVisible();
    await setChecked(page.getByRole('checkbox', { name: /I reviewed these synthetic allocations/ }));
    await page.getByRole('button', { name: 'Dispatch 10 demo passes', exact: true }).click();
    await expect(notice(page)).toContainText('10 demo passes dispatched. No messages were sent.');
    await expect(page.getByRole('button', { name: 'Review dispatch · 0 households' })).toBeVisible();
    await expect(page.locator('.dispatch-ledger')).toContainText('Allocated to 10 demo passes');
    if (shots) await page.screenshot({ path: `${shots}/dispatch-${width}.png`, fullPage: true });
    await noAxeViolations(page);

    await tab(page, 'EMS').click();
    await expect(page.getByRole('heading', { name: 'Support needs for EMS review' })).toBeVisible();
    await expect(page.getByText('Backup supply and power availability unverified.', { exact: false }).first()).toBeVisible();
    await expect(page.locator('.dispatch-handoffs')).not.toContainText('$');
    if (shots) await page.screenshot({ path: `${shots}/ems-${width}.png`, fullPage: true });
    await noAxeViolations(page);

    await tab(page, 'Resident').click();
    const pass = page.locator('main .dispatch-pass');
    await expect(pass).toContainText('DEMO-PINE-01-');
    await expect(pass).toContainText('Assisted handoff selected');
    await expect(pass).not.toContainText('Pet support');
    await expect(pass).not.toContainText('oxygen');
    await expect(pass).toContainText('$210.00');
    await expect(pass.getByRole('img', { name: /QR code for demo pass DEMO-PINE-01-/ })).toBeVisible();
    if (shots) await pass.screenshot({ path: `${shots}/resident-pass-${width}.png` });
    await noAxeViolations(page);
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.dispatch-print-root .dispatch-pass')).toBeVisible();
    await expect(page.locator('goa-app-header')).toBeHidden();
    await expect(page.locator('main')).toBeHidden();
    await page.emulateMedia({ media: 'screen' });
    await expect(page.locator('.dispatch-print-root')).toBeHidden();

    await page.getByRole('button', { name: 'Try this pass at a provider' }).click();
    await expect(page.getByRole('heading', { name: 'Provide a service. Scan one pass.' })).toBeFocused();
    await page.getByRole('button', { name: 'Check pass' }).click();
    const result = page.locator('.dispatch-provider-flow goa-container');
    await expect(result).toContainText('$210.00');
    await expect(page.locator('main')).not.toContainText('oxygen');
    await expect(page.locator('main')).not.toContainText('Maya');
    await useMoney(page, '9999');
    await expect(page.getByText('Not recorded. Only $210.00 is available for this service.')).toBeVisible();
    await useMoney(page, '43.18');
    await expect(page.locator('.dispatch-provider-flow [role=status]')).toContainText('No payment was made');
    await expect(result).toContainText('$166.82');
    if (shots) await page.screenshot({ path: `${shots}/provider-${width}.png`, fullPage: true });
    await noAxeViolations(page);

    await tab(page, 'Government').click();
    const events = page.getByRole('region', { name: 'Recorded service events' });
    await expect(events.locator('tbody tr')).toHaveCount(1);
    await expect(events).toContainText('Northfield Market');
    await expect(page.locator('.dispatch-ledger')).toContainText('$43.18');
    await page.reload();
    await expect(page.locator('.dispatch-ledger')).toContainText('Allocated to 10 demo passes');
    await expect(page.getByRole('region', { name: 'Recorded service events' }).locator('tbody tr')).toHaveCount(1);
    await fitsWidth(page);
    expect(external).toEqual([]);
  });
}

test('a pass QR scanned by another device camera updates the resident and program views', async ({ browser, playwright }) => {
  const gov = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await dispatchPineCrossing(gov);
  await tab(gov, 'Resident').click();
  const passUrl = await gov.getByRole('link', { name: 'Open this pass on its own page' }).getAttribute('href');
  await gov.getByRole('button', { name: 'Show QR code' }).click();
  await expect(gov.getByRole('img', { name: 'QR code that opens this pass on another device' })).toBeVisible();

  // The resident opens the pass on a separate phone context: no shared browser storage.
  const resident = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })).newPage();
  await resident.goto(`${app}${passUrl}`);
  const qr = resident.getByRole('img', { name: /QR code for demo pass DEMO-PINE-/ });
  await expect(qr).toBeVisible();
  const code = (await resident.locator('main .dispatch-pass-code strong').textContent()).trim();
  await expect(resident.getByRole('row', { name: /Food & essentials/ })).toContainText('$210.00');
  if (shots) await resident.screenshot({ path: `${shots}/pass-phone-390.png`, fullPage: true });

  // Feed the rendered QR pixels into a fake camera for a third, provider device.
  const dir = mkdtempSync(join(tmpdir(), 'lantern-qr-'));
  writeFileSync(join(dir, 'qr.png'), await qr.screenshot());
  execFileSync('ffmpeg', ['-loglevel', 'error', '-loop', '1', '-i', join(dir, 'qr.png'), '-vf', 'scale=320:320,pad=640:480:(ow-iw)/2:(oh-ih)/2:white,format=yuv420p', '-t', '2', '-r', '10', join(dir, 'qr.y4m')]);
  const cameraBrowser = await playwright.chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${join(dir, 'qr.y4m')}`] });
  try {
    const provider = await (await cameraBrowser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, permissions: ['camera'] })).newPage();
    await provider.goto(`${app}/dispatch/provider`);
    await provider.getByRole('button', { name: 'Scan with camera' }).click();
    const result = provider.locator('.dispatch-provider-flow goa-container');
    await expect(result).toContainText(`Pass ${code}`, { timeout: 15_000 });
    await expect(result).toContainText('$210.00');
    await expect(provider.locator('main')).not.toContainText(/oxygen|Maya|pickup/i);
    await useMoney(provider, '25.00');
    await expect(provider.locator('.dispatch-provider-flow [role=status]')).toContainText('No payment was made');
    await expect(result).toContainText('$185.00');
    if (shots) await provider.screenshot({ path: `${shots}/provider-phone-390.png`, fullPage: true });
    await noAxeViolations(provider);
  } finally { await cameraBrowser.close(); }

  await expect(resident.getByRole('row', { name: /Food & essentials/ })).toContainText('$185.00', { timeout: 12_000 });
  await expect(resident.locator('.dispatch-events')).toContainText('Northfield Market');
  if (shots) await resident.screenshot({ path: `${shots}/pass-phone-after-390.png`, fullPage: true });
  await noAxeViolations(resident);
  await tab(gov, 'Government').click();
  await expect(gov.getByRole('region', { name: 'Recorded service events' })).toContainText(code, { timeout: 12_000 });
  await expect(gov.locator('.dispatch-ledger')).toContainText('$25.00');
});

test('empty views, unknown codes, stale programs and reset are recoverable', async ({ page, browser }) => {
  await page.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('lantern-dispatch-program', 'ended-program-000000000000'); localStorage.setItem('unrelated-demo', 'keep'); } });
  await page.goto(`${app}/dispatch`);
  await expect(page.getByRole('alert').filter({ hasText: 'The demo server restarted or this program ended' })).toBeVisible();
  await tab(page, 'Resident').click();
  await expect(page.getByText('No demo passes yet')).toBeVisible();
  await tab(page, 'Provider').click();
  await page.getByRole('textbox', { name: 'Or enter the pass code' }).fill('DEMO-NOPE-99-ZZZZ');
  await page.getByRole('button', { name: 'Check pass' }).click();
  await expect(page.getByText('No demo pass matches this code.')).toBeVisible();

  await dispatchPineCrossing(page);
  await tab(page, 'Resident').click();
  const passUrl = await page.getByRole('link', { name: 'Open this pass on its own page' }).getAttribute('href');
  await page.getByRole('button', { name: 'Start a new dispatch' }).click();
  await expect(page.getByRole('dialog', { name: 'End this demo program?' })).toBeVisible();
  await expect(page.locator('goa-modal')).toContainText('Its 6 demo passes stop working on every device');
  await page.getByRole('button', { name: 'End demo program' }).click();
  await expect(notice(page)).toContainText('Demo program ended.');
  await expect(page.getByText('No demo passes yet')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('unrelated-demo'))).toBe('keep');
  const other = await (await browser.newContext()).newPage();
  await other.goto(`${app}${passUrl}`);
  await expect(other.getByRole('alert')).toContainText('This demo pass is not available');
});
