// Browser test for what sets PHA Prep apart: tools stay on, only highlights and boundaries can be
// picked, the drawing is locked, boundaries without their line. Uses the real mouse and keyboard.
//   node tests/pha/e2e-prep.mjs   (app server must be running; APP_URL overrides the URL)
import { PDFDocument } from 'pdf-lib';
import { closeApp, openApp, worldToClient } from '../../scripts/e2e-helpers.mjs';

let failures = 0;
const check = (cond, msg) => {
  if (cond) console.log('  ok   ' + msg);
  else {
    failures++;
    console.log('  FAIL ' + msg);
  }
};

const { browser, page, errors } = await openApp();
const wait = (ms = 60) => page.waitForTimeout(ms);
const click = async (x, y, opts) => {
  const c = await worldToClient(page, { x, y });
  await page.mouse.move(c.x, c.y);
  await page.mouse.click(c.x, c.y, opts);
  await wait();
};
const drag = async (a, b) => {
  const p = await worldToClient(page, a);
  const q = await worldToClient(page, b);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move((p.x + q.x) / 2, (p.y + q.y) / 2);
  await page.mouse.move(q.x, q.y);
  await page.mouse.up();
  await wait();
};
const key = async (k) => {
  await page.keyboard.press(k);
  await wait();
};
const tool = async (cmd) => {
  await page.click(`.pha-toolbar .pha-tool[data-cmd="${cmd}"]`);
  await wait();
};
const ws = async (w) => {
  await page.click(`.ws-btn[data-ws="${w}"]`);
  await wait();
};
/** Running command, lit toolbar button, highlight groups by kind, selection, drawing fingerprint. */
const state = () =>
  page.evaluate(() => {
    const app = window.app;
    const groups = {};
    const drawing = [];
    for (const e of app.doc.entities.values()) {
      if (e.data?.['pha.id']) (groups[e.data['pha.id']] ??= []).push(e);
      else drawing.push(e);
    }
    return {
      cmd: app.active?.def.name ?? null,
      lit: [...document.querySelectorAll('.pha-tool.running')].map((b) => b.dataset.cmd).join(),
      groups: Object.values(groups).map((es) => ({ kind: es[0].data['pha.kind'], node: es[0].data['pha.node'], types: es.map((e) => e.type).sort().join(), ids: es.map((e) => e.id).sort().join() })),
      sel: [...app.selection].sort().join(),
      hover: app.renderer.overlay.hover,
      drawing: JSON.stringify(drawing),
      log: [...document.querySelectorAll('.cmdline-host *')].filter((n) => !n.childElementCount).map((n) => n.textContent).join('\n').slice(-400),
    };
  });

