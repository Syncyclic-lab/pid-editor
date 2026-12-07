// Browser test for the modify commands. Run: node tests/modify/e2e-modify.mjs
// (dev server at APP_URL or http://localhost:5173/). Screenshots go to SHOT_DIR.
import { closeApp, openApp, runCommand, worldToClient } from '../../scripts/e2e-helpers.mjs';

const SHOT_DIR = process.env.SHOT_DIR ?? 'C:/Users/Kyle/AppData/Local/Temp/claude/s/100677057088/scratchpad/modify';
const { browser, page, errors } = await openApp();
let failures = 0;
const results = [];

function check(name, cond, info = '') {
  const line = `${cond ? 'PASS' : 'FAIL'} ${name}${cond ? '' : ' :: ' + info}`;
  results.push(line);
  if (process.env.VERBOSE) console.log(line);
  if (!cond) failures++;
}

const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const nearPt = (p, x, y, eps = 1e-6) => p && near(p.x, x, eps) && near(p.y, y, eps);

/** Fresh drawing with the given entities; returns their ids. */
async function setup(ents, view = { minX: -100, minY: -100, maxX: 300, maxY: 200 }) {
  return page.evaluate(
    ({ ents, view }) => {
      const app = window.app;
      app.doc.newDrawing();
      const ids = app.doc.tx('setup', () => ents.map((e) => app.doc.add(e).id));
      app.view.fit(view, 0.02, false);
      app.renderer.requestRender();
      return ids;
    },
    { ents, view },
  );
}

const all = () => page.evaluate(() => window.app.doc.sorted().map((e) => JSON.parse(JSON.stringify(e))));
const get = (id) => page.evaluate((id) => JSON.parse(JSON.stringify(window.app.doc.get(id) ?? null)), id);
const select = (ids) => page.evaluate((ids) => window.app.select(ids, false), ids);

/**
 * Drive a command with mixed steps: strings are typed into the command line ('' = Enter),
 * {click:{x,y}, shift?} clicks a world point, {dialog:'ok'} presses the dialog's primary button.
 */
async function drive(name, steps, timeoutMs = 6000) {
  await page.evaluate((name) => {
    window.__done = false;
    window.app.run(name).then(() => (window.__done = true));
  }, name);
  for (const st of steps) {
    await page.waitForTimeout(30);
    if (typeof st === 'object' && st.dialog) {
      await page.waitForSelector('.dlg-foot button.primary', { timeout: 3000 }).catch(() => null);
      const btn = await page.$('.dlg-foot button.primary');
      if (btn) await btn.click();
      else results.push('WARN dialog button not found');
      continue;
    }
    await page.waitForFunction(() => !!window.app.input.pending || window.__done, null, { timeout: 3000 }).catch(() => null);
    if (await page.evaluate(() => window.__done)) break;
    if (typeof st === 'string') await page.evaluate((t) => window.app.input.submitText(t), st);
    else if (st.click) {
      const c = await worldToClient(page, st.click);
      await page.mouse.move(c.x - 3, c.y - 2);
      await page.mouse.move(c.x, c.y);
      if (st.shift) await page.keyboard.down('Shift');
      await page.mouse.click(c.x, c.y);
      if (st.shift) await page.keyboard.up('Shift');
    } else if (st.hover) {
      const c = await worldToClient(page, st.hover);
      await page.mouse.move(c.x, c.y);
    }
  }
  const ok = await page.waitForFunction(() => window.__done, null, { timeout: timeoutMs }).then(() => true).catch(() => false);
  if (!ok) {
    await page.evaluate(() => window.app.cancel());
    await page.waitForTimeout(50);
  }
  return ok;
}

const L = (x1, y1, x2, y2, extra = {}) => ({ type: 'line', layer: '0', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 }, ...extra });
const PL = (pts, closed = false, extra = {}) => ({ type: 'polyline', layer: '0', pts: pts.map(([x, y]) => ({ x, y })), closed, ...extra });

