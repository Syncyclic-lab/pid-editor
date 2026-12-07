// Browser test for the draw & annotation module: typed input for every command, plus
// mouse-driven checks (clicks, TTR picks, hatch pick, in-canvas typing, double-click edit, FIND).
//   node tests/draw/e2e-draw.mjs [outDir]
import { openApp, runCommand, clickWorld, worldToClient, closeApp } from '../../scripts/e2e-helpers.mjs';

const OUT = process.argv[2] ?? process.env.TEMP + '\\draw-e2e';
import { mkdirSync } from 'node:fs';
mkdirSync(OUT, { recursive: true });

const { browser, page, errors } = await openApp();
const failures = [];
let passes = 0;
function check(name, cond, detail = '') {
  if (cond) passes++;
  else {
    failures.push(`${name} ${detail}`);
    console.log('FAIL', name, detail);
  }
}

const ids = () => page.evaluate(() => [...window.app.doc.entities.keys()]);
async function added(before) {
  return page.evaluate((b) => [...window.app.doc.entities.values()].filter((e) => !b.includes(e.id)), before);
}
/** Run a command with typed inputs and return the entities it created. */
async function cmd(name, inputs, timeout = 4000) {
  const b = await ids();
  const r = await runCommand(page, name, inputs, timeout);
  const ents = await added(b);
  return { finished: r.finished, ents };
}
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const view = (minX, minY, maxX, maxY) =>
  page.evaluate((b) => {
    window.app.view.fit(b, 0.02, false);
    window.app.renderer.requestRender();
  }, { minX, minY, maxX, maxY });

await page.evaluate(() => {
  const app = window.app;
  app.setSetting('osnap', false);
  app.setSetting('polar', false);
  app.setSetting('ortho', false);
});
await view(-50, -50, 750, 450);

// ------------------------------------------------------------------ registration / ribbon
{
  const missing = await page.evaluate(() =>
    ['LINE', 'L', 'PLINE', 'PL', 'RECTANG', 'REC', 'POLYGON', 'POL', 'CIRCLE', 'C', 'ARC', 'A', 'ELLIPSE', 'EL', 'SPLINE', 'SPL', 'POINT', 'PO', 'XLINE', 'XL', 'RAY', 'HATCH', 'H', 'WIPEOUT', 'REVCLOUD', 'RC', 'TEXT', 'DTEXT', 'DT', 'MTEXT', 'T', 'MT', 'TEXTEDIT', 'DDEDIT', 'ED', 'FIND', 'SCALETEXT', 'JUSTIFYTEXT', 'DIMLINEAR', 'DLI', 'DIMALIGNED', 'DAL', 'MLEADER', 'MLD', 'LEADER', 'LE'].filter(
      (n) => !window.app.commands.get(n),
    ),
  );
  check('all commands registered', missing.length === 0, JSON.stringify(missing));
  const nBtns = await page.evaluate(() => document.querySelectorAll('.rbtn').length);
  check('ribbon buttons exist', nBtns > 20, String(nBtns));
}

// ------------------------------------------------------------------ LINE
{
  const r = await cmd('LINE', ['0,0', '100,0', '100,50', 'C']);
  check('LINE close -> 3 lines', r.finished && r.ents.length === 3 && r.ents.every((e) => e.type === 'line'), JSON.stringify(r));
  const last = r.ents.find((e) => near(e.p2.x, 0) && near(e.p2.y, 0));
  check('LINE close returns to start', !!last);
  const u = await cmd('L', ['0,100', '50,100', '50,150', 'U', '']);
  check('LINE undo -> 1 line', u.ents.length === 1, String(u.ents.length));
  // current properties
  await page.evaluate(() => window.app.doc.tx('s', () => window.app.doc.setSettings({ currentColor: '#ff0000', currentLineweight: 0.5 })));
  const c = await cmd('LINE', ['0,-20', '30,-20', '']);
  check('LINE uses current color/lineweight', c.ents[0]?.color === '#ff0000' && c.ents[0]?.lineweight === 0.5, JSON.stringify(c.ents[0]));
  await page.evaluate(() => window.app.doc.tx('s', () => window.app.doc.setSettings({ currentColor: undefined, currentLineweight: undefined })));
  const esc = await page.evaluate(async () => {
    const app = window.app;
    const n = app.doc.entities.size;
    const p = app.run('LINE');
    await new Promise((r) => setTimeout(r, 30));
    app.input.submitText('500,500');
    await new Promise((r) => setTimeout(r, 30));
    app.cancel();
    await p;
    return { n0: n, n1: app.doc.entities.size, active: !!app.active };
  });
  check('LINE Esc creates nothing', esc.n0 === esc.n1 && !esc.active, JSON.stringify(esc));
}