try {
  await page.evaluate(() => {
    const doc = window.app.doc;
    window.app.settings.osnap = window.app.settings.polar = false;
    doc.tx('drawing', () => {
      for (const y of [100, 150, 200]) doc.add({ type: 'line', layer: '0', p1: { x: 50, y }, p2: { x: 450, y } });
      doc.add({ type: 'text', layer: '0', p: { x: 300, y: 250 }, text: 'P-101', height: 12, rot: 0 });
      doc.add({ type: 'circle', layer: '0', c: { x: 500, y: 150 }, r: 20 });
    });
    window.app.view.fit({ minX: 0, minY: 0, maxX: 600, maxY: 350 }, 0.02);
    window.pha.addNode('Feed');
    window.pha.addNode('Tower');
    window.pha.setCurrentNode('N-1');
  });
  const original = (await state()).drawing;

  console.log('workspace');
  const panels = () => page.evaluate(() => [...document.querySelectorAll('.dtab')].filter((t) => t.offsetParent).map((t) => t.textContent + (t.classList.contains('active') ? '*' : '')).join());
  const editPanels = await panels();
  await ws('prep');
  let s = await state();
  check(s.lit === 'NODESELECT' && s.cmd === null, 'Prep starts in Select');
  check(!/Library|Layers|Properties|Changes/.test(await panels()), 'no drafting panels: ' + (await panels()));
  check((await page.textContent('.pha-tab.on')).startsWith('Nodes'), 'the PHA panel shows the nodes');

  console.log('tools stay on');
  await tool('NODELINE');
  for (const y of [100, 150]) {
    await click(60, y);
    await click(200, y);
    await key('Enter');
  }
  s = await state();
  check(s.groups.length === 2 && s.cmd === 'NODELINE' && s.lit === 'NODELINE', 'Highlight line is still on after two highlights');
  await page.selectOption('.pha-node-sel', 'N-2');
  await click(60, 200);
  await click(200, 200);
  await click(200, 220, { button: 'right' }); // right-click finishes too
  s = await state();
  check(s.groups.length === 3 && s.groups[2].node === 'N-2' && s.cmd === 'NODELINE', 'the node can be changed while the tool is on');
  await key('Control+z');
  s = await state();
  check(s.groups.length === 2 && s.cmd === 'NODELINE', 'undo takes back one highlight and the tool stays on');
  await key('Control+y');
  await click(60, 220);
  await key('Escape');
  s = await state();
  check(s.groups.length === 3 && s.cmd === 'NODELINE', 'Esc drops a half-drawn highlight, not the tool');
  await tool('NODEAREA');
  await click(470, 110);
  await click(530, 190);
  await click(470, 210);
  await click(530, 240);
  s = await state();
  check(s.groups.filter((g) => g.kind === 'area').length === 2 && s.cmd === 'NODEAREA' && s.lit === 'NODEAREA', 'Highlight area stays on');
  await tool('NODEFLAG');
  await click(250, 100);
  await click(300, 100);
  s = await state();
  check(s.groups.filter((g) => g.kind === 'boundary').length === 2 && s.cmd === 'NODEFLAG', 'Boundary stays on');

  console.log('boundary without its line');
  await tool('NODELABEL');
  await click(350, 150);
  const c = await worldToClient(page, { x: 400, y: 150 });
  await page.mouse.dblclick(c.x, c.y);
  await wait();
  s = await state();
  const labels = s.groups.filter((g) => g.types === 'hatch,polyline,text,wipeout');
  check(labels.length === 2 && labels.every((g) => g.kind === 'boundary'), 'box and number only, one per place even on a double-click ' + JSON.stringify(labels.map((g) => g.types)));
  check(s.groups.filter((g) => g.types === 'circle,hatch,polyline,polyline,text').length === 2, 'the normal boundary keeps its line and dot');
  const centred = await page.evaluate(() => {
    const t = [...window.app.doc.entities.values()].filter((e) => e.type === 'text' && e.data?.['pha.kind'] === 'boundary').map((e) => e.p);
    return t.some((p) => Math.abs(p.x - 350) < 1 && Math.abs(p.y - 150) < 1);
  });
  check(centred, 'the box is centered on the click');
  check(s.cmd === 'NODELABEL' && s.lit === 'NODELABEL', 'it stays on as well');

  console.log('drawing by hand');
  const count = async () => (await state()).groups.length;
  let n = await count();
  await tool('NODEAREA');
  await drag({ x: 100, y: 280 }, { x: 150, y: 310 });
  await drag({ x: 200, y: 280 }, { x: 250, y: 310 });
  const areas = await page.evaluate(() => [...window.app.doc.entities.values()].filter((e) => e.type === 'hatch' && e.data?.['pha.kind'] === 'area').slice(-2).map((e) => e.loops[0].map((p) => Math.round(p.x))).map((x) => [Math.min(...x), Math.max(...x)].join('-')).join());
  check((await count()) === n + 2 && areas === '100-150,200-250', 'areas can be dragged, one after the other ' + areas);
  await key('Control+z');
  await key('Control+z');
  await tool('NODELINE');
  await click(60, 300);
  await click(200, 300);
  await key('Control+z');
  check((await count()) === n && (await state()).cmd === 'NODELINE', 'undo while drawing drops only the unfinished highlight');
  await click(60, 300);
  await click(200, 300);
  await page.focus('.pha-node-sel');
  await page.selectOption('.pha-node-sel', 'N-1');
  await key('Enter');
  check((await count()) === n + 1, 'Enter finishes the highlight after changing the node');
  await key('Control+z');
  await page.selectOption('.pha-node-sel', 'N-2');
  await page.evaluate(() => void (window.app.settings.osnap = window.app.settings.polar = true));
  for (const [cmd, x] of [['NODEFLAG', 450], ['NODELABEL', 50]]) {
    await tool(cmd);
    n = await count();
    const at = await worldToClient(page, { x, y: 200 });
    await page.mouse.dblclick(at.x - 5, at.y + 4);
    await wait();
    check((await count()) === n + 1, `${cmd}: a double-click near a pipe end leaves one boundary`);
    await key('Control+z');
  }
  await page.evaluate(() => void (window.app.settings.osnap = window.app.settings.polar = false));

  console.log('select: highlights only');
  await tool('NODESELECT');
  s = await state();
  check(s.cmd === null && s.lit === 'NODESELECT', 'the Select button leaves the tool');
  await tool('NODELINE');
  await key('Escape');
  s = await state();
  check(s.cmd === null && s.lit === 'NODESELECT', 'so does Esc when nothing is half-drawn');
  await click(430, 100);
  s = await state();
  check(s.sel === '' && s.hover === null, 'a pipe does not react to the cursor or a click');
  await click(100, 100);
  s = await state();
  check(s.sel === s.groups[0].ids, 'and the next click on a highlight selects it');
  await key('Escape');
  await click(300, 254);
  await key('Escape');
  await page.mouse.dblclick(...Object.values(await worldToClient(page, { x: 305, y: 254 })));
  await wait(150);
  check(!(await page.evaluate(() => !!document.querySelector('.canvas-host textarea, .canvas-host input, .dlg'))), 'double-click does not edit drawing text');
  await key('Escape');
  await click(100, 100);
  s = await state();
  check(s.sel === s.groups[0].ids, 'clicking a highlight over a pipe selects the highlight');
  await key('Escape');
  await click(508, 150);
  s = await state();
  check(s.sel.split(',').length === 2 && s.groups.some((g) => g.kind === 'area' && g.ids === s.sel), 'clicking an area selects its fill and outline');
  await key('Escape');
  await drag({ x: 20, y: 50 }, { x: 580, y: 300 });
  s = await state();
  const all = s.groups.flatMap((g) => g.ids.split(',')).sort().join();
  check(s.sel === all, 'a window selects highlights and boundaries only');
  await key('Escape');
  await key('Control+a');
  s = await state();
  check(s.sel === all, 'so does Ctrl+A');
  await key('Escape');

  console.log('editing highlights');
  const groupsBefore = (await state()).groups.length;
  await click(100, 150);
  await key('Delete');
  s = await state();
  check(s.groups.length === groupsBefore - 1 && s.drawing === original, 'Delete removes the selected highlight only');
  const afterDelete = s.groups.length;
  await key('Control+z');
  s = await state();
  check(s.groups.length === afterDelete + 1, 'undo brings it back');
  await click(508, 150);
  await click(530, 190); // grip on the corner
  await click(550, 200);
  const area = await page.evaluate(() => {
    const es = [...window.app.doc.entities.values()].filter((e) => e.data?.['pha.kind'] === 'area');
    const h = es.find((e) => e.type === 'hatch');
    const o = es.find((e) => e.type === 'polyline' && e.data['pha.id'] === h.data['pha.id']);
    return { same: JSON.stringify(h.loops[0]) === JSON.stringify(o.pts), maxX: Math.max(...o.pts.map((p) => p.x)) };
  });
  check(area.same && Math.abs(area.maxX - 550) < 1, 'dragging a corner reshapes fill and outline together ' + JSON.stringify(area));
  await key('Escape');
  const flagBefore = await page.evaluate(() => {
    const t = [...window.app.doc.entities.values()].find((e) => e.type === 'circle' && e.data?.['pha.kind'] === 'boundary');
    return { id: t.data['pha.id'], c: t.c };
  });
  await click(flagBefore.c.x, flagBefore.c.y + 5);
  await click(flagBefore.c.x, flagBefore.c.y);
  await click(flagBefore.c.x + 20, flagBefore.c.y + 30);
  const moved = await page.evaluate(({ id, c }) => {
    const es = [...window.app.doc.entities.values()].filter((e) => e.data?.['pha.id'] === id);
    const dot = es.find((e) => e.type === 'circle');
    const text = es.find((e) => e.type === 'text');
    const pole = es.find((e) => e.type === 'polyline' && !e.closed);
    return { dx: dot.c.x - c.x, dy: dot.c.y - c.y, pole: pole.pts[0].x - c.x, gap: text.p.y - dot.c.y, r: dot.r };
  }, flagBefore);
  check(Math.abs(moved.dx - 20) < 1 && Math.abs(moved.dy - 30) < 1 && Math.abs(moved.pole - moved.dx) < 1e-6 && Math.abs(moved.gap - 11) < 1e-6 && Math.abs(moved.r - 0.9) < 1e-9, 'dragging a boundary moves all of it ' + JSON.stringify(moved));
  await key('Escape');
  await tool('NODEERASE');
  const before = (await state()).groups.length;
  await click(350, 152);
  await click(400, 152);
  s = await state();
  check(s.groups.length === before - 2 && s.cmd === 'NODEERASE', 'Erase stays on, one click per item');
  await click(430, 100);
  s = await state();
  check(s.drawing === original && s.cmd === 'NODEERASE', 'Erase does nothing to the drawing');
  await tool('NODESELECT');

  console.log('the drawing is locked');
  for (const cmd of ['LINE', 'EXPLODE', 'COPYCLIP', 'PASTECLIP', 'RLCLOUD', 'LAYER', 'PROPERTIES', 'AUTOBLOCK']) await page.evaluate((x) => void window.app.run(x), cmd);
  await wait(150);
  s = await state();
  check(s.cmd === null && s.drawing === original && /not available in PHA Prep/.test(s.log), 'drafting and redline commands are refused with a message');
  await click(20, 320, { button: 'right' });
  const menu = await page.evaluate(() => [...document.querySelectorAll('.ctxmenu *')].filter((n) => !n.childElementCount).map((n) => n.textContent).join('|'));
  check(menu.includes('Show whole sheet') && !/Paste|Quick Select|Details|Select similar|Repeat/.test(menu), 'the right-click menu offers only what works here: ' + menu);
  await key('Escape');
  await key('Escape');
  await page.evaluate(() => window.app.clearSelection());
  await ws('edit');
  check((await panels()) === editPanels, 'Edit has its panels back: ' + (await panels()));
  await page.evaluate(() => window.app.doc.tx('Move pipe', () => window.app.doc.modify([...window.app.doc.entities.values()][0].id, (e) => void (e.p1 = { x: 55, y: 100 }))));
  const edited = (await state()).drawing;
  await ws('prep');
  await key('Control+z');
  s = await state();
  check(s.drawing === edited && /locked in PHA Prep/.test(s.log), 'undo in Prep leaves an edit made in Edit alone');

  await page.evaluate(() => {
    const doc = window.app.doc;
    for (const on of [false, true]) doc.setLayer({ ...doc.layers.get('PHA-NODES'), on });
  });
  await key('Control+z');
  check(await page.evaluate(() => window.app.doc.layers.get('PHA-NODES').on), 'undo in Prep cannot switch the highlights off');
  await page.evaluate(() => { window.app.doc.undo(); window.app.doc.undo(); });

  console.log('Edit and PHA Update leave the highlights alone');
  for (const w of ['edit', 'update']) {
    await ws(w);
    await click(100, 100);
    s = await state();
    check(s.sel.split(',').length === 1 && !s.groups.some((g) => g.ids.includes(s.sel)), `${w}: clicking a highlighted pipe selects the pipe`);
    await key('Escape');
    await key('Control+a');
    s = await state();
    check(s.sel.split(',').length === 5, `${w}: Ctrl+A leaves highlights out`);
    await key('Escape');
  }
  await ws('edit');
  await page.evaluate(() => window.app.input.el?.focus?.());
  await key('Enter');
  check(await page.evaluate(() => document.body.dataset.workspace === 'edit'), 'Enter in Edit does not bring a Prep tool back');
  await key('Escape');
  const text = await worldToClient(page, { x: 300, y: 250 });
  await page.mouse.dblclick(text.x + 2, text.y - 2);
  await wait(200);
  check((await state()).cmd !== 'GRIPEDIT', 'a double-click on a grip opens the editor instead of dragging');
  await key('Escape');
  await key('Escape');
  await page.evaluate(() => document.activeElement?.blur?.());
  await click(150, 100);
  await click(450, 100); // end grip of the pipe
  await click(470, 110);
  const end = await page.evaluate(() => [...window.app.doc.entities.values()][0].p2);
  check(Math.abs(end.x - 470) < 2 && Math.abs(end.y - 110) < 2, 'grips stretch drawing objects in Edit ' + JSON.stringify(end));
  await key('Escape');
  await page.evaluate(() => window.app.doc.tx('off', () => window.app.doc.setLayer({ ...window.app.doc.layers.get('PHA-NODES'), on: false, locked: true })));
  await ws('prep');
  check(await page.evaluate(() => ((l) => l.on && !l.locked)(window.app.doc.layers.get('PHA-NODES'))), 'Prep turns the highlight layer back on');

  console.log('first node, sheets');
  const pdf = await PDFDocument.create();
  for (let k = 0; k < 3; k++) {
    const p = pdf.addPage([1191, 842]);
    for (let i = 0; i < 10; i++) p.drawLine({ start: { x: 100, y: 200 + i * 40 + k }, end: { x: 900, y: 200 + i * 40 + k }, thickness: 1 });
  }
  const bytes = Array.from(await pdf.save());
  await page.evaluate(async (bytes) => {
    window.app.discardConfirmed = window.app.doc.revision;
    await window.app.openFile(new File([new Uint8Array(bytes)], 'Prep set.pdf', { type: 'application/pdf' }));
  }, bytes);
  await wait(300);
  await tool('NODELINE');
  await page.waitForSelector('.dlg');
  await key('Escape');
  s = await state();
  check(s.cmd === null && s.lit === 'NODESELECT', 'cancelling the New node dialog returns to Select');
  await tool('NODELINE');
  await page.waitForSelector('.dlg');
  await key('Enter');
  await wait(100);
  for (const go of ['openSheet', 'SHEETNEXT']) {
    await page.evaluate(async (go) => (go === 'openSheet' ? window.sheets.openSheet(2) : window.app.run(go)), go);
    await page.waitForFunction((n) => window.sheets.active === n && window.app.active?.def.name === 'NODELINE' && window.app.input.pending, go === 'openSheet' ? 2 : 3, { timeout: 8000 }).catch(() => {});
    s = await state();
    check(s.cmd === 'NODELINE' && (await page.evaluate(() => window.sheets.active)) === (go === 'openSheet' ? 2 : 3), `the tool is still on after switching sheets (${go})`);
  }
  await wait(900);
  check(await page.evaluate(() => [...window.app.doc.assets.keys()].some((k) => /baseline/i.test(k)) && !window.app.doc.dirty), 'the change-tracking baseline is captured while a tool is on');
  await page.evaluate(() => window.app.input.submitText('100,100'));
  await page.evaluate(() => window.app.input.submitText('200,100'));
  await key('Enter');
  s = await state();
  check(s.groups.length === 1 && s.cmd === 'NODELINE', 'and draws on the new sheet');
  await page.evaluate(() => void window.app.run('SHEETGOTO'));
  await wait();
  await page.evaluate(() => window.app.input.submitText('1'));
  await page.waitForFunction(() => window.sheets.active === 1 && window.app.active?.def.name === 'NODELINE', null, { timeout: 8000 }).catch(() => {});
  check((await state()).cmd === 'NODELINE' && (await page.evaluate(() => window.sheets.active)) === 1, 'SHEETGOTO works and the tool comes back');

  for (const cmd of ['OPEN', 'SHEETOPEN']) {
    const chooser = page.waitForEvent('filechooser');
    await page.evaluate((c) => void window.app.run(c), cmd);
    await (await chooser).setFiles({ name: `${cmd}.pdf`, mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
    const ok = await page.waitForFunction((n) => window.sheets.set?.name === n && window.sheets.attached && !window.app.active && ![...document.querySelectorAll('.busy')].some((b) => getComputedStyle(b).display !== 'none'), `${cmd}.pdf`, { timeout: 15000 }).then(() => true, () => false);
    check(ok, `${cmd} opens a PDF`);
  }

  console.log('console errors:', errors.length ? errors : 'none');
  check(errors.length === 0, 'no console errors');
} finally {
  await closeApp(browser);
}
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
