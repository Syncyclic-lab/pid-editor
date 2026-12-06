// Browser test: equipment list, instrument index, valve list, line list (palette + CSV download),
// CSV exporters and PIDCHECK on a small P&ID.
//   node tests/pid-smart/e2e-reports.mjs
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeApp, openApp } from '../../scripts/e2e-helpers.mjs';
import { SHOTS, check, defineTestBlocks, ents, placeSymbol, shot, sleep, start, summary, type, waitDone, zoom } from './helpers.mjs';

const { browser, page, errors } = await openApp();
const add = (e) => page.evaluate((e) => window.app.doc.tx('add', () => window.app.doc.add(e).id), e);
const palRows = (id) => page.$$eval(`.pids-pal[data-palette="${id}"] tbody tr`, (l) => l.map((r) => ({ cls: r.className, text: [...r.children].map((c) => c.textContent) })));
const ins = (block, p, attribs = {}, rot = 0) =>
  page.evaluate(
    ({ block, p, attribs, rot }) => {
      const d = window.app.doc;
      const def = d.blocks.get(block);
      return d.tx('ins', () => d.add({ type: 'insert', layer: 'VALVES', block, p, sx: 1, sy: 1, rot, attribs: def.attdefs.map((a) => ({ tag: a.tag, value: attribs[a.tag] ?? a.value, p: { ...a.p }, height: a.height, rot: a.rot, align: a.align, valign: a.valign })) }).id);
    },
    { block, p, attribs, rot },
  );

