import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

declare global {
  interface Window {
    cameraStreams: MediaStream[];
    releaseCamera?: () => void;
  }
}

const walletCode = "LP1.mock-aGhfbWFyZ3Vlcml0ZQ";
// QR modules for the synthetic Pass mock's LP1 payload, not a URL or a short-code substitution.
const qr = [
  "11111110111100011111101111111", "10000010111110110110001000001", "10111010011011110010001011101",
  "10111010111110001100001011101", "10111010011011000001001011101", "10000010000100100011001000001",
  "11111110101010101010101111111", "00000000100011100100000000000", "10110111010001101100001001011",
  "11000000101100011001111111111", "01110111011000110100110100000", "01010101101001110000100010011",
  "01110110111010001000100000110", "10000100001111000010001001011", "00111111000110100101101110001",
  "01111101110101010011011111010", "10111011001000000110010100000", "00010100010101000010011100111",
  "10000110111100000010000111100", "00111100111000011111111101100", "01111011010011010000111111110",
  "00000000110101110111100010010", "11111110110101001010101011010", "10000010101110001100100010010",
  "10111010001110110000111110111", "10111010100001101101110110010", "10111010111100111001101100101",
  "10000010011011101001100110010", "11111110101110011101101010010",
];
let fixtureDir: string, qrFeed: string, blankFeed: string;

function videoFeed(showQr: boolean) {
  const width = 640, height = 480, scale = 10;
  const blank = Buffer.alloc(width * height * 3 / 2, 128);
  blank.fill(235, 0, width * height);
  const frame = Buffer.from(blank);
  if (showQr) qr.forEach((row, y) => [...row].forEach((value, x) => {
    if (value !== "1") return;
    const left = (width - qr.length * scale) / 2 + x * scale;
    const top = (height - qr.length * scale) / 2 + y * scale;
    for (let dy = 0; dy < scale; dy++) frame.fill(16, (top + dy) * width + left, (top + dy) * width + left + scale);
  }));
  const frames = Array.from({ length: 45 }, (_, i) => Buffer.concat([Buffer.from("FRAME\n"), i < 15 ? blank : frame]));
  return Buffer.concat([Buffer.from(`YUV4MPEG2 W${width} H${height} F10:1 Ip A1:1 C420\n`), ...frames]);
}

test.beforeAll(async () => {
  fixtureDir = await mkdtemp(join(tmpdir(), "lantern-wallet-camera-"));
  qrFeed = join(fixtureDir, "wallet.y4m");
  blankFeed = join(fixtureDir, "blank.y4m");
  await writeFile(qrFeed, videoFeed(true));
  await writeFile(blankFeed, videoFeed(false));
});
test.afterAll(async () => { await rm(fixtureDir, { recursive: true }); });
test.beforeEach(async ({ baseURL, request }) => {
  test.skip(!baseURL || !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(baseURL), "Camera journeys run only against the isolated local mock.");
  // The smoke spec shares this in-memory server and spends Marguerite's allowance; start from the fictional seed.
  const reset = await request.post(`${baseURL}/api/admin/reset`, { headers: { "x-lantern-service-secret": "e2e-secret" } });
  expect(reset.status()).toBe(200);
});

async function signedIn(context: BrowserContext, baseURL: string) {
  const login = await context.request.post(`${baseURL}/api/merchant/login`, {
    data: { merchant_id: "m_northfield_1", cashier: "Camera fixture", passcode: "2468" },
  });
  expect(login.status()).toBe(200);
}
function journey(baseURL: string, code = "DEMO-0200") {
  return `${baseURL}/#dispatch_code=${code}&category=groceries&continuation=wallet_camera_fixture_123`;
}
async function observeTracks(context: BrowserContext, hold = false) {
  await context.addInitScript(pending => {
    const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    window.cameraStreams = [];
    navigator.mediaDevices.getUserMedia = async constraints => {
      const stream = await get(constraints);
      window.cameraStreams.push(stream);
      if (pending) await new Promise<void>(resolve => { window.releaseCamera = resolve; });
      return stream;
    };
  }, hold);
}
async function tracksStopped(page: Page) {
  await expect.poll(() => page.evaluate(() => window.cameraStreams.length > 0 &&
    window.cameraStreams.every(stream => stream.getTracks().every(track => track.readyState === "ended")))).toBe(true);
}
async function capture(page: Page, name: string) {
  if (process.env.CAMERA_SHOTS) await page.screenshot({ path: join(process.env.CAMERA_SHOTS, `${name}.png`), fullPage: true });
}
async function cameraBrowser(feed = qrFeed) {
  return chromium.launch({ args: [
    "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
    `--use-file-for-fake-video-capture=${feed}`,
  ] });
}

