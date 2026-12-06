// Browser test: inline symbol breaks (symbol-inserted), BREAKATSYMBOL, HEAL, LINEJUMP.
//   node tests/pid-smart/e2e-inline.mjs
import { closeApp, openApp } from '../../scripts/e2e-helpers.mjs';
import { check, defineTestBlocks, ents, placeSymbol, shot, start, summary, type, waitDone, zoom } from './helpers.mjs';

const { browser, page, errors } = await openApp();
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const add = (e) => page.evaluate((e) => window.app.doc.tx('add', () => window.app.doc.add(e).id), e);
const get = (id) => page.evaluate((id) => window.app.doc.get(id) ?? null, id);
const select = (ids) => page.evaluate((ids) => window.app.select(ids, false), ids);
const pathLen = (e) => {
  const pts = e.type === 'line' ? [e.p1, e.p2] : e.pts;
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return l;
};

try {
  await defineTestBlocks(page);
  await page.evaluate(() => window.app.setSetting('osnap', false));

  console.log('auto break on symbol-inserted (polyline with arrows + data)');
  await start(page, 'PIPE');
  await type(page, '0,0');
  await type(page, '200,0');
  await type(page, '200,100');
  await type(page, '');
  await waitDone(page);
  const pipeId = (await ents(page, "e.layer==='PROCESS'"))[0].id;
  await page.evaluate((id) => window.app.doc.tx('data', () => window.app.doc.modify(id, (e) => void (e.data = { lineNumber: '4"-P-2001-A1A', service: 'P' }))), pipeId);
  const gateId = await placeSymbol(page, 'TST_GATE', { x: 100, y: 0 }, 0, { TAG: 'HV-101' });
  let pp = await ents(page, "e.layer==='PROCESS'");
  check(pp.length === 2, 'pipe split in two', pp.length);
  const a = pp.find((e) => e.id === pipeId);
  const b = pp.find((e) => e.id !== pipeId);
  check(a && near(a.pts.at(-1).x, 96) && near(a.pts[0].x, 0), 'first piece ends at gap start (x=96)', a?.pts);
  check(b && near(b.pts[0].x, 104) && b.pts.length === 3, 'second piece starts at gap end (x=104) and keeps the bend', b?.pts);
  check(a?.arrows?.mid && b?.arrows?.mid, 'mid arrows kept on both pieces');
  check(a?.data?.lineNumber === '4"-P-2001-A1A' && b?.data?.lineNumber === '4"-P-2001-A1A', 'line data kept on both pieces');
  check(a?.layer === 'PROCESS' && b?.layer === 'PROCESS', 'layer kept');
  const undo1 = await page.evaluate(() => {
    const d = window.app.doc;
    d.undo();
    const r = { n: d.entities.size, pts: [...d.entities.values()][0]?.pts?.length };
    d.redo();
    return r;
  });
  check(undo1.n === 1 && undo1.pts === 3, 'one undo removes the symbol AND restores the pipe', undo1);

  console.log('vertical segment, rotated symbol, non-parallel symbol');
  await placeSymbol(page, 'TST_CV', { x: 200, y: 50 }, Math.PI / 2, { TAG: 'FV-101' });
  pp = await ents(page, "e.layer==='PROCESS'");
  check(pp.length === 3, 'rotated inline symbol breaks the vertical leg', pp.map((e) => e.pts));
  const vert = pp.filter((e) => e.pts.some((p) => near(p.x, 200) && near(p.y, 54)) || e.pts.some((p) => near(p.x, 200) && near(p.y, 46)));
  check(vert.length === 2, 'gap from y=46 to y=54', vert.map((e) => e.pts));
  await placeSymbol(page, 'TST_GATE', { x: 200, y: 20 }, 0);
  check((await ents(page, "e.layer==='PROCESS'")).length === 3, 'symbol across the pipe (not parallel) does not break it');
  await page.evaluate(() => window.app.doc.undo());

  console.log('line entity with symbol scale 2');
  await page.evaluate(() => window.app.doc.tx('s', () => window.app.doc.setSettings({ symbolScale: 2 })));
  const lineId = await add({ type: 'line', layer: 'PROCESS', p1: { x: 0, y: -50 }, p2: { x: 100, y: -50 } });
  const g2 = await placeSymbol(page, 'TST_GATE', { x: 50, y: -50 });
  const lines = await ents(page, "e.type==='line' && e.layer==='PROCESS'");
  check(lines.length === 2, 'line split into two lines', lines);
  check(lines.some((l) => l.id === lineId && near(l.p2.x, 42)) && lines.some((l) => near(l.p1.x, 58)), 'gap scaled by insert scale (16 units)', lines.map((l) => [l.p1, l.p2]));
  await page.evaluate(() => window.app.doc.tx('s', () => window.app.doc.setSettings({ symbolScale: 1 })));

  console.log('prefers PROCESS over an overlapping signal line');
  const sigId = await add({ type: 'line', layer: 'SIGNAL', linetype: 'ISA_ELECTRIC', p1: { x: 300, y: 0 }, p2: { x: 400, y: 0 } });
  const procId = await add({ type: 'line', layer: 'PROCESS', p1: { x: 300, y: 0.3 }, p2: { x: 400, y: 0.3 } });
  await placeSymbol(page, 'TST_GATE', { x: 350, y: 0.1 });
  check((await get(sigId))?.p2?.x === 400, 'signal line untouched');
  check(near((await get(procId))?.p2?.x, 346, 0.2), 'process line broken', await get(procId));

  console.log('BREAKATSYMBOL');
  const l3 = await add({ type: 'line', layer: 'PROCESS', p1: { x: 300, y: 50 }, p2: { x: 400, y: 50 } });
  const s3 = await add({ type: 'insert', layer: 'VALVES', block: 'TST_GATE', p: { x: 350, y: 50 }, sx: 1, sy: 1, rot: 0, attribs: [] });
  await select([s3]);
  await start(page, 'BREAKATSYMBOL');
  await waitDone(page);
  check(near((await get(l3)).p2.x, 346), 'BREAKATSYMBOL cuts the gap', await get(l3));
  await select([s3]);
  await start(page, 'BAS');
  await waitDone(page);
  check((await ents(page, "e.layer==='PROCESS' && e.type==='line' && e.p1.y===50")).length === 2, 'running it again does not cut more');
  await start(page, 'BREAKATSYMBOL');
  await type(page, '');
  await waitDone(page);
  check(true, 'empty selection handled');

  console.log('HEAL');
  const before = pathLen({ type: 'polyline', pts: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }] });
  await select([gateId]);
  await start(page, 'HEAL');
  await waitDone(page);
  pp = await ents(page, "e.layer==='PROCESS' && e.type==='polyline'");
  const healed = pp.find((e) => e.id === pipeId);
  check(!(await get(gateId)), 'symbol erased');
  check(healed && healed.pts.length === 3 && near(healed.pts[1].x, 200) && near(healed.pts[0].x, 0), 'pieces rejoined (collinear seam removed)', healed?.pts);
  check(healed?.arrows?.mid && healed?.data?.lineNumber === '4"-P-2001-A1A', 'arrows / data kept after heal', healed);
  const fv = (await ents(page, "e.type==='insert' && e.block==='TST_CV'"))[0];
  await select([fv.id]);
  await start(page, 'HEALPIPE');
  await waitDone(page);
  pp = await ents(page, "e.layer==='PROCESS' && e.type==='polyline'");
  check(pp.length === 1 && near(pathLen(pp[0]), before), 'second heal restores the full run length', pp.map((e) => [e.pts, pathLen(e)]));
  const g2e = await get(g2);
  await select([g2]);
  await start(page, 'HEAL');
  await waitDone(page);
  const l2 = await ents(page, "e.layer==='PROCESS' && e.type==='line' && e.p1.y===-50");
  check(g2e && l2.length === 1 && near(l2[0].p1.x, 0) && near(l2[0].p2.x, 100), 'healed back to a single line', l2);

  console.log('HEAL a loop opened by a symbol');
  const loop = await add({ type: 'polyline', layer: 'PROCESS', closed: true, pts: [{ x: 500, y: 0 }, { x: 600, y: 0 }, { x: 600, y: 60 }, { x: 500, y: 60 }] });
  const ls = await placeSymbol(page, 'TST_GATE', { x: 550, y: 60 });
  const opened = await get(loop);
  check(opened && !opened.closed && opened.pts.length >= 5, 'closed loop opened at the symbol', opened?.pts);
  await select([ls]);
  await start(page, 'HEAL');
  await waitDone(page);
  const reclosed = await get(loop);
  check(reclosed?.closed === true && near(pathLen({ pts: [...reclosed.pts, reclosed.pts[0]] }), 320), 'loop closed again', reclosed);

  console.log('LINEJUMP');
  const h1 = await add({ type: 'line', layer: 'PROCESS', p1: { x: 0, y: 300 }, p2: { x: 200, y: 300 } });
  await add({ type: 'line', layer: 'SIGNAL', linetype: 'ISA_ELECTRIC', p1: { x: 100, y: 250 }, p2: { x: 100, y: 350 } });
  await add({ type: 'line', layer: 'PROCESS', p1: { x: 50, y: 300 }, p2: { x: 50, y: 350 } }); // tee: no jump
  await add({ type: 'line', layer: 'PROCESS-MINOR', p1: { x: 199.2, y: 250 }, p2: { x: 199.2, y: 350 } }); // too close to the end: skipped
  await select([h1]);
  await start(page, 'LINEJUMP');
  await type(page, '');
  await waitDone(page);
  const hopped = await get(h1);
  const nb = (hopped.bulges ?? []).filter((b) => Math.abs(b) > 1e-9);
  check(hopped.type === 'polyline' && nb.length === 1, 'one arc hop added (tee ignored, end crossing skipped)', hopped);
  const hopIdx = (hopped.bulges ?? []).findIndex((b) => Math.abs(b) > 1e-9);
  check(hopIdx >= 0 && near(hopped.pts[hopIdx].x, 98.5) && near(hopped.pts[hopIdx + 1].x, 101.5), 'hop spans 2 x 1.5 mm around the crossing', hopped.pts);
  await select([h1]);
  await start(page, 'LJ');
  await type(page, '');
  await waitDone(page);
  check(JSON.stringify(await get(h1)) === JSON.stringify(hopped), 'LINEJUMP is idempotent');

  const h2 = await add({ type: 'polyline', layer: 'PROCESS', pts: [{ x: 0, y: 400 }, { x: 200, y: 400 }], arrows: { mid: true } });
  await add({ type: 'line', layer: 'UTILITY', p1: { x: 150, y: 380 }, p2: { x: 150, y: 420 } });
  await select([h2]);
  await start(page, 'JUMP');
  await type(page, 'S');
  await type(page, '3');
  await type(page, 'G');
  await waitDone(page);
  const gapped = await ents(page, "e.layer==='PROCESS' && e.pts && e.pts[0].y===400 || (e.layer==='PROCESS' && e.pts && e.pts.at(-1).y===400)");
  check(gapped.length === 2 && gapped.some((e) => near(e.pts.at(-1).x, 147)) && gapped.some((e) => near(e.pts[0].x, 153)), 'Gap style with size 3 cuts 6 units', gapped.map((e) => e.pts));
  await select([h2]);
  await start(page, 'LINEJUMP');
  await page.keyboard.press('Escape');
  await waitDone(page);
  check(true, 'Esc at the keyword prompt cancels cleanly');
  await page.evaluate(() => window.app.setSetting('osnap', true));

  await zoom(page, { minX: -10, minY: -70, maxX: 620, maxY: 430 });
  await shot(page, 'inline-01-overview.png');
  await zoom(page, { minX: 60, minY: 270, maxX: 140, maxY: 330 });
  await shot(page, 'inline-02-hop.png');
  await zoom(page, { minX: 290, minY: -30, maxX: 410, maxY: 70 });
  await shot(page, 'inline-03-breaks.png');
} catch (e) {
  console.log('EXCEPTION', e);
  errors.push(String(e));
} finally {
  const f = summary(errors);
  await closeApp(browser);
  process.exit(f ? 1 : 0);
}
