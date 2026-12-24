// Browser test: starting a drawing set over, from inside the editor and from the start page.
//   node tests/sheets/e2e-start-over.mjs   (app server must be running; APP_URL overrides the URL)
import { mkdirSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { BASE_URL, launch } from '../../scripts/e2e-helpers.mjs';

const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
let failures = 0;
const check = (cond, msg) => {
  if (!cond) failures++;
  console.log((cond ? '  ok   ' : '  FAIL ') + msg);
};

const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
for (let i = 1; i <= 3; i++) {
  const p = pdf.addPage([1190, 842]);
  p.drawRectangle({ x: 20, y: 20, width: 1150, height: 802, borderWidth: 1 });
  p.drawLine({ start: { x: 100, y: 400 }, end: { x: 900, y: 400 } });
  p.drawText(`PUMP P-10${i}`, { x: 300, y: 450, size: 14, font });
}
const file = { name: 'Unit 100.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) };

const browser = await launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e?.stack ?? e)));
page.on('dialog', (d) => d.accept());
const boot = async () => {
  await page.goto(BASE_URL);
  await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 30000 });
};
const shot = (name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const button = (label) => page.locator('.dlg button', { hasText: label });
/** Draw on sheets 1 and 2, flag one and add a PHA node. */
const work = async () => {
  for (const n of [1, 2]) {
    await page.evaluate(async (n) => {
      await sheets.openSheet(n);
      app.doc.add({ type: 'circle', layer: '0', c: { x: 50, y: 50 }, r: 7 });
    }, n);
    await page.waitForFunction((n) => sheets.sheet(n).status === 'edited', n);
  }
  await page.evaluate(async () => {
    sheets.setFlag(3, true);
    sheets.set.pha = { ...sheets.set.pha, marker: 'old work' };
    await sheets.persistActive();
    sheets.saveMetaSoon();
  });
  await page.waitForTimeout(1000);
};
const stored = () =>
  page.evaluate(async () => {
    const db = await new Promise((res) => (indexedDB.open('pid-editor').onsuccess = (e) => res(e.target.result)));
    const st = db.transaction('kv').objectStore('kv');
    const get = (q) => new Promise((res) => (q.onsuccess = () => res(q.result)));
    const [keys, vals] = await Promise.all([get(st.getAllKeys()), get(st.getAll())]);
    db.close();
    const meta = vals[keys.findIndex((k) => k.startsWith('set:'))];
    return {
      sheets: keys.filter((k) => k.startsWith('set-sheet:')).length,
      source: keys.filter((k) => k.startsWith('set-src:')).length,
      edited: meta?.sheets.filter((s) => s.status === 'edited').length,
      flagged: meta?.sheets.filter((s) => s.flagged).length,
      pha: JSON.stringify(meta?.pha ?? null).includes('old work'),
    };
  });
const opened = () => page.waitForFunction(() => window.sheets.set && sheets.attached && sheets.active && !sheets.indexing.running, null, { timeout: 30000 });
const circles = () => page.evaluate(() => [...app.doc.entities.values()].filter((e) => e.type === 'circle').length);
const clean = (s) => s.source === 1 && !s.sheets && !s.edited && !s.flagged && !s.pha;

try {
  await boot();
  const chooser = page.waitForEvent('filechooser');
  await page.click('.start .btn.primary');
  await (await chooser).setFiles(file);
  await opened();
  await work();
  let s = await stored();
  check(s.sheets === 2 && s.edited === 2 && s.flagged === 1 && s.pha, 'work is stored: ' + JSON.stringify(s));

  // inside the editor
  const fromMenu = async () => {
    await page.click('.menu-btn');
    await page.locator('.menu-item', { hasText: 'Start over' }).click();
    await page.waitForSelector('.dlg');
    await page.waitForTimeout(100);
  };
  await fromMenu();
  check(/2 edited sheets/.test(await page.textContent('.dlg-body')), 'the question says how much work goes');
  await shot('in-editor');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  check((await stored()).sheets === 2 && (await circles()) === 1, 'Enter cancels: nothing is deleted');

  await fromMenu();
  await button('Delete my work').click();
  await page.waitForFunction(() => window.sheets.set?.sheets.every((x) => x.status !== 'edited') && sheets.attached && sheets.active === 1);
  await opened();
  await page.waitForTimeout(3500); // past the delayed writes, which must not bring anything back
  s = await stored();
  check(clean(s), 'all work is gone and the PDF is kept: ' + JSON.stringify(s));
  check((await circles()) === 0 && (await page.evaluate(() => app.doc.entities.size > 0 && !app.doc.canUndo())), 'the first sheet is open as in the original');
  check(!(await page.evaluate(() => document.body.classList.contains('starting'))), 'the start page is not left on top');

  // from the start page
  await work();
  await boot();
  await page.waitForSelector('.start-over');
  check(/2 edited/.test(await page.textContent('.start-set')), 'the start page lists the set with its edits');
  await shot('start-page');
  await page.click('.start-over');
  await button('Cancel').click();
  await page.waitForTimeout(200);
  check((await stored()).sheets === 2, 'Cancel keeps the work');
  await page.click('.start-over');
  await button('Delete my work').click();
  await page.waitForFunction(() => document.querySelector('.start-set') && !document.querySelector('.start-over'));
  s = await stored();
  check(clean(s), 'all work is gone from the start page too: ' + JSON.stringify(s));
  check(!/edited/.test(await page.textContent('.start-set')), 'the set is still listed, without edits');
  await page.click('.start-set');
  await opened();
  check((await circles()) === 0 && (await page.evaluate(() => sheets.set.sheets.length === 3 && !sheets.set.fresh)), 'it opens from scratch');

  // new work after starting over is kept, and closing the set brings the list back up to date
  await work();
  await page.evaluate(() => app.run('SHEETCLOSE'));
  await page.waitForSelector('.start-over');
  check(/2 edited/.test(await page.textContent('.start-set')), 'closing the set lists it with the new edits');
  await page.click('.start-set');
  await opened();
  check((await circles()) === 1, 'work done after starting over is resumed');

  for (const [name, width, height] of [['tablet', 820, 1180], ['phone', 430, 932]]) {
    await page.setViewportSize({ width, height });
    await boot();
    await page.waitForSelector('.start-over');
    const fits = await page.evaluate(() => {
      const name = document.querySelector('.start-set b');
      return document.querySelector('.start-over').getBoundingClientRect().right <= innerWidth && name.scrollWidth <= name.clientWidth;
    });
    check(fits, `the whole row fits a ${name}`);
    await shot(name);
  }
} catch (e) {
  failures++;
  console.log('  FAIL exception: ' + (e?.stack ?? e));
} finally {
  check(!errors.length, 'no page errors' + (errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''));
  await browser.close();
}
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
