// Browser test: auto-baseline on import, BASELINE, CHANGES overlay + list, AUTOCLOUD, REVSET, REVMARK, REVLIST.
//   node tests/pid-smart/e2e-revisions.mjs
import { closeApp, openApp } from '../../scripts/e2e-helpers.mjs';
import { check, clickDialogButton, defineTestBlocks, ents, placeSymbol, shot, sleep, start, summary, type, waitDialog, waitDone, zoom } from './helpers.mjs';

const { browser, page, errors } = await openApp();
const add = (e) => page.evaluate((e) => window.app.doc.tx('add', () => window.app.doc.add(e).id), e);
const select = (ids) => page.evaluate((ids) => window.app.select(ids, false), ids);
const palRows = (id) => page.$$eval(`.pids-pal[data-palette="${id}"] tbody tr`, (l) => l.map((r) => ({ cls: r.className, text: [...r.children].map((c) => c.textContent) })));

try {
  await defineTestBlocks(page);
  await page.evaluate(() => window.app.setSetting('osnap', false));

  console.log('"client drawing" import -> automatic baseline');
  await page.evaluate(() => {
    const d = window.app.doc;
    d.tx('build', () => {
      d.add({ type: 'polyline', layer: 'PROCESS', pts: [{ x: 0, y: 0 }, { x: 300, y: 0 }], arrows: { mid: true } });
      d.add({ type: 'polyline', layer: 'PROCESS', pts: [{ x: 300, y: 0 }, { x: 300, y: 200 }] });
      d.add({ type: 'polyline', layer: 'PROCESS', pts: [{ x: 0, y: 200 }, { x: 200, y: 200 }] });
      d.add({ type: 'text', layer: 'LINE-TAGS', p: { x: 50, y: 2 }, text: '2"-P-1001-A1A', height: 2.5, rot: 0, align: 'center', valign: 'bottom' });
      d.add({ type: 'insert', layer: 'VALVES', block: 'TST_GATE', p: { x: 150, y: 0 }, sx: 1, sy: 1, rot: 0, attribs: [{ tag: 'TAG', value: 'HV-101', p: { x: 0, y: 4 }, height: 2.5, rot: 0, align: 'center', valign: 'bottom' }] });
    });
    const j = d.toJSON();
    j.info = { ...j.info, source: 'dxf', title: 'client' };
    d.load(j);
  });
  await page.waitForFunction(() => window.app.doc.assets.has('pid-smart:baseline'), null, { timeout: 4000 });
  const st = await page.evaluate(() => ({ canUndo: window.app.doc.canUndo(), dirty: window.app.doc.dirty }));
  check(!st.canUndo, 'auto baseline is not an undo step', st);

  console.log('edits');
  const ids = await page.evaluate(() => [...window.app.doc.entities.values()].map((e) => ({ id: e.id, type: e.type, y: e.pts?.[0]?.y, x: e.p?.x })));
  const valve = ids.find((e) => e.type === 'insert');
  const topPipe = ids.find((e) => e.type === 'polyline' && e.y === 200);
  await page.evaluate((id) => window.app.doc.tx('move', () => window.app.doc.modify(id, (e) => void (e.p = { x: 160, y: 0 }))), valve.id);
  await page.evaluate((id) => window.app.doc.tx('del', () => window.app.doc.remove(id)), topPipe.id);
  const newPipe = await add({ type: 'polyline', layer: 'PROCESS', pts: [{ x: 300, y: 100 }, { x: 420, y: 100 }] });
  await placeSymbol(page, 'TST_PT', { x: 432, y: 112 }, 0, { LOOP: '201' });

  console.log('CHANGES');
  await start(page, 'CHANGES');
  await waitDone(page);
  await sleep(150);
  let rows = await palRows('changes');
  const kinds = rows.map((r) => r.text[0]).sort();
  check(JSON.stringify(kinds) === JSON.stringify(['Added', 'Added', 'Deleted', 'Modified']), 'change list: 2 added, 1 modified, 1 deleted', rows);
  check(rows.some((r) => r.cls.includes('chg-deleted')) && rows.some((r) => r.cls.includes('chg-added')), 'rows styled per change type');
  const sub = await page.textContent('.pids-pal[data-palette="changes"] .pids-pal-sub');
  check(/\+2 added/.test(sub) && /1 modified/.test(sub) && /1 deleted/.test(sub), 'summary line', sub);
  await zoom(page, { minX: -20, minY: -40, maxX: 470, maxY: 230 });
  await shot(page, 'rev-01-changes-overlay.png');
  await page.click('.pids-pal[data-palette="changes"] tbody tr.chg-deleted');
  await sleep(200);
  const vb = await page.evaluate(() => window.app.view.visibleBBox());
  check(vb.minX < 100 && vb.maxX > 100 && vb.minY < 200 && vb.maxY > 200, 'clicking a deleted row zooms to the ghost', vb);
  await shot(page, 'rev-02-zoom-deleted.png');

  console.log('live update while the list is open');
  await page.evaluate((id) => window.app.doc.tx('del', () => window.app.doc.remove(id)), newPipe);
  await sleep(500);
  rows = await palRows('changes');
  check(rows.filter((r) => r.text[0] === 'Added').length === 1, 'list refreshes after an edit', rows);
  await page.evaluate(() => window.app.doc.undo());
  await sleep(400);

  console.log('AUTOCLOUD');
  await zoom(page, { minX: -20, minY: -40, maxX: 470, maxY: 230 });
  await start(page, 'AUTOCLOUD');
  await waitDone(page);
  let clouds = await ents(page, 'e.cloud === true');
  const deltas = await ents(page, "e.type==='insert' && (e.block==='PIDS_REVDELTA' || e.block==='PID_REV_DELTA')");
  check(clouds.length === 3, '3 clusters clouded (valve, deleted pipe, new pipe + instrument)', clouds.map((c) => c.pts.length));
  check(deltas.length === clouds.length && deltas.every((d) => d.attribs.find((a) => a.tag === 'REV')?.value === '1'), 'one delta per cloud with REV=1', deltas.map((d) => d.attribs));
  check(clouds.every((c) => c.layer === 'REVISION' && c.closed && c.bulges?.every((b) => b > 0) && c.data?.rev === '1'), 'clouds: REVISION layer, closed, bulged, rev data');
  await shot(page, 'rev-03-autocloud.png');
  const undoOne = await page.evaluate(() => {
    const d = window.app.doc;
    d.undo();
    const n = [...d.entities.values()].filter((e) => e.cloud || e.layer === 'REVISION').length;
    d.redo();
    return n;
  });
  check(undoOne === 0, 'AUTOCLOUD is a single undo step');
  await start(page, 'AC');
  await waitDone(page);
  clouds = await ents(page, 'e.cloud === true');
  check(clouds.length === 3, 'running AUTOCLOUD again adds nothing (already clouded)', clouds.length);
  rows = await palRows('changes');
  check(!rows.some((r) => /Cloud|Block Reference/.test(r.text[1]) && /REVISION/.test(r.text[2])), 'revision marks are not listed as changes', rows);

  console.log('REVSET');
  await start(page, 'REVSET');
  await type(page, 'NE');
  await type(page, 'Issued for construction');
  await waitDone(page);
  let rv = await page.evaluate(() => ({ rev: window.app.doc.settings.revision, log: JSON.parse(window.app.doc.info.props?.['pid.revlog'] ?? '[]') }));
  check(rv.rev === '2' && rv.log.some((l) => l.rev === '2' && l.desc === 'Issued for construction'), 'NExt -> revision 2 with description', rv);
  await start(page, 'REV');
  await type(page, 'D');
  await type(page, '');
  await waitDone(page);
  rv = await page.evaluate(() => window.app.doc.settings.revision);
  check(rv === 'D', 'a single letter sets that revision (D is not the Details keyword)', rv);
  await start(page, 'REVSET');
  await type(page, '2');
  await type(page, '');
  await waitDone(page);
  await start(page, 'REVSET');
  await type(page, 'DE');
  await waitDialog(page);
  const dlgDesc = await page.inputValue('.dlg [data-k="desc"]');
  await page.fill('.dlg [data-k="by"]', 'KS');
  await clickDialogButton(page, 'OK');
  await waitDone(page);
  rv = await page.evaluate(() => ({ rev: window.app.doc.settings.revision, log: JSON.parse(window.app.doc.info.props?.['pid.revlog'] ?? '[]') }));
  const r2 = rv.log.find((l) => l.rev === '2');
  check(dlgDesc === 'Issued for construction', 'DEtails dialog pre-filled with the current revision', dlgDesc);
  check(rv.rev === '2' && r2?.by === 'KS' && r2?.desc === 'Issued for construction', 'DEtails edits the current revision entry (description kept)', rv);

  console.log('REVMARK');
  const vId = (await ents(page, "e.type==='insert' && e.block==='TST_GATE'"))[0].id;
  await select([vId]);
  await start(page, 'REVMARK');
  await type(page, '190,30');
  await waitDone(page);
  const rc = (await ents(page, "e.cloud === true && e.data && e.data.rev==='2'"))[0];
  const rd = (await ents(page, "e.type==='insert' && e.block==='PIDS_REVDELTA' && e.data && e.data.rev==='2'"))[0];
  const xs = rc?.pts.map((p) => p.x) ?? [];
  check(rc && Math.min(...xs) < 156 && Math.max(...xs) > 164, 'cloud encloses the selected valve (+ margin)', rc && [Math.min(...xs), Math.max(...xs)]);
  check(rd && rd.p.x === 190 && rd.p.y === 30 && rd.attribs.find((a) => a.tag === 'REV')?.value === '2', 'delta at the picked point with REV=2', rd);
  await select([newPipe]);
  await start(page, 'RM');
  await type(page, '');
  await waitDone(page);
  const autoDelta = await ents(page, "e.type==='insert' && e.block==='PIDS_REVDELTA' && e.data && e.data.rev==='2'");
  check(autoDelta.length === 2 && autoDelta.some((d) => d.p.x > 420), 'Enter places the delta at the cloud corner', autoDelta.map((d) => d.p));
  await start(page, 'REVMARK');
  await type(page, '');
  await waitDone(page);
  check(true, 'REVMARK with empty selection handled');

  console.log('REVLIST');
  await start(page, 'REVLIST');
  await waitDone(page);
  await sleep(100);
  const rl = await palRows('revlist');
  check(rl.some((r) => r.text[0] === '2' && r.text[3] === 'KS'), 'history row for rev 2', rl);
  check(rl.filter((r) => r.text[1] === 'Cloud').length === 5 && rl.filter((r) => r.text[1] === 'Delta').length === 5, 'all clouds and deltas listed', rl);
  await shot(page, 'rev-04-revlist.png');

  console.log('BASELINE replace / CHANGES toggle');
  await start(page, 'BASELINE');
  await type(page, 'R');
  await waitDone(page);
  await sleep(400);
  rows = await palRows('changes');
  check(rows.length === 0, 'new baseline -> no changes listed', rows);
  await start(page, 'CHANGES');
  await waitDone(page);
  check(!(await page.$('.pids-pal[data-palette="changes"]')), 'CHANGES toggles the highlight and list off');
  await start(page, 'BASELINE');
  await type(page, 'C');
  await waitDone(page);
  check(!(await page.evaluate(() => window.app.doc.assets.has('pid-smart:baseline'))), 'BASELINE Clear removes it');
  await start(page, 'AUTOCLOUD');
  await waitDone(page);
  check(true, 'AUTOCLOUD without baseline handled');
  await start(page, 'CHANGES');
  await type(page, 'N');
  await waitDone(page);
  check(!(await page.$('.pids-pal[data-palette="changes"]')), 'CHANGES without baseline: No -> nothing happens');

  await page.evaluate(() => window.app.clearSelection());
  await zoom(page, { minX: -20, minY: -40, maxX: 470, maxY: 230 });
  await shot(page, 'rev-05-final.png');
} catch (e) {
  console.log('EXCEPTION', e);
  errors.push(String(e));
} finally {
  const f = summary(errors);
  await closeApp(browser);
  process.exit(f ? 1 : 0);
}