// ------------------------------------------------------------------ PLINE
{
  const r = await cmd('PLINE', ['150,0', '200,0', 'A', '200,50', 'L', '150,50', 'C']);
  const e = r.ents[0];
  check('PLINE arc/line/close -> 1 closed polyline', r.ents.length === 1 && e.type === 'polyline' && e.closed && e.pts.length === 4, JSON.stringify(e));
  check('PLINE arc segment has tangent bulge', e && near(e.bulges?.[1] ?? 0, Math.tan(Math.PI / 4), 1e-6), JSON.stringify(e?.bulges));
  const w = await cmd('PL', ['150,80', 'W', '2', '200,80', '220,100', '']);
  check('PLINE width', w.ents[0]?.width === 2 && w.ents[0].pts.length === 3 && !w.ents[0].closed, JSON.stringify(w.ents[0]));
  const u = await cmd('PL', ['150,120', '200,120', '210,130', 'U', '']);
  check('PLINE undo', u.ents[0]?.pts.length === 2, JSON.stringify(u.ents[0]?.pts));
  const one = await cmd('PL', ['300,300', '']);
  check('PLINE single point -> nothing', one.ents.length === 0);
}

// ------------------------------------------------------------------ RECTANG
{
  const r = await cmd('RECTANG', ['250,0', '300,30']);
  const e = r.ents[0];
  check('RECTANG', e?.type === 'polyline' && e.closed && e.pts.length === 4 && near(e.pts[2].x, 300) && near(e.pts[2].y, 30), JSON.stringify(e));
  const d = await cmd('REC', ['250,40', 'D', '30', '20', '290,70']);
  const p = d.ents[0]?.pts;
  check('RECTANG Dimensions', p && near(Math.abs(p[1].x - p[0].x), 30) && near(Math.abs(p[2].y - p[1].y), 20), JSON.stringify(p));
  const rot = await cmd('REC', ['320,0', 'R', '30', '@20<60']);
  const q = rot.ents[0]?.pts;
  check('RECTANG Rotation', q && near(Math.atan2(q[1].y - q[0].y, q[1].x - q[0].x), Math.PI / 6, 1e-6), JSON.stringify(q));
  const z = await cmd('REC', ['400,0', '400,0', '420,20']);
  check('RECTANG degenerate corner rejected then accepted', z.ents.length === 1);
}

// ------------------------------------------------------------------ POLYGON
{
  const r = await cmd('POLYGON', ['6', '50,250', 'I', '20']);
  const e = r.ents[0];
  check('POLYGON inscribed 6', e?.pts.length === 6 && e.closed && e.pts.every((p) => near(Math.hypot(p.x - 50, p.y - 250), 20, 1e-6)), JSON.stringify(e?.pts));
  const c = await cmd('POL', ['4', '100,250', 'C', '10']);
  const pc = c.ents[0]?.pts;
  check('POLYGON circumscribed 4 (side 20)', pc && near(Math.hypot(pc[1].x - pc[0].x, pc[1].y - pc[0].y), 20, 1e-6), JSON.stringify(pc));
  const ed = await cmd('POL', ['5', 'E', '130,240', '150,240']);
  check('POLYGON edge', ed.ents[0]?.pts.length === 5, JSON.stringify(ed.ents[0]));
  const bad = await cmd('POL', ['2', '3', '170,250', 'I', '10']);
  check('POLYGON rejects 2 sides', bad.ents[0]?.pts.length === 3, JSON.stringify(bad.ents[0]?.pts?.length));
}

// ------------------------------------------------------------------ CIRCLE
{
  const r = await cmd('CIRCLE', ['500,250', '10']);
  check('CIRCLE center radius', r.ents[0]?.type === 'circle' && near(r.ents[0].r, 10), JSON.stringify(r.ents[0]));
  const d = await cmd('C', ['530,250', 'D', '30']);
  check('CIRCLE diameter', near(d.ents[0]?.r, 15), JSON.stringify(d.ents[0]));
  const def = await cmd('C', ['560,250', '']);
  check('CIRCLE default radius on Enter', near(def.ents[0]?.r, 15), JSON.stringify(def.ents[0]));
  const p2 = await cmd('C', ['2P', '580,250', '600,250']);
  check('CIRCLE 2P', near(p2.ents[0]?.r, 10) && near(p2.ents[0].c.x, 590), JSON.stringify(p2.ents[0]));
  const p3 = await cmd('C', ['3P', '630,250', '620,260', '610,250']);
  check('CIRCLE 3P', near(p3.ents[0]?.r, 10) && near(p3.ents[0].c.x, 620), JSON.stringify(p3.ents[0]));
  const col = await cmd('C', ['3P', '0,400', '10,400', '20,400', '30,410']);
  check('CIRCLE 3P collinear re-prompts', col.ents.length === 1, JSON.stringify(col.ents));
}

