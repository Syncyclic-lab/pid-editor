// Browser test: LINETAG / LINETAGUPDATE, TAGNUMBER, TAGCHECK (+ auto-tag), RENUMBER, AUTOTAG.
//   node tests/pid-smart/e2e-tagging.mjs
import { closeApp, openApp } from '../../scripts/e2e-helpers.mjs';
import { check, clickDialogButton, defineTestBlocks, ents, pick, placeSymbol, shot, sleep, start, summary, type, waitDialog, waitDone, zoom } from './helpers.mjs';

const { browser, page, errors } = await openApp();
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const add = (e) => page.evaluate((e) => window.app.doc.tx('add', () => window.app.doc.add(e).id), e);
const get = (id) => page.evaluate((id) => window.app.doc.get(id) ?? null, id);
const select = (ids) => page.evaluate((ids) => window.app.select(ids, false), ids);
const labelOf = async (id) => (await ents(page, `e.type==='text' && e.data && e.data.tagOf===${JSON.stringify(id)}`))[0];
const tagOf = (e) => e.attribs.find((a) => a.tag === 'TAG')?.value;

async function lineTag(p, values, labelInput = '') {
  await start(page, 'LINETAG');
  await pick(page, p);
  await waitDialog(page);
  const pre = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.dlg [data-k]')].map((i) => [i.dataset.k, i.value])));
  for (const [k, v] of Object.entries(values)) await page.fill(`.dlg [data-k="${k}"]`, v);
  const preview = await page.textContent('.pids-ln-preview');
  await clickDialogButton(page, 'OK');
  if (labelInput !== null) await type(page, labelInput);
  await waitDone(page);
  return { pre, preview };
}

