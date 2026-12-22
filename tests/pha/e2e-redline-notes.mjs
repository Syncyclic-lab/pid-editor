// Browser test for redline notes in PHA Update: typed on the sheet, resized by a corner, edited, copied, erased and exported.
//   node tests/pha/e2e-redline-notes.mjs   (app server must be running; APP_URL overrides the URL)
import { PDFDocument } from 'pdf-lib';
import { closeApp, openApp } from '../../scripts/e2e-helpers.mjs';

let failures = 0;
const check = (cond, msg) => {
  console.log((cond ? '  ok   ' : '  FAIL ') + msg);
  if (!cond) failures++;
};
const near = (a, b, tol = 0.6) => Math.abs(a.x - b.x) < tol && Math.abs(a.y - b.y) < tol;
const shot = process.env.SHOTS;

const { browser, page, errors } = await openApp();
page.setDefaultTimeout(8000);
try {
  const notes = () =>
    page.evaluate(() => {
      const app = window.app;
      const all = [...app.doc.entities.values()].filter((e) => e.data?.['rl.kind'] === 'note');
      const out = {};
      for (const e of all) {
        const n = (out[e.data['rl.id']] ??= { parts: 0 });
        n.parts++;
        if (e.type === 'polyline') n.pts = e.pts;
        else if (e.type === 'circle') n.c = e.c;
        else if (e.data['rl.part'] !== 'bubble') Object.assign(n, { id: e.id, text: e.text, height: e.height, p: e.p });
      }
      return Object.values(out);
    });
  const corners = (id) =>
    page.evaluate((id) => {
      window.app.select([id], false);
      return window.app.renderer.grips.filter((g) => g.id === id).map((g) => g.p);
    }, id);
  const screen = (p) =>
    page.evaluate((p) => {
      const s = window.app.view.toScreen(p);
      const r = window.app.renderer.over.getBoundingClientRect();
      return { x: r.left + s.x, y: r.top + s.y };
    }, p);
  const click = async (x, y) => {
    const s = await screen({ x, y });
    await page.mouse.move(s.x - 3, s.y - 3);
    await page.mouse.move(s.x, s.y);
    await page.mouse.click(s.x, s.y);
    await page.waitForTimeout(80);
  };
  const drag = async (a, b) => {
    const [s, t] = [await screen(a), await screen(b)];
    await page.mouse.move(s.x, s.y);
    await page.mouse.down();
    await page.mouse.move((s.x + t.x) / 2, (s.y + t.y) / 2, { steps: 4 });
    await page.mouse.move(t.x, t.y, { steps: 4 });
    if (shot) await page.screenshot({ path: `${shot}/note-drag.png` });
    await page.mouse.up();
    await page.waitForFunction(() => !window.app.active);
  };
  const idle = () => page.waitForFunction(() => !window.app.active);
  const editor = '.draw-inline-edit.block';

  const doc = await PDFDocument.create();
  doc.addPage([1191, 842]).drawLine({ start: { x: 200, y: 400 }, end: { x: 700, y: 400 }, thickness: 1.4 });
  await page.evaluate(async (bytes) => {
    await window.app.openFile(new File([new Uint8Array(bytes)], 'notes.pdf', { type: 'application/pdf' }), 'open');
    window.pha.setWorkspace('update');
  }, Array.from(await doc.save()));
  await page.waitForTimeout(400);
  await page.evaluate(() => window.app.view.fit({ minX: 60, minY: 110, maxX: 260, maxY: 240 }, 0.02));

  console.log('type the note where it goes');
  await page.click('.pha-toolbar [data-cmd="RLNOTE"]');
  await click(120, 141);
  await click(140, 180);
  await page.waitForSelector(editor);
  const at = await screen({ x: 140, y: 180 });
  const box = await page.locator(editor).boundingBox();
  check(await page.evaluate((s) => document.activeElement === document.querySelector(s), editor), 'a text box opens, ready to type');
  check(box.x > at.x && box.x < at.x + 30 && Math.abs(box.y + box.height / 2 - at.y) < 12, 'right where the note was put');
  check(await page.evaluate(() => window.app.renderer.overlay.preview.length === 1), 'the leader stays in view');
  if (shot) await page.screenshot({ path: `${shot}/note-empty.png` });
  await page.keyboard.type('Check line size');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('and rating');
  if (shot) await page.screenshot({ path: `${shot}/note-typing.png` });
  await page.keyboard.press('Enter');
  await page.waitForSelector('.dlg .pha-text');
  await page.fill('.dlg .pha-text', 'Confirm the line size');
  await page.click('.dlg button:text-is("Tag")');
  await idle();
  let [n] = await notes();
  check(n.text === 'Check line size\nand rating' && n.parts === 4, 'Enter finishes, Shift+Enter starts a new line ' + JSON.stringify(n));
  check(near(n.pts[0], { x: 140, y: 180 }) && near(n.pts[1], { x: 120, y: 141 }), 'leader from the text to the point');

  console.log('resize, move and point elsewhere');
  await click(150, n.p.y + n.height * 0.9);
  check((await page.evaluate(() => window.app.selection.size)) === 4, 'a click picks the whole note');
  let g = await corners(n.id);
  check(g.length === 5, 'four corners and a middle');
  const target = { x: g[3].x + (g[1].x - g[3].x) * 2, y: g[3].y + (g[1].y - g[3].y) * 2 };
  const before = n;
  const offset = n.c.x - g[2].x;
  await drag(g[1], target);
  [n] = await notes();
  let g2 = await corners(n.id);
  check(Math.abs(n.height / before.height - 2) < 0.1 && near(g2[3], g[3], 1e-3), `dragging a corner to twice the size doubles the text (${(n.height / before.height).toFixed(2)})`);
  check(Math.abs(n.pts[0].x - g2[0].x) < 1e-6 && near(n.pts[1], before.pts[1], 1e-6), 'the leader stays attached and points at the same place');
  check(Math.abs(n.c.x - g2[2].x - offset) < 1e-6, 'the bubble stays at its corner');
  check((await page.evaluate(() => window.app.selection.size)) === 4, 'still picked');
  if (shot) await page.screenshot({ path: `${shot}/note-large.png` });
  await page.evaluate(() => window.app.run('UNDO'));
  check((await notes())[0].height === before.height, 'one undo brings the size back');
  g = await corners(n.id);
  await drag(g[4], { x: 90, y: 200 });
  [n] = await notes();
  g2 = await corners(n.id);
  check(near(g2[4], { x: 90, y: 200 }), 'dragging the middle moves the text');
  check(near(n.pts[1], before.pts[1], 1e-6) && g2.some((q) => Math.abs(q.x - n.pts[0].x) < 1e-6 || Math.abs(q.y - n.pts[0].y) < 1e-6), 'the arrow stays, the leader stays attached');
  await drag(n.pts[1], { x: 150, y: 141 });
  [n] = await notes();
  check(near(n.pts[1], { x: 150, y: 141 }), 'dragging the arrow points it elsewhere');

  console.log('change the words');
  const dbl = async (p) => {
    const s = await screen(p);
    await page.mouse.dblclick(s.x, s.y);
    await page.waitForSelector(editor);
  };
  await page.evaluate(() => window.app.clearSelection());
  g = await corners(n.id);
  await page.evaluate(() => window.app.clearSelection());
  await dbl({ x: g[4].x, y: g[4].y + n.height * 0.8 });
  check((await page.inputValue(editor)) === n.text, 'double-click opens the text');
  await page.keyboard.press('End');
  await page.keyboard.type(' of the pump suction');
  await click(230, 120);
  await idle();
  [n] = await notes();
  g2 = await corners(n.id);
  check(n.text.endsWith('pump suction') && n.parts === 4, 'a click outside finishes ' + JSON.stringify(n.text));
  check(Math.abs(n.c.x - g2[2].x - offset) < 1e-6, 'the bubble follows');
  await dbl({ x: g2[4].x, y: g2[4].y + n.height * 0.8 });
  await page.keyboard.type('gone');
  await page.keyboard.press('Escape');
  await idle();
  check((await notes())[0].text === n.text, 'Esc keeps the old words');

  console.log('next note, copy and erase');
  await page.evaluate((id) => window.app.doc.tx('x', () => window.app.doc.modify(id, (e) => void (e.height = 5))), n.id);
  await page.click('.pha-toolbar [data-cmd="RLNOTE"]');
  await click(200, 141);
  await click(190, 160);
  await page.waitForSelector(editor);
  await page.keyboard.press('Escape');
  await idle();
  check((await notes()).length === 1, 'Esc while typing leaves nothing behind');
  await page.click('.pha-toolbar [data-cmd="RLNOTE"]');
  await click(200, 141);
  await click(190, 160);
  await page.waitForSelector(editor);
  await page.keyboard.type('Second');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.dlg .pha-text');
  await page.keyboard.press('Escape');
  await idle();
  let all = await notes();
  check(all.length === 2 && all[1].height === 5 && all[1].parts === 2, 'the next note has the size of the last one');
  const r = await page.evaluate(async (id) => {
    const app = window.app;
    const count = () => new Set([...app.doc.entities.values()].filter((e) => e.data?.['rl.kind'] === 'note').map((e) => e.data['rl.id'])).size;
    app.select([id], false);
    const run = app.run('COPY');
    for (const t of ['0,0', '0,-30', '']) {
      for (let i = 0; i < 200 && !app.input.pending; i++) await new Promise((r) => setTimeout(r, 10));
      app.input.submitText(t);
      await new Promise((r) => setTimeout(r, 30));
    }
    await run;
    const copied = count();
    app.select([id], false);
    const picked = app.selection.size;
    await app.run('ERASE');
    return { copied, picked, left: count() };
  }, all[1].id);
  check(r.copied === 3 && r.picked === 2 && r.left === 2, 'a copy is a note of its own; erase takes the whole note ' + JSON.stringify(r));

  console.log('exported set');
  const saved = page.evaluate(async () => {
    let out = null;
    window.app.saveBlob = async (blob) => (out = Array.from(new Uint8Array(await blob.arrayBuffer())));
    await window.app.run('SHEETEXPORT');
    return out;
  });
  await page.click('.dlg button.primary');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const text = (await (await (await getDocument({ data: Uint8Array.from(await saved) }).promise).getPage(1)).getTextContent()).items.map((i) => i.str);
  check(text.some((t) => t.includes('Check line size')) && text.includes('R-1'), 'the exported PDF shows the note ' + text);

  check(errors.length === 0, 'no console errors ' + errors.join('\n'));
} finally {
  await closeApp(browser);
}
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
