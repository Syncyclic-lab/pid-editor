// Browser test: startup layers, PIDLAYERS, PIPE / PIPEMINOR / UTILITYLINE, SIGNAL types, port snap, ribbon.
//   node tests/pid-smart/e2e-lines.mjs
import { closeApp, openApp } from '../../scripts/e2e-helpers.mjs';
import { check, clickDialogButton, defineTestBlocks, ents, pick, placeSymbol, shot, sleep, start, summary, type, waitDialog, waitDone, waitInput, zoom } from './helpers.mjs';

const { browser, page, errors } = await openApp();
try {
  console.log('startup');
  const st = await page.evaluate(() => {
    const d = window.app.doc;
    return { layers: [...d.layers.keys()], canUndo: d.canUndo(), dirty: d.dirty };
  });
  for (const l of ['PROCESS', 'PROCESS-MINOR', 'UTILITY', 'SIGNAL', 'LINE-TAGS', 'REVISION']) check(st.layers.includes(l), `startup layer ${l}`);
  check(!st.canUndo, 'startup layers are not undoable', st);
  check(!st.dirty, 'startup layers do not dirty the drawing', st);

  console.log('ribbon');
  const rib = await page.evaluate(() => {
    const groups = [...document.querySelectorAll('.rgroup-label')].map((g) => g.textContent);
    const btns = [...document.querySelectorAll('.rbtn .lbl')].map((b) => b.textContent);
    return { groups, btns };
  });
  for (const g of ['Lines', 'Edit', 'Tagging', 'Revisions', 'Reports']) check(rib.groups.includes(g), `ribbon group ${g}`);
  for (const b of ['Process Pipe', 'Signal', 'Pneumatic', 'Break at Symbol', 'Line Jumps', 'Line Tag', 'Rev Cloud', 'Changes', 'P&ID Check', 'Line List', 'P&ID Layers'])
    check(rib.btns.includes(b), `ribbon button ${b}`);
  await page.keyboard.press('/');
  await page.click('.rtab:has-text("P&ID")');
  await sleep(100);
  await shot(page, 'lines-00-ribbon.png');
  await page.keyboard.press('Escape');

  console.log('NEW drawing keeps startup layers outside history');
  await page.evaluate(() => window.app.doc.tx('x', () => window.app.doc.add({ type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } })));
  await start(page, 'NEW');
  await sleep(300);
  if (await page.$('.dlg')) await page.click('.dlg-foot button.primary');
  await sleep(300);
  const afterNew = await page.evaluate(() => ({ n: window.app.doc.entities.size, layers: [...window.app.doc.layers.keys()], canUndo: window.app.doc.canUndo() }));
  check(afterNew.n === 0 && afterNew.layers.includes('PROCESS') && afterNew.layers.includes('SIGNAL') && !afterNew.canUndo, 'NEW creates standard layers, not undoable', afterNew);

  console.log('PIDLAYERS');
  await page.evaluate(() => window.app.doc.tx('del', () => window.app.doc.deleteLayer('UTILITY')));
  await start(page, 'PIDLAYERS');
  await type(page, '');
  await waitDone(page);
  check(await page.evaluate(() => window.app.doc.layers.has('UTILITY')), 'PIDLAYERS re-adds missing layer');

  console.log('PIPE (ortho forced, mid arrows, undo option, Esc keeps)');
  await page.evaluate(() => {
    window.app.setSetting('ortho', false);
    window.app.setSetting('polar', false);
    window.app.setSetting('osnap', true);
  });
  await zoom(page, { minX: -20, minY: -60, maxX: 420, maxY: 260 });
  await start(page, 'PIPE');
  const pr = await waitInput(page);
  check(/start point/i.test(pr.prompt), 'PIPE asks for start point', pr);
  check(await page.evaluate(() => window.app.settings.ortho), 'ortho forced on during PIPE');
  await pick(page, { x: 0, y: 0 });
  await pick(page, { x: 100, y: 13 });
  await pick(page, { x: 112, y: 80 });
  await pick(page, { x: 200, y: 95 });
  await type(page, 'U'); // undo last vertex
  await type(page, '');
  await waitDone(page);
  let pipes = await ents(page, "e.layer==='PROCESS'");
  check(pipes.length === 1, 'one polyline per run', pipes.length);
  const pp = pipes[0];
  check(pp?.type === 'polyline' && pp.pts.length === 3, 'run has 3 vertices after Undo', pp?.pts);
  check(Math.abs(pp.pts[1].y - pp.pts[0].y) < 1e-6 && Math.abs(pp.pts[2].x - pp.pts[1].x) < 1e-6, 'segments are orthogonal', pp.pts);
  check(pp.arrows?.mid === true, 'mid flow arrows on', pp.arrows);
  check(!(await page.evaluate(() => window.app.settings.ortho)), 'ortho restored after PIPE');
  check(await page.evaluate(() => { window.app.doc.undo(); const n = window.app.doc.entities.size; window.app.doc.redo(); return n === 0; }), 'whole run is one undo step');

  console.log('PIPE with Data / Arrows off / Close; Esc keeps drawn part');
  await start(page, 'PIPE');
  await type(page, 'D');
  await waitDialog(page);
  const inputs = await page.$$('.dlg input');
  await inputs[0].fill('3"-P-1002-A1A');
  await inputs[1].fill('P');
  await inputs[2].fill('3"');
  await inputs[3].fill('A1A');
  await clickDialogButton(page, 'Apply');
  await type(page, 'A'); // arrows off
  await type(page, '0,150');
  await type(page, '80,150');
  await type(page, '80,220');
  await type(page, '0,220');
  await type(page, 'C');
  await waitDone(page);
  pipes = await ents(page, "e.layer==='PROCESS' && e.closed");
  check(pipes.length === 1 && pipes[0].pts.length === 4, 'closed run', pipes[0]?.pts);
  check(pipes[0]?.data?.lineNumber === '3"-P-1002-A1A' && pipes[0]?.data?.size === '3"' && pipes[0]?.data?.spec === 'A1A', 'data stored on pipe', pipes[0]?.data);
  check(!pipes[0]?.arrows, 'arrows toggled off', pipes[0]?.arrows);
  // restore arrows for later commands
  await start(page, 'PIPE');
  await type(page, 'A');
  await type(page, '300,0');
  await type(page, '380,0');
  await page.keyboard.press('Escape');
  await waitDone(page);
  const esc = await ents(page, "e.layer==='PROCESS' && e.pts && e.pts[0].x===300");
  check(esc.length === 1 && esc[0].arrows?.mid, 'Esc keeps the drawn segment (arrows back on)', esc[0]);

  console.log('PIPEMINOR / UTILITYLINE');
  await start(page, 'PPM');
  await type(page, '0,-40');
  await type(page, '60,-40');
  await type(page, '');
  await waitDone(page);
  await start(page, 'UTIL');
  await type(page, '100,-40');
  await type(page, '160,-40');
  await type(page, '');
  await waitDone(page);
  check((await ents(page, "e.layer==='PROCESS-MINOR'")).length === 1, 'PIPEMINOR on PROCESS-MINOR');
  check((await ents(page, "e.layer==='UTILITY'")).length === 1, 'UTILITYLINE on UTILITY');

  console.log('SIGNAL types');
  await start(page, 'SIGNAL');
  await type(page, 'P');
  await type(page, '200,150');
  await type(page, '260,150');
  await type(page, 'H'); // switch type mid-run
  await type(page, '260,200');
  await type(page, '');
  await waitDone(page);
  let sig = await ents(page, "e.layer==='SIGNAL'");
  check(sig.length === 1 && sig[0].linetype === 'ISA_HYDRAULIC' && sig[0].pts.length === 3, 'SIGNAL polyline with hydraulic linetype', sig[0]);
  check(!sig[0]?.arrows, 'signals have no arrows by default');
  await start(page, 'SIG');
  await type(page, '200,120');
  await type(page, '300,120');
  await type(page, '');
  await waitDone(page);
  sig = await ents(page, "e.layer==='SIGNAL' && e.pts[0].y===120");
  check(sig[0]?.linetype === 'ISA_HYDRAULIC', 'SIGNAL remembers last type', sig[0]?.linetype);
  const types = [
    ['SIGELEC', 'ISA_ELECTRIC'],
    ['SIGPNEU', 'ISA_PNEUMATIC'],
    ['SIGCAP', 'ISA_CAPILLARY'],
    ['SIGSOFT', 'ISA_SOFTWARE'],
    ['SIGEM', 'ISA_EM_GUIDED'],
    ['SIGMECH', 'ISA_MECHANICAL'],
  ];
  let y = 100;
  for (const [cmd, lt] of types) {
    y -= 12;
    await start(page, cmd);
    await type(page, `320,${y}`);
    await type(page, `410,${y}`);
    await type(page, '');
    await waitDone(page);
    const e = (await ents(page, `e.layer==='SIGNAL' && e.pts[0].y===${y}`))[0];
    check(e?.linetype === lt, `${cmd} -> ${lt}`, e?.linetype);
  }
  const lts = await page.evaluate(() => [...window.app.doc.linetypes.keys()]);
  check(types.every(([, lt]) => lts.includes(lt)), 'ISA linetypes loaded into the drawing');

  console.log('degenerate input');
  await start(page, 'PIPE');
  await type(page, '');
  await waitDone(page);
  await start(page, 'PIPE');
  await type(page, '10,10');
  await type(page, '10,10');
  await type(page, '');
  await waitDone(page);
  check((await ents(page, "e.layer==='PROCESS' && e.pts && e.pts[0].x===10")).length === 0, 'single point / duplicate point creates nothing');

  console.log('port snap');
  await defineTestBlocks(page);
  await placeSymbol(page, 'TST_TANK', { x: 520, y: 100 });
  await zoom(page, { minX: 430, minY: 40, maxX: 640, maxY: 160 });
  await start(page, 'PIPE');
  await pick(page, { x: 535.6, y: 110.5 }); // near port (535,110)
  await type(page, '@60,0');
  await type(page, '');
  await waitDone(page);
  const fromPort = (await ents(page, "e.layer==='PROCESS' && e.pts && e.pts[0].x>500"))[0];
  check(fromPort && Math.abs(fromPort.pts[0].x - 535) < 1e-6 && Math.abs(fromPort.pts[0].y - 110) < 1e-6, 'pipe start snapped to equipment port', fromPort?.pts?.[0]);

  await zoom(page, { minX: -20, minY: -60, maxX: 640, maxY: 260 });
  await shot(page, 'lines-01-pipes-signals.png');
} catch (e) {
  console.log('EXCEPTION', e);
  errors.push(String(e));
} finally {
  const f = summary(errors);
  await closeApp(browser);
  process.exit(f ? 1 : 0);
}