for (const width of [1440, 390]) {
  test(`Wallet LP1 video frames advance the same guided household at ${width}px`, async ({ baseURL }) => {
    const browser = await cameraBrowser();
    try {
      const context = await browser.newContext({ viewport: { width, height: 900 }, permissions: ["camera"] });
      await signedIn(context, baseURL!);
      await observeTracks(context);
      const page = await context.newPage();
      const scans: unknown[] = [];
      page.on("request", req => { if (req.url().endsWith("/api/merchant/scan")) scans.push(req.postDataJSON()); });
      await page.goto(journey(baseURL!));
      await expect(page.getByText("Point this camera at the household's phone or Wallet pass QR code", { exact: true })).toBeVisible();
      await expect(page.getByTestId("merchant-code")).not.toHaveAttribute("readonly");
      await capture(page, `camera-${width}`);
      await expect(page.getByRole("heading", { name: "Marguerite", exact: true })).toBeVisible();
      expect(scans).toEqual([{ code: walletCode, expected_code: "DEMO-0200" }]);
      await expect(page.getByTestId("merchant-available")).toHaveText("$200.00");
      await expect(page.getByRole("button", { name: "Try a $10.00 demo purchase", exact: true })).toBeVisible();
      await expect(page.locator("video")).toHaveCount(0);
      await tracksStopped(page);
      console.log(JSON.stringify({ width, decodedScanRequests: scans, readyHousehold: await page.locator("#ready-h").innerText(), cameraTracksEnded: true }));
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await capture(page, `camera-ready-${width}`);
    } finally { await browser.close(); }
  });
}

for (const errorName of ["NotAllowedError", "NotFoundError"]) {
  test(`${errorName}: the filled-in fallback reaches the same pass`, async ({ page, context, baseURL }) => {
    await signedIn(context, baseURL!);
    await page.addInitScript(name => {
      navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("Test camera unavailable", name); };
    }, errorName);
    await page.goto(journey(baseURL!));
    await expect(page.getByText(/Check the filled-in pass code below, or type the code from any Lantern pass/)).toBeVisible();
    await expect(page.getByTestId("merchant-code")).toHaveValue("DEMO-0200");
    await page.getByRole("button", { name: "Check pass", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Marguerite", exact: true })).toBeVisible();
    await expect(page.getByTestId("merchant-other-household")).toHaveCount(0);
  });
}

test("another household's Wallet QR loads that household's own pass, without the letter's return", async ({ baseURL }) => {
  const browser = await cameraBrowser();
  try {
    const context = await browser.newContext({ permissions: ["camera"] });
    await signedIn(context, baseURL!);
    await observeTracks(context);
    const page = await context.newPage();
    const scan = page.waitForResponse(r => r.url().endsWith("/api/merchant/scan"));
    await page.goto(journey(baseURL!, "TOMA-0004"));
    const response = await scan;
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ first_name: "Marguerite", available_cents: 20000, journey_match: false });
    expect(response.request().postDataJSON()).toEqual({ code: walletCode, expected_code: "TOMA-0004" });
    await expect(page.getByRole("heading", { name: "Marguerite", exact: true })).toBeVisible();
    await expect(page.getByTestId("merchant-available")).toHaveText("$200.00");
    await expect(page.getByTestId("merchant-other-household")).toContainText("A different household from the letter");
    await expect(page.getByRole("button", { name: /See the (government|household) update|Back to the service desk/ })).toHaveCount(0);
    await tracksStopped(page);
  } finally { await browser.close(); }
});

test("a typed code from any household replaces the letter's prefill", async ({ page, context, baseURL }) => {
  await signedIn(context, baseURL!);
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("Test camera unavailable", "NotFoundError"); };
  });
  await page.goto(journey(baseURL!));
  const code = page.getByTestId("merchant-code");
  await expect(code).toHaveValue("DEMO-0200");
  await code.fill("toma-0004");
  await page.getByRole("button", { name: "Check pass", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Tomas", exact: true })).toBeVisible();
  await expect(page.getByTestId("merchant-available")).toHaveText("$67.65");
  await expect(page.getByTestId("merchant-other-household")).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByTestId("merchant-code")).toHaveValue("DEMO-0200");
  await page.getByRole("button", { name: "Check pass", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Marguerite", exact: true })).toBeVisible();
  await expect(page.getByTestId("merchant-other-household")).toHaveCount(0);
});

for (const action of ["leave", "fallback"] as const) {
  test(`camera tracks stop on ${action}, including late permission`, async ({ baseURL }) => {
    const browser = await cameraBrowser(blankFeed);
    try {
      for (const hold of [false, true]) {
        const context = await browser.newContext({ permissions: ["camera"] });
        try {
          await signedIn(context, baseURL!);
          await observeTracks(context, hold);
          const page = await context.newPage();
          await page.goto(journey(baseURL!));
          await expect.poll(() => page.evaluate(() => window.cameraStreams.length)).toBe(1);
          if (hold) await expect.poll(() => page.evaluate(() => !!window.releaseCamera)).toBe(true);
          if (action === "leave") {
            await page.getByRole("navigation", { name: "Merchant pages", exact: true }).getByRole("link", { name: "Transactions", exact: true }).click();
            await expect(page).toHaveURL(/\/transactions$/);
          } else {
            await page.getByRole("button", { name: "Check pass", exact: true }).click();
            await expect(page.getByRole("heading", { name: "Marguerite", exact: true })).toBeVisible();
          }
          if (hold) await page.evaluate(() => window.releaseCamera!());
          await tracksStopped(page);
          await expect(page.locator("video")).toHaveCount(0);
        } finally { await context.close(); }
      }
    } finally { await browser.close(); }
  });
}
