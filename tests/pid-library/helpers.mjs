// Browser-test helpers for the P&ID library module (on top of scripts/e2e-helpers.mjs).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { clickWorld, worldToClient } from '../../scripts/e2e-helpers.mjs';

export const SHOTS = process.env.SHOTS ?? join(process.env.LOCALAPPDATA ?? '.', 'Temp', 'claude', 's', '100677057088', 'scratchpad', 'pid-library');
mkdirSync(SHOTS, { recursive: true });

let failures = 0;
export function check(cond, msg, extra) {
  if (cond) console.log('  ok   ' + msg);
  else {
    failures++;
    console.log('  FAIL ' + msg + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : ''));
  }
}
export function summary(errors) {
  const errs = (errors ?? []).filter((e) => !/favicon|ERR_CONNECTION|net::/i.test(e));
  check(errs.length === 0, 'no console / page errors', errs);
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
  return failures;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const near = (a, b, eps = 1e-6) => typeof a === 'number' && Math.abs(a - b) <= eps;

/** Start a command without waiting for it. */
export async function start(page, name) {
  await page.evaluate((name) => {
    window.__cmdDone = false;
    window.app.run(name).then(() => (window.__cmdDone = true));
  }, name);
  await sleep(40);
}

/** Wait until the running command waits for input; returns {kind, prompt} or null when finished. */
export async function waitInput(page, timeout = 3000) {
  await page.waitForFunction(() => !!window.app.input.pending || window.__cmdDone, null, { timeout });
  return page.evaluate(() => {
    const p = window.app.input.pending;
    return p ? { kind: p.req.kind, prompt: p.req.opts?.prompt ?? '' } : null;
  });
}

export async function type(page, text) {
  await waitInput(page);
  await page.evaluate((t) => window.app.input.submitText(t), text);
  await sleep(50);
}

export async function pick(page, p, opts) {
  await waitInput(page);
  await clickWorld(page, p, opts);
  await sleep(50);
}

export async function isDone(page) {
  return page.evaluate(() => window.__cmdDone === true && !window.app.input.pending);
}

export async function waitDone(page, timeout = 4000) {
  await page.waitForFunction(() => window.__cmdDone === true, null, { timeout });
  await sleep(40);
}

export async function waitDialog(page, timeout = 3000) {
  await page.waitForSelector('.dlg', { timeout });
  await sleep(40);
}

export async function clickDialogButton(page, label) {
  await page.click(`.dlg-foot button:has-text("${label}")`);
  await sleep(80);
}

export async function zoom(page, box, margin = 0.05) {
  await page.evaluate(({ b, m }) => window.app.view.fit(b, m), { b: box, m: margin });
  await sleep(80);
}

export async function shot(page, name, opts = {}) {
  const path = join(SHOTS, name);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.screenshot({ path, ...opts });
  console.log('  shot ' + path);
  return path;
}

/** Entities as plain data. */
export async function ents(page, filter = 'true') {
  return page.evaluate((f) => {
    const fn = new Function('e', 'return ' + f);
    return [...window.app.doc.entities.values()].filter((e) => fn(e));
  }, filter);
}

export async function get(page, id) {
  return page.evaluate((id) => window.app.doc.get(id) ?? null, id);
}

export async function add(page, e) {
  return page.evaluate((e) => window.app.doc.tx('add', () => window.app.doc.add(e).id), e);
}

export async function select(page, ids) {
  return page.evaluate((ids) => window.app.select(ids, false), ids);
}

/** Library preferences: disable the attribute dialog for scripted placement unless asked. */
export async function setPrefs(page, patch) {
  await page.evaluate(async (patch) => {
    const store = await import('/src/pid/library/store.ts');
    store.setPrefs(patch);
  }, patch);
}

/** Import one of our own source modules through Vite (same instance the app uses). */
export function mod(path) {
  return `/src/pid/library/${path}`;
}

export { clickWorld, worldToClient };
