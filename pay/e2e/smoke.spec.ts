import { expect, test, type Page } from "@playwright/test";

// Against a deployment (E2E_BASE_URL), supply that deployment's passcodes in the environment.
const CASHIER_PASSCODE = process.env.MERCHANT_PASSCODE ?? "e2e-cashier-passcode";
const OFFICER_PASSCODE = process.env.GOV_PASSCODE ?? "e2e-officer-passcode";

// Headline story against the in-process Pass mock: printed demo pass number DEMO-0200, PIN 1234, $200 groceries.
const fill = async (page: Page, testId: string, value: string) => {
  // GoA inputs put the test id on the inner <input> inside the web component's shadow root.
  await page.getByTestId(testId).fill(value);
};
const typeDigits = async (page: Page, digits: string) => {
  for (const d of digits) await page.getByRole("button", { name: d, exact: true }).click();
};

// A printed or saved pass number shows nothing until the customer enters their PIN on the cashier's device.
const holderPin = async (page: Page) => {
  await expect(page.getByRole("heading", { name: "Hand the device to the customer" })).toBeVisible();
  await expect(page.getByTestId("merchant-available")).toHaveCount(0);
  await typeDigits(page, "1234");
  await page.getByTestId("merchant-holder-confirm").click();
};

test("cashier charges $43.18, a $190 charge is declined, and the program office sees it live", async ({ page, browser }) => {
  const banner = "Prototype for a hackathon. Simulated data. Not a Government of Alberta service.";

  // Program office in a separate browser session, watching the live feed.
  const govCtx = await browser.newContext();
  const gov = await govCtx.newPage();
  await gov.goto("/gov");
  await expect(gov.getByText(banner)).toBeVisible();
  await fill(gov, "gov-officer", "Sam");
  await fill(gov, "gov-passcode", OFFICER_PASSCODE);
  await gov.getByTestId("gov-signin").click();
  await expect(gov.getByTestId("gov-invariant")).toContainText("Ledger balances");
  await expect(gov.locator(".lp-live")).toHaveText("Live");
  const feed = gov.getByRole("list", { name: "Live activity" });
  await feed.focus();
  await gov.keyboard.press("End");
  await expect.poll(() => feed.evaluate((list) => list.scrollTop)).toBeGreaterThan(0);

  // Cashier
  await page.goto("/");
  await expect(page.getByText(banner)).toBeVisible();
  await page.getByRole("combobox", { name: "Store" }).selectOption("m_northfield_1");
  await fill(page, "merchant-cashier", "Alex");
  await fill(page, "merchant-passcode", CASHIER_PASSCODE);
  await page.getByTestId("merchant-signin").click();
  await fill(page, "merchant-code", "DEMO-0200");
  await page.getByTestId("merchant-check").click();
  await holderPin(page);
  await expect(page.getByText("Verified evacuee (simulated)")).toBeVisible();
  await expect(page.getByTestId("merchant-available")).toHaveText("$200.00");

  await page.getByTestId("merchant-enter-total").click();
  await typeDigits(page, "4318");
  await expect(page.getByTestId("merchant-total")).toHaveText("$43.18");
  await page.getByTestId("merchant-continue").click();
  await expect(page.getByRole("button", { name: "Confirm", exact: true })).toBeDisabled();
  await typeDigits(page, "1234");
  await page.getByTestId("merchant-confirm").click();
  await expect(page.getByTestId("merchant-remaining")).toHaveText("$156.82");
  await expect(page.getByTestId("merchant-receipt")).toHaveText(/^LP-/);
  await expect(page.getByTestId("merchant-void")).toBeVisible();

  // The sale appears on the government feed without a reload.
  const firstItem = gov.getByTestId("gov-feed-item").first();
  await expect(firstItem).toContainText("Sale");
  await expect(firstItem).toContainText("$43.18");
  await expect(gov.getByTestId("gov-feed")).not.toContainText("Marguerite");

  // Second charge of $190 is declined with what the cashier can say.
  await page.getByTestId("merchant-next").click();
  await fill(page, "merchant-code", "DEMO-0200");
  await page.getByTestId("merchant-check").click();
  await holderPin(page);
  await expect(page.getByTestId("merchant-available")).toHaveText("$156.82");
  await page.getByTestId("merchant-enter-total").click();
  await typeDigits(page, "19000");
  await page.getByTestId("merchant-continue").click();
  await typeDigits(page, "1234");
  await page.getByTestId("merchant-confirm").click();
  await expect(page.getByRole("region", { name: "Up to $156.82 is available." })).toContainText("What to do:");
  await expect(gov.getByTestId("gov-feed-item").first()).toContainText("Declined");

  // Program office adds $50 to the same pass; the cashier's open pass updates without a reload.
  await page.getByTestId("merchant-next").click();
  await fill(page, "merchant-code", "DEMO-0200");
  await page.getByTestId("merchant-check").click();
  await holderPin(page);
  await expect(page.getByTestId("merchant-available")).toHaveText("$156.82");

  await gov.goto("/gov/funds");
  await fill(gov, "gov-lookup-code", "DEMO-0200");
  await gov.getByTestId("gov-lookup-submit").click();
  await expect(gov.getByTestId("gov-balance-groceries")).toHaveText("$156.82");
  await gov.getByRole("combobox", { name: "Allowance" }).selectOption("groceries");
  await fill(gov, "gov-fund-amount", "50");
  await gov.getByTestId("gov-fund-submit").click();
  await expect(gov.getByTestId("gov-fund-result")).toContainText("Now available: $206.82");
  await expect(gov.getByTestId("gov-balance-groceries")).toHaveText("$206.82");
  await expect(page.getByTestId("merchant-available")).toHaveText("$206.82", { timeout: 8000 });

  await gov.goto("/gov");
  await expect(gov.getByTestId("gov-invariant")).toContainText("Ledger balances");
  await govCtx.close();
});
