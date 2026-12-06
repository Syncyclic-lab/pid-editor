// Browser smoke test using the system Microsoft Edge (no browser download needed).
// Usage: node scripts/smoke.mjs [url] [screenshot.png]
// Requires the dev server (npx vite --port 5173) or preview server to be running.
import { chromium } from 'playwright-core';

const url = process.argv[2] ?? 'http://localhost:5173/';
const shot = process.argv[3] ?? 'smoke.png';

export async function launch() {
  const opts = { headless: true };
  try {
    return await chromium.launch({ ...opts, channel: 'msedge' });
  } catch {
    return await chromium.launch({ ...opts, channel: 'chrome' });
  }
}

const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
page.on('dialog', (d) => d.dismiss());
await page.goto(url);
await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 20000 });
// dismiss recovery dialog if present
await page.keyboard.press('Escape');

const result = await page.evaluate(async () => {
  const app = window.app;
  const d = app.doc;
  d.tx('test', () => {
    d.add({ type: 'line', layer: '0', p1: { x: 10, y: 10 }, p2: { x: 200, y: 120 } });
    d.add({ type: 'circle', layer: '0', c: { x: 100, y: 100 }, r: 40 });
    d.add({ type: 'text', layer: '0', p: { x: 20, y: 200 }, text: 'P&ID Studio smoke test', height: 10, rot: 0, align: 'left', valign: 'baseline' });
    d.add({ type: 'polyline', layer: '0', pts: [{ x: 300, y: 50 }, { x: 450, y: 50 }, { x: 450, y: 200 }], closed: false, arrows: { end: true, mid: true } });
  });
  app.zoomExtents();
  app.renderer.flush();
  return { entities: d.entities.size, commands: app.commands.all().length, undo: d.canUndo() };
});
await page.screenshot({ path: shot });
console.log(JSON.stringify({ result, errors }, null, 2));
await browser.close();