// ------------------------------------------------------------------ ARC
{
  const r = await cmd('ARC', ['10,300', '0,310', '-10,300']);
  const a = r.ents[0];
  check('ARC 3P stored CCW', a?.type === 'arc' && near(a.r, 10) && near(a.a0, 0) && near(a.a1, Math.PI), JSON.stringify(a));
  const cw = await cmd('A', ['-10,330', '0,340', '10,330']);
  check('ARC 3P picked CW still CCW', near(cw.ents[0]?.a0, 0) && near(cw.ents[0]?.a1, Math.PI), JSON.stringify(cw.ents[0]));
  const c = await cmd('A', ['C', '50,300', '60,300', '50,310']);
  check('ARC center start end', near(c.ents[0]?.a0, 0) && near(c.ents[0]?.a1, Math.PI / 2) && near(c.ents[0]?.r, 10), JSON.stringify(c.ents[0]));
  const ang = await cmd('A', ['C', '80,300', '90,300', 'A', '-90']);
  const ea = ang.ents[0];
  check('ARC center angle (CW -> stored CCW)', ea && near(((ea.a1 - ea.a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI), Math.PI / 2), JSON.stringify(ea));
  const se = await cmd('A', ['100,300', 'E', '120,300', 'R', '10']);
  check('ARC start end radius', near(se.ents[0]?.r, 10), JSON.stringify(se.ents[0]));
}

// ------------------------------------------------------------------ ELLIPSE / SPLINE / POINT / XLINE / RAY
{
  const r = await cmd('ELLIPSE', ['150,300', '190,300', '10']);
  const e = r.ents[0];
  check('ELLIPSE axis', e?.type === 'ellipse' && near(e.rx, 20) && near(e.ry, 10) && near(e.c.x, 170), JSON.stringify(e));
  const c = await cmd('EL', ['C', '220,300', '220,320', '5']);
  check('ELLIPSE center', near(c.ents[0]?.rx, 20) && near(c.ents[0]?.ry, 5) && near(c.ents[0]?.rot, Math.PI / 2), JSON.stringify(c.ents[0]));
  const s = await cmd('SPLINE', ['250,300', '270,320', '290,300', '310,320', '']);
  check('SPLINE -> smooth polyline through fit points', s.ents[0]?.type === 'polyline' && s.ents[0].pts.length > 20 && !s.ents[0].closed, String(s.ents[0]?.pts?.length));
  const sc = await cmd('SPL', ['330,300', '350,300', '350,320', 'C']);
  check('SPLINE close', sc.ents[0]?.closed === true, JSON.stringify(sc.ents[0]?.closed));
  const p = await cmd('POINT', ['400,300', '410,300', '']);
  check('POINT x2', p.ents.length === 2 && p.ents.every((x) => x.type === 'point'));
  const x = await cmd('XLINE', ['450,300', '460,310', '']);
  check('XLINE', x.ents.length === 1 && Math.hypot(x.ents[0].p2.x - x.ents[0].p1.x, x.ents[0].p2.y - x.ents[0].p1.y) > 1000);
  const xh = await cmd('XL', ['H', '0,380', '']);
  check('XLINE Hor', xh.ents.length === 1 && near(xh.ents[0].p1.y, 380) && near(xh.ents[0].p2.y, 380));
  const ray = await cmd('RAY', ['450,350', '460,350', '']);
  check('RAY', ray.ents.length === 1 && near(ray.ents[0].p1.x, 450));
  // remove the construction lines so they do not clutter the screenshot / hatch tests
  await page.evaluate((del) => window.app.doc.tx('x', () => del.forEach((id) => window.app.doc.remove(id))), [...x.ents, ...xh.ents, ...ray.ents].map((e) => e.id));
}

// ------------------------------------------------------------------ HATCH
{
  await cmd('REC', ['0,-150', '100,-100']);
  await cmd('C', ['30,-125', '8']);
  const r = await cmd('HATCH', ['P', 'ANSI31', '70,-125', '']);
  const h = r.ents[0];
  check('HATCH pick point (rect with circle island)', h?.type === 'hatch' && h.loops.length === 2 && h.pattern === 'ANSI31', JSON.stringify(h && { loops: h.loops.map((l) => l.length), pattern: h.pattern }));
  // region formed by separate lines
  await cmd('LINE', ['150,-160', '260,-160', '']);
  await cmd('LINE', ['150,-100', '260,-100', '']);
  await cmd('LINE', ['160,-170', '160,-90', '']);
  await cmd('LINE', ['250,-170', '250,-90', '']);
  const g = await cmd('H', ['P', 'SOLID', '200,-130', '']);
  const gl = g.ents[0]?.loops?.[0];
  const area = gl ? Math.abs(gl.reduce((s, p, i) => s + p.x * gl[(i + 1) % gl.length].y - gl[(i + 1) % gl.length].x * p.y, 0) / 2) : 0;
  check('HATCH region from separate lines', g.ents.length === 1 && near(area, 90 * 60, 1e-3), `area=${area}`);
  const none = await cmd('H', ['600,-300', '']);
  check('HATCH no boundary -> nothing', none.ents.length === 0);
  const sel = await page.evaluate(() => [...window.app.doc.entities.values()].find((e) => e.type === 'circle' && Math.abs(e.c.x - 30) < 1e-9 && Math.abs(e.c.y + 125) < 1e-9)?.id);
  await page.evaluate(() => window.app.clearSelection());
  // Select objects via the ALL keyword is too broad; use preselection-free pick by id instead
  const s = await page.evaluate(async (cid) => {
    const app = window.app;
    const n0 = app.doc.entities.size;
    const p = app.run('HATCH');
    const t = (ms = 30) => new Promise((r) => setTimeout(r, ms));
    await t();
    app.input.submitText('P');
    await t();
    app.input.submitText('NET');
    await t();
    app.input.submitText('S');
    await t();
    // select objects request: emulate a pick
    app.input.pending.picked.add(cid);
    app.input.submitText('');
    await t();
    app.input.submitText('');
    await p;
    const e = [...app.doc.entities.values()].at(-1);
    return { added: app.doc.entities.size - n0, type: e.type, pattern: e.pattern, loops: e.loops?.length };
  }, sel);
  check('HATCH select objects', s.added === 1 && s.type === 'hatch' && s.pattern === 'NET' && s.loops === 1, JSON.stringify(s));
}

// ------------------------------------------------------------------ WIPEOUT / REVCLOUD
{
  const w = await cmd('WIPEOUT', ['300,-160', '350,-160', '350,-110', '']);
  check('WIPEOUT polygon', w.ents[0]?.type === 'wipeout' && w.ents[0].pts.length === 3 && w.ents[0].frame === true, JSON.stringify(w.ents[0]));
  const f = await cmd('WIPEOUT', ['F', 'OFF', '']);
  const fr = await page.evaluate((id) => window.app.doc.get(id).frame, w.ents[0].id);
  check('WIPEOUT Frames off updates existing', fr === false && f.ents.length === 0);
  await cmd('WIPEOUT', ['F', 'ON', '']);
  const rc = await cmd('REVCLOUD', ['400,-160', '500,-100']);
  const c = rc.ents[0];
  check('REVCLOUD rectangular', c?.type === 'polyline' && c.cloud === true && c.closed && c.bulges.every((b) => b > 0) && c.pts.length > 8, JSON.stringify(c && { n: c.pts.length, layer: c.layer }));
  const hasRev = await page.evaluate(() => window.app.doc.layers.has('REVISION'));
  check('REVCLOUD layer', c && c.layer === (hasRev ? 'REVISION' : await page.evaluate(() => window.app.doc.settings.currentLayer)), c?.layer);
  const pg = await cmd('RC', ['P', '520,-160', '600,-160', '560,-100', '']);
  check('REVCLOUD polygonal', pg.ents[0]?.cloud && pg.ents[0].closed, JSON.stringify(pg.ents[0]?.pts?.length));
  const al = await cmd('RC', ['A', '20', 'R', '620,-160', '700,-100']);
  const n = al.ents[0]?.pts.length;
  check('REVCLOUD arc length', n > 0 && n <= 16, String(n));
}

// ------------------------------------------------------------------ TEXT (typed on the command line)
{
  const r = await cmd('TEXT', ['0,420', '5', '0', 'Hello', 'World', '']);
  check('TEXT 2 lines', r.ents.length === 2 && r.ents[0].text === 'Hello' && r.ents[1].text === 'World' && near(r.ents[0].height, 5), JSON.stringify(r.ents.map((e) => [e.text, e.p])));
  check('TEXT second line below', r.ents[1] && r.ents[1].p.y < r.ents[0].p.y);
  const j = await cmd('DT', ['J', 'MC', '200,420', '', '45', 'Center', '']);
  check('TEXT justify MC + rotation', j.ents[0]?.align === 'center' && j.ents[0].valign === 'middle' && near(j.ents[0].rot, Math.PI / 4), JSON.stringify(j.ents[0]));
  const m = await cmd('MTEXT', ['300,440', '420,400', 'First line\\Psecond line of the paragraph']);
  check('MTEXT', m.ents[0]?.type === 'mtext' && m.ents[0].text === 'First line\nsecond line of the paragraph' && near(m.ents[0].width, 120), JSON.stringify(m.ents[0]));
  const mj = await cmd('MT', ['450,440', 'J', 'MC', '550,400', 'Centered']);
  check('MTEXT justify MC (insertion at box center)', mj.ents[0]?.attach === 5 && near(mj.ents[0].p.x, 500) && near(mj.ents[0].p.y, 420), JSON.stringify(mj.ents[0]));
  const empty = await cmd('MTEXT', ['600,440', '650,400', '']);
  check('MTEXT empty -> nothing', empty.ents.length === 0);
}

// ------------------------------------------------------------------ DIMENSIONS / LEADERS
{
  const d = await cmd('DIMLINEAR', ['0,-200', '100,-230', '50,-180']);
  check('DIMLINEAR horizontal by cursor', d.ents[0]?.type === 'dimension' && d.ents[0].kind === 'horizontal', JSON.stringify(d.ents[0]));
  const v = await cmd('DLI', ['150,-200', '170,-260', '200,-230']);
  check('DIMLINEAR vertical by cursor', v.ents[0]?.kind === 'vertical');
  const a = await cmd('DIMALIGNED', ['250,-260', '280,-220', 'T', 'L=<>', '250,-220']);
  check('DIMALIGNED text override', a.ents[0]?.kind === 'aligned' && a.ents[0].text === 'L=<>', JSON.stringify(a.ents[0]));
  const ml = await cmd('MLEADER', ['350,-260', '380,-220', 'FV-101 NOTE']);
  const pl = ml.ents.find((e) => e.type === 'polyline');
  const mt = ml.ents.find((e) => e.type === 'mtext');
  check('MLEADER polyline + mtext', pl && mt && mt.text === 'FV-101 NOTE' && pl.arrows && near(pl.pts.at(-1).x, 350) && near(pl.pts.at(-1).y, -260), JSON.stringify(ml.ents));
  const le = await cmd('LEADER', ['450,-260', '470,-240', '490,-240', '', 'MULTI']);
  check('LEADER multi-point', le.ents.length === 2 && le.ents.find((e) => e.type === 'polyline')?.pts.length >= 4, JSON.stringify(le.ents.map((e) => e.type)));
}

// ------------------------------------------------------------------ SCALETEXT / JUSTIFYTEXT
{
  const t = await cmd('TEXT', ['0,-300', '2.5', '0', 'SCALE ME', '']);
  const id = t.ents[0].id;
  await page.evaluate((id) => window.app.select([id], false), id);
  await cmd('SCALETEXT', ['', '6']);
  const h = await page.evaluate((id) => window.app.doc.get(id).height, id);
  check('SCALETEXT', near(h, 6), String(h));
  const before = await page.evaluate((id) => window.app.doc.get(id), id);
  await page.evaluate((id) => window.app.select([id], false), id);
  await cmd('JUSTIFYTEXT', ['MR']);
  const after = await page.evaluate((id) => window.app.doc.get(id), id);
  check('JUSTIFYTEXT', after.align === 'right' && after.valign === 'middle' && after.p.x > before.p.x, JSON.stringify(after));
}

await page.evaluate(() => window.app.zoomExtents());
await page.waitForTimeout(200);
await page.screenshot({ path: `${OUT}\\01-typed-commands.png` });
await view(-20, 220, 420, 450);
await page.waitForTimeout(150);
await page.screenshot({ path: `${OUT}\\01b-shapes.png`, clip: { x: 275, y: 165, width: 920, height: 620 } });
await view(-10, -320, 720, -80);
await page.waitForTimeout(150);
await page.screenshot({ path: `${OUT}\\01c-hatch-annot.png`, clip: { x: 275, y: 165, width: 920, height: 620 } });
await view(140, -10, 330, 140);
await page.waitForTimeout(150);
await page.screenshot({ path: `${OUT}\\01d-pline-rect.png`, clip: { x: 275, y: 165, width: 920, height: 620 } });

// ================================================================== mouse-driven
await page.evaluate(() => {
  window.app.doc.load(new window.app.doc.constructor().toJSON());
});
await view(0, 0, 200, 120);

// LINE by clicks
{
  const b = await ids();
  const p = page.evaluate(() => window.app.run('LINE'));
  await page.waitForTimeout(50);
  await clickWorld(page, { x: 10, y: 10 });
  await clickWorld(page, { x: 60, y: 10 });
  await clickWorld(page, { x: 60, y: 40 });
  await page.mouse.click(...Object.values(await worldToClient(page, { x: 60, y: 40 })), { button: 'right' });
  await p;
  const ents = await added(b);
  check('LINE by mouse clicks (right-click ends)', ents.length === 2 && near(ents[0].p1.x, 10, 0.5) && near(ents[1].p2.y, 40, 0.5), JSON.stringify(ents.map((e) => [e.p1, e.p2])));
}

// CIRCLE TTR by picking two lines
{
  await cmd('LINE', ['100,10', '180,10', '']);
  await cmd('LINE', ['100,10', '100,90', '']);
  const b = await ids();
  const p = page.evaluate(() => window.app.run('CIRCLE'));
  await page.waitForTimeout(50);
  await page.evaluate(() => window.app.input.submitText('T'));
  await page.waitForTimeout(30);
  await clickWorld(page, { x: 130, y: 10 });
  await page.waitForTimeout(30);
  await clickWorld(page, { x: 100, y: 40 });
  await page.waitForTimeout(30);
  await page.evaluate(() => window.app.input.submitText('8'));
  await p;
  const e = (await added(b))[0];
  check('CIRCLE TTR (mouse picks)', e?.type === 'circle' && near(e.r, 8) && near(e.c.x, 108, 1e-6) && near(e.c.y, 18, 1e-6), JSON.stringify(e));
}

// HATCH by clicking inside a circle
{
  await cmd('C', ['40,80', '15']);
  const b = await ids();
  const p = page.evaluate(() => window.app.run('HATCH'));
  await page.waitForTimeout(50);
  await page.evaluate(() => window.app.input.submitText('P'));
  await page.waitForTimeout(20);
  await page.evaluate(() => window.app.input.submitText('SOLID'));
  await page.waitForTimeout(30);
  await clickWorld(page, { x: 42, y: 78 });
  await page.waitForTimeout(50);
  await page.keyboard.press('Enter');
  await p;
  const e = (await added(b))[0];
  check('HATCH by click', e?.type === 'hatch' && e.pattern === 'SOLID' && e.loops.length === 1 && e.loops[0].length > 16, JSON.stringify(e && e.loops.map((l) => l.length)));
}

// REVCLOUD Object by click (converts the line rectangle drawn with PLINE)
{
  await cmd('REC', ['130,60', '180,100']);
  const b = await ids();
  const n0 = await page.evaluate(() => window.app.doc.entities.size);
  const p = page.evaluate(() => window.app.run('REVCLOUD'));
  await page.waitForTimeout(50);
  await page.evaluate(() => window.app.input.submitText('O'));
  await page.waitForTimeout(30);
  await clickWorld(page, { x: 155, y: 100 });
  await page.waitForTimeout(30);
  await page.evaluate(() => window.app.input.submitText(''));
  await p;
  const ents = await added(b);
  const n1 = await page.evaluate(() => window.app.doc.entities.size);
  check('REVCLOUD Object replaces the rectangle', ents.length === 1 && ents[0].cloud && n1 === n0, JSON.stringify({ n0, n1, ents: ents.length }));
}

// TEXT typed directly into the canvas overlay
{
  const b = await ids();
  const p = page.evaluate(() => window.app.run('TEXT'));
  await page.waitForTimeout(50);
  await clickWorld(page, { x: 10, y: 60 });
  await page.waitForTimeout(30);
  await page.evaluate(() => window.app.input.submitText('4'));
  await page.waitForTimeout(30);
  await page.evaluate(() => window.app.input.submitText(''));
  await page.waitForTimeout(60);
  const focused = await page.evaluate(() => document.activeElement?.classList.contains('draw-inline-edit'));
  check('TEXT overlay input is focused', focused);
  await page.keyboard.type('PUMP P-101');
  await page.waitForTimeout(30);
  await page.screenshot({ path: `${OUT}\\02-text-overlay.png` });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(30);
  await page.keyboard.type('DUTY');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(30);
  await page.keyboard.type('discard me');
  await page.keyboard.press('Escape');
  await p;
  const ents = await added(b);
  check('TEXT in-canvas typing: 2 lines, Esc discards current line', ents.length === 2 && ents[0].text === 'PUMP P-101' && ents[1].text === 'DUTY', JSON.stringify(ents.map((e) => e.text)));
  const gone = await page.evaluate(() => !document.querySelector('.draw-inline-edit'));
  check('TEXT overlay removed after command', gone);
}

// MTEXT typed into the textarea overlay, finished with Ctrl+Enter
{
  const b = await ids();
  const p = page.evaluate(() => window.app.run('MTEXT'));
  await page.waitForTimeout(50);
  await clickWorld(page, { x: 10, y: 40 });
  await page.waitForTimeout(30);
  await clickWorld(page, { x: 80, y: 25 });
  await page.waitForTimeout(60);
  await page.keyboard.type('Multi line');
  await page.keyboard.press('Enter');
  await page.keyboard.type('paragraph text');
  await page.keyboard.press('Control+Enter');
  await p;
  const e = (await added(b))[0];
  check('MTEXT in-canvas typing', e?.type === 'mtext' && e.text === 'Multi line\nparagraph text' && near(e.width, 70, 0.5), JSON.stringify(e));
}

// REVCLOUD Freehand: follow the cursor around a loop, auto-closes when back at the start
{
  const b = await ids();
  const p = page.evaluate(() => window.app.run('REVCLOUD'));
  await page.waitForTimeout(50);
  await page.evaluate(() => window.app.input.submitText('A'));
  await page.waitForTimeout(20);
  await page.evaluate(() => window.app.input.submitText('6'));
  await page.waitForTimeout(20);
  await page.evaluate(() => window.app.input.submitText('F'));
  await page.waitForTimeout(30);
  const cx = 60;
  const cy = 95;
  await clickWorld(page, { x: cx + 15, y: cy });
  for (let i = 1; i <= 80; i++) {
    const a = (i / 72) * 2 * Math.PI;
    const c = await worldToClient(page, { x: cx + 15 * Math.cos(a), y: cy + 15 * Math.sin(a) });
    await page.mouse.move(c.x, c.y);
    await page.waitForTimeout(5);
  }
  const t0 = Date.now();
  while ((await page.evaluate(() => !!window.app.active)) && Date.now() - t0 < 2000) await page.waitForTimeout(30);
  if (await page.evaluate(() => !!window.app.active)) await page.keyboard.press('Enter');
  await p;
  const e = (await added(b))[0];
  check('REVCLOUD freehand auto-closes', e?.cloud && e.closed && e.pts.length >= 8, JSON.stringify(e && { n: e.pts.length, closed: e.closed }));
}

// TEXT: clicking elsewhere keeps the typed line and continues at the clicked point
{
  const b = await ids();
  const p = page.evaluate(() => window.app.run('TEXT'));
  await page.waitForTimeout(50);
  await page.evaluate(() => window.app.input.submitText('J'));
  await page.waitForTimeout(20);
  await page.evaluate(() => window.app.input.submitText('L'));
  await page.waitForTimeout(20);
  await clickWorld(page, { x: 120, y: 115 });
  await page.waitForTimeout(20);
  await page.evaluate(() => window.app.input.submitText('3'));
  await page.waitForTimeout(20);
  await page.evaluate(() => window.app.input.submitText('0'));
  await page.waitForTimeout(60);
  await page.keyboard.type('FIRST');
  await clickWorld(page, { x: 160, y: 115 });
  await page.waitForTimeout(60);
  await page.keyboard.type('SECOND');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(30);
  await page.keyboard.press('Enter');
  await p;
  const ents = await added(b);
  check('TEXT click relocates', ents.length === 2 && near(ents[0].p.x, 120, 0.5) && near(ents[1].p.x, 160, 0.5) && ents[1].text === 'SECOND', JSON.stringify(ents.map((e) => [e.text, e.p])));
  await page.evaluate((del) => window.app.doc.tx('x', () => del.forEach((id) => window.app.doc.remove(id))), ents.map((e) => e.id));
}

// Double-click a text to edit it in place
{
  const t = await page.evaluate(() => [...window.app.doc.entities.values()].find((e) => e.type === 'text' && e.text === 'DUTY'));
  const c = await worldToClient(page, { x: t.p.x + 3, y: t.p.y + 1.5 });
  await page.mouse.dblclick(c.x, c.y);
  await page.waitForTimeout(150);
  const focused = await page.evaluate(() => document.activeElement?.classList.contains('draw-inline-edit') && document.activeElement.value);
  check('double-click opens in-place editor with the text', focused === 'DUTY', String(focused));
  await page.keyboard.press('Control+a');
  await page.keyboard.type('STANDBY');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(80);
  const now = await page.evaluate((id) => window.app.doc.get(id)?.text, t.id);
  check('double-click edit applied', now === 'STANDBY', String(now));
  await page.evaluate(() => window.app.doc.undo());
  const undone = await page.evaluate((id) => window.app.doc.get(id)?.text, t.id);
  check('text edit undo', undone === 'DUTY', String(undone));
}

// Dimension text override via TEXTEDIT
{
  const d = await cmd('DLI', ['120,100', '180,100', '150,110']);
  const id = d.ents[0].id;
  const p = page.evaluate(() => window.app.run('TEXTEDIT'));
  await page.waitForTimeout(50);
  const c = await worldToClient(page, { x: 150, y: 110 });
  await page.mouse.click(c.x, c.y);
  await page.waitForTimeout(80);
  await page.keyboard.press('Control+a');
  await page.keyboard.type('<> TYP');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(50);
  await page.evaluate(() => window.app.input.submitText(''));
  await p;
  const txt = await page.evaluate((id) => window.app.doc.get(id)?.text, id);
  check('TEXTEDIT dimension override', txt === '<> TYP', String(txt));
}

// FIND & replace
{
  await cmd('TEXT', ['10,100', '3', '0', 'LINE P-101 TO P-1010', '']);
  await page.evaluate(() => window.app.run('FIND'));
  await page.waitForTimeout(80);
  check('FIND panel open', await page.evaluate(() => !!document.querySelector('.draw-find')));
  await page.fill('.draw-find-in', 'p-101');
  await page.press('.draw-find-in', 'Enter');
  await page.waitForTimeout(50);
  const n = await page.evaluate(() => document.querySelectorAll('.draw-find-item').length);
  check('FIND results', n === 2, String(n));
  await page.screenshot({ path: `${OUT}\\03-find.png` });
  await page.locator('.draw-find-opts').first().locator('input').nth(1).check();
  await page.fill('.draw-find-repl', 'P-202');
  await page.click('.draw-find-replace-all');
  await page.waitForTimeout(50);
  const texts = await page.evaluate(() => [...window.app.doc.entities.values()].filter((e) => e.type === 'text').map((e) => e.text));
  check('FIND replace all (whole word)', texts.includes('PUMP P-202') && texts.includes('LINE P-202 TO P-1010'), JSON.stringify(texts));
  await page.evaluate(() => window.app.doc.undo());
  const texts2 = await page.evaluate(() => [...window.app.doc.entities.values()].filter((e) => e.type === 'text').map((e) => e.text));
  check('FIND replace all is one undo step', texts2.includes('PUMP P-101') && texts2.includes('LINE P-101 TO P-1010'), JSON.stringify(texts2));
  await page.keyboard.press('Escape');
  check('FIND panel closes on Esc', await page.evaluate(() => !document.querySelector('.draw-find')));
  await page.evaluate(() => window.app.renderer.over.focus());
  await page.keyboard.press('Control+f');
  await page.waitForTimeout(80);
  check('Ctrl+F opens FIND', await page.evaluate(() => !!document.querySelector('.draw-find')));
  await page.keyboard.press('Escape');
}

await page.evaluate(() => window.app.zoomExtents());
await page.waitForTimeout(200);
await page.screenshot({ path: `${OUT}\\04-mouse.png` });

check('no console errors', errors.length === 0, JSON.stringify(errors.slice(0, 5)));
console.log(`\n${passes} passed, ${failures.length} failed`);
if (failures.length) console.log(failures.join('\n'));
await closeApp(browser);
process.exit(failures.length ? 1 : 0);
