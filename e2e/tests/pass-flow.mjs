import { expect } from '@playwright/test';
import { offerCameraFrame } from './live-observation.mjs';
import { passcode, url } from './helpers.mjs';

export async function openResident(page, pin) {
  await page.goto(`${url.pass}/signin`);
  const identity = page.getByLabel('Demo identity');
  const option = identity.locator('option').filter({ hasText: /Priya|Marguerite/i }).first();
  await expect(option).toBeAttached();
  await identity.selectOption(await option.getAttribute('value'));
  await page.getByRole('button', { name: 'Sign in to your pass' }).click();
  await expect(page.getByRole('heading', { name: /Your pass, Marguerite/i })).toBeVisible();
  const id = decodeURIComponent(new URL(page.url()).pathname.split('/').pop());
  const view = await page.request.get(`${url.pass}/api/pass/${encodeURIComponent(id)}`);
  expect(view.ok()).toBe(true);
  const { ledger, pass } = await view.json();
  expect(ledger.source, 'Do not test against stale or sample funds').toBe('live');
  const balance = page.getByTestId('balance-groceries');
  await expect(balance).toHaveText('$200.00');
  if (!pass) {
    await page.getByLabel('4-digit PIN', { exact: true }).fill(pin);
    await page.getByRole('button', { name: 'Create my pass' }).click();
  }
  // The screen shows a one-time code (QR value LT1.<10 characters>), not the durable LP1 pass code.
  const qr = page.getByRole('img', { name: /One-time QR code/i });
  await expect(qr).toBeVisible();
  const shown = (await page.locator('.live-code-value').textContent()).trim();
  expect(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/.test(shown), 'one-time code is shown as XXXXX-XXXXX').toBe(true);
  const code = `LT1.${shown.replace('-', '')}`;
  return { balance, code, qr: await qr.screenshot(), id };
}

export async function checkReception(page, pass) {
  await page.goto(`${url.pass}/desk`);
  await page.getByLabel('Choose a role').selectOption('reception');
  await page.getByLabel('Desk passcode', { exact: true }).fill(passcode('DESK_PASSCODE'));
  await page.getByRole('button', { name: 'Use this role' }).click();
  await offerCameraFrame(page, pass.qr);
  await page.getByRole('button', { name: 'Scan with camera' }).click();
  const input = page.getByRole('textbox', { name: 'Pass code', exact: true });
  await expect.poll(async () => await input.inputValue() === pass.code, {
    message: 'Desk camera must decode the resident-rendered QR to the same one-time LT1 payload',
  }).toBe(true);
  await page.getByRole('button', { name: 'Check pass' }).click();
  await expect(page.getByText('This check is now visible to the holder.', { exact: false })).toBeVisible();
}
