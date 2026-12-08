// Browser test for the PDF / SVG / PNG module.
//   node tests/pdf/e2e-pdf.mjs   (dev server must be running; APP_URL overrides the URL)
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openApp, runCommand, closeApp } from '../../scripts/e2e-helpers.mjs';

const OUT = process.env.PDF_SCRATCH ?? 'C:/Users/Kyle/AppData/Local/Temp/claude/s/100677057088/scratchpad/pdf';
fs.mkdirSync(OUT, { recursive: true });

let failures = 0;
const check = (cond, msg) => {
  if (cond) console.log('  ok   ' + msg);
  else {
    failures++;
    console.log('  FAIL ' + msg);
  }
};

/** A P&ID-like A3 sheet: border, title block, process lines with arrows, pump, valves, instruments, signal lines, vessel. */
async function makePidPdf(extraSegments = 0) {
  const doc = await PDFDocument.create();
  doc.setTitle('P-101 P&ID test');
  const W = 1190.55;
  const H = 841.89;
  const page = doc.addPage([W, H]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const F = page.node.newFontDictionary('Hv', font.ref).toString();
  const k = 0.5522847498;
  const circle = (cx, cy, r) =>
    `${cx + r} ${cy} m ${cx + r} ${cy + k * r} ${cx + k * r} ${cy + r} ${cx} ${cy + r} c ${cx - k * r} ${cy + r} ${cx - r} ${cy + k * r} ${cx - r} ${cy} c ` +
    `${cx - r} ${cy - k * r} ${cx - k * r} ${cy - r} ${cx} ${cy - r} c ${cx + k * r} ${cy - r} ${cx + r} ${cy - k * r} ${cx + r} ${cy} c h S`;
  const parts = [
    '1 1 1 rg 0 0 1190.55 841.89 re f', // white page background
    '0 0 0 RG 1.4 w 20 20 1150.55 801.89 re S', // border
    '0.7 w 850 20 m 850 120 l 1170.55 120 l S 850 70 m 1170.55 70 l S', // title block
    // process line with arrow
    '1.0 w 100 400 m 300 400 l S 340 400 m 600 400 l 600 300 l 900 300 l S',
    '0 0 0 rg 600 300 m 590 304 l 590 296 l h f',
    // pump P-101: circle + discharge
    '0.7 w ' + circle(320, 400, 20),
    '320 420 m 340 420 l S',
    // gate valve (bowtie)
    '0.5 w 450 392 m 450 408 l 470 392 l 470 408 l h S',
    '0.5 w 750 292 m 750 308 l 770 292 l 770 308 l h S',
    // instruments
    '0.5 w ' + circle(450, 500, 14),
    '0.5 w ' + circle(760, 200, 14),
    // dashed signal lines
    '[4 2] 0 d 0.35 w 450 486 m 450 408 l S 760 214 m 760 292 l S [] 0 d',
    // vessel with semicircular heads (Bézier arcs)
    `0.8 w 950 500 m 950 650 l 1050 650 l 1050 500 l S 950 650 m 950 ${650 + k * 50} ${1000 - k * 50} 700 1000 700 c ${1000 + k * 50} 700 1050 ${650 + k * 50} 1050 650 c S`,
    `950 500 m 950 ${500 - k * 50} ${1000 - k * 50} 450 1000 450 c ${1000 + k * 50} 450 1050 ${500 - k * 50} 1050 500 c S`,
    // red revision cloud-ish polyline
    '1 0 0 RG 0.5 w 700 150 m 820 150 l 820 250 l 700 250 l h S 0 0 0 RG',
    // texts
    `BT ${F} 9 Tf 1 0 0 1 300 360 Tm (P-101) Tj ET`,
    `BT ${F} 7 Tf 1 0 0 1 441 502 Tm (FIC) Tj ET BT ${F} 7 Tf 1 0 0 1 442 493 Tm (101) Tj ET`,
    `BT ${F} 7 Tf 1 0 0 1 752 202 Tm (LT) Tj ET BT ${F} 7 Tf 1 0 0 1 750 193 Tm (102) Tj ET`,
    `BT ${F} 10 Tf 1 0 0 1 980 580 Tm (V-201) Tj ET`,
    `BT ${F} 8 Tf 0 1 -1 0 95 380 Tm (6"-P-1001-A1) Tj ET`,
    `BT ${F} 12 Tf 1 0 0 1 860 90 Tm (PROCESS P&ID - UNIT 100) Tj ET`,
    `BT ${F} 9 Tf 1 0 0 1 860 40 Tm (DWG No. 100-PID-001) Tj ET BT ${F} 9 Tf 1 0 0 1 1080 40 Tm (REV 0) Tj ET`,
  ];
  for (let i = 0; i < extraSegments; i++) {
    const x = 40 + ((i * 7.3) % 780);
    const y = 600 + ((i * 3.1) % 200);
    parts.push(`${x.toFixed(2)} ${y.toFixed(2)} m ${(x + 4).toFixed(2)} ${(y + (i % 3)).toFixed(2)} l S`);
  }
  const ref = doc.context.register(doc.context.flateStream(parts.join('\n')));
  page.node.addContentStream(ref);
  page.drawText('NOTE: ALL VALVES LOCKED OPEN', { x: 100, y: 760, size: 8, font, color: rgb(0, 0, 0) });
  return doc.save();
}

/** Start an app-side async call that will show a dialog; click the dialog's primary (or a given) button. */
async function withDialog(page, evaluate, arg, onDialog) {
  const p = page.evaluate(evaluate, arg);
  await page.waitForSelector('.dlg', { timeout: 15000 });
  if (onDialog) await onDialog(page);
  else await page.click('.dlg .btn.primary');
  return p;
}

const openBytes = (bytes, name = 'pid.pdf') => async (page, onDialog) =>
  withDialog(
    page,
    async ({ arr, name }) => {
      const f = new File([new Uint8Array(arr)], name, { type: 'application/pdf' });
      // the classic one-page import with its options dialog (OPEN now makes a drawing set)
      const imp = window.app.importers.find((i) => i.id === 'pdf-page') ?? window.app.findImporter(name);
      window.app.emit('busy', 'Reading');
      try {
        await imp.open(f, window.app);
      } finally {
        window.app.emit('busy', null);
      }
      return window.app.doc.entities.size;
    },
    { arr: Array.from(bytes), name },
    onDialog,
  );

const counts = (page) =>
  page.evaluate(() => {
    const c = {};
    for (const e of window.app.doc.entities.values()) c[e.type] = (c[e.type] ?? 0) + 1;
    return c;
  });

async function exportVia(page, id, onDialog) {
  const arr = await withDialog(
    page,
    async (id) => {
      const x = window.app.exporters.find((e) => e.id === id);
      const blob = await x.export(window.app);
      window.app.emit('busy', null);
      return blob ? { type: blob.type, bytes: Array.from(new Uint8Array(await blob.arrayBuffer())) } : null;
    },
    id,
    onDialog,
  );
  return arr;
}

const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
async function pdfText(bytes) {
  const task = pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 });
  const pdf = await task.promise;
  const page = await pdf.getPage(1);
  const tc = await page.getTextContent();
  const att = await pdf.getAttachments();
  const vp = page.getViewport({ scale: 1 });
  await task.destroy();
  return { text: tc.items.map((i) => i.str).join('|'), attachments: att ? [...(att instanceof Map ? att.keys() : Object.keys(att))] : [], w: vp.width, h: vp.height };
}