// ---------------------------------------------------------------- module loaded
const cmds = await page.evaluate(() =>
  ['MOVE', 'COPY', 'ROTATE', 'SCALE', 'MIRROR', 'OFFSET', 'TRIM', 'EXTEND', 'BREAK', 'BREAKATPOINT', 'JOIN', 'EXPLODE', 'STRETCH', 'ARRAY', 'ARRAYRECT', 'ARRAYPOLAR', 'FILLET', 'CHAMFER', 'LENGTHEN', 'ALIGN', 'MATCHPROP', 'PEDIT', 'REVERSE', 'DIVIDE', 'MEASURE', 'OVERKILL', 'LAYMCH', 'M', 'CO', 'CP', 'RO', 'SC', 'MI', 'O', 'TR', 'EX', 'BR', 'J', 'X', 'S', 'AR', 'F', 'CHA', 'LEN', 'AL', 'MA', 'PE', 'DIV', 'ME'].filter((n) => !window.app.commands.get(n)),
);
check('all commands registered', cmds.length === 0, cmds.join(','));
const ribbon = await page.evaluate(() => document.querySelectorAll('[data-cmd]').length);
results.push(`INFO ribbon buttons with data-cmd: ${ribbon}`);

// ---------------------------------------------------------------- MOVE / COPY / ROTATE / SCALE / MIRROR
{
  const [a] = await setup([L(0, 0, 100, 0)]);
  await select([a]);
  await runCommand(page, 'MOVE', ['0,0', '50,50']);
  let e = await get(a);
  check('MOVE base/second', nearPt(e.p1, 50, 50) && nearPt(e.p2, 150, 50), JSON.stringify(e));
  await select([a]);
  await runCommand(page, 'M', ['D', '10,-50']);
  e = await get(a);
  check('MOVE displacement', nearPt(e.p1, 60, 0), JSON.stringify(e));
  const undoLabel = await page.evaluate(() => window.app.doc.undoLabel());
  check('MOVE one undo step', undoLabel === 'Move', undoLabel);
}
{
  const [a] = await setup([L(0, 0, 100, 0)]);
  await select([a]);
  await runCommand(page, 'COPY', ['0,0', '0,10', '0,20', 'U', '0,30', '']);
  const es = await all();
  check('COPY multiple + undo', es.length === 3 && es.some((e) => nearPt(e.p1, 0, 30)) && !es.some((e) => nearPt(e.p1, 0, 20)), es.map((e) => JSON.stringify(e.p1)).join(' '));
  await page.evaluate(() => window.app.doc.undo());
  check('COPY single undo group', (await all()).length === 1);
}
{
  const [a] = await setup([L(0, 0, 100, 0)]);
  await select([a]);
  await runCommand(page, 'ROTATE', ['0,0', '90']);
  let e = await get(a);
  check('ROTATE 90', nearPt(e.p2, 0, 100), JSON.stringify(e));
  await select([a]);
  await runCommand(page, 'RO', ['0,0', 'C', 'R', '90', '45']);
  const es = await all();
  check('ROTATE copy+reference', es.length === 2 && es.some((x) => nearPt(x.p2, 70.7106781, 70.7106781, 1e-5)), es.map((x) => JSON.stringify(x.p2)).join(' '));
}
{
  const [a, c] = await setup([L(0, 0, 100, 0), { type: 'circle', layer: '0', c: { x: 50, y: 50 }, r: 10 }]);
  await select([a, c]);
  await runCommand(page, 'SCALE', ['0,0', '2']);
  const e = await get(a);
  const ci = await get(c);
  check('SCALE factor', nearPt(e.p2, 200, 0) && near(ci.r, 20) && nearPt(ci.c, 100, 100), JSON.stringify([e, ci]));
  await select([a]);
  await runCommand(page, 'SC', ['0,0', 'R', '200', '50']);
  check('SCALE reference', nearPt((await get(a)).p2, 50, 0));
}
{
  const [a, t] = await setup([L(10, 0, 50, 20), { type: 'text', layer: '0', p: { x: 10, y: 30 }, text: 'ABC', height: 5, rot: 0, align: 'left', valign: 'baseline' }]);
  await select([a, t]);
  await runCommand(page, 'MIRROR', ['0,0', '0,10', '']);
  const es = await all();
  const m = es.find((e) => e.type === 'line' && e.id !== a);
  const mt = es.find((e) => e.type === 'text' && e.id !== t);
  check('MIRROR keep source', es.length === 4 && nearPt(m?.p1, -10, 0) && nearPt(m?.p2, -50, 20), JSON.stringify(m));
  check('MIRROR text readable', mt && Math.abs(Math.cos(mt.rot) - 1) < 1e-9, JSON.stringify(mt));
  await select([a]);
  await runCommand(page, 'MI', ['0,0', '10,0', 'Y']);
  const es2 = await all();
  check('MIRROR erase source', es2.length === 4 && nearPt((await get(a))?.p2, 50, -20), JSON.stringify(await get(a)));
}

