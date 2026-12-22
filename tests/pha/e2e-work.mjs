// Browser test of the working checkboxes and notes in PHA Prep, and that exports leave them out.
// Uses the real mouse, keyboard and export dialogs.
//   node tests/pha/e2e-work.mjs   (app server must be running; APP_URL overrides the URL)
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { closeApp, openApp, worldToClient } from '../../scripts/e2e-helpers.mjs';

let failures = 0;
const check = (cond, msg) => {
  if (cond) console.log('  ok   ' + msg);
  else {
    failures++;
    console.log('  FAIL ' + msg);
  }
};
const { browser, page, errors } = await openApp();
const wait = (ms = 80) => page.waitForTimeout(ms);
const at = (x, y) => worldToClient(page, { x, y });
const click = async (x, y, opts) => {
  const c = await at(x, y);
  await page.mouse.move(c.x, c.y);
  await page.mouse.click(c.x, c.y, opts);
  await wait();
};
const drag = async (a, b) => {
  const p = await at(...a);
  const q = await at(...b);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move((p.x + q.x) / 2, (p.y + q.y) / 2);
  await page.mouse.move(q.x, q.y);
  await page.mouse.up();
  await wait();
};
const key = async (k) => {
  await page.keyboard.press(k);
  await wait();
};
const tool = async (cmd) => {
  await page.click(`.pha-toolbar .pha-tool[data-cmd="${cmd}"]`);
  await wait();
};
const ws = async (w) => {
  await page.click(`.ws-btn[data-ws="${w}"]`);
  await wait();
};
const state = () =>
  page.evaluate(() => {
    const app = window.app;
    const g = {};
    for (const e of app.doc.entities.values()) if (['check', 'memo'].includes(e.data?.['pha.kind'])) (g[e.data['pha.id']] ??= []).push(e);
    const all = Object.values(g);
    const box = (es) => es.find((e) => e.type === 'polyline' && e.closed).pts;
    return {
      cmd: app.active?.def.name ?? null,
      sel: app.selection.size,
      checks: all.filter((es) => es[0].data['pha.kind'] === 'check').map((es) => ({ done: es.every((e) => e.data['pha.done'] === '1'), parts: es.length, x: (box(es)[0].x + box(es)[2].x) / 2, y: (box(es)[0].y + box(es)[2].y) / 2, w: Math.abs(box(es)[2].x - box(es)[0].x) })),
      memos: all.filter((es) => es[0].data['pha.kind'] === 'memo').map((es) => ({ text: es.find((e) => e.type === 'mtext').text, box: box(es), h: es.find((e) => e.type === 'mtext').height })),
      drawing: JSON.stringify([...app.doc.entities.values()].filter((e) => !e.data?.['pha.id'])),
      lines: [...app.doc.entities.values()].filter((e) => e.data?.['pha.kind'] === 'line').length,
    };
  });
const near = (a, b, t = 2) => Math.abs(a - b) < t;
/** Run an export command, choose what happens to the working marks, and return the file. */
const exported = async (cmd, work) => {
  await page.evaluate((c) => void window.app.run(c), cmd);
  await page.waitForSelector('.dlg');
  const start = await page.evaluate(() => { const s = [...document.querySelectorAll('.dlg select')].find((x) => [...x.options].some((o) => o.value === 'copy')); return s?.value ?? null; });
  if (work) await page.locator('.dlg select', { has: page.locator('option[value="copy"]') }).selectOption(work);
  const dl = page.waitForEvent('download', { timeout: 30000 });
  await page.click('.dlg .btn.primary');
  const file = await (await dl).path();
  await wait(200);
  return { bytes: readFileSync(file), start };
};