try {
  await defineTestBlocks(page);
  await page.evaluate(() => window.app.setSetting('osnap', false));
  const h1 = await add({ type: 'polyline', layer: 'PROCESS', pts: [{ x: 0, y: 0 }, { x: 200, y: 0 }], arrows: { mid: true } });
  const v1 = await add({ type: 'line', layer: 'PROCESS', p1: { x: 300, y: 0 }, p2: { x: 300, y: 150 } });
  const r1 = await add({ type: 'line', layer: 'PROCESS', p1: { x: 200, y: 100 }, p2: { x: 0, y: 100 } });
  await zoom(page, { minX: -20, minY: -40, maxX: 340, maxY: 170 });

  console.log('LINETAG');
  const t1 = await lineTag({ x: 60, y: 0 }, { size: '2"', service: 'P', spec: 'A1A' });
  check(t1.pre.seq === '1001', 'sequence pre-filled with 1001', t1.pre);
  check(t1.preview === '2"-P-1001-A1A', 'live preview of the line number', t1.preview);
  const p1 = await get(h1);
  check(p1.data?.lineNumber === '2"-P-1001-A1A' && p1.data.size === '2"' && p1.data.service === 'P' && p1.data.seq === '1001' && p1.data.spec === 'A1A', 'data written to the pipe', p1.data);
  const lb1 = await labelOf(h1);
  check(lb1 && lb1.text === '2"-P-1001-A1A' && lb1.layer === 'LINE-TAGS', 'label on LINE-TAGS', lb1);
  check(lb1 && near(lb1.rot, 0) && lb1.p.y > 0 && near(lb1.p.x, 60, 0.01), 'label parallel, above the pipe at the pick point', lb1);
  check((await page.evaluate(() => window.app.doc.settings.tagCounters?.LINE)) === 1002, 'LINE counter incremented');

  const t2 = await lineTag({ x: 300, y: 70 }, { size: '3"', service: 'CW', spec: 'B2', insulation: 'H' }, '300,120');
  check(t2.pre.seq === '1002', 'next sequence 1002', t2.pre);
  const lb2 = await labelOf(v1);
  check(lb2 && near(lb2.rot, Math.PI / 2) && lb2.p.x < 300, 'vertical pipe: label reads bottom-to-top, on the left', lb2 && { rot: lb2.rot, p: lb2.p });
  check(lb2 && lb2.p.y > 100, 'label placed at the picked position', lb2?.p);
  check((await get(v1)).data?.lineNumber === '3"-CW-1002-B2-H', 'insulation suffix', (await get(v1)).data);

  await lineTag({ x: 100, y: 100 }, { size: '1"', service: 'N', spec: 'A1A' });
  const lb3 = await labelOf(r1);
  check(lb3 && near(lb3.rot, 0) && lb3.p.y > 100, 'right-to-left pipe: label still upright and above', lb3 && { rot: lb3.rot, p: lb3.p });

  console.log('LINETAG edit existing');
  const t4 = await lineTag({ x: 120, y: 0 }, { spec: 'B1' }, null);
  check(t4.pre.seq === '1001' && t4.pre.size === '2"', 'dialog pre-filled from pipe data', t4.pre);
  check((await labelOf(h1))?.text === '2"-P-1001-B1', 'existing label text updated (no new label)', await ents(page, "e.type==='text'"));
  check((await ents(page, `e.type==='text' && e.data && e.data.tagOf===${JSON.stringify(h1)}`)).length === 1, 'still one label');

  console.log('LINETAG cancel');
  await start(page, 'LINETAG');
  await pick(page, { x: 60, y: 0 });
  await waitDialog(page);
  await clickDialogButton(page, 'Cancel');
  await waitDone(page);
  check((await get(h1)).data.spec === 'B1', 'cancel changes nothing');

  console.log('LINETAGUPDATE');
  await page.evaluate((id) => window.app.doc.tx('move', () => window.app.doc.modify(id, (e) => { e.p1.x += 20; e.p2.x += 20; })), v1);
  await placeSymbol(page, 'TST_GATE', { x: 30, y: 0 }); // splits the tagged pipe left of its label
  const pieces = await ents(page, "e.layer==='PROCESS' && e.data && e.data.lineNumber==='2\"-P-1001-B1'");
  check(pieces.length === 2, 'tagged pipe split by a valve', pieces.length);
  await page.evaluate((id) => window.app.doc.tx('del', () => window.app.doc.remove(id)), r1);
  await start(page, 'LINETAGUPDATE');
  await type(page, 'Y');
  await waitDone(page);
  const lb2b = await labelOf(v1);
  check(lb2b && near(lb2b.p.x, lb2.p.x + 20, 1e-6) && near(lb2b.p.y, lb2.p.y), 'label follows a moved pipe', lb2b?.p);
  const lb1b = (await ents(page, "e.type==='text' && e.text==='2\"-P-1001-B1'"))[0];
  const second = pieces.find((e) => e.id !== h1);
  check(lb1b && lb1b.data.tagOf === second.id && near(lb1b.p.x, 60, 0.01), 'label re-linked to the piece under it after the split (not moved)', lb1b);
  check(!(await labelOf(r1)), 'orphan label erased after confirmation');

  console.log('TAGNUMBER');
  await start(page, 'TAGNUMBER');
  await type(page, 'hv');
  await type(page, '120');
  await waitDone(page);
  check((await page.evaluate(() => window.app.doc.settings.tagCounters?.HV)) === 120, 'HV counter set to 120');
  await start(page, 'TAGN');
  await type(page, '');
  await waitDialog(page);
  const rows = await page.$$eval('.pids-ctr input[data-k="prefix"]', (l) => l.map((i) => i.value));
  check(rows.includes('HV') && rows.includes('LINE'), 'counter table lists prefixes', rows);
  await page.fill('.pids-ctr input[data-k="next"] >> nth=' + rows.indexOf('HV'), '130');
  await clickDialogButton(page, 'OK');
  await waitDone(page);
  check((await page.evaluate(() => window.app.doc.settings.tagCounters?.HV)) === 130, 'counter edited in the table');

  console.log('TAGCHECK + auto-tag');
  await placeSymbol(page, 'TST_GATE', { x: 150, y: 0 }, 0, { TAG: 'HV-131' });
  await placeSymbol(page, 'TST_GATE', { x: 100, y: 0 }, 0, { TAG: 'HV-131' });
  await placeSymbol(page, 'TST_GATE', { x: 200, y: 50 }, Math.PI / 2);
  await placeSymbol(page, 'TST_CV', { x: 320, y: 40 }, Math.PI / 2);
  await start(page, 'TAGCHECK');
  await waitDone(page);
  await sleep(100);
  const pal = await page.$$eval('.pids-pal[data-palette="tagcheck"] tbody tr', (l) => l.map((r) => r.className + ' ' + r.textContent));
  const dup = pal.filter((r) => r.includes('Duplicate'));
  const un = pal.filter((r) => r.includes('Untagged'));
  check(dup.length === 2, 'two rows for the duplicate HV-131', pal);
  check(un.length === 3, 'three untagged symbols (incl. the one placed earlier)', pal);
  await shot(page, 'tagging-01-tagcheck.png');
  await page.click('.pids-pal[data-palette="tagcheck"] tbody tr.sev-error');
  await sleep(150);
  check((await page.evaluate(() => window.app.selection.size)) === 1, 'row click selects the symbol');
  await page.click('.pids-pal[data-palette="tagcheck"] button:has-text("Auto-tag untagged")');
  await page.waitForFunction(() => !window.app.active, null, { timeout: 4000 });
  await sleep(600);
  const valves = await ents(page, "e.type==='insert'");
  const tags = valves.map(tagOf).sort();
  check(!tags.some((t) => /\?/.test(t ?? '?')), 'all symbols tagged', tags);
  check(tags.includes('HV-132') && tags.includes('FV-101'), 'auto-tag continues numbering per prefix (HV-132, FV-101)', tags);
  const pal2 = await page.$$eval('.pids-pal[data-palette="tagcheck"] tbody tr', (l) => l.map((r) => r.textContent));
  check(pal2.filter((r) => r.includes('Untagged')).length === 0, 'palette refreshed after auto-tag', pal2);

  console.log('RENUMBER');
  const hv = (await ents(page, "e.type==='insert' && e.block==='TST_GATE'")).map((e) => e.id);
  await select(hv);
  await start(page, 'RENUMBER');
  await type(page, 'HV');
  await type(page, '1');
  await type(page, '1');
  await type(page, 'C');
  await waitDone(page);
  const after = (await ents(page, "e.type==='insert' && e.block==='TST_GATE'")).sort((a, b) => a.p.x - b.p.x || b.p.y - a.p.y);
  check(JSON.stringify(after.map(tagOf)) === JSON.stringify(['HV-1', 'HV-2', 'HV-3', 'HV-4']), 'renumbered left to right', after.map((e) => [e.p, tagOf(e)]));
  check((await ents(page, "e.type==='insert' && e.block==='TST_CV'")).every((e) => tagOf(e) === 'FV-101'), 'prefix filter leaves FV alone');
  await start(page, 'RENUMBER');
  await type(page, '');
  await waitDone(page);
  check(true, 'RENUMBER with empty selection handled');

  console.log('AUTOTAG (Enter = all untagged, LOOP style)');
  await placeSymbol(page, 'TST_PT', { x: 120, y: 40 });
  await placeSymbol(page, 'TST_PT', { x: 60, y: 40 });
  await page.evaluate(() => window.app.clearSelection());
  await start(page, 'AUTOTAG');
  await type(page, '');
  await waitDone(page);
  const pts = (await ents(page, "e.type==='insert' && e.block==='TST_PT'")).sort((a, b) => a.p.x - b.p.x);
  check(JSON.stringify(pts.map((e) => e.attribs.find((a) => a.tag === 'LOOP')?.value)) === JSON.stringify(['101', '102']), 'loop numbers assigned in position order', pts.map((e) => e.attribs));

  await page.evaluate(() => window.app.clearSelection());
  await zoom(page, { minX: -20, minY: -40, maxX: 360, maxY: 170 });
  await shot(page, 'tagging-02-overview.png');
  await zoom(page, { minX: 280, minY: 20, maxX: 360, maxY: 160 });
  await shot(page, 'tagging-03-vertical-label.png');
} catch (e) {
  console.log('EXCEPTION', e);
  errors.push(String(e));
} finally {
  const f = summary(errors);
  await closeApp(browser);
  process.exit(f ? 1 : 0);
}