// ---------------------------------------------------------------- OFFSET
{
  const [a, p] = await setup([L(0, 0, 100, 0), PL([[0, 50], [100, 50], [100, 120]], false, { bulges: [0, 0.4142135, 0] })]);
  await drive('OFFSET', ['10', { click: { x: 50, y: 0 } }, { click: { x: 50, y: 20 } }, { click: { x: 40, y: 50 } }, { click: { x: 40, y: 40 } }, '']);
  const es = await all();
  const ol = es.find((e) => e.type === 'line' && e.id !== a);
  check('OFFSET line', ol && nearPt(ol.p1, 0, 10) && nearPt(ol.p2, 100, 10), JSON.stringify(ol));
  const op = es.find((e) => e.type === 'polyline' && e.id !== p);
  check('OFFSET polyline (outside of corner -> miter)', op && op.pts.length === 3 && nearPt(op.pts[0], 0, 40) && near(op.pts[1].y, 40) && op.pts[1].x > 100 && op.pts[1].x < 110 && Math.abs(op.bulges?.[1] ?? 0) > 0.1, JSON.stringify(op));
}
{
  const [c] = await setup([{ type: 'circle', layer: '0', c: { x: 0, y: 0 }, r: 30 }]);
  await drive('O', ['T', { click: { x: 30, y: 0 } }, { click: { x: 45, y: 0 } }, '']);
  const es = await all();
  check('OFFSET through circle', es.length === 2 && es.some((e) => e.id !== c && near(e.r, 45, 1e-3)), JSON.stringify(es.map((e) => e.r)));
}

// ---------------------------------------------------------------- TRIM / EXTEND
{
  const [h, v, h2] = await setup([L(0, 0, 100, 0), L(50, -50, 50, 50), L(0, 30, 30, 30)]);
  await drive('TRIM', [{ click: { x: 80, y: 0 } }, { click: { x: 25, y: 30 }, shift: true }, '']);
  const eh = await get(h);
  check('TRIM quick pick', eh && nearPt(eh.p1, 0, 0) && nearPt(eh.p2, 50, 0), JSON.stringify(eh));
  const eh2 = await get(h2);
  check('TRIM shift-pick extends', eh2 && nearPt(eh2.p2, 50, 30), JSON.stringify(eh2));
  void v;
}
{
  // fence trim of three parallel lines by one cutting line
  const ids = await setup([L(0, 0, 100, 0), L(0, 10, 100, 10), L(0, 20, 100, 20), L(50, -10, 50, 30)]);
  await drive('TR', [{ click: { x: 80, y: 25 } }, { click: { x: 80, y: -5 } }, '', '']);
  const es = await Promise.all(ids.slice(0, 3).map(get));
  check('TRIM fence', es.every((e) => e && near(Math.max(e.p1.x, e.p2.x), 50)), JSON.stringify(es.map((e) => e && [e.p1.x, e.p2.x])));
}
{
  // polyline with bulge trimmed by a vertical line, circle trimmed into an arc
  const [pl, , ci] = await setup([
    PL([[0, 0], [60, 0], [100, 40]], false, { bulges: [0, 0.4, 0] }),
    L(30, -20, 30, 100),
    { type: 'circle', layer: '0', c: { x: 30, y: 60 }, r: 20 },
  ]);
  await drive('TRIM', [{ click: { x: 10, y: 0 } }, { click: { x: 50, y: 60 } }, '']);
  const ep = await get(pl);
  check('TRIM polyline start piece', ep && nearPt(ep.pts[0], 30, 0) && ep.pts.length === 3 && Math.abs(ep.bulges?.[1] ?? 0) > 0.1, JSON.stringify(ep));
  const ec = (await all()).find((e) => e.type === 'arc'); void ci;
  check('TRIM circle -> arc (left half kept)', ec && near(ec.r, 20) && Math.cos((ec.a0 + ((ec.a1 - ec.a0 + 4 * Math.PI) % (2 * Math.PI)) / 2)) < -0.9, JSON.stringify(ec));
}
{
  const [a] = await setup([L(0, 0, 30, 0), L(80, -40, 80, 40)]);
  await drive('EX', [{ click: { x: 20, y: 0 } }, '']);
  const e = await get(a);
  check('EXTEND line to boundary', e && nearPt(e.p2, 80, 0), JSON.stringify(e));
}

