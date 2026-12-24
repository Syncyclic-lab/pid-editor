// Browser test: main flows of the symbol library module.
//   node tests/pid-library/e2e-flow.mjs
// Placement (typed / keywords / attributes dialog), inline alignment + pipe break in one undo step,
// library panel (search, click, drag & drop), INSERT dialog, BLOCK, ATTEDIT (double-click), EATTEDIT,
// ATTSYNC, BREDEFINE, RENAME, PURGE, ATTDISP, LIBSAVE, TITLEBLOCK.
import { closeApp, openApp, runCommand } from '../../scripts/e2e-helpers.mjs';
import { check, clickDialogButton, clickWorld, ents, near, select, setPrefs, shot, sleep, start, summary, type, waitDialog, waitDone, waitInput, worldToClient, zoom } from './helpers.mjs';

const { browser, page, errors } = await openApp({ page: { viewport: { width: 1600, height: 1000 } } });

/** Set dialog fields by their exact label text. */
async function fillDlg(values) {
  await page.evaluate((values) => {
    const dlg = [...document.querySelectorAll('.dlg')].pop();
    for (const [label, v] of Object.entries(values)) {
      const row = [...dlg.querySelectorAll('.form-row')].find((r) => r.querySelector('label')?.textContent.trim() === label);
      if (!row) throw new Error('no dialog field ' + label);
      const el = row.querySelector('input, select, textarea');
      if (el.type === 'checkbox') el.checked = !!v;
      else el.value = String(v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }, values);
}

async function section(name, fn) {
  console.log(`\n# ${name}`);
  try {
    await fn();
  } catch (e) {
    check(false, `${name}: exception`, String(e?.stack ?? e).split('\n').slice(0, 4).join(' | '));
    await page.evaluate(() => {
      document.querySelectorAll('.dlg-backdrop').forEach((d) => d.remove());
      window.app.cancel();
    });
    await sleep(100);
  }
}

const inserts = (block) => ents(page, block ? `e.type === 'insert' && e.block === ${JSON.stringify(block)}` : `e.type === 'insert'`);
const attr = (e, tag) => e?.attribs?.find((a) => a.tag === tag)?.value;

try {
  await setPrefs(page, { promptAttrs: false, autoAlign: true, recent: [], favorites: [] });
  await zoom(page, { minX: -20, minY: -60, maxX: 220, maxY: 80 }, 0.02);

  await section('aliases resolve to library commands', async () => {
    const res = await page.evaluate(() => {
      const want = { I: 'INSERT', B: 'BLOCK', PU: 'PURGE', REN: 'RENAME', ATE: 'ATTEDIT', TB: 'TITLEBLOCK', SYM: 'INSERTSYMBOL', LIB: 'LIBRARY', EATT: 'EATTEDIT', ATT: 'ATTDEF' };
      return Object.entries(want).filter(([a, n]) => window.app.commands.get(a)?.name !== n).map(([a]) => a + '->' + window.app.commands.get(a)?.name);
    });
    check(res.length === 0, 'aliases I B PU REN ATE TB SYM LIB EATT ATT', res);
  });

  await section('INSERTSYMBOL typed name, point, Enter', async () => {
    const r = await runCommand(page, 'INSERTSYMBOL', ['PID_VALVE_GATE', '100,60', '']);
    check(r.finished, 'command finished');
    const [g] = await inserts('PID_VALVE_GATE');
    check(!!g, 'gate valve inserted');
    check(g && near(g.p.x, 100) && near(g.p.y, 60), 'at typed point', g?.p);
    check(g?.layer === 'VALVES', 'on layer VALVES', g?.layer);
    check(attr(g, 'TAG') === 'HV-101', 'TAG auto-numbered HV-101', attr(g, 'TAG'));
    const blk = await page.evaluate(() => !!window.app.doc.blocks.get('PID_VALVE_GATE'));
    check(blk, 'block definition copied into the drawing');
    // second placement continues the numbering; R rotates 90; short name lookup
    await runCommand(page, 'SYM', ['VALVE_GLOBE', 'R', '130,60', '140,60', '']);
    const gl = await inserts('PID_VALVE_GLOBE');
    check(gl.length === 2, 'continuous placement placed 2 globe valves', gl.length);
    check(gl.every((e) => near(e.rot, Math.PI / 2, 1e-9)), 'R keyword rotated 90°', gl.map((e) => e.rot));
    check(gl.map((e) => attr(e, 'TAG')).join(',') === 'HV-102,HV-103', 'numbering continues HV-102, HV-103', gl.map((e) => attr(e, 'TAG')));
    // Esc right away: nothing placed, no error
    await start(page, 'INSERTSYMBOL');
    await type(page, 'PID_VALVE_BALL');
    await waitInput(page);
    await page.evaluate(() => window.app.cancel());
    await waitDone(page);
    check((await inserts('PID_VALVE_BALL')).length === 0, 'Esc cancels without placing');
    // unknown name
    const r2 = await runCommand(page, 'INSERTSYMBOL', ['NO_SUCH_SYMBOL']);
    check(r2.finished, 'unknown symbol name ends the command gracefully');
  });

  await section('instrument bubble: FUNC/LOOP attributes', async () => {
    await runCommand(page, 'INSERTSYMBOL', ['PID_INST_FIELD', '170,60', '']);
    const [b] = await inserts('PID_INST_FIELD');
    check(b?.layer === 'INSTRUMENT', 'bubble on INSTRUMENT', b?.layer);
    check(attr(b, 'FUNC') === 'PT' && attr(b, 'LOOP') === '101', 'FUNC PT / LOOP 101', b?.attribs?.map((a) => a.tag + '=' + a.value));
  });

  await section('attribute prompt dialog on placement', async () => {
    await setPrefs(page, { promptAttrs: true });
    await start(page, 'INSERTSYMBOL');
    await type(page, 'PID_EQ_PUMP_CENTRIFUGAL');
    await type(page, '40,-45');
    await waitDialog(page);
    const tagVal = await page.inputValue('.dlg input[data-tag="TAG"]');
    check(tagVal === 'P-101', 'dialog pre-fills auto tag P-101', tagVal);
    await page.fill('.dlg input[data-tag="TAG"]', 'P-201A');
    await page.fill('.dlg input[data-tag="DESC"]', 'FEED PUMP');
    await clickDialogButton(page, 'Place');
    await waitInput(page);
    await type(page, '');
    await waitDone(page);
    const [p] = await inserts('PID_EQ_PUMP_CENTRIFUGAL');
    check(attr(p, 'TAG') === 'P-201A' && attr(p, 'DESC') === 'FEED PUMP', 'dialog values stored', p?.attribs?.map((a) => a.value));
    check(p?.layer === 'EQUIPMENT', 'pump on EQUIPMENT', p?.layer);
    const counter = await page.evaluate(() => window.app.doc.settings.tagCounters?.P);
    check(counter === 202, 'tag counter advanced past P-201', counter);
    await setPrefs(page, { promptAttrs: false });
  });

  await section('new symbols go on from the tag that was typed', async () => {
    const tanks = async () => (await ents(page, `e.type === 'insert' && e.block.startsWith('PID_EQ_TANK')`)).map((e) => attr(e, 'TAG')).join();
    await runCommand(page, 'INSERTSYMBOL', ['PID_EQ_TANK_CONE_ROOF', '300,-45', '']);
    const [t] = await inserts('PID_EQ_TANK_CONE_ROOF');
    // in the Edit Attributes dialog
    await select(page, [t.id]);
    await start(page, 'ATTEDIT');
    await waitDialog(page);
    await page.fill('.dlg input[data-tag="TAG"]', 'T-126');
    await clickDialogButton(page, 'OK');
    await waitDone(page);
    await runCommand(page, 'INSERTSYMBOL', ['PID_EQ_TANK_CONE_ROOF', '350,-45', '400,-45', '']);
    check((await tanks()) === 'T-126,T-127,T-128', 'after T-126 come T-127 and T-128', await tanks());
    // in the Properties panel
    await select(page, [t.id]);
    await page.evaluate(() => {
      const l = [...document.querySelectorAll('.pp-grid label')].find((x) => x.textContent === 'TAG');
      const i = l.nextElementSibling;
      i.value = 'TANK-0007';
      i.dispatchEvent(new Event('change'));
    });
    await runCommand(page, 'INSERTSYMBOL', ['PID_EQ_TANK_OPEN', '450,-45', '']);
    check((await tanks()) === 'TANK-0007,T-127,T-128,TANK-0008', 'another tank follows the Properties panel too', await tanks());
    await page.evaluate(() => window.app.clearSelection());
  });

  await section('inline alignment: valve on a PIPE breaks it in one undo step', async () => {
    const pr = await runCommand(page, 'PIPE', ['0,0', '200,0', '']);
    check(pr.finished, 'PIPE drawn');
    const pipes0 = await ents(page, `e.layer === 'PROCESS'`);
    check(pipes0.length === 1, 'one process line', pipes0.length);
    const before = await page.evaluate(() => window.app.doc.entities.size);
    const tol = await page.evaluate(() => window.app.view.px(1));
    await start(page, 'INSERTSYMBOL');
    await type(page, 'PID_VALVE_GATE');
    await waitInput(page);
    // hover near the pipe (a few pixels off) and check the live preview is aligned
    const c = await worldToClient(page, { x: 61.3, y: tol * 5 });
    await page.mouse.move(c.x, c.y);
    await sleep(120);
    const prev = await page.evaluate(() => window.app.renderer.overlay.preview.length);
    check(prev > 0, 'preview follows the cursor', prev);
    await page.mouse.click(c.x, c.y);
    await sleep(150);
    await type(page, '');
    await waitDone(page);
    const v = (await inserts('PID_VALVE_GATE')).find((e) => Math.abs(e.p.y) < 1);
    check(!!v && near(v.p.y, 0, 1e-9), 'valve snapped onto the pipe centreline', v?.p);
    check(v && near(v.rot, 0, 1e-9), 'valve rotated to the pipe direction (0)', v?.rot);
    const pipes = await ents(page, `e.layer === 'PROCESS'`);
    check(pipes.length === 2, 'pipe broken into two pieces', pipes.length);
    if (pipes.length === 2 && v) {
      const xs = pipes.flatMap((e) => (e.type === 'line' ? [e.p1.x, e.p2.x] : e.pts.map((q) => q.x))).sort((a, b) => a - b);
      const gapL = xs.find((x) => x > 1 && x < v.p.x);
      const gapR = xs.find((x) => x > v.p.x && x < 199);
      check(near(gapL, v.p.x - 3, 1e-6) && near(gapR, v.p.x + 3, 1e-6), 'gap matches pid.gap [-3,3]', { gapL, gapR, at: v.p.x });
    }
    const label = await page.evaluate(() => window.app.doc.undoLabel());
    await page.evaluate(() => window.app.doc.undo());
    const after = await ents(page, `e.layer === 'PROCESS'`);
    const size = await page.evaluate(() => window.app.doc.entities.size);
    check(after.length === 1 && size === before, 'one UNDO restores the pipe and removes the valve', { label, pipes: after.length, size, before });
    await page.evaluate(() => window.app.doc.redo());
    check((await ents(page, `e.layer === 'PROCESS'`)).length === 2, 'REDO re-applies insert + break');
  });

  await section('vertical pipe: directional check valve follows flow', async () => {
    await runCommand(page, 'PIPE', ['185,10', '185,70', '']);
    const tol = await page.evaluate(() => window.app.view.px(1));
    await start(page, 'INSERTSYMBOL');
    await type(page, 'PID_VALVE_CHECK');
    await waitInput(page);
    await clickWorld(page, { x: 185 + tol * 4, y: 37.3 });
    await sleep(100);
    await type(page, '');
    await waitDone(page);
    const [ck] = await inserts('PID_VALVE_CHECK');
    check(!!ck && near(ck.p.x, 185, 1e-9), 'check valve on the vertical pipe', ck?.p);
    check(ck && near(ck.rot, Math.PI / 2, 1e-9), 'rotated +90° (flow upward)', ck?.rot);
    const pieces = await ents(page, `e.layer === 'PROCESS' && (e.type === 'polyline' ? e.pts.every(q => Math.abs(q.x - 185) < 1e-6) : false)`);
    check(pieces.length === 2, 'vertical pipe broken', pieces.length);
  });

  await section('library panel: search + click to place', async () => {
    await page.evaluate(() => window.app.run('LIBRARY'));
    await sleep(100);
    const visible = await page.isVisible('.pidlib');
    if (!visible) await page.evaluate(() => window.app.run('LIBRARY'));
    await page.fill('.pidlib-search', 'butterfly');
    await sleep(100);
    const n = await page.$$eval('.pidlib-tile', (t) => t.length);
    check(n >= 2, 'search "butterfly" shows butterfly valves', n);
    await page.fill('.pidlib-search', '');
    await sleep(100);
    const secs = await page.$$eval('.pidlib-sec-title', (s) => s.map((x) => x.textContent));
    check(['Favorites', 'Drawing groups', 'My Library', 'Valves', 'Instruments', 'Equipment'].every((s) => secs.includes(s)), 'sections present', secs);
    const thumbs = await page.$$eval('.pidlib-tile .pidlib-thumb svg path, .pidlib-tile .pidlib-thumb svg circle', (x) => x.length);
    check(thumbs > 200, 'SVG thumbnails rendered', thumbs);
    await page.click('.pidlib-tile[data-key="builtin:PID_VALVE_PLUG"]');
    await waitInput(page);
    await page.evaluate(() => window.app.view.fit({ minX: 0, minY: 0, maxX: 200, maxY: 120 }, 0.1)); // out from under the drawer
    await clickWorld(page, { x: 20, y: 40 });
    await sleep(80);
    await type(page, '');
    await waitDone(page);
    check((await inserts('PID_VALVE_PLUG')).length === 1, 'tile click placed a plug valve');
    const recent = await page.$$eval('.pidlib-sec[data-sec="recent"] .pidlib-tile', (t) => t.map((x) => x.dataset.key));
    check(recent.includes('builtin:PID_VALVE_PLUG'), 'Recent section lists it', recent);
    // favorite star
    await page.hover('.pidlib-sec[data-sec="cat:Valves"] .pidlib-tile[data-key="builtin:PID_VALVE_GATE"]');
    await page.click('.pidlib-sec[data-sec="cat:Valves"] .pidlib-tile[data-key="builtin:PID_VALVE_GATE"] .pidlib-star');
    await sleep(150);
    const favs = await page.$$eval('.pidlib-sec[data-sec="favorites"] .pidlib-tile', (t) => t.map((x) => x.dataset.key));
    check(favs.includes('builtin:PID_VALVE_GATE'), 'star adds to Favorites', favs);
    const dwg = await page.$$eval('.pidlib-sec[data-sec="drawing"] .pidlib-tile', (t) => t.length);
    check(dwg === 0, 'built-in blocks are not duplicated under Drawing groups', dwg);
  });

  await section('drag & drop a tile onto the canvas', async () => {
    const target = { x: 60, y: 40 };
    const c = await worldToClient(page, target);
    const src = '.pidlib-sec[data-sec="cat:Valves"] .pidlib-tile[data-key="builtin:PID_VALVE_BALL"]';
    await page.locator(src).scrollIntoViewIfNeeded();
    const sb = await page.locator(src).boundingBox();
    await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2);
    await page.mouse.down();
    await page.mouse.move(sb.x + sb.width / 2 + 30, sb.y + 10, { steps: 4 });
    await page.mouse.move(c.x, c.y, { steps: 12 });
    await sleep(80);
    const prev = await page.evaluate(() => window.app.renderer.overlay.preview.length);
    await page.mouse.up();
    await sleep(250);
    let balls = await inserts('PID_VALVE_BALL');
    let how = 'real mouse drag';
    if (!balls.length) {
      // headless drag emulation unavailable: dispatch the HTML5 events the browser would send
      how = 'synthetic DragEvents';
      await page.evaluate(({ c }) => {
        const over = window.app.renderer.over;
        const dt = new DataTransfer();
        dt.setData('application/x-pid-symbol', 'builtin:PID_VALVE_BALL');
        for (const type of ['dragenter', 'dragover', 'drop']) over.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: c.x, clientY: c.y, dataTransfer: dt }));
      }, { c });
      await sleep(250);
      await page.evaluate(() => window.app.idle());
      balls = await inserts('PID_VALVE_BALL');
    }
    check(balls.length === 1, `dropped ball valve inserted (${how}, preview prims ${prev})`, balls.length);
    check(balls[0] && Math.hypot(balls[0].p.x - target.x, balls[0].p.y - target.y) < 1.5, 'at the drop point', balls[0]?.p);
    const dragging = await page.evaluate(() => document.body.classList.contains('dragging') || !!document.querySelector('.dlg'));
    check(!dragging, 'window file-drop handler ignored the library drop');
  });

  await section('INSERT dialog', async () => {
    await start(page, 'I');
    await waitDialog(page);
    await page.fill('.pidlib-ins-search', 'needle');
    await sleep(80);
    const sel = await page.textContent('.pidlib-ins-row.sel .pidlib-ins-code');
    check(sel === 'PID_VALVE_NEEDLE', 'search selects needle valve', sel);
    await fillDlg({ Scale: 2, 'Rotation (°)': 45 });
    await clickDialogButton(page, 'Insert');
    await waitInput(page);
    await type(page, '90,40');
    await type(page, '');
    await waitDone(page);
    const [n] = await inserts('PID_VALVE_NEEDLE');
    check(!!n && near(n.sx, 2) && near(n.rot, Math.PI / 4, 1e-9), 'needle valve scale 2, rotation 45°', n && { sx: n.sx, rot: n.rot });
    // explode option
    await start(page, 'INSERT');
    await waitDialog(page);
    await page.fill('.pidlib-ins-search', 'PID_NOTE_FLAG');
    await sleep(60);
    await fillDlg({ Scale: 1, 'Rotation (°)': 0, 'Explode after insertion': true });
    await clickDialogButton(page, 'Insert');
    await type(page, '120,40');
    await type(page, '');
    await waitDone(page);
    const flags = await inserts('PID_NOTE_FLAG');
    const parts = await ents(page, `e.layer === 'TEXT' && e.type === 'polyline' && e.pts.length === 5`);
    check(flags.length === 0 && parts.length >= 1, 'explode inserts loose geometry', { flags: flags.length, parts: parts.length });
  });

  await section('BLOCK from selection ({TAG} text becomes an attribute)', async () => {
    const ids = await page.evaluate(() => {
      const d = window.app.doc;
      return d.tx('geo', () => [
        d.add({ type: 'polyline', layer: '0', closed: true, pts: [{ x: 0, y: -30 }, { x: 6, y: -27 }, { x: 6, y: -33 }] }).id,
        d.add({ type: 'polyline', layer: '0', closed: true, pts: [{ x: 12, y: -30 }, { x: 6, y: -27 }, { x: 6, y: -33 }] }).id,
        d.add({ type: 'text', layer: '0', p: { x: 6, y: -24 }, text: '{TAG=XV-1}', height: 2.5, rot: 0, align: 'center', valign: 'bottom' }).id,
      ]);
    });
    await select(page, ids);
    await start(page, 'B');
    await waitDialog(page);
    const intro = await page.textContent('.dlg .form-intro');
    check(/3 object/.test(intro) && /1 attribute/.test(intro), 'dialog reports objects and attribute', intro);
    await fillDlg({ Name: 'MY_VALVE', Description: 'Custom valve', 'P&ID type': 'valve', 'Tag prefix': 'XV', 'Inline symbol (sits on a pipe and breaks it)': true, 'Base point': 'pick', 'Also add to My Library': true });
    await clickDialogButton(page, 'OK');
    await waitInput(page);
    await type(page, '6,-30');
    await waitDone(page);
    const def = await page.evaluate(() => window.app.doc.blocks.get('MY_VALVE'));
    check(!!def, 'block MY_VALVE defined');
    check(def?.entities.length === 2 && def.attdefs.length === 1 && def.attdefs[0].tag === 'TAG' && def.attdefs[0].value === 'XV-1', 'geometry + TAG attdef', def && { n: def.entities.length, atts: def.attdefs });
    check(def?.pid?.inline && near(def.pid.gap[0], -6) && near(def.pid.gap[1], 6) && def.pid.tagPrefix === 'XV', 'inline meta with gap [-6,6]', def?.pid);
    check(def?.entities.every((e) => e.layer === '0'), 'geometry moved to layer 0');
    const left = await page.evaluate((ids) => ids.filter((id) => window.app.doc.get(id)).length, ids);
    const [ins] = await inserts('MY_VALVE');
    check(left === 0 && ins && near(ins.p.x, 6) && near(ins.p.y, -30), 'objects converted to an insert at the base point', { left, p: ins?.p });
    check(ins?.layer === 'VALVES' && attr(ins, 'TAG') === 'XV-1', 'insert on VALVES with TAG XV-1', ins && { layer: ins.layer, tag: attr(ins, 'TAG') });
    await sleep(300);
    const inLib = await page.evaluate(async () => (await import('/src/pid/library/store.ts')).userLibSync().has('MY_VALVE'));
    check(inLib, 'added to My Library');
    const dwgTiles = await page.$$eval('.pidlib-sec[data-sec="drawing"] .pidlib-tile', (t) => t.map((x) => x.dataset.key));
    check(dwgTiles.includes('drawing:MY_VALVE'), 'Drawing blocks section lists MY_VALVE', dwgTiles);
  });

  await section('ATTEDIT via double-click editor', async () => {
    const [g] = (await inserts('PID_VALVE_GATE')).filter((e) => attr(e, 'TAG') === 'HV-101');
    await page.evaluate((id) => window.app.editEntity(window.app.doc.get(id)), g.id);
    await waitDialog(page);
    await page.fill('.dlg input[data-tag="TAG"]', 'HV-999');
    await clickDialogButton(page, 'OK');
    await page.evaluate(() => window.app.idle());
    await sleep(100);
    const e = await page.evaluate((id) => window.app.doc.get(id), g.id);
    check(attr(e, 'TAG') === 'HV-999', 'TAG edited to HV-999', attr(e, 'TAG'));
  });

  await section('EATTEDIT: height + invisible, ATTDISP', async () => {
    const [b] = await inserts('PID_INST_FIELD');
    await select(page, [b.id]);
    await start(page, 'EATTEDIT');
    await waitDialog(page);
    await page.fill('.dlg input[data-tag="LOOP"]', '205');
    await page.evaluate(() => {
      const rows = [...document.querySelectorAll('.dlg .pidlib-att-row.enh:not(.hdr)')];
      const loop = rows.find((r) => r.querySelector('input[data-tag="LOOP"]'));
      loop.querySelector('.pidlib-att-h').value = '3';
      loop.querySelector('input[type=checkbox]').checked = true;
    });
    await clickDialogButton(page, 'OK');
    await waitDone(page);
    const e = await page.evaluate((id) => window.app.doc.get(id), b.id);
    const loop = e.attribs.find((a) => a.tag === 'LOOP');
    check(loop?.value === '205' && near(loop.height, 3) && loop.invisible === true, 'LOOP=205, height 3, invisible', loop);
    const r = await runCommand(page, 'ATTDISP', ['ON']);
    check(r.finished, 'ATTDISP ON');
    await runCommand(page, 'ATTDISP', ['Normal']);
  });

  await section('BREDEFINE + ATTSYNC + RENAME', async () => {
    // place a second MY_VALVE, then redefine with a circle and a new attribute
    await runCommand(page, 'INSERTSYMBOL', ['MY_VALVE', '40,-30', '']);
    check((await inserts('MY_VALVE')).length === 2, 'two MY_VALVE references');
    const ids = await page.evaluate(() => {
      const d = window.app.doc;
      return d.tx('geo', () => [
        d.add({ type: 'circle', layer: '0', c: { x: 80, y: -30 }, r: 3 }).id,
        d.add({ type: 'text', layer: '0', p: { x: 80, y: -35 }, text: '{SIZE=2"}', height: 2, rot: 0, align: 'center', valign: 'top' }).id,
      ]);
    });
    // noun-verb: the new objects are preselected; the block is chosen by name
    await select(page, ids);
    await start(page, 'BREDEFINE');
    await type(page, 'Name');
    await type(page, 'MY_VALVE');
    await waitDialog(page);
    const intro = await page.textContent('.dlg .form-intro');
    check(/2 object/.test(intro), 'redefine dialog uses the preselected objects', intro);
    await fillDlg({ 'Base point': 'pick' });
    await clickDialogButton(page, 'OK');
    await type(page, '80,-30');
    await waitDone(page);
    const def = await page.evaluate(() => window.app.doc.blocks.get('MY_VALVE'));
    check(def?.entities.length === 1 && def.entities[0].type === 'circle', 'definition replaced by the circle', def?.entities.map((e) => e.type));
    const refs = await inserts('MY_VALVE');
    check(refs.length === 2, 'both references kept', refs.length);
    check(refs.every((r) => r.attribs.some((a) => a.tag === 'SIZE')), 'references synchronized with the new SIZE attribute', refs.map((r) => r.attribs.map((a) => a.tag)));
    check(refs.some((r) => attr(r, 'TAG') === 'XV-1'), 'existing TAG value kept', refs.map((r) => attr(r, 'TAG')));
    // ATTSYNC by name after manual definition change
    await page.evaluate(() => {
      const d = window.app.doc;
      const b = d.blocks.get('MY_VALVE');
      d.tx('x', () => d.setBlock({ ...b, attdefs: [...b.attdefs, { tag: 'SERVICE', prompt: 'Service', value: 'WATER', p: { x: 0, y: -6 }, height: 2, rot: 0, align: 'center', valign: 'top' }] }));
    });
    await runCommand(page, 'ATTSYNC', ['Name', 'MY_VALVE']);
    const refs2 = await inserts('MY_VALVE');
    check(refs2.every((r) => attr(r, 'SERVICE') === 'WATER'), 'ATTSYNC added SERVICE=WATER to every reference', refs2.map((r) => r.attribs.map((a) => a.tag)));
    // RENAME (dialog)
    await select(page, [refs2[0].id]);
    await start(page, 'REN');
    await waitDialog(page);
    await fillDlg({ 'Rename to': 'MY_VALVE_2' });
    await clickDialogButton(page, 'Rename');
    await waitDone(page);
    const names = await page.evaluate(() => ({ old: window.app.doc.blocks.has('MY_VALVE'), nu: window.app.doc.blocks.has('MY_VALVE_2') }));
    check(!names.old && names.nu && (await inserts('MY_VALVE_2')).length === 2, 'block renamed, references follow', names);
  });

  await section('LIBIMPORTDWG: drawing blocks to My Library', async () => {
    await start(page, 'LIBIMPORTDWG');
    await waitDialog(page);
    const names = await page.$$eval('.dlg .pidlib-pick-name', (s) => s.map((x) => x.textContent));
    check(names.includes('MY_VALVE_2') && !names.some((n) => n.startsWith('PID_')), 'lists the drawing blocks (built-ins excluded)', names);
    await clickDialogButton(page, 'Add to My Library');
    await sleep(150);
    if (await page.$('.dlg')) await clickDialogButton(page, 'Replace');
    await waitDone(page);
    await sleep(150);
    const inLib = await page.evaluate(async () => (await import('/src/pid/library/store.ts')).userLibSync().has('MY_VALVE_2'));
    check(inLib, 'MY_VALVE_2 added to My Library');
  });

  await section('PURGE', async () => {
    await page.evaluate(() => {
      const d = window.app.doc;
      d.tx('x', () => {
        d.setBlock({ name: 'UNUSED_BLK', base: { x: 0, y: 0 }, entities: [{ id: 'a', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } }], attdefs: [] });
        d.setLayer({ name: 'EMPTY_LAYER', color: 'FG', linetype: 'CONTINUOUS', lineweight: 0.25, on: true, frozen: false, locked: false, plot: true });
      });
    });
    await start(page, 'PU');
    await waitDialog(page);
    const listed = await page.$$eval('.dlg .pidlib-purge-row span', (s) => s.map((x) => x.textContent));
    check(listed.includes('UNUSED_BLK') && listed.includes('EMPTY_LAYER'), 'dialog lists unused block and empty layer', listed);
    check(!listed.includes('PID_VALVE_GATE'), 'used blocks are not listed');
    await clickDialogButton(page, 'Purge Checked');
    await waitDone(page);
    const st = await page.evaluate(() => ({ b: window.app.doc.blocks.has('UNUSED_BLK'), l: window.app.doc.layers.has('EMPTY_LAYER'), gate: window.app.doc.blocks.has('PID_VALVE_GATE') }));
    check(!st.b && !st.l && st.gate, 'unused block + empty layer purged, used kept', st);
  });

  await section('LIBSAVE selected block', async () => {
    const [p] = await inserts('PID_EQ_PUMP_CENTRIFUGAL');
    await select(page, [p.id]);
    await start(page, 'LIBSAVE');
    await sleep(200);
    if (await page.$('.dlg')) await clickDialogButton(page, 'Replace');
    await waitDone(page);
    await sleep(200);
    const inLib = await page.evaluate(async () => (await import('/src/pid/library/store.ts')).userLibSync().has('PID_EQ_PUMP_CENTRIFUGAL'));
    check(inLib, 'pump saved to My Library');
    const mine = await page.$$eval('.pidlib-sec[data-sec="mine"] .pidlib-tile', (t) => t.map((x) => x.dataset.key));
    check(mine.includes('user:PID_EQ_PUMP_CENTRIFUGAL') && mine.includes('user:MY_VALVE'), 'My Library section shows saved symbols', mine);
  });

  await zoom(page, { minX: -20, minY: -60, maxX: 220, maxY: 80 }, 0.02);
  await shot(page, 'flow-overview.png');

  await section('TITLEBLOCK', async () => {
    await start(page, 'TB');
    await waitDialog(page);
    await fillDlg({ 'Sheet size': 'PID_SHEET_ISO_A3', 'Drawing number': 'P-1001-A', 'Drawn by': 'KR', Project: 'UNIT 100 UPGRADE', Client: 'ACME' });
    await clickDialogButton(page, 'Insert');
    await waitDone(page);
    const [s] = await inserts('PID_SHEET_ISO_A3');
    check(!!s && s.layer === 'BORDER' && near(s.p.x, 0) && near(s.p.y, 0), 'A3 sheet on BORDER at 0,0', s && { layer: s.layer, p: s.p });
    check(attr(s, 'DWG_NO') === 'P-1001-A' && attr(s, 'PROJECT') === 'UNIT 100 UPGRADE' && /^\d{4}-\d\d-\d\d$/.test(attr(s, 'DATE') ?? ''), 'attributes filled (date defaulted)', s?.attribs?.filter((a) => a.value).map((a) => a.tag + '=' + a.value));
    await shot(page, 'flow-titleblock.png');
    // update keeps a single sheet
    await start(page, 'TITLEBLOCK');
    await waitDialog(page);
    await fillDlg({ 'Sheet size': 'PID_SHEET_ANSI_B', Revision: 'B' });
    await clickDialogButton(page, 'Update');
    await waitDone(page);
    const sheets = await ents(page, `e.type === 'insert' && e.block.startsWith('PID_SHEET_')`);
    check(sheets.length === 1 && sheets[0].block === 'PID_SHEET_ANSI_B' && attr(sheets[0], 'REV') === 'B' && attr(sheets[0], 'DWG_NO') === 'P-1001-A', 'update replaces the sheet and keeps values', sheets.map((e) => e.block));
  });
} catch (e) {
  console.log('EXCEPTION', e);
  errors.push(String(e));
} finally {
  const f = summary(errors);
  await closeApp(browser);
  process.exit(f ? 1 : 0);
}
