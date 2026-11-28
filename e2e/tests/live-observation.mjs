import { expect } from '@playwright/test';

// Delegate only the camera hardware: the merchant app still receives video frames
// and must decode the resident's real rendered QR through its own scanner.
export async function offerCameraFrame(page, png) {
  await page.evaluate(async data => {
    const qr = new Image();
    qr.src = `data:image/png;base64,${data}`;
    await qr.decode();
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async () => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 640;
        const ctx = canvas.getContext('2d');
        const draw = () => {
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, 640, 640);
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(qr, 80, 80, 480, 480);
        };
        draw();
        const stream = canvas.captureStream(12);
        const timer = setInterval(() => {
          if (!stream.active) { clearInterval(timer); return; }
          draw();
        }, 80);
        return stream;
      },
    });
  }, png.toString('base64'));
}

// Measure from the successful mutation response, not from when a tester revisits
// a tab. Each DOM is polled concurrently; no navigation or refresh is performed.
export async function measureVisibleBalances(start, entries, value, testInfo, label) {
  const times = Object.fromEntries(await Promise.all(entries.map(async ([name, locator]) => {
    await expect(locator, `${name}: live balance ${value}`).toContainText(value, { timeout: 12_000 });
    await expect(locator).toBeVisible();
    return [name, Math.round(performance.now() - start)];
  })));
  await testInfo.attach(`${label}-propagation-ms`, { body: JSON.stringify(times), contentType: 'application/json' });
  console.log(`${label} observed after mutation (ms): ${JSON.stringify(times)}`);
  for (const [view, time] of Object.entries(times)) expect.soft(time, `${view}: five-second propagation`).toBeLessThanOrEqual(5000);
}
