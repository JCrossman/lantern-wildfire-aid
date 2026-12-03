import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const app = process.env.DISPATCH_PREVIEW_URL || 'http://127.0.0.1:4481';
test.use({ hasTouch: true });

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

for (const width of [1440, 390]) {
  test(`drawn and edited boundaries change roster and budget at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${app}/dispatch`);
    await draw(page, [[80, 60], [150, 60], [150, 130], [80, 130]], width === 390);
    await expect(page.locator('.map-selection-status')).toContainText('1 households inside');
    await page.getByRole('button', { name: 'Generate synthetic households' }).click();
    await expect(page.locator('.dispatch-roster tbody tr')).toHaveCount(1);
    await expect(page.locator('.cost-total')).toContainText('$1,025.00');
    await page.getByRole('button', { name: 'Review dispatch · 1 households' }).click();
    // Widen the top-right corner: Samir's fixed point now falls inside.
    const start = await mapPosition(page, [150, 60]);
    const end = await mapPosition(page, [285, 60]);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 8 });
    await page.mouse.up();
    await expect(page.locator('.dispatch-roster tbody tr')).toHaveCount(2);
    await expect(page.locator('.cost-total')).toContainText('$2,185.00');
    await expect(page.getByRole('button', { name: 'Review dispatch · 2 households' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Confirm the simulated dispatch' })).toHaveCount(0);
    const boundary = await page.locator('.map-boundary').getAttribute('points');
    await page.getByRole('button', { name: 'EMS', exact: true }).click();
    await expect(page.locator('.dispatch-handoffs article')).toHaveCount(2);
    await page.getByRole('button', { name: 'Government', exact: true }).click();
    await expect(page.locator('.map-boundary')).toHaveAttribute('points', boundary);
    // Keyboard editing changes the same polygon, rather than a separate preset selection.
    const corner = page.getByRole('button', { name: 'Boundary 1 corner 2', exact: true });
    await corner.focus();
    for (let i = 0; i < 7; i++) await page.keyboard.press('Shift+ArrowLeft');
    await expect(page.locator('.dispatch-roster tbody tr')).toHaveCount(1);
    await expect(page.locator('.cost-total')).toContainText('$1,025.00');
    await draw(page, [[70, 50], [285, 50], [285, 240], [70, 240]], width === 390);
    await expect(page.locator('.dispatch-roster tbody tr')).toHaveCount(6);
    await expect(page.locator('.cost-total')).toContainText('$6,245.00');
    if (process.env.DISPATCH_SHOTS) {
      await page.locator('.dispatch-planning').screenshot({ path: `${process.env.DISPATCH_SHOTS}/boundary-plan-${width}.png` });
    }
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await draw(page, [[5, 5], [25, 5], [25, 25], [5, 25]], width === 390);
    await expect(page.locator('.map-selection-status')).toContainText('0 households inside');
    await expect(page.locator('.dispatch-roster tbody tr')).toHaveCount(0);
    await expect(page.locator('.cost-total')).toContainText('$0.00');
    await expect(page.getByRole('button', { name: 'Generate synthetic households' })).toBeDisabled();
    await draw(page, [[80, 60], [250, 220], [80, 220], [250, 60]], width === 390);
    await expect(page.getByRole('alert')).toContainText('Boundary edges cross');
    await expect(page.getByRole('button', { name: 'Review dispatch · 0 households' })).toBeDisabled();
    await page.getByRole('button', { name: 'Undo corner' }).click();
    await page.getByRole('button', { name: 'Undo corner' }).click();
    await page.getByRole('button', { name: 'Finish boundary' }).click();
    await expect(page.getByRole('alert')).toContainText('at least three');
    await page.getByRole('checkbox', { name: 'Pine Crossing', exact: true }).focus();
    await page.keyboard.press('Space');
    await expect(page.locator('.dispatch-roster tbody tr')).toHaveCount(6);
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });

  test(`dispatch-to-pass-to-provider loop at ${width}px`, async ({ page }) => {
    const mutations = [];
    page.on('request', request => {
      if (request.method() !== 'GET' || new URL(request.url()).pathname.startsWith('/api/')) mutations.push(request.url());
    });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${app}/dispatch`);
    await expect(page.getByRole('heading', { name: 'Plan support. Dispatch one pass.' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Review dispatch · 0 households' })).toBeDisabled();
    await page.getByRole('checkbox', { name: 'Riverbank', exact: true }).focus();
    await page.keyboard.press('Space');
    await page.getByRole('button', { name: 'Generate synthetic households' }).click();
    await expect(page.locator('.dispatch-roster tbody tr')).toHaveCount(11);
    await expect(page.getByRole('status', { name: 'Dispatch updates' })).toContainText('Generated 11 fictional households');
    await page.getByRole('checkbox', { name: 'Include RIVER-05' }).uncheck();
    await page.getByRole('button', { name: 'Maya · PINE-01' }).click();
    await page.locator('.dispatch-household').getByRole('checkbox', { name: 'Pet support' }).uncheck();
    await page.getByLabel('Demo handoff').selectOption('assisted');
    if (process.env.DISPATCH_SHOTS) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: `${process.env.DISPATCH_SHOTS}/dispatch-plan-${width}.png`, fullPage: false });
    }
    await page.getByRole('button', { name: 'Review dispatch · 10 households' }).click();
    await expect(page.getByRole('button', { name: 'Dispatch 10 demo passes', exact: true })).toBeDisabled();
    await page.getByRole('checkbox', { name: /I reviewed these synthetic/ }).check();
    await page.getByRole('button', { name: 'Dispatch 10 demo passes', exact: true }).click();
    await expect(page.getByRole('status', { name: 'Dispatch updates' })).toContainText('10 demo passes created locally. No messages sent.');
    await expect(page.getByRole('button', { name: 'Review dispatch · 0 households' })).toBeDisabled();
    if (process.env.DISPATCH_SHOTS) await page.screenshot({ path: `${process.env.DISPATCH_SHOTS}/dispatch-${width}.png`, fullPage: true });
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.getByRole('button', { name: 'EMS', exact: true }).click();
    await expect(page.getByText('Backup supply and power availability unverified.', { exact: false })).toBeVisible();
    await expect(page.locator('.dispatch-ems')).not.toContainText('$');
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.getByRole('button', { name: 'Resident', exact: true }).click();
    await expect(page.locator('.dispatch-pass')).toContainText('DEMO-PINE-01');
    await expect(page.locator('.dispatch-pass')).toContainText('Assisted handoff selected');
    await expect(page.locator('.dispatch-pass')).not.toContainText('Pet support');
    await expect(page.locator('.dispatch-pass')).toContainText('$210.00');
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.dispatch-pass')).toBeVisible();
    await expect(page.locator('.dispatch-header')).toBeHidden();
    await page.emulateMedia({ media: 'screen' });
    await page.getByRole('button', { name: 'Try this pass at a provider' }).click();
    await page.getByRole('button', { name: 'Simulate scan' }).click();
    await expect(page.locator('.dispatch-checkout')).toContainText('$210.00');
    await expect(page.locator('main')).not.toContainText('oxygen');
    await expect(page.locator('main')).not.toContainText('Maya');
    await page.getByLabel('Service amount (CAD)').fill('9999');
    await page.getByRole('checkbox', { name: /Simulate the holder/ }).check();
    await page.getByRole('button', { name: 'Record demo service' }).click();
    await expect(page.getByRole('alert')).toContainText('Only $210.00');
    await page.getByLabel('Service amount (CAD)').fill('43.18');
    await page.getByRole('checkbox', { name: /Simulate the holder/ }).check();
    await page.getByRole('button', { name: 'Record demo service' }).click();
    await expect(page.getByRole('status', { name: 'Dispatch updates' })).toContainText('No payment made');
    await expect(page.locator('.dispatch-checkout')).toContainText('$166.82');
    await expect(page.getByRole('button', { name: 'Record demo service' })).toBeDisabled();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.getByRole('button', { name: 'Government', exact: true }).click();
    await expect(page.locator('.dispatch-activity tbody tr')).toHaveCount(1);
    await expect(page.locator('.dispatch-activity')).toContainText('Northfield Market');
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.reload();
    await expect(page.locator('.dispatch-ledger')).toContainText('10 demo passes');
    await expect(page.locator('.dispatch-activity tbody tr')).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(mutations).toEqual([]);
  });
}

test('empty map and invalid pass are recoverable; reset only touches local dispatch state', async ({ page }) => {
  await page.goto(`${app}/dispatch`);
  await page.evaluate(() => localStorage.setItem('unrelated-demo', 'keep'));
  await page.getByRole('checkbox', { name: 'Pine Crossing', exact: true }).uncheck();
  await expect(page.getByRole('button', { name: 'Generate synthetic households' })).toBeDisabled();
  await page.getByRole('button', { name: 'Resident', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'No demo passes yet' })).toBeVisible();
  await page.getByRole('button', { name: 'Reset local demo' }).click();
  await page.getByRole('button', { name: 'Reset demo', exact: true }).click();
  expect(await page.evaluate(() => localStorage.getItem('unrelated-demo'))).toBe('keep');
});

test('corrupt browser storage is explicit and is preserved until reset', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('lantern-dispatch-demo-v1', '{broken'));
  await page.goto(`${app}/dispatch`);
  await expect(page.getByRole('alert')).toContainText('could not be read');
  expect(await page.evaluate(() => localStorage.getItem('lantern-dispatch-demo-v1'))).toBe('{broken');
});
