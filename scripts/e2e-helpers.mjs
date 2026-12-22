// Shared Playwright helpers for browser tests (system Edge, no download).
//
//   import { openApp, runCommand, clickWorld, closeApp } from './e2e-helpers.mjs';
//   const { browser, page, errors } = await openApp();
//   await runCommand(page, 'LINE', ['0,0', '100,0', '100,50', '']);
//   const n = await page.evaluate(() => window.app.doc.entities.size);
//   await page.screenshot({ path: 'out.png' });
//   await closeApp(browser);
import { chromium } from 'playwright-core';

export const BASE_URL = process.env.APP_URL ?? 'http://localhost:5173/';

export async function launch() {
  try {
    return await chromium.launch({ headless: true, channel: 'msedge' });
  } catch {
    return await chromium.launch({ headless: true, channel: 'chrome' });
  }
}

/** Open the app with a fresh (empty) drawing. Collects console errors in `errors`. `page`: Playwright page options. */
export async function openApp(opts = {}) {
  const browser = await launch();
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, acceptDownloads: true, ...opts.page });
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e?.stack ?? e)));
  page.on('dialog', (d) => d.dismiss());
  // Skip autosave recovery prompts by clearing IndexedDB before the app boots.
  await page.addInitScript(() => {
    try {
      indexedDB.deleteDatabase('pid-editor');
    } catch {}
  });
  await page.goto(opts.url ?? BASE_URL);
  await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 30000 });
  return { browser, page, errors };
}

/**
 * Run a command and feed it typed inputs, exactly like typing in the command line.
 * Inputs: coordinates ('10,20', '@5,0', '@10<45'), numbers, keywords, '' for Enter.
 * Resolves when the command finishes or after timeoutMs.
 */
export async function runCommand(page, name, inputs = [], timeoutMs = 5000) {
  return page.evaluate(
    async ({ name, inputs, timeoutMs }) => {
      const app = window.app;
      const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));
      let done = false;
      const p = app.run(name).then(() => (done = true));
      for (const inp of inputs) {
        await tick();
        if (done) break;
        // wait until the command is waiting for input
        for (let i = 0; i < 100 && !app.input.pending && !done; i++) await tick(10);
        app.input.submitText(inp);
      }
      const t0 = performance.now();
      while (!done && performance.now() - t0 < timeoutMs) await tick(20);
      if (!done) {
        app.cancel();
        await p;
        return { finished: false };
      }
      return { finished: true };
    },
    { name, inputs, timeoutMs },
  );
}

/** Convert a world point to page (client) coordinates on the canvas. */
export async function worldToClient(page, p) {
  return page.evaluate((p) => {
    const app = window.app;
    const s = app.view.toScreen(p);
    const r = app.renderer.over.getBoundingClientRect();
    return { x: r.left + s.x, y: r.top + s.y };
  }, p);
}

/** Click at a world coordinate (respects osnap etc. like a real click). */
export async function clickWorld(page, p, opts = {}) {
  const c = await worldToClient(page, p);
  await page.mouse.move(c.x, c.y);
  await page.mouse.click(c.x, c.y, opts);
}

export async function closeApp(browser) {
  await browser.close();
}