try {
  await defineTestBlocks(page);
  await page.evaluate(() => {
    window.app.setSetting('osnap', false);
    window.app.doc.tx('t', () => window.app.doc.setInfo({ title: 'unit-100' }));
  });

  // --- a small P&ID ---------------------------------------------------------------
  await placeSymbol(page, 'TST_TANK', { x: 100, y: 100 }, 0, { TAG: 'V-101' });
  await placeSymbol(page, 'TST_PUMP', { x: 200, y: 75 }, 0, { TAG: 'P-101' });
  await add({ type: 'polyline', layer: 'PROCESS', pts: [{ x: 115, y: 80 }, { x: 150, y: 80 }, { x: 150, y: 75 }, { x: 193, y: 75 }], arrows: { mid: true }, data: { lineNumber: '3"-P-1001-A1A', size: '3"', service: 'P', spec: 'A1A' } });
  await placeSymbol(page, 'TST_GATE', { x: 130, y: 80 }, 0, { TAG: 'HV-101' });
  await add({ type: 'polyline', layer: 'PROCESS', pts: [{ x: 210, y: 82 }, { x: 300, y: 82 }, { x: 300, y: 150 }], arrows: { mid: true }, data: { lineNumber: '2"-P-1002-A1A', size: '2"', service: 'P', spec: 'A1A' } });
  await placeSymbol(page, 'TST_CV', { x: 250, y: 82 }, 0, { TAG: 'FV-101' });
  await placeSymbol(page, 'TST_PT', { x: 250, y: 110 }, 0, { LOOP: '201' });
  await add({ type: 'polyline', layer: 'SIGNAL', linetype: 'ISA_ELECTRIC', pts: [{ x: 250, y: 105 }, { x: 250, y: 91 }] });
  // problems
  await ins('TST_GATE', { x: 130, y: 80 }, { TAG: 'HV-101' }); // stacked duplicate (same tag too)
  await ins('TST_GATE', { x: 400, y: 0 }); // not on a pipe, untagged
  await ins('TST_GATE', { x: 280, y: 82 }, { TAG: 'HV-102' }); // pipe runs through it (not broken)
  await add({ type: 'line', layer: 'PROCESS', p1: { x: 400, y: 50 }, p2: { x: 450, y: 50 } }); // no line number, both ends dangling
  await zoom(page, { minX: 60, minY: -20, maxX: 470, maxY: 170 });
  await shot(page, 'reports-00-drawing.png');

  console.log('EQUIPLIST');
  await start(page, 'EQUIPLIST');
  await waitDone(page);
  let rows = await palRows('report');
  check(rows.length === 2 && rows[0].text[0] === 'P-101' && rows[1].text[0] === 'V-101', 'equipment sorted by tag', rows);
  check(rows[1].text[1] === 'FEED DRUM' && rows[1].text[2] === 'Vertical vessel', 'description and type columns', rows[1]);

  console.log('INSTINDEX');
  await page.click('.pids-pal[data-palette="report"] button:has-text("Instruments")');
  await sleep(100);
  rows = await palRows('report');
  check(rows.length === 1 && rows[0].text[0] === 'PT-201' && rows[0].text[1] === 'PT' && rows[0].text[2] === '201', 'instrument index row', rows);

  console.log('VALVELIST');
  await start(page, 'VLIST');
  await waitDone(page);
  rows = await palRows('report');
  const hv101 = rows.filter((r) => r.text[0] === 'HV-101');
  const fv = rows.find((r) => r.text[0] === 'FV-101');
  check(rows.length === 5, '5 valves listed', rows);
  check(hv101.length === 2 && hv101[0].text[2] === '3"' && hv101[0].text[3] === '3"-P-1001-A1A' && hv101[0].text[4] === 'A1A', 'valve size / line / spec from the pipe', hv101);
  check(fv && fv.text[1] === 'Control valve' && fv.text[3] === '2"-P-1002-A1A', 'control valve on line 1002', fv);
  check(rows.at(-1).text[0] === 'HV-???', 'untagged valves last (placeholder shown)', rows.at(-1));

  console.log('LINELIST + CSV download');
  await start(page, 'LINELIST');
  await waitDone(page);
  rows = await palRows('report');
  const l1 = rows.find((r) => r.text[0] === '3"-P-1001-A1A');
  const l2 = rows.find((r) => r.text[0] === '2"-P-1002-A1A');
  check(rows.length === 2, 'two numbered lines', rows);
  check(l1 && l1.text[5] === 'V-101' && l1.text[6] === 'P-101' && l1.text[8] === '2', 'line 1001: from V-101 to P-101, 2 pieces (split by the valve)', l1);
  check(l2 && l2.text[5] === 'P-101' && l2.text[6] === '', 'line 1002: from P-101, open end', l2);
  const sub = await page.textContent('.pids-pal[data-palette="report"] .pids-pal-sub');
  check(/1 pipe\(s\) without a line number/.test(sub), 'note about unnumbered pipes', sub);
  await shot(page, 'reports-01-linelist.png');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('.pids-pal[data-palette="report"] button:has-text("Download CSV")')]);
  check(dl.suggestedFilename() === 'unit-100-line-list.csv', 'CSV file name', dl.suggestedFilename());
  const csvPath = join(SHOTS, 'line-list.csv');
  await dl.saveAs(csvPath);
  const csv = readFileSync(csvPath, 'utf8');
  check(csv.charCodeAt(0) === 0xfeff, 'CSV has a UTF-8 BOM (Excel)');
  check(csv.includes('"3""-P-1001-A1A","3"""') && csv.includes('\r\n'), 'CSV quotes inch marks and uses CRLF', csv.slice(0, 200));

  console.log('live refresh');
  await page.evaluate(() => {
    const d = window.app.doc;
    const p = [...d.entities.values()].find((e) => e.type === 'line' && e.layer === 'PROCESS');
    d.tx('ln', () => d.modify(p.id, (e) => void (e.data = { lineNumber: '1"-N-1003-B2', size: '1"', service: 'N', spec: 'B2' })));
  });
  await sleep(800);
  rows = await palRows('report');
  check(rows.length === 3 && rows.some((r) => r.text[0] === '1"-N-1003-B2'), 'open report refreshes after edits', rows.map((r) => r.text[0]));

  console.log('exporters');
  const ex = await page.evaluate(async () => {
    const out = {};
    for (const id of ['csv-equipment', 'csv-instruments', 'csv-valves', 'csv-lines']) {
      const x = window.app.exporters.find((e) => e.id === id);
      if (!x) continue;
      const b = await x.export(window.app);
      out[id] = { ext: x.ext, label: x.label, text: await b.text() };
    }
    return out;
  });
  check(Object.keys(ex).length === 4 && Object.values(ex).every((x) => x.ext === '.csv'), 'four CSV exporters registered', Object.keys(ex));
  check(ex['csv-equipment']?.text.split('\r\n')[0].replace(/^﻿/, '') === 'Tag,Description,Type,Other attributes', 'equipment CSV header', ex['csv-equipment']?.text.slice(0, 80));
  check(ex['csv-lines']?.text.split('\r\n').filter(Boolean).length === 4, 'line CSV: header + 3 lines', ex['csv-lines']?.text);
  check(ex['csv-valves']?.text.includes('FV-101,Control valve'), 'valve CSV row', ex['csv-valves']?.text);

  console.log('PIDCHECK');
  await start(page, 'PIDCHECK');
  await waitDone(page);
  await sleep(100);
  rows = await palRows('pidcheck');
  const has = (kind, re) => rows.some((r) => r.text[1] === kind && (!re || re.test(r.text[2])));
  check(has('Duplicate', /stacked/), 'stacked duplicate symbol', rows);
  check(rows.filter((r) => r.text[1] === 'Duplicate tag').length === 2, 'duplicate tag HV-101 (2 rows)', rows);
  check(has('Off pipe'), 'inline symbol not on a pipe');
  check(has('Not broken', /HV-102/), 'inline symbol with an unbroken pipe through it');
  check(has('Missing tag'), 'missing tag');
  const dangling = rows.filter((r) => r.text[1] === 'Dangling end');
  check(dangling.length === 3, 'dangling ends: line 1002 end + both ends of the short line', dangling);
  check(!rows.some((r) => r.text[1] === 'Dangling end' && /signal/.test(r.text[2])), 'signal line ends on instrument / actuator are connected');
  check(!rows.some((r) => r.text[1] === 'Dangling end' && /1001/.test(r.text[2])), 'line 1001 is connected at tank, valve and pump');
  check(rows[0].cls.includes('sev-error'), 'errors first');
  await shot(page, 'reports-02-pidcheck.png');
  const dRow = await page.$('.pids-pal[data-palette="pidcheck"] tbody tr:has-text("Unconnected end of line 2")');
  if (dRow) await dRow.click();
  await sleep(250);
  const vb = await page.evaluate(() => window.app.view.visibleBBox());
  check(vb.minX < 300 && vb.maxX > 300 && vb.minY < 150 && vb.maxY > 150 && vb.maxX - vb.minX < 300, 'click zooms to the dangling end', vb);
  const hidden = await page.evaluate(() => {
    const app = window.app;
    const s = app.view.toScreen({ x: 300, y: 150 });
    const host = app.canvasHost.getBoundingClientRect();
    const r = document.querySelector('.pids-pal[data-palette="pidcheck"]').getBoundingClientRect();
    const x = host.left + s.x;
    const y = host.top + s.y;
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  });
  check(!hidden, 'zoom target is not hidden under the palette');
  await shot(page, 'reports-03-zoom-dangling.png');

  console.log('fix and re-check');
  await page.evaluate(() => {
    const d = window.app.doc;
    const ids = [...d.entities.values()].filter((e) => e.type === 'insert' && e.block === 'TST_GATE' && (e.p.x === 400 || e.p.x === 130)).map((e) => e.id);
    // remove the off-pipe valve and one of the stacked pair
    d.tx('fix', () => {
      d.remove(ids.find((id) => d.get(id).p.x === 400));
      d.remove(ids.filter((id) => d.get(id)?.p.x === 130).at(-1));
    });
  });
  await page.evaluate(() => window.app.select([...window.app.doc.entities.values()].filter((e) => e.type === 'insert' && e.p.x === 280).map((e) => e.id), false));
  await start(page, 'BREAKATSYMBOL');
  await waitDone(page);
  await page.click('.pids-pal[data-palette="pidcheck"] button:has-text("Re-check")');
  await sleep(150);
  rows = await palRows('pidcheck');
  check(!rows.some((r) => ['Duplicate', 'Duplicate tag', 'Off pipe', 'Not broken', 'Missing tag'].includes(r.text[1])), 'fixed problems disappear', rows);

  console.log('PIDREPORTS keyword');
  await start(page, 'PIDREPORTS');
  await type(page, 'E');
  await waitDone(page);
  check((await page.textContent('.pids-pal[data-palette="report"] .pids-pal-title')) === 'Equipment List', 'PIDREPORTS -> Equipment');
} catch (e) {
  console.log('EXCEPTION', e);
  errors.push(String(e));
} finally {
  const f = summary(errors);
  await closeApp(browser);
  process.exit(f ? 1 : 0);
}