// ---------------------------------------------------------------- FILLET / CHAMFER
{
  const [a, b] = await setup([L(0, 0, 80, 0), L(100, 20, 100, 100)]);
  await drive('FILLET', ['R', '10', { click: { x: 40, y: 0 } }, { click: { x: 100, y: 60 } }]);
  const es = await all();
  const arc = es.find((e) => e.type === 'arc');
  const ea = await get(a);
  const eb = await get(b);
  check('FILLET lines radius 10', arc && near(arc.r, 10) && nearPt(ea.p2, 90, 0) && nearPt(eb.p1, 100, 10), JSON.stringify({ arc, ea, eb }));
}
{
  const [p] = await setup([PL([[0, 0], [100, 0], [100, 80], [0, 80]], true)]);
  await drive('F', ['R', '10', 'P', { click: { x: 50, y: 0 } }]);
  const e = await get(p);
  check('FILLET polyline option', e && e.pts.length === 8 && (e.bulges ?? []).filter((x) => Math.abs(x) > 0.1).length === 4, JSON.stringify(e));
}
{
  const [a, b] = await setup([L(0, 0, 100, 0), L(100, 0, 100, 100)]);
  await drive('CHAMFER', ['D', '10', '20', { click: { x: 50, y: 0 } }, { click: { x: 100, y: 50 } }]);
  const es = await all();
  const ea = await get(a);
  const eb = await get(b);
  check('CHAMFER distances', es.length === 3 && nearPt(ea.p2, 90, 0) && nearPt(eb.p1, 100, 20), JSON.stringify({ ea, eb }));
}

