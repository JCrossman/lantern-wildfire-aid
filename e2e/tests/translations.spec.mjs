import { test, expect } from '@playwright/test';
import { passcode, url } from './helpers.mjs';

const local = /^http:\/\/(?:localhost|127\.0\.0\.1):\d+\/?$/.test(url.app);
const shots = process.env.TRANSLATION_SHOTS;
const reviewCard = (page, name) => page.locator('.action-list > li').filter({
  has: page.getByRole('heading', { name: new RegExp(`^${name} ·`) }),
});
async function signIn(page) {
  await page.goto(`${url.app}/board`);
  await page.getByRole('textbox', { name: 'Coordinator passcode' }).fill(passcode('COORDINATOR_PASSCODE'));
  await page.getByRole('button', { name: 'Enter as demo coordinator' }).click();
  await expect(page.getByRole('heading', { name: 'Next actions', exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

for (const width of [1440, 390]) {
  test(`coordinator source translation preserves original and review state at ${width}px`, async ({ page }) => {
    test.skip(!local, 'Uses only the local synthetic coordinator fixture.');
    await page.setViewportSize({ width, height: 900 });
    await signIn(page);
    const before = await (await page.request.get(`${url.app}/api/board`)).json();
    const writes = [];
    page.on('request', request => {
      if (!['GET', 'HEAD'].includes(request.method())) writes.push(new URL(request.url()).pathname);
    });
    const nadia = reviewCard(page, 'Nadia'), louis = reviewCard(page, 'Louis'), linda = reviewCard(page, 'Linda');
    const original = nadia.locator('.source-message > p');
    const source = await original.textContent();
    await expect(original).toHaveAttribute('lang', 'ar');
    await expect(original).toHaveAttribute('dir', 'auto');
    expect(await original.evaluate(element => getComputedStyle(element).direction)).toBe('rtl');
    await expect(linda.getByRole('button', { name: 'See translation' })).toHaveCount(0);
    await expect(louis.getByRole('button', { name: 'See translation' })).toBeVisible();
    const checkbox = nadia.getByRole('checkbox');
    await expect(checkbox).not.toBeChecked();
    await expect(nadia.getByRole('button', { name: 'Record human check' })).toBeDisabled();
    const toggle = nadia.getByRole('button', { name: 'See translation', exact: true });
    await toggle.scrollIntoViewIfNeeded();
    await toggle.focus();
    const originalBox = await original.boundingBox();
    const gap = (await toggle.boundingBox()).y - originalBox.y - originalBox.height;
    await page.keyboard.press('Enter');
    const hide = nadia.getByRole('button', { name: 'Hide translation', exact: true });
    const translation = nadia.getByRole('region', { name: 'English translation' });
    await expect(translation).toContainText('me, my husband, my mother and my daughter, who is 8 months old');
    await expect(translation).toContainText('We left Jasper and are now in Hinton.');
    await expect(translation).toContainText('somewhere to sleep tonight, baby formula and diapers');
    await expect(translation).toContainText('Demo translation');
    await expect(translation).toContainText('not verified');
    await expect(translation).not.toContainText('reception centre');
    await expect(translation).not.toContainText('0187');
    await expect(original).toHaveText(source);
    await expect(hide).toHaveAttribute('aria-expanded', 'true');
    await expect(translation).toHaveAttribute('id', await hide.getAttribute('aria-controls'));
    await expect(hide).toBeFocused();
    const expandedBox = await original.boundingBox();
    expect(Math.abs((await hide.boundingBox()).y - expandedBox.y - expandedBox.height - gap)).toBeLessThan(2);
    await expect(hide).toBeInViewport();
    await expect(checkbox).not.toBeChecked();
    await expect(nadia.getByRole('button', { name: 'Record human check' })).toBeDisabled();
    if (shots) {
      await page.setViewportSize({ width, height: width === 390 ? 1400 : 1100 });
      await nadia.evaluate(element => element.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: `${shots}/expanded-arabic-${width}.png` });
      await page.setViewportSize({ width, height: 900 });
    }

    await checkbox.check();
    await hide.click();
    await expect(translation).toBeHidden();
    await expect(toggle).toBeFocused();
    await toggle.click();
    await expect(translation).toBeVisible();
    await expect(checkbox).toBeChecked();
    await louis.getByRole('button', { name: 'See translation' }).click();
    await expect(louis.getByRole('region', { name: 'English translation' })).toContainText('only have enough left for tonight');
    await expect(louis.getByRole('region', { name: 'English translation' })).toContainText('I am diabetic');
    await expect(louis.getByRole('checkbox')).not.toBeChecked();
    await page.getByRole('button', { name: 'Refresh board', exact: true }).click();
    await expect(nadia.getByRole('button', { name: 'Hide translation' })).toBeVisible();
    await expect(louis.getByRole('button', { name: 'Hide translation' })).toBeVisible();
    await expect(checkbox).toBeChecked();
    await louis.getByRole('button', { name: 'Hide translation' }).click();
    await expect(translation).toBeVisible();
    await checkbox.uncheck();
    const after = await (await page.request.get(`${url.app}/api/board`)).json();
    expect(after).toEqual(before);
    expect(writes).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  });
}

test('new non-English source reports unavailability and can cancel/retry without changing review', async ({ page }) => {
  test.skip(!local, 'Creates one disposable local request; no production writes.');
  await signIn(page);
  const draft = await page.request.post(`${url.app}/api/intake`, { data: {
    text: "Bonjour, besoin d'une chambre à Hinton pour moi et mon enfant de huit mois demain. Nous sommes deux.", lang: 'fr',
  } });
  expect(draft.status()).toBe(201);
  const { id, intake_token } = await draft.json();
  expect((await page.request.post(`${url.app}/api/intake/${id}/confirm`, {
    headers: { 'x-lantern-intake-token': intake_token }, data: {},
  })).status()).toBe(200);
  await page.getByRole('button', { name: 'Refresh board', exact: true }).click();
  const card = page.locator('.action-list > li').filter({ hasText: id }).first();
  const before = await (await page.request.get(`${url.app}/api/board`)).json();
  await card.getByRole('button', { name: 'See translation' }).click();
  await expect(card.getByRole('region', { name: 'English translation' })).toContainText('unavailable right now');
  await expect(card.getByRole('checkbox')).not.toBeChecked();
  await card.getByRole('button', { name: 'Hide translation' }).click();
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  await page.route(`**/api/records/${id}/translation`, async route => {
    await pending;
    await route.fulfill({ status: 503, contentType: 'application/json', body: '{"status":"unavailable"}' });
  });
  await card.getByRole('button', { name: 'See translation' }).click();
  await expect(card.getByText('Translating this message...', { exact: true })).toBeVisible();
  await card.getByRole('button', { name: 'Hide translation' }).click();
  release();
  await expect(card.getByRole('region', { name: 'English translation' })).toBeHidden();
  await page.unroute(`**/api/records/${id}/translation`);
  await card.getByRole('button', { name: 'See translation' }).click();
  await expect(card.getByRole('region', { name: 'English translation' })).toContainText('unavailable right now');
  await expect(card.getByRole('checkbox')).not.toBeChecked();
  expect(await (await page.request.get(`${url.app}/api/board`)).json()).toEqual(before);
});
