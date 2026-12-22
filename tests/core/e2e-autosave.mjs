// Browser test: autosave storage (assets follow the drawing, unused ones are deleted) and dialogs
// that show names from files as plain text.
//   node tests/core/e2e-autosave.mjs
import { BASE_URL, launch } from '../../scripts/e2e-helpers.mjs';

let failures = 0;
const check = (cond, msg) => {
  if (!cond) failures++;
  console.log((cond ? '  ok   ' : '  FAIL ') + msg);
};

const browser = await launch();
const ctx = await browser.newContext();
const errors = [];
const open = async () => {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e?.stack ?? e)));
  page.on('dialog', (d) => d.accept());
  await page.goto(BASE_URL);
  await page.waitForFunction(() => window.app && (document.body.classList.contains('ready') || document.querySelector('.dlg')), null, { timeout: 30000 });
  return page;
};
/** The stored autosave: record name, its asset keys, and the whole asset store. */
const stored = (page) =>
  page.evaluate(async () => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open('pid-editor');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const get = (q) => new Promise((res) => (q.onsuccess = () => res(q.result)));
    const tx = db.transaction(['kv', 'assets']);
    const [rec, keys, vals] = await Promise.all([get(tx.objectStore('kv').get('autosave')), get(tx.objectStore('assets').getAllKeys()), get(tx.objectStore('assets').getAll())]);
    db.close();
    return { time: rec?.time ?? 0, name: rec?.name, keys: rec?.assetKeys, assets: Object.fromEntries(keys.map((k, i) => [k, vals[i]])) };
  });
/** Change the drawing in the page, then wait for the autosave that follows. */
const saveAfter = async (page, fn) => {
  const before = (await stored(page)).time;
  await page.evaluate(fn);
  for (let i = 0; i < 60; i++) {
    await page.waitForTimeout(250);
    const s = await stored(page);
    if (s.time !== before) return s;
  }
  throw new Error('no autosave');
};

try {
  const a = await open();
  let s = await saveAfter(a, () => {
    app.doc.add({ type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 9, y: 9 } });
    app.doc.setAsset('one', 'data:,1');
    app.doc.setAsset('two', 'data:,2');
  });
  check(s.assets.one === 'data:,1' && s.assets.two === 'data:,2', 'assets are stored with the autosave');

  s = await saveAfter(a, () => app.doc.setAsset('one', 'data:,1-changed'));
  check(s.assets.one === 'data:,1-changed', 'an asset that changed under the same key is stored again: ' + s.assets.one);

  s = await saveAfter(a, () => app.doc.setAsset('two', null));
  check(!('two' in s.assets) && 'one' in s.assets, 'an asset the drawing no longer uses is deleted');

  // a second tab takes over the autosave, then the first one saves again
  const b = await open();
  await b.evaluate(() => [...document.querySelectorAll('.dlg button')].find((x) => x.textContent === 'Recover').click());
  await b.waitForFunction(() => document.body.classList.contains('ready'));
  check((await b.evaluate(() => app.doc.assets.get('one'))) === 'data:,1-changed', 'recovery brings the changed asset back');
  s = await saveAfter(b, () => {
    app.doc.newDrawing();
    app.doc.setInfo({ title: '<img src=x onerror="window.pwned=1">' });
    app.doc.add({ type: 'circle', layer: '0', c: { x: 0, y: 0 }, r: 5 });
    app.doc.setAsset('three', 'data:,3');
  });
  check(Object.keys(s.assets).join() === 'three', 'a replaced drawing leaves only its own assets: ' + Object.keys(s.assets));
  s = await saveAfter(a, () => app.doc.add({ type: 'circle', layer: '0', c: { x: 0, y: 0 }, r: 5 }));
  check(Object.keys(s.assets).join() === 'one' && s.assets.one === 'data:,1-changed', 'a tab stores its assets again after another tab replaced the autosave');

  // names from files are shown as text
  await saveAfter(b, () => app.doc.setAsset('three', 'data:,3b'));
  const c = await open();
  await c.waitForSelector('.dlg');
  await c.waitForTimeout(200);
  const dlg = await c.evaluate(() => ({ text: document.querySelector('.dlg-body').textContent, imgs: document.querySelectorAll('.dlg img').length, pwned: window.pwned }));
  check(/<img src=x/.test(dlg.text) && !dlg.imgs && !dlg.pwned, 'a drawing name with markup is shown as text in the recovery prompt');
  await c.evaluate(() => [...document.querySelectorAll('.dlg button')].find((x) => x.textContent === 'Cancel').click());
  await c.waitForFunction(() => document.body.classList.contains('ready'));
  s = await stored(c);
  check(!s.time && !Object.keys(s.assets).length, 'declining recovery empties the autosave and its assets');

  s = await saveAfter(a, () => app.doc.add({ type: 'circle', layer: '0', c: { x: 0, y: 0 }, r: 6 }));
  check(s.assets.one === 'data:,1-changed', 'a tab stores its assets again after another tab cleared the autosave');
  await a.evaluate(() => void app.run('NEW'));
  await a.waitForSelector('.dlg');
  await a.evaluate(() => [...document.querySelectorAll('.dlg button')].find((x) => x.textContent === 'Discard').click());
  await a.waitForTimeout(500);
  s = await stored(a);
  check(!Object.keys(s.assets).length, 'NEW empties the asset store');
} catch (e) {
  failures++;
  console.log('  FAIL exception: ' + (e?.stack ?? e));
} finally {
  check(!errors.length, 'no page errors' + (errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''));
  await browser.close();
}
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