// ---------------------------------------------------------------- BREAK / JOIN / EXPLODE
{
  const [a] = await setup([L(0, 0, 100, 0)]);
  await drive('BREAK', [{ click: { x: 30, y: 0 } }, '70,0']);
  const es = await all();
  check('BREAK two points', es.length === 2 && es.some((e) => nearPt(e.p2, 30, 0, 1e-3) || nearPt(e.p1, 30, 0, 1e-3)) && es.some((e) => nearPt(e.p1, 70, 0) || nearPt(e.p2, 70, 0)), JSON.stringify(es.map((e) => [e.p1, e.p2])));
  void a;
  const ids = await setup([L(0, 0, 100, 0)]);
  await drive('BREAKATPOINT', [{ click: { x: 30, y: 0 } }, '40,0']);
  check('BREAKATPOINT', (await all()).length === 2 && !!(await get(ids[0])));
}
{
  const ids = await setup([L(0, 0, 50, 0), L(50, 0, 50, 50), { type: 'arc', layer: '0', c: { x: 60, y: 50 }, r: 10, a0: Math.PI, a1: 0 }, L(70, 50, 70, 0)]);
  await select(ids);
  await runCommand(page, 'JOIN', []);
  const es = await all();
  check('JOIN chain -> polyline', es.length === 1 && es[0].type === 'polyline' && es[0].pts.length === 5 && Math.abs((es[0].bulges ?? [])[2] ?? 0) > 0.9, JSON.stringify(es));
}
{
  await setup([PL([[0, 0], [50, 0], [50, 50]], true, { bulges: [0, 0.5, 0] })]);
  await page.evaluate(() => {
    const app = window.app;
    app.doc.tx('blk', () => {
      app.doc.setBlock({ name: 'VALVE', base: { x: 0, y: 0 }, entities: [{ id: 'b1', type: 'line', layer: '0', p1: { x: -5, y: 0 }, p2: { x: 5, y: 0 }, color: 'BYBLOCK' }], attdefs: [] });
      app.doc.add({ type: 'insert', layer: 'PIPE', color: '#ff0000', block: 'VALVE', p: { x: 100, y: 0 }, sx: 2, sy: 2, rot: Math.PI / 2, attribs: [{ tag: 'TAG', value: 'HV-101', p: { x: 0, y: 6 }, height: 2.5, rot: 0, align: 'center', valign: 'middle' }] });
    });
  });
  await page.evaluate(() => window.app.select([...window.app.doc.entities.keys()], false));
  await runCommand(page, 'EXPLODE', []);
  const es = await all();
  const lines = es.filter((e) => e.type === 'line');
  const arcs = es.filter((e) => e.type === 'arc');
  const blkLine = lines.find((e) => e.layer === 'PIPE');
  const txt = es.find((e) => e.type === 'text');
  check('EXPLODE polyline -> lines+arc', arcs.length === 1 && lines.filter((e) => e.layer === '0').length === 2, JSON.stringify(es.map((e) => e.type)));
  check('EXPLODE insert -> world + BYBLOCK resolved', blkLine && blkLine.color === '#ff0000' && nearPt(blkLine.p1, 100, -10) && nearPt(blkLine.p2, 100, 10), JSON.stringify(blkLine));
  check('EXPLODE attribute -> text', txt && txt.text === 'HV-101', JSON.stringify(txt));
}

// ---------------------------------------------------------------- STRETCH / ARRAY / ALIGN
{
  const [p, c] = await setup([PL([[0, 0], [100, 0], [100, 50], [0, 50]], true), { type: 'circle', layer: '0', c: { x: 120, y: 25 }, r: 5 }]);
  await drive('STRETCH', ['90,-10', '140,60', '0,0', '20,0']);
  const e = await get(p);
  const ec = await get(c);
  check('STRETCH vertices + enclosed', e && nearPt(e.pts[1], 120, 0) && nearPt(e.pts[2], 120, 50) && nearPt(e.pts[0], 0, 0) && nearPt(ec.c, 140, 25), JSON.stringify([e?.pts, ec?.c]));
}
{
  const [c] = await setup([{ type: 'circle', layer: '0', c: { x: 0, y: 0 }, r: 5 }]);
  await select([c]);
  await runCommand(page, 'ARRAYRECT', ['3', '2', '20', '30']);
  let es = await all();
  check('ARRAYRECT 2x3', es.length === 6 && es.some((e) => nearPt(e.c, 40, 30)), JSON.stringify(es.map((e) => e.c)));
  await select([c]);
  await runCommand(page, 'ARRAYPOLAR', ['-50,0', '4', '360', 'Y']);
  es = await all();
  check('ARRAYPOLAR 4 items', es.length === 9 && es.some((e) => nearPt(e.c, -50, 50)), es.length);
  await select([c]);
  await runCommand(page, 'AR', ['PO', '0,-50', '3', '180', 'N']);
  check('ARRAY polar via ARRAY', (await all()).length === 11);
}
{
  const [a] = await setup([L(0, 0, 10, 0)]);
  await select([a]);
  await runCommand(page, 'ALIGN', ['0,0', '100,100', '10,0', '100,120', '', 'Y']);
  const e = await get(a);
  check('ALIGN 2 pairs + scale', e && nearPt(e.p1, 100, 100) && nearPt(e.p2, 100, 120), JSON.stringify(e));
}