try {
  await page.evaluate(() => {
    const doc = window.app.doc;
    window.app.settings.polar = false;
    doc.tx('drawing', () => {
      for (const y of [100, 150, 200]) doc.add({ type: 'line', layer: '0', p1: { x: 50, y }, p2: { x: 250, y } });
      doc.add({ type: 'text', layer: '0', p: { x: 150, y: 220 }, text: 'P-101', height: 6, rot: 0 });
    });
    window.app.view.fit({ minX: 0, minY: 0, maxX: 300, maxY: 250 }, 0.02);
    window.pha.addNode('Feed');
  });
  const original = (await state()).drawing;
  await ws('prep');
  await tool('NODELINE');
  await click(60, 100);
  await click(240, 100);
  await key('Enter');

  console.log('checkboxes');
  await tool('WORKCHECK');
  await click(100, 100); // on a highlighted pipe
  await click(150, 150);
  await click(200, 200);
  let s = await state();
  check(s.checks.length === 3 && s.checks.every((c) => !c.done) && s.cmd === 'WORKCHECK', 'three checkboxes placed, the tool stays on');
  check(near(s.checks[1].x, 150, 0.6) && near(s.checks[1].y, 150, 0.6), 'they sit where the click was');
  await click(100, 100);
  s = await state();
  check(s.checks.length === 3 && s.checks[0].done && s.checks[0].parts === 3, 'a click on a checkbox ticks it instead of adding one');
  await tool('NODESELECT');
  await click(150, 150);
  s = await state();
  check(s.checks[1].done && s.sel === 0, 'Select ticks with one click, with nothing left selected');
  await click(100, 100);
  s = await state();
  check(!s.checks[0].done && s.checks[0].parts === 2 && s.lines === 1, 'and unticks one that lies on a highlight');
  await key('Control+z');
  s = await state();
  check(s.checks[0].done, 'undo brings the tick back');
  await drag([200, 200], [220, 180]);
  s = await state();
  check(!s.checks[2].done && near(s.checks[2].x, 220) && near(s.checks[2].y, 180), 'dragging moves a checkbox and does not tick it');
  const w = s.checks[2].w;
  const c = s.checks[2];
  await drag([c.x + w / 2, c.y + w / 2], [c.x + w * 1.5, c.y + w * 1.5]);
  s = await state();
  check(near(s.checks[2].w, 2 * w, 0.8), 'a corner resizes it');
  await key('Control+z');
  await key('Escape');

  console.log('notes');
  await tool('WORKNOTE');
  await click(60, 180);
  await page.keyboard.type('Ask operations about V-3');
  await key('Enter');
  s = await state();
  check(s.memos.length === 1 && s.memos[0].text === 'Ask operations about V-3' && s.cmd === 'WORKNOTE', 'a note is typed where it is placed');
  await tool('NODESELECT');
  const mid = (b) => [(b[0].x + b[2].x) / 2, (b[0].y + b[2].y) / 2];
  let m = await at(...mid(s.memos[0].box));
  await page.mouse.dblclick(m.x, m.y);
  await wait(150);
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Relief case?');
  await key('Enter');
  s = await state();
  check(s.memos[0].text === 'Relief case?', 'a double-click changes it: ' + s.memos[0].text);
  await click(...mid(s.memos[0].box));
  check((await page.locator('.ctxbar [data-act="WORKNOTEEDIT"]').count()) === 1, 'a picked note offers Edit text');
  await drag(mid(s.memos[0].box), [mid(s.memos[0].box)[0] + 30, mid(s.memos[0].box)[1] - 10]);
  const moved = (await state()).memos[0];
  check(near(moved.box[0].x, s.memos[0].box[0].x + 30) && near(moved.box[0].y, s.memos[0].box[0].y - 10), 'dragging moves it');
  await key('Escape');
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });

  console.log('erase');
  await tool('WORKCHECK');
  await click(100, 60);
  await tool('NODEERASE');
  await click(100, 60);
  s = await state();
  check(s.checks.length === 3, 'Erase removes a checkbox');
  await tool('NODESELECT');
  check((await state()).drawing === original, 'the drawing itself was not touched');

  console.log('other workspaces');
  for (const other of ['edit', 'update']) {
    await ws(other);
    await click(150, 150);
    s = await state();
    check(s.checks[1].done && s.sel === 1, `${other}: the pipe under a checkbox is picked, the tick stays`);
    await key('Escape');
  }
  await ws('prep');

  console.log('save and reopen');
  await page.evaluate(() => {
    const json = JSON.parse(JSON.stringify(window.app.doc.toJSON()));
    window.app.doc.load(json);
  });
  await wait(200);
  s = await state();
  check(s.checks.filter((x) => x.done).length === 2 && s.checks.length === 3 && s.memos.length === 1, 'ticks and notes are still there');

  console.log('exports');
  const svg = (await exported('SVGEXPORT')).bytes.toString();
  check(svg.includes('P-101') && !svg.includes('Relief case'), 'SVG leaves them out');
  const dxf = (await exported('DXFOUT')).bytes.toString();
  check(dxf.includes('P-101') && !/Relief case|PHA-WORK/.test(dxf), 'DXF leaves them out');
  /** Everything in the editable copy of an exported PDF. */
  const text = async (bytes) => {
    const opened = page.evaluate(async (b) => {
      const { app } = window;
      app.discardConfirmed = app.doc.revision;
      await app.openFile(new File([new Uint8Array(b)], 'out.pdf', { type: 'application/pdf' }));
      return JSON.stringify([...app.doc.entities.values()]);
    }, Array.from(bytes));
    await page.click('.dlg .btn.primary', { timeout: 15000 }); // Open drawing
    return opened;
  };
  const a = await exported('PDFEXPORT');
  const b = await exported('PDFEXPORT', 'copy');
  const c3 = await exported('PDFEXPORT');
  check(a.start === 'none' && b.start === 'none' && c3.start === 'none', 'the PDF dialog starts on Leave out every time, also after another choice');
  const plain = await text(a.bytes);
  check(plain.includes('P-101') && !plain.includes('Relief case'), 'the PDF and its editable copy leave them out');
  check((await text(b.bytes)).includes('Relief case'), 'the editable copy keeps them when asked');
  await ws('prep');

  console.log('drawing sets');
  const src = await PDFDocument.create();
  for (let k = 0; k < 3; k++) {
    const p = src.addPage([1191, 842]);
    for (let i = 0; i < 10; i++) p.drawLine({ start: { x: 100, y: 200 + i * 40 + k }, end: { x: 900, y: 200 + i * 40 + k }, thickness: 1 });
  }
  const bytes = Array.from(await src.save());
  await page.evaluate(async (b) => {
    window.app.discardConfirmed = window.app.doc.revision;
    await window.app.openFile(new File([new Uint8Array(b)], 'Prep set.pdf', { type: 'application/pdf' }));
  }, bytes);
  await page.waitForFunction(() => window.sheets.set?.name === 'Prep set.pdf' && window.sheets.attached, null, { timeout: 15000 });
  await wait(1200);
  await ws('prep');
  await tool('WORKCHECK');
  await click(100, 100);
  await click(100, 100);
  await tool('NODESELECT');
  await page.evaluate(() => window.sheets.openSheet(2));
  await page.evaluate(() => window.sheets.openSheet(1));
  await wait(200);
  s = await state();
  check(s.checks.length === 1 && s.checks[0].done, 'a tick survives switching sheets');
  const meta = () => page.evaluate(() => window.sheets.set.sheets.map((x) => [x.status, !!x.marksOnly]));
  check(JSON.stringify((await meta())[0]) === '["edited",true]', 'the sheet has working marks only: ' + JSON.stringify(await meta()));
  await page.evaluate(() => void window.app.run('SHEETEXPORT'));
  await page.waitForSelector('.dlg');
  const dl = page.waitForEvent('download', { timeout: 30000 });
  await page.click('.dlg .btn.primary');
  const out = await PDFDocument.load(readFileSync(await (await dl).path()));
  await wait(300);
  const log = await page.evaluate(() => [...document.querySelectorAll('.cmdline-host *')].map((n) => n.textContent).join('\n'));
  check(out.getPageCount() === 3 && /0 plotted with edits, 3 copied unchanged/.test(log), 'the set export copies that sheet as it was');
  await ws('edit');
  await page.evaluate(() => window.app.doc.tx('line', () => window.app.doc.add({ type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 50, y: 50 } })));
  await wait();
  check((await meta())[0][1] === false, 'a real edit makes it an edited sheet');

  console.log('console errors:', errors.length ? errors : 'none');
  check(errors.length === 0, 'no console errors');
} finally {
  await closeApp(browser);
}
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
