// Browser test for redline valves, equipment and instruments in PHA Update, on a vector PDF and a scan.
//   node tests/pha/e2e-redline-symbols.mjs   (app server must be running; APP_URL overrides the URL)
import { writeFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { closeApp, openApp } from '../../scripts/e2e-helpers.mjs';

let failures = 0;
const check = (cond, msg) => {
  console.log((cond ? '  ok   ' : '  FAIL ') + msg);
  if (!cond) failures++;
};
const shot = process.env.SHOTS;

async function makeSet() {
  const doc = await PDFDocument.create();
  const p1 = doc.addPage([1191, 842]);
  for (const y of [20, 822]) p1.drawLine({ start: { x: 20, y }, end: { x: 1171, y }, thickness: 1.5 });
  p1.drawLine({ start: { x: 200, y: 400 }, end: { x: 700, y: 400 }, thickness: 1.4 });
  p1.drawLine({ start: { x: 450, y: 400 }, end: { x: 450, y: 650 }, thickness: 1.4 });
  const p2 = doc.addPage([1191, 842]);
  const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAAAAABX3VL4AAAADklEQVR4nGNgYGD4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'), (c) => c.charCodeAt(0));
  p2.drawImage(await doc.embedPng(png), { x: 0, y: 0, width: 1191, height: 842 });
  return Array.from(await doc.save());
}

const MM = 25.4 / 72;
const { browser, page, errors } = await openApp();
page.setDefaultTimeout(8000);
try {
  const state = () =>
    page.evaluate(() => {
      const all = [...window.app.doc.entities.values()];
      return {
        rl: all.filter((e) => e.data?.['rl.id']).map((e) => ({ id: e.id, type: e.type, block: e.block, layer: e.layer, p: e.p ?? e.c, rot: e.rot, sx: e.sx, ref: e.data['rl.ref'], gid: e.data['rl.id'], text: e.text, attribs: e.attribs?.map((a) => a.tag + '=' + a.value) })),
        base: JSON.stringify(all.filter((e) => !e.data?.['rl.id'])),
        active: window.app.active?.def.name ?? null,
        picker: !!document.querySelector('.rls-picker'),
        dlg: !!document.querySelector('.dlg'),
      };
    });
  const at = async (x, y) => {
    const s = await page.evaluate(({ x, y }) => {
      const s = window.app.view.toScreen({ x, y });
      const r = window.app.renderer.over.getBoundingClientRect();
      return { x: r.left + s.x, y: r.top + s.y };
    }, { x, y });
    await page.mouse.move(s.x - 3, s.y - 3);
    await page.mouse.move(s.x, s.y);
    return s;
  };
  const click = async (x, y) => {
    const s = await at(x, y);
    await page.mouse.click(s.x, s.y);
    await page.waitForTimeout(80);
  };
  const tool = (cmd) => page.click(`.pha-toolbar [data-cmd="${cmd}"]`);
  const tile = (name) => page.click(`.rls-tile[data-key="builtin:${name}"]`);
  const tagIt = async (text) => {
    await page.waitForSelector('.dlg .pha-text');
    if (text) await page.fill('.dlg .pha-text', text);
    await page.click('.dlg button:text-is("Tag")');
    await page.waitForFunction(() => !window.app.active);
  };
  const zoom = (x0, y0, x1, y1) => page.evaluate((b) => window.app.view.fit(b, 0.02), { minX: x0, minY: y0, maxX: x1, maxY: y1 });

  const bytes = await makeSet();
  await page.evaluate(async (bytes) => {
    await window.app.openFile(new File([new Uint8Array(bytes)], 'redline.pdf', { type: 'application/pdf' }), 'open');
    window.pha.setWorkspace('update');
  }, bytes);
  await page.waitForTimeout(400);
  await zoom(60, 110, 260, 240);
  const pipeY = 400 * MM;
  const riserX = 450 * MM;
  const before = await state();

  console.log('valves on PDF pipes');
  await tool('RLVALVE');
  await page.waitForSelector('.rls-picker');
  await page.fill('.rls-tag', 'HV-2205');
  if (shot) await page.screenshot({ path: `${shot}/palette.png` });
  await tile('PID_VALVE_GATE');
  await click(120, pipeY + 0.6);
  await click(riserX + 0.6, 190);
  let s = await state();
  check(s.active === 'RLVALVE' && !s.picker && !s.dlg, 'two clicks place two valves; no question in between');
  await page.keyboard.press('Enter');
  await tagIt('Add block valves');
  s = await state();
  let v = s.rl.filter((e) => e.type === 'insert');
  check(v.length === 2 && v.every((e) => e.layer === 'REDLINE' && e.ref === 'R-1'), 'one card tags both R-1');
  check(Math.abs(v[0].p.y - pipeY) < 0.05 && Math.abs(v[0].rot) < 1e-6, 'valve sits on the horizontal pipe');
  check(Math.abs(v[1].p.x - riserX) < 0.05 && Math.abs(Math.abs(v[1].rot) - Math.PI / 2) < 1e-6, 'valve turned onto the vertical pipe');
  check(v[0].attribs.includes('TAG=HV-2205') && v[1].attribs.includes('TAG='), 'typed tag on the first valve only');
  check(s.base === before.base, 'the drawing itself is unchanged (no pipe cut)');
  const colors = await page.evaluate((id) => [...new Set(window.app.scene.prims(window.app.doc.get(id)).filter((p) => p.k !== 'wipe').map((p) => p.color))], v[0].id);
  check(colors.join() === '#e0201b', 'drawn in red ' + colors);

  console.log('typed name, equipment, instrument, size');
  await tool('RLEQUIP');
  await page.fill('.rls-search', 'centrifugal pump');
  await page.selectOption('.rls-size', '1.5');
  await page.keyboard.press('Tab');
  await page.focus('.rls-search');
  await page.keyboard.press('Enter');
  await click(200, 200);
  await page.keyboard.press('Enter');
  await tagIt();
  await tool('RLINST');
  await page.fill('.rls-tag', 'PT-2201');
  await page.selectOption('.rls-size', '1');
  await tile('PID_INST_FIELD');
  await click(120, 170);
  await page.keyboard.press('Enter');
  await tagIt();
  s = await state();
  const pump = s.rl.find((e) => e.block === '_RL_PID_EQ_PUMP_CENTRIFUGAL');
  check(pump && Math.abs(pump.sx - 1.5) < 1e-6 && pump.ref === 'R-1', 'pump found by typing, at 150%');
  const pt = s.rl.find((e) => e.block === '_RL_PID_INST_FIELD');
  check(pt?.attribs.includes('FUNC=PT') && pt.attribs.includes('LOOP=2201'), 'PT-2201 split into the bubble');
  if (shot) await page.screenshot({ path: `${shot}/redlines.png` });

  console.log('move, erase, undo, reports');
  const r = await page.evaluate(async ({ id, gid }) => {
    const app = window.app;
    app.select([id], false);
    const n = app.selection.size;
    await app.run('ERASE');
    const left = [...app.doc.entities.values()].filter((e) => e.data?.['rl.id'] === gid).length;
    await app.run('UNDO');
    const back = [...app.doc.entities.values()].filter((e) => e.data?.['rl.id'] === gid).length;
    app.clearSelection();
    await app.run('VALVELIST');
    const list = document.body.textContent.includes('HV-2205');
    return { n, left, back, list, known: !!app.commands.get('VALVELIST') };
  }, { id: v[0].id, gid: v[0].gid });
  check(r.n === 3 && r.left === 0 && r.back === 3, 'a valve is picked and erased with its bubble ' + JSON.stringify(r));
  check(r.known && !r.list, 'proposed valve is not in the valve list');

  console.log('Library panel in PHA Update');
  const lib = page.evaluate(async () => {
    const run = window.app.run('INSERTSYMBOL');
    for (const t of ['PID_VALVE_GLOBE', '100,150', '']) {
      for (let i = 0; i < 200 && !window.app.input.pending; i++) await new Promise((r) => setTimeout(r, 10));
      window.app.input.submitText(t);
      await new Promise((r) => setTimeout(r, 30));
    }
    await run;
  });
  await tagIt();
  await lib;
  s = await state();
  check(s.rl.some((e) => e.block === '_RL_PID_VALVE_GLOBE') && s.base === before.base, 'a library symbol is a redline too');

  console.log('scan');
  await page.evaluate(() => window.sheets.openSheet(2));
  await page.waitForTimeout(300);
  await zoom(60, 110, 260, 240);
  await tool('RLVALVE');
  await tile('PID_VALVE_CHECK');
  await at(150, 170);
  await page.keyboard.type('R');
  await page.keyboard.press('Enter');
  await click(150, 170);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.app.active);
  s = await state();
  v = s.rl.filter((e) => e.type === 'insert');
  check(v.length === 1 && Math.abs(v[0].rot - Math.PI / 2) < 1e-6 && !v[0].ref && !s.dlg, 'R turns a valve on a scan; Esc keeps it, untagged');
  if (shot) await page.screenshot({ path: `${shot}/scan.png` });
  await tool('RLVALVE');
  await page.waitForSelector('.rls-picker');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.app.active);
  check(!(await state()).picker, 'Esc closes the palette');

  console.log('exported set');
  const saved = page.evaluate(async () => {
    let out = null;
    window.app.saveBlob = async (blob) => (out = Array.from(new Uint8Array(await blob.arrayBuffer())));
    await window.app.run('SHEETEXPORT');
    return out;
  });
  await page.click('.dlg button.primary');
  const pdf = Uint8Array.from(await saved);
  if (shot) await writeFile(`${shot}/export.pdf`, pdf);
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const text = (await (await (await getDocument({ data: pdf.slice() }).promise).getPage(1)).getTextContent()).items.map((i) => i.str);
  check(text.includes('HV-2205') && text.includes('R-1'), 'the exported PDF shows the proposed valve and its reference ' + text);

  check(errors.length === 0, 'no console errors ' + errors.join('\n'));
} finally {
  await closeApp(browser);
}
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