// ---------------------------------------------------------------- LENGTHEN / PEDIT / REVERSE
{
  const [a] = await setup([L(0, 0, 100, 0)]);
  await drive('LENGTHEN', ['DE', '10', { click: { x: 90, y: 0 } }, '']);
  check('LENGTHEN delta', nearPt((await get(a)).p2, 110, 0));
  await drive('LEN', ['T', '50', { click: { x: 5, y: 0 } }, '']);
  const e = await get(a);
  check('LENGTHEN total at start end', nearPt(e.p2, 110, 0) && nearPt(e.p1, 60, 0), JSON.stringify(e));
}
{
  const [a] = await setup([L(0, 0, 100, 0)]);
  await drive('PEDIT', [{ click: { x: 50, y: 0 } }, 'Y', 'W', '2', 'A', 'E', '']);
  const es = await all();
  check('PEDIT convert+width+arrows', es.length === 1 && es[0].type === 'polyline' && es[0].width === 2 && es[0].arrows?.end === true, JSON.stringify(es));
  await select([es[0].id]);
  await runCommand(page, 'REVERSE', []);
  const r = await get(es[0].id);
  check('REVERSE polyline', r && nearPt(r.pts[0], 100, 0) && r.arrows?.end === true, JSON.stringify(r));
  void a;
}
{
  const [p] = await setup([PL([[0, 0], [50, 0], [100, 0]], false)]);
  await drive('PE', [{ click: { x: 20, y: 0 } }, 'E', 'N', 'M', '50,20', 'X', 'C', '']);
  const e = await get(p);
  check('PEDIT edit vertex move + close', e && nearPt(e.pts[1], 50, 20) && e.closed === true, JSON.stringify(e));
}

// ---------------------------------------------------------------- DIVIDE / MEASURE / OVERKILL / LAYMCH / MATCHPROP
{
  await setup([L(0, 0, 100, 0)]);
  await drive('DIVIDE', [{ click: { x: 50, y: 0 } }, '4']);
  const pts = (await all()).filter((e) => e.type === 'point');
  check('DIVIDE 4 -> 3 points', pts.length === 3 && pts.some((e) => nearPt(e.p, 25, 0)), JSON.stringify(pts.map((e) => e.p)));
  await drive('MEASURE', [{ click: { x: 95, y: 0 } }, '30']);
  const pts2 = (await all()).filter((e) => e.type === 'point');
  check('MEASURE from near end', pts2.length === 6 && pts2.some((e) => nearPt(e.p, 70, 0)) && pts2.some((e) => nearPt(e.p, 10, 0)), JSON.stringify(pts2.map((e) => e.p)));
}
{
  await setup([L(0, 0, 100, 0), L(0, 0, 100, 0), L(100, 0, 0, 0), L(50, 0, 150, 0), L(0, 10, 50, 10), L(50, 10, 80, 10)]);
  await page.evaluate(() => window.app.select([...window.app.doc.entities.keys()], false));
  await drive('OVERKILL', [{ dialog: 'ok' }]);
  const es = await all();
  check('OVERKILL duplicates + partial overlap', es.length === 3 && es.some((e) => near(Math.min(e.p1.x, e.p2.x), 0) && near(Math.max(e.p1.x, e.p2.x), 150) && near(e.p1.y, 0)), JSON.stringify(es.map((e) => [e.p1, e.p2])));
}
{
  const [a, b] = await setup([L(0, 0, 100, 0), L(0, 30, 100, 30, { layer: 'PROCESS', color: '#00ff00', lineweight: 0.5 })]);
  await select([a]);
  await drive('LAYMCH', [{ click: { x: 50, y: 30 } }]);
  check('LAYMCH', (await get(a)).layer === 'PROCESS');
  await drive('MATCHPROP', [{ click: { x: 50, y: 30 } }, { click: { x: 50, y: 0 } }, '']);
  const e = await get(a);
  check('MATCHPROP color/lineweight', e.color === '#00ff00' && e.lineweight === 0.5, JSON.stringify(e));
  void b;
}

