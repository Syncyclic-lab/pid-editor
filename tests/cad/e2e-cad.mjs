// Browser test of the AutoCAD I/O module (DXF/DWG import, insert, DXF export).
//   node tests/cad/e2e-cad.mjs          (dev server on http://localhost:5173/ or APP_URL)
// Fixtures are TypeScript modules imported in the page through the Vite dev server.
import { mkdirSync, readFileSync } from 'node:fs';
import { closeApp, openApp } from '../../scripts/e2e-helpers.mjs';

const OUT = process.env.CAD_OUT ?? 'C:/Users/Kyle/AppData/Local/Temp/claude/s/100677057088/scratchpad/cad';
mkdirSync(OUT, { recursive: true });

let failures = 0;
function check(name, cond, info) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${info !== undefined ? '  ' + JSON.stringify(info) : ''}`);
  if (!cond) failures++;
}

const { browser, page, errors } = await openApp();
const wasmResponses = [];
page.on('response', (r) => {
  if (r.url().includes('.wasm')) wasmResponses.push({ url: r.url(), status: r.status() });
});

await page.evaluate(() => {
  window.__msgs = [];
  window.app.on('message', (m) => window.__msgs.push(m));
});
const msgs = () => page.evaluate(() => window.__msgs.map((m) => `${m.kind ?? 'info'}: ${m.text}`));
const clearMsgs = () => page.evaluate(() => (window.__msgs.length = 0));
const docStats = () =>
  page.evaluate(() => {
    const app = window.app;
    const counts = {};
    for (const e of app.doc.entities.values()) counts[e.type] = (counts[e.type] ?? 0) + 1;
    return {
      n: app.doc.entities.size,
      counts,
      layers: [...app.doc.layers.keys()],
      blocks: [...app.doc.blocks.keys()],
      units: app.doc.settings.units,
      symbolScale: app.doc.settings.symbolScale,
      title: app.doc.info.title,
      source: app.doc.info.source,
    };
  });

/** Wait for a dialog, optionally set <select> values by label text, then press the primary button. */
async function answerDialog(selects = {}, shot) {
  await page.waitForSelector('.dlg .btn.primary', { timeout: 10000 });
  for (const [label, value] of Object.entries(selects)) {
    await page.evaluate(
      ({ label, value }) => {
        const row = [...document.querySelectorAll('.dlg .form-row')].find((r) => r.querySelector('label')?.textContent?.trim() === label);
        const el = row?.querySelector('select, input');
        if (!el) throw new Error('no field ' + label);
        if (el.type === 'checkbox') el.checked = !!value;
        else el.value = value;
      },
      { label, value },
    );
  }
  if (shot) await page.screenshot({ path: `${OUT}/${shot}` });
  await page.click('.dlg .btn.primary');
}

async function waitPrompt() {
  await page.waitForFunction(() => window.app.input.pending, null, { timeout: 10000 });
}

// ------------------------------------------------------------------ 1. open realistic DXF
await clearMsgs();
const fixtures = await page.evaluate(async () => {
  const fx = await import('/tests/cad/fixtures.ts');
  return { realistic: fx.realisticDxf(), r12: fx.r12Dxf() };
});
await page.evaluate(async (text) => window.app.openFile(new File([text], 'plant.dxf')), fixtures.realistic);
let st = await docStats();
check('open DXF: entities loaded', st.n === 34, st.counts);
check('open DXF: layers', ['PIPE', 'INSTR', 'FROZEN', 'TRUECOLOR'].every((l) => st.layers.includes(l)));
check('open DXF: blocks', st.blocks.includes('VALVE') && st.blocks.includes('*D1'));
check('open DXF: info', st.title === 'plant' && st.source === 'dxf' && st.units === 'mm', { title: st.title, source: st.source, units: st.units });
let m = await msgs();
check('open DXF: import summary message', m.some((x) => /objects imported/.test(x) && /Skipped: .*IMAGE/.test(x)), m);
await page.screenshot({ path: `${OUT}/01-open-realistic.png` });

// ------------------------------------------------------------------ 2. binary DXF via DXFIN (file chooser + space choice)
const binB64 = await page.evaluate(async () => {
  const fx = await import('/tests/cad/fixtures.ts');
  const b = fx.toBinaryDxf(fx.realisticDxf('\n'));
  let s = '';
  for (const c of b) s += String.fromCharCode(c);
  return btoa(s);
});
await page.evaluate(() => window.app.doc.setSettings({})); // make it dirty-free no-op
page.once('filechooser', (fc) => fc.setFiles({ name: 'binary.dxf', mimeType: 'application/dxf', buffer: Buffer.from(binB64, 'base64') }));
await clearMsgs();
const dxfin = page.evaluate(() => window.app.run('DXFIN'));
// unsaved-changes confirmation may or may not appear; then the model/paper choice
await page.waitForSelector('.dlg', { timeout: 10000 });
let title = await page.textContent('.dlg .dlg-head span');
if (/Open DWG\/DXF/.test(title) && !/binary/.test(title)) {
  await page.click('.dlg .btn.primary');
  await page.waitForSelector('.dlg', { timeout: 10000 });
  title = await page.textContent('.dlg .dlg-head span');
}
check('DXFIN: asks model vs layout', /Open binary\.dxf/.test(title), title);
await answerDialog({ Import: 'model' }, '02-dxfin-space-dialog.png');
await dxfin;
st = await docStats();
check('DXFIN binary: same content as ASCII', st.n === 34 && st.blocks.includes('VALVE'), st.counts);

// ------------------------------------------------------------------ 3. R12 and paper space
await page.evaluate(async (text) => window.app.openFile(new File([text], 'old-r12.dxf')), fixtures.r12);
st = await docStats();
check('open R12: polyline + insert + text', st.counts.polyline === 1 && st.counts.insert === 1 && st.counts.text === 1, st.counts);
check('open R12: inch units detected', st.units === 'in' && Math.abs(st.symbolScale - 1 / 25.4) < 1e-9, { units: st.units, s: st.symbolScale });

// ------------------------------------------------------------------ 4. export DXF (DXFOUT -> options dialog -> download)
await page.evaluate(async () => {
  const s = await import('/tests/cad/sample.ts');
  window.app.doc.load(s.sampleDrawing().toJSON());
  window.app.zoomExtents();
});
await page.screenshot({ path: `${OUT}/03-sample-drawing.png` });
for (const version of ['R2000', 'R12']) {
  const dlP = page.waitForEvent('download', { timeout: 15000 });
  const run = page.evaluate(() => window.app.run('DXFOUT'));
  await answerDialog({ 'DXF version': version }, version === 'R2000' ? '04-export-dialog.png' : undefined);
  const dl = await dlP;
  await run;
  const path = `${OUT}/export-${version}.dxf`;
  await dl.saveAs(path);
  const text = readFileSync(path, 'utf8');
  check(`DXFOUT ${version}: file name`, dl.suggestedFilename().endsWith('.dxf'), dl.suggestedFilename());
  check(`DXFOUT ${version}: version`, text.includes(version === 'R12' ? 'AC1009' : 'AC1015'));
  const re = await page.evaluate(async (t) => {
    const imp = await import('/src/io/cad/dxf-import.ts');
    const r = imp.importDxf(t);
    const counts = {};
    for (const e of r.json.entities) counts[e.type] = (counts[e.type] ?? 0) + 1;
    return { n: r.json.entities.length, counts };
  }, text);
  check(`DXFOUT ${version}: re-imports`, re.n >= 19, re.counts);
}

// ------------------------------------------------------------------ 5. insert DXF as a block at a picked point (IMPORT path)
await page.evaluate(() => {
  window.app.doc.newDrawing();
  window.app.doc.tx('l', () => window.app.doc.add({ type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 1000, y: 0 } }));
});
await clearMsgs();
const ins = page.evaluate(async (text) => window.app.openFile(new File([text], 'plant.dxf'), 'insert'), fixtures.realistic);
await answerDialog({ 'Insert as': 'block' }, '05-insert-dialog.png');
await ins;
await waitPrompt();
await page.evaluate(() => window.app.input.submitText('2000,500'));
await page.waitForFunction(() => !window.app.active, null, { timeout: 10000 });
st = await docStats();
const blockIns = await page.evaluate(() => [...window.app.doc.entities.values()].find((e) => e.type === 'insert'));
check('insert as block: one INSERT + original line', st.n === 2 && blockIns?.block === 'plant', { n: st.n, blockIns });
check('insert as block: position', blockIns && blockIns.p.x === 2000 && blockIns.p.y === 500, blockIns?.p);
check('insert as block: tables merged', st.layers.includes('PIPE') && st.blocks.includes('VALVE') && st.blocks.includes('plant'));
await page.evaluate(() => window.app.zoomExtents());
await page.screenshot({ path: `${OUT}/06-inserted-block.png` });

// insert again exploded through INSERTDWG (file chooser): conflicting VALVE must be reused (identical)
await page.evaluate(() => {
  const d = window.app.doc;
  const v = d.blocks.get('VALVE');
  // change the existing VALVE so the incoming one conflicts and gets renamed
  d.tx('x', () => d.setBlock({ ...v, entities: v.entities.slice(0, 1) }));
});
page.once('filechooser', (fc) => fc.setFiles({ name: 'plant.dxf', mimeType: 'application/dxf', buffer: Buffer.from(fixtures.realistic) }));
await clearMsgs();
const insCmd = page.evaluate(() => window.app.run('INSERTDWG'));
await answerDialog({ 'Insert as': 'explode' });
await waitPrompt();
await page.evaluate(() => window.app.input.submitText('0,-1000'));
await insCmd;
st = await docStats();
m = await msgs();
check('INSERTDWG exploded: objects added', st.n > 30, st.counts);
check('INSERTDWG exploded: conflicting block renamed', st.blocks.includes('VALVE$1'), st.blocks);
check('INSERTDWG exploded: message', m.some((x) => /Inserted \d+ objects from plant\.dxf/.test(x) && /renamed/.test(x)), m);
const undone = await page.evaluate(() => {
  const app = window.app;
  const before = app.doc.entities.size;
  app.doc.undo();
  return { before, after: app.doc.entities.size };
});
check('INSERTDWG exploded: undo removes the inserted objects', undone.after === 2, undone);

// Esc during placement rolls the tables back
const blocksBefore = (await docStats()).blocks.length;
page.once('filechooser', (fc) => fc.setFiles({ name: 'tag.dxf', mimeType: 'application/dxf', buffer: Buffer.from(fixtures.r12) }));
const escCmd = page.evaluate(() => window.app.run('INSERTDWG'));
await answerDialog({ 'Insert as': 'block' });
await waitPrompt();
await page.evaluate(() => window.app.cancel());
await escCmd;
st = await docStats();
check('INSERTDWG Esc: no new blocks left behind', st.blocks.length === blocksBefore && !st.blocks.includes('tag'), st.blocks);

// ------------------------------------------------------------------ 6. DWG: engine loads (wasm URL), damaged file -> clear error
await clearMsgs();
const dwgErr = await page.evaluate(async () => {
  const junk = new Uint8Array(8192);
  junk.set([...'AC1015'].map((c) => c.charCodeAt(0)));
  for (let i = 6; i < junk.length; i++) junk[i] = (i * 7919) & 255;
  const t0 = performance.now();
  await window.app.openFile(new File([junk], 'damaged.dwg'));
  return { ms: performance.now() - t0, msgs: window.__msgs.map((m) => m.text) };
});
check('DWG engine wasm fetched', wasmResponses.some((r) => r.status === 200), wasmResponses);
check('DWG damaged: readable error', dwgErr.msgs.some((x) => /Could not convert this AutoCAD 2000 DWG/.test(x)), dwgErr);
const dwgErr2 = await page.evaluate(async () => {
  window.__msgs.length = 0;
  await window.app.openFile(new File(['  0\r\nSECTION\r\n  2\r\nHEADER\r\n'], 'renamed.dwg'));
  return window.__msgs.map((m) => m.text);
});
check('DWG that is really DXF: readable error', dwgErr2.some((x) => /DXF drawing with a \.dwg extension/.test(x)), dwgErr2);
// DXF written by libredwg itself from our export (DXF -> libredwg -> DXF is not available; instead check the engine reads our DXF)
const lib = await page.evaluate(async () => {
  const { loadDwgEngine } = await import('/src/io/cad/dwg.ts');
  const { exportDxf } = await import('/src/io/cad/dxf-export.ts');
  const s = await import('/tests/cad/sample.ts');
  const eng = await loadDwgEngine();
  const L = (await import('/node_modules/@mlightcad/libredwg-web/dist/libredwg-web.js')).LibreDwg.createByWasmInstance(eng.mod);
  const ptr = L.dwg_read_data(exportDxf(s.sampleDrawing()).text, 1);
  const db = L.convert(ptr);
  L.dwg_free(ptr);
  return { n: db.entities.length, layers: db.tables.LAYER.entries.length };
});
check('libredwg (browser) reads exported DXF', lib.n >= 20 && lib.layers >= 5, lib);

// ------------------------------------------------------------------ 7. performance: 20k entities
const perf = await page.evaluate(async () => {
  const fx = await import('/tests/cad/fixtures.ts');
  const text = fx.bigDxf(20000);
  const t0 = performance.now();
  await window.app.openFile(new File([text], 'big.dxf'));
  const t1 = performance.now();
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return { ms: Math.round(t1 - t0), drawMs: Math.round(performance.now() - t1), n: window.app.doc.entities.size, mb: (text.length / 1e6).toFixed(1) };
});
check('20k-entity DXF opens in a few seconds', perf.n === 20000 && perf.ms < 5000, perf);
await page.screenshot({ path: `${OUT}/07-big.png` });

// ------------------------------------------------------------------ 8. ribbon buttons
const ribbon = await page.evaluate(() => ['DXFIN', 'INSERTDWG', 'DXFOUT'].map((c) => [...document.querySelectorAll('.rbtn')].some((b) => b.title.includes(`(${c}`) && b.querySelector('svg'))));
check('ribbon buttons present', ribbon.every(Boolean), ribbon);

const realErrors = errors.filter((e) => !/Could not convert this AutoCAD 2000 DWG|DXF drawing with a \.dwg extension/.test(e));
check('no unexpected console errors', realErrors.length === 0, realErrors.slice(0, 5));

await closeApp(browser);
console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