const { browser, page, errors } = await openApp({ viewport: { width: 1500, height: 900 } });
try {
  // importer checks count raw geometry: auto-block is tested at the end
  await page.evaluate(() => window.autoBlock.setSettings({ enabled: false }));
  console.log('registration');
  const reg = await page.evaluate(() => ({
    cmds: ['PDFIMPORT', 'PDFI', 'PDFATTACH', 'IMAGEATTACH', 'UNDERLAYFADE', 'PDFEXPORT', 'SVGEXPORT', 'PNGEXPORT', 'PRINTPREVIEW'].filter((c) => !window.app.commands.get(c)),
    exporters: window.app.exporters.map((x) => x.id),
    importers: window.app.importers.map((x) => x.id),
    ribbon: [...document.querySelectorAll('button')].map((b) => b.textContent.trim()).filter((t) => /PDF|Image|Underlay|SVG|PNG|Preview/.test(t)),
  }));
  check(reg.cmds.length === 0, 'all commands registered ' + JSON.stringify(reg.cmds));
  check(['pdf', 'svg', 'png'].every((x) => reg.exporters.includes(x)), 'exporters pdf/svg/png');
  check(reg.importers.includes('pdf'), 'pdf importer');
  console.log('    ribbon:', reg.ribbon.join(', '));

  // ---------------------------------------------------------------- vector import
  console.log('vector import');
  const pidBytes = await makePidPdf();
  fs.writeFileSync(path.join(OUT, 'pid-source.pdf'), pidBytes);
  const t0 = Date.now();
  await openBytes(pidBytes)(page);
  const c1 = await counts(page);
  console.log('    entities:', JSON.stringify(c1), `${Date.now() - t0} ms`);
  check((c1.line ?? 0) + (c1.polyline ?? 0) >= 10, 'lines / polylines imported');
  check((c1.circle ?? 0) >= 3, 'pump + instrument circles detected');
  check((c1.text ?? 0) >= 9, 'texts imported');
  const info = await page.evaluate(() => {
    const d = window.app.doc;
    const texts = [...d.entities.values()].filter((e) => e.type === 'text').map((e) => e.text);
    const dashed = [...d.entities.values()].filter((e) => e.linetype && e.linetype !== 'CONTINUOUS').length;
    return { texts, dashed, units: d.settings.units, src: d.assets.has('pdf-source'), track: d.assets.has('pdf-import'), layers: [...d.layers.keys()], title: d.info.title };
  });
  check(info.texts.includes('PROCESS P&ID - UNIT 100'), 'title text');
  check(info.texts.includes('6"-P-1001-A1'), 'rotated line number text');
  check(info.dashed >= 2, 'dashed signal lines mapped to a linetype');
  check(info.src && info.track, 'pdf-source and tracking assets stored');
  check(info.units === 'mm', 'units mm');
  console.log('    layers:', info.layers.join(', '));
  await page.evaluate(() => window.app.zoomExtents());
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, 'e2e-vector.png') });

  // ---------------------------------------------------------------- exports
  console.log('PDF export (editable)');
  const pdfOut = await exportVia(page, 'pdf', async (pg) => {
    // turn overlay off for a plain plot
    const ov = pg.locator('.dlg .form-row', { hasText: 'Overlay on original PDF' }).locator('input');
    if (await ov.count()) await ov.uncheck();
    await pg.click('.dlg .btn.primary');
  });
  check(pdfOut && pdfOut.type === 'application/pdf', 'pdf blob');
  const pdfBytes = new Uint8Array(pdfOut.bytes);
  fs.writeFileSync(path.join(OUT, 'e2e-export.pdf'), pdfBytes);
  const t1 = await pdfText(pdfBytes);
  check(t1.text.includes('PROCESS P&ID - UNIT 100') && t1.text.includes('P-101'), 'exported text is searchable');
  check(t1.attachments.some((a) => /\.pidx$/i.test(a)), 'pidx attachment embedded ' + t1.attachments.join(','));

  console.log('SVG + PNG export');
  const svg = await exportVia(page, 'svg');
  const svgText = Buffer.from(svg.bytes).toString('utf8');
  fs.writeFileSync(path.join(OUT, 'e2e-export.svg'), svgText);
  check(svg.type === 'image/svg+xml' && svgText.includes('<text') && svgText.includes('inkscape:label="PDF_TEXT"'), 'svg with layers and text');
  const png = await exportVia(page, 'png', async (pg) => {
    await pg.locator('.dlg .form-row', { hasText: 'Resolution' }).locator('input').fill('100');
    await pg.click('.dlg .btn.primary');
  });
  fs.writeFileSync(path.join(OUT, 'e2e-export.png'), Buffer.from(png.bytes));
  check(png.type === 'image/png' && png.bytes.length > 5000, `png ${png.bytes.length} bytes`);

  // ---------------------------------------------------------------- editable round trip
  console.log('re-open exported PDF (lossless .pidx)');
  const before = await page.evaluate(() => window.app.doc.entities.size);
  await openBytes(pdfBytes, 'roundtrip.pdf')(page, async (pg) => {
    const txt = await pg.locator('.dlg').innerText();
    check(/P&ID Studio/.test(txt), 'restore prompt shown');
    await pg.click('.dlg .btn.primary');
  });
  const after = await page.evaluate(() => ({ n: window.app.doc.entities.size, src: window.app.doc.assets.has('pdf-source') }));
  check(after.n === before, `restored ${after.n} / ${before} entities`);

  // ---------------------------------------------------------------- overlay export
  console.log('overlay export');
  await openBytes(pidBytes)(page);
  await page.evaluate(() => {
    const d = window.app.doc;
    const v = [...d.entities.values()].find((e) => e.type === 'text' && e.text === 'V-201');
    const c = [...d.entities.values()].find((e) => e.type === 'circle');
    d.tx('edit', () => {
      d.remove(c.id);
      d.modify(v.id, (e) => void (e.text = 'V-201A'));
      d.add({ type: 'line', layer: 'PDF_GEOMETRY', color: '#ff0000', p1: { x: 30, y: 30 }, p2: { x: 150, y: 30 } });
    });
  });
  let overlayMsg = '';
  const ovOut = await exportVia(page, 'pdf', async (pg) => {
    const ov = pg.locator('.dlg .form-row', { hasText: 'Overlay on original PDF' }).locator('input');
    check((await ov.count()) === 1, 'overlay option offered');
    await ov.check();
    await pg.click('.dlg .btn.primary');
  });
  overlayMsg = await page.evaluate(() => [...document.querySelectorAll('.cmd-hist div, .cmd-hist span')].map((e) => e.textContent).filter((t) => /overlay/.test(t)).pop() ?? '');
  console.log('    ' + overlayMsg);
  const ovBytes = new Uint8Array(ovOut.bytes);
  fs.writeFileSync(path.join(OUT, 'e2e-overlay.pdf'), ovBytes);
  const t2 = await pdfText(ovBytes);
  check(Math.abs(t2.w - 1190.55) < 1 && Math.abs(t2.h - 841.89) < 1, 'overlay page = original page size');
  check(t2.text.includes('V-201A'), 'modified text drawn on top');
  check(/2 changed\/new, 2 masked/.test(overlayMsg), 'overlay stats (2 changed/new, 2 masked)');

  // ---------------------------------------------------------------- print preview
  console.log('print preview');
  const pv = page.evaluate(() => window.app.run('PRINTPREVIEW'));
  await page.waitForSelector('.pdfpv canvas', { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('.pdfpv-msg')?.textContent === '', null, { timeout: 20000 });
  const pvInfo = await page.evaluate(() => ({ w: document.querySelector('.pdfpv canvas').width, info: document.querySelector('.pdfpv-info').textContent }));
  check(pvInfo.w > 200, `preview canvas rendered (${pvInfo.w}px)`);
  console.log('    ' + pvInfo.info.replace(/\n/g, ' | '));
  await page.screenshot({ path: path.join(OUT, 'e2e-preview.png') });
  // switch to monochrome + plain plot, then close
  await page.locator('.pdfpv-side label', { hasText: 'Overlay on original PDF' }).locator('input').uncheck();
  await page.locator('.pdfpv-side label', { hasText: 'Monochrome' }).locator('input').check();
  await page.waitForTimeout(400);
  await page.waitForFunction(() => document.querySelector('.pdfpv-msg')?.textContent === '', null, { timeout: 20000 });
  await page.screenshot({ path: path.join(OUT, 'e2e-preview-mono.png') });
  await page.click('.dlg .btn:not(.primary) >> text=Close');
  await pv;

  // ---------------------------------------------------------------- underlay mode
  console.log('underlay import');
  await openBytes(pidBytes)(page, async (pg) => {
    await pg.locator('.dlg .form-row', { hasText: 'Import as' }).locator('select').selectOption('underlay');
    await pg.locator('.dlg .form-row', { hasText: 'Underlay resolution' }).locator('input').fill('100');
    await pg.click('.dlg .btn.primary');
  });
  const u = await page.evaluate(() => {
    const d = window.app.doc;
    const im = [...d.entities.values()].find((e) => e.type === 'image');
    return { n: d.entities.size, im, layer: im && d.layers.get(im.layer), asset: im && (d.assets.get(im.asset) ?? '').slice(0, 22) };
  });
  check(u.n === 1 && u.im, 'one underlay image');
  check(u.layer?.name === 'UNDERLAY' && u.layer.locked, 'on locked UNDERLAY layer');
  check(Math.abs(u.im.w - 420) < 0.5 && Math.abs(u.im.h - 297) < 0.5, `underlay sized to the page in mm (${u.im.w.toFixed(1)} x ${u.im.h.toFixed(1)})`);
  check(u.asset === 'data:image/png;base64,', 'png data url asset');
  await page.evaluate(() => window.app.zoomExtents());
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(OUT, 'e2e-underlay.png') });

  // fade
  const fr = await runCommand(page, 'UNDERLAYFADE', ['', '40']);
  const op = await page.evaluate(() => [...window.app.doc.entities.values()].find((e) => e.type === 'image').opacity);
  check(fr.finished && Math.abs(op - 0.6) < 1e-6, `UNDERLAYFADE 40 -> opacity ${op}`);

  // ---------------------------------------------------------------- both mode
  console.log('both mode');
  await openBytes(pidBytes)(page, async (pg) => {
    await pg.locator('.dlg .form-row', { hasText: 'Import as' }).locator('select').selectOption('both');
    await pg.click('.dlg .btn.primary');
  });
  const cb = await counts(page);
  check(cb.image === 1 && (cb.text ?? 0) >= 9, 'both: image + vectors ' + JSON.stringify(cb));
  const zOk = await page.evaluate(() => {
    const s = window.app.doc.sorted();
    return s[0].type === 'image';
  });
  check(zOk, 'underlay drawn first (behind vectors)');

  // ---------------------------------------------------------------- PDFATTACH / IMAGEATTACH via the command line
  console.log('PDFATTACH / IMAGEATTACH');
  await page.evaluate(() => window.app.doc.newDrawing());
  const typeCmd = async (cmd) => {
    await page.click('.cmd-input');
    await page.keyboard.type(cmd);
    await page.keyboard.press('Enter');
  };
  const srcPath = path.join(OUT, 'pid-source.pdf');
  let chooser = page.waitForEvent('filechooser', { timeout: 10000 });
  await typeCmd('PDFATTACH');
  (await chooser).setFiles(srcPath);
  await page.waitForSelector('.dlg', { timeout: 15000 });
  await page.locator('.dlg .form-row', { hasText: 'Resolution' }).locator('input').fill('72');
  await page.click('.dlg .btn.primary');
  await page.waitForFunction(() => window.app.prompt?.text?.startsWith('Specify insertion point'), null, { timeout: 20000 });
  await page.evaluate(() => window.app.input.submitText('100,50'));
  await page.waitForFunction(() => window.app.prompt?.text?.startsWith('Specify rotation'), null, { timeout: 5000 });
  await page.evaluate(() => window.app.input.submitText(''));
  await page.waitForFunction(() => !window.app.active, null, { timeout: 5000 });
  const pa = await page.evaluate(() => [...window.app.doc.entities.values()].find((e) => e.type === 'image'));
  check(pa && pa.p.x === 100 && pa.p.y === 50 && Math.abs(pa.w - 420) < 0.5, 'PDFATTACH placed page image at 100,50');

  const pngPath = path.join(OUT, 'e2e-export.png');
  chooser = page.waitForEvent('filechooser', { timeout: 10000 });
  await typeCmd('IMAGEATTACH');
  (await chooser).setFiles(pngPath);
  await page.waitForFunction(() => window.app.prompt?.text?.startsWith('Specify insertion point'), null, { timeout: 20000 });
  await page.evaluate(() => window.app.input.submitText('600,50'));
  await page.waitForFunction(() => window.app.prompt?.text?.startsWith('Specify image width'), null, { timeout: 5000 });
  await page.evaluate(() => window.app.input.submitText('200'));
  await page.waitForFunction(() => window.app.prompt?.text?.startsWith('Specify rotation'), null, { timeout: 5000 });
  await page.evaluate(() => window.app.input.submitText('90'));
  await page.waitForFunction(() => !window.app.active, null, { timeout: 5000 });
  const ia = await page.evaluate(() => [...window.app.doc.entities.values()].filter((e) => e.type === 'image').at(-1));
  check(ia && ia.w === 200 && Math.abs(ia.rot - Math.PI / 2) < 1e-9 && ia.p.x === 600, 'IMAGEATTACH width 200, rotated 90');
  await page.evaluate(() => window.app.zoomExtents());
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(OUT, 'e2e-attach.png') });

  // ---------------------------------------------------------------- PDFIMPORT via the command line (insert into current)
  console.log('PDFIMPORT (insert) / PLOT / preview download / Esc');
  const nBefore = await page.evaluate(() => window.app.doc.entities.size);
  chooser = page.waitForEvent('filechooser', { timeout: 10000 });
  await typeCmd('PDFI');
  await page.waitForFunction(() => window.app.prompt?.text?.startsWith('Import PDF as'), null, { timeout: 5000 });
  await page.keyboard.type('I');
  await page.keyboard.press('Enter');
  (await chooser).setFiles(srcPath);
  await page.waitForSelector('.dlg', { timeout: 15000 });
  check((await page.locator('.dlg .dlg-head').innerText()).includes('Insert PDF'), 'insert dialog title');
  await page.click('.dlg .btn.primary');
  await page.waitForFunction(() => !window.app.active, null, { timeout: 15000 });
  const ins = await page.evaluate(() => ({ n: window.app.doc.entities.size, sel: window.app.selection.size, undo: window.app.doc.canUndo(), src: window.app.doc.assets.has('pdf-source') }));
  check(ins.n > nBefore + 20 && ins.sel === ins.n - nBefore, `PDFIMPORT Insert merged ${ins.n - nBefore} entities and selected them`);
  check(ins.undo && !ins.src, 'insert is undoable and does not take over pdf-source');
  await page.evaluate(() => window.app.run('UNDO'));
  await page.waitForTimeout(100);
  check((await page.evaluate(() => window.app.doc.entities.size)) === nBefore, 'UNDO removes the inserted PDF');

  // Esc in the import options dialog
  const escP = page.evaluate(async (arr) => {
    await window.app.openFile(new File([new Uint8Array(arr)], 'esc.pdf'), 'insert');
    return window.app.doc.entities.size;
  }, Array.from(pidBytes));
  await page.waitForSelector('.dlg', { timeout: 15000 });
  await page.keyboard.press('Escape');
  check((await escP) === nBefore, 'Esc in the options dialog cancels cleanly');
  check(!(await page.$('.busy')), 'busy indicator cleared after cancel');

  // core PLOT command -> exporter 'pdf' -> download
  let dl = page.waitForEvent('download', { timeout: 20000 });
  await typeCmd('PLOT');
  await page.waitForSelector('.dlg', { timeout: 15000 });
  await page.locator('.dlg .form-row', { hasText: 'Paper size' }).locator('select').selectOption('A4');
  await page.click('.dlg .btn.primary');
  const d1 = await dl;
  const plotPath = path.join(OUT, 'e2e-plot.pdf');
  await d1.saveAs(plotPath);
  const tp = await pdfText(new Uint8Array(fs.readFileSync(plotPath)));
  check(/\.pdf$/.test(d1.suggestedFilename()) && Math.round(tp.w) === 842 && Math.round(tp.h) === 595, `PLOT downloaded ${d1.suggestedFilename()} on A4 landscape (${Math.round(tp.w)}x${Math.round(tp.h)} pt)`);

  // PRINTPREVIEW -> Download PDF
  dl = page.waitForEvent('download', { timeout: 20000 });
  await typeCmd('PREVIEW');
  await page.waitForSelector('.pdfpv canvas', { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('.pdfpv-msg')?.textContent === '', null, { timeout: 20000 });
  await page.click('.dlg .btn.primary');
  const d2 = await dl;
  check(/\.pdf$/.test(d2.suggestedFilename()), 'preview Download PDF');
  await page.waitForFunction(() => !document.querySelector('.dlg'), null, { timeout: 5000 });

  // ---------------------------------------------------------------- performance (browser)
  console.log('performance');
  const big = await makePidPdf(60000);
  const tb = Date.now();
  await openBytes(big, 'big.pdf')(page);
  const nb = await page.evaluate(() => window.app.doc.entities.size);
  const dt = Date.now() - tb;
  console.log(`    ${nb} entities in ${dt} ms`);
  check(nb > 50000 && dt < 15000, 'big PDF (~120k ops) imports in a few seconds');

  // smart auto-block on a vector PDF import
  console.log('auto-block');
  await page.evaluate(() => window.autoBlock.setSettings({ enabled: true }));
  await openBytes(pidBytes)(page);
  const ab = await page.evaluate(() => {
    const ins = [...window.app.doc.entities.values()].filter((e) => e.type === 'insert' && e.data?.['ab.kind']);
    return { n: ins.length, kinds: ins.map((e) => e.data['ab.kind']).sort(), names: ins.map((e) => e.block) };
  });
  console.log('    ' + ab.names.join(', '));
  check(ab.n >= 4 && ab.kinds.includes('instrument') && ab.kinds.includes('frame') && new Set(ab.names).size === ab.n, `vector PDF import is auto-blocked, one block per object (${ab.kinds.join(', ')})`);
  const tbig = Date.now();
  await openBytes(big, 'big.pdf')(page);
  const dbig = Date.now() - tbig;
  console.log(`    big PDF with auto-block: ${dbig} ms`);
  check(dbig < 20000, 'big PDF still imports in a few seconds with auto-block on');

  // pdf.js run-time assets (scanned CCITT / JBIG2 / JPEG 2000 images render blank without the wasm decoders)
  console.log('pdf.js assets');
  const assets = await page.evaluate(async () => {
    const r = {};
    for (const f of ['wasm/jbig2.wasm', 'wasm/openjpeg.wasm', 'standard_fonts/FoxitSerif.pfb', 'cmaps/UniJIS-UTF16-H.bcmap', 'iccs/CGATS001Compat-v2-micro.icc']) {
      const res = await fetch(new URL('pdfjs/' + f, document.baseURI));
      r[f] = res.ok ? (await res.arrayBuffer()).byteLength : res.status;
    }
    return r;
  });
  check(Object.values(assets).every((n) => n > 1000), 'pdf.js wasm decoders, fonts, cmaps and ICC profile are served ' + JSON.stringify(assets));
  console.log('console errors:', errors.length ? errors : 'none');
  check(errors.length === 0, 'no console errors');
} catch (e) {
  failures++;
  console.error(e);
  await page.screenshot({ path: path.join(OUT, 'e2e-failure.png') }).catch(() => {});
} finally {
  await closeApp(browser);
}
console.log(failures ? `${failures} FAILURE(S)` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
