import { test, expect } from '@playwright/test';
import { assertService, checkPage, phone, url } from './helpers.mjs';

const example = 'I need a room tonight for 2 people and 1 dog. My mother uses a walker.';
const answer = (page, button) => Promise.all([page.waitForResponse(r => r.url().includes('/api/intake') && r.request().method() === 'POST'), button.click()]);

async function start(page) {
  await page.goto(url.app);
  await page.getByRole('textbox', { name: 'Your message' }).fill(example);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const town = page.getByRole('button', { name: 'Edmonton', exact: true });
  await expect(town).toBeVisible({ timeout: 35_000 });
  return town;
}

test('intake asks only for the missing town and keeps people, pet and walker', async ({ browser, request }) => {
  await assertService(request, 'app');
  const ctx = await browser.newContext(phone);
  try {
    const page = await ctx.newPage();
    await answer(page, await start(page));
    const review = page.getByRole('region', { name: 'Does this look right?' });
    try {
      await expect(review, 'no second follow-up for details already given').toBeVisible({ timeout: 35_000 });
      for (const text of ['Edmonton', '2 people', '1 pet', 'Walker']) await expect(review).toContainText(text);
    } catch (error) {
      console.log(`intake transcript at failure: ${JSON.stringify(await page.getByRole('log').innerText().catch(() => '(no log)'))}`);
      throw error;
    }
  } finally { await ctx.close(); }
});

// Drafts stay private until confirmed, so only the final Confirm step is opt-in.
test('intake follow-up, review, edit and confirmation states are accessible', async ({ browser, request }, testInfo) => {
  await assertService(request, 'app');
  const ctx = await browser.newContext(phone);
  try {
    const page = await ctx.newPage();
    const town = await start(page);
    await checkPage(page, 'intake-follow-up', testInfo);
    await answer(page, town);
    const review = page.getByRole('region', { name: 'Does this look right?' });
    const reply = page.locator('.quick-replies button:not([disabled])').first();
    for (let i = 0; i < 3; i++) {
      await expect(review.or(reply)).toBeVisible({ timeout: 35_000 });
      if (await review.isVisible()) break;
      await answer(page, reply);
    }
    await expect(review).toBeVisible({ timeout: 35_000 });
    await checkPage(page, 'intake-review', testInfo);
    await page.getByRole('button', { name: 'Edit details' }).click();
    await expect(page.getByRole('textbox', { name: 'Correct the details, then send' })).toBeFocused();
    await checkPage(page, 'intake-edit', testInfo);
    await page.getByRole('button', { name: 'Cancel editing' }).click();
    await expect(page.getByRole('button', { name: 'Confirm request' })).toBeVisible();
    if (process.env.LANTERN_QA_MUTATE !== '1') return testInfo.annotations.push({ type: 'skipped', description: 'Confirm not pressed: it puts a synthetic request on the coordinator board. Set LANTERN_QA_MUTATE=1.' });
    await page.getByRole('button', { name: 'Confirm request' }).click();
    await expect(page.getByRole('log')).toContainText('No booking has been made.', { timeout: 35_000 });
    await checkPage(page, 'intake-confirmed', testInfo);
  } finally { await ctx.close(); }
});