// ---------------------------------------------------------------- more options
{
  // TRIM with explicit cutting edges (Standard mode): only the chosen edge cuts
  const [h, v1, v2] = await setup([L(0, 0, 100, 0), L(30, -20, 30, 20), L(70, -20, 70, 20)]);
  await drive('TRIM', ['T', { click: { x: 70, y: 10 } }, '', { click: { x: 50, y: 0 } }, '']);
  const eh = await get(h);
  check('TRIM cuTting edges (standard)', !!eh && near(Math.min(eh.p1.x, eh.p2.x), 70) && near(Math.max(eh.p1.x, eh.p2.x), 100), JSON.stringify(eh));
  void v1;
  void v2;
  // restore Quick mode for later tests
  await drive('TRIM', ['', 'O', 'Q', '']);
}
{
  // OFFSET with Erase=Yes and Layer=Source
  await page.evaluate(() => window.app.doc.setSettings?.({ currentLayer: '0' }));
  const [a] = await setup([L(0, 0, 100, 0, { layer: 'PROCESS' })]);
  await drive('OFFSET', ['E', 'Y', 'L', 'S', '5', { click: { x: 50, y: 0 } }, { click: { x: 50, y: 10 } }, '']);
  const es = await all();
  check('OFFSET erase+layer source', es.length === 1 && es[0].id !== a && es[0].layer === 'PROCESS' && nearPt(es[0].p1, 0, 5), JSON.stringify(es));
  await drive('OFFSET', ['E', 'N', 'L', 'C', '5', '']);
}
{
  // BREAK with First option
  await setup([L(0, 0, 100, 0)]);
  await drive('BREAK', [{ click: { x: 90, y: 0 } }, 'F', '20,0', '40,0']);
  const es = await all();
  check('BREAK First option', es.length === 2 && es.some((e) => nearPt(e.p2, 20, 0) || nearPt(e.p1, 20, 0)) && es.some((e) => nearPt(e.p1, 40, 0) || nearPt(e.p2, 40, 0)), JSON.stringify(es.map((e) => [e.p1, e.p2])));
}
{
  // JOIN keeps the first object's id; PEDIT Join
  const ids = await setup([L(0, 0, 50, 0), L(50, 0, 50, 50)]);
  await select(ids);
  await runCommand(page, 'J', []);
  const es = await all();
  check('JOIN keeps source id', es.length === 1 && es[0].id === ids[0] && es[0].type === 'polyline', JSON.stringify(es));
  const ids2 = await setup([PL([[0, 0], [50, 0]]), L(50, 0, 50, 50), L(50, 50, 0, 50)]);
  await drive('PEDIT', [{ click: { x: 25, y: 0 } }, 'J', { click: { x: 50, y: 25 } }, { click: { x: 25, y: 50 } }, '', '']);
  const es2 = await all();
  check('PEDIT Join', es2.length === 1 && es2[0].id === ids2[0] && es2[0].pts.length === 4, JSON.stringify(es2));
}
{
  // LENGTHEN Percent; COPY Displacement; STRETCH CPolygon
  const [a] = await setup([L(0, 0, 100, 0)]);
  await drive('LENGTHEN', ['P', '50', { click: { x: 90, y: 0 } }, '']);
  check('LENGTHEN percent', nearPt((await get(a)).p2, 50, 0), JSON.stringify(await get(a)));
  await select([a]);
  await runCommand(page, 'COPY', ['D', '0,20']);
  check('COPY displacement', (await all()).some((e) => nearPt(e.p1, 0, 20)));
}
{
  // DIVIDE with a block, aligned
  await setup([L(0, 0, 90, 0)]);
  await page.evaluate(() => {
    const app = window.app;
    app.doc.tx('blk', () => app.doc.setBlock({ name: 'TICK', base: { x: 0, y: 0 }, entities: [{ id: 'b1', type: 'line', layer: '0', p1: { x: 0, y: -2 }, p2: { x: 0, y: 2 } }], attdefs: [] }));
  });
  await drive('DIVIDE', [{ click: { x: 45, y: 0 } }, 'B', 'TICK', 'Y', '3']);
  const ins = (await all()).filter((e) => e.type === 'insert');
  check('DIVIDE block', ins.length === 2 && ins.some((e) => nearPt(e.p, 30, 0)), JSON.stringify(ins.map((e) => e.p)));
}
{
  // EXPLODE mtext and hatch
  await setup([
    { type: 'mtext', layer: '0', p: { x: 0, y: 0 }, text: 'ONE\nTWO', height: 2.5, rot: 0, width: 0, attach: 1 },
    { type: 'hatch', layer: '0', loops: [[{ x: 0, y: -20 }, { x: 10, y: -20 }, { x: 10, y: -10 }]], pattern: 'SOLID' },
  ]);
  await page.evaluate(() => window.app.select([...window.app.doc.entities.keys()], false));
  await runCommand(page, 'X', []);
  const es = await all();
  check('EXPLODE mtext+hatch', es.filter((e) => e.type === 'text').length === 2 && es.some((e) => e.type === 'polyline' && e.closed), JSON.stringify(es.map((e) => e.type)));
}

// ---------------------------------------------------------------- Esc / empty selection robustness
{
  await setup([L(0, 0, 100, 0)]);
  for (const c of ['MOVE', 'TRIM', 'OFFSET', 'FILLET', 'STRETCH', 'PEDIT', 'ARRAY']) {
    if (process.env.VERBOSE) console.log('esc', c);
    await page.evaluate((c) => {
      window.app.run(c);
    }, c);
    await page.waitForTimeout(60);
    await page.evaluate(() => window.app.cancel());
    await page.waitForTimeout(40);
  }
  const busy = await page.evaluate(() => !!window.app.active);
  check('Esc cancels cleanly', !busy && (await all()).length === 1);
  await page.evaluate(() => window.app.clearSelection());
  await runCommand(page, 'MOVE', ['']);
  check('MOVE empty selection', (await all()).length === 1);
}

// ---------------------------------------------------------------- visual scene
{
  await setup(
    [
      L(0, 0, 120, 0),
      L(0, 0, 0, 80),
      PL([[20, 20], [100, 20], [100, 60]], false, { bulges: [0, 0.4142, 0] }),
      { type: 'circle', layer: '0', c: { x: 160, y: 40 }, r: 25 },
      L(130, 40, 200, 40),
    ],
    { minX: -40, minY: -40, maxX: 240, maxY: 140 },
  );
  await drive('FILLET', ['R', '15', { click: { x: 60, y: 0 } }, { click: { x: 0, y: 40 } }]);
  await drive('OFFSET', ['8', { click: { x: 60, y: 20 } }, { click: { x: 60, y: 30 } }, '']);
  await drive('TRIM', [{ click: { x: 160, y: 65 } }, '']);
  const arcs = (await all()).filter((e) => e.type === 'arc' && near(e.r, 25));
  check('scene: circle trimmed to lower arc', arcs.length === 1, JSON.stringify(arcs));
  // hover to show the live trim preview
  await page.evaluate(() => {
    window.__done = false;
    window.app.run('TRIM').then(() => (window.__done = true));
  });
  await page.waitForTimeout(100);
  const c = await worldToClient(page, { x: 195, y: 40 });
  await page.mouse.move(c.x - 5, c.y);
  await page.mouse.move(c.x, c.y);
  await page.waitForTimeout(150);
  await page.screenshot({ path: `${SHOT_DIR}/modify-scene.png` });
  await page.evaluate(() => window.app.cancel());
}

check('no console errors', errors.length === 0, errors.join('\n'));
console.log(results.join('\n'));
console.log(failures ? `${failures} FAILURE(S)` : 'ALL PASSED');
await closeApp(browser);
process.exit(failures ? 1 : 0);
