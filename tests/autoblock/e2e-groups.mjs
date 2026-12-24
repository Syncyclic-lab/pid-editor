// Browser test: Create Group, Add and Remove on a group, and its texts, by mouse and by touch.
// Run: node tests/autoblock/e2e-groups.mjs (server at APP_URL or http://localhost:5173/). SHOTS=<dir> saves pictures.
import { clickWorld, closeApp, openApp, worldToClient } from '../../scripts/e2e-helpers.mjs';

let failures = 0;
const check = (cond, msg, extra) => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${msg}${cond || extra === undefined ? '' : '  -> ' + JSON.stringify(extra)}`);
};
const settle = (page) => page.waitForTimeout(120);
const shot = (page, name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });

/** Two pumps that share a definition, a text, a line, and a tagged valve. */
const setup = (page) =>
  page.evaluate(() => {
    const { app } = window;
    app.run('POINTER');
    const ids = app.doc.tx('setup', () => {
      const line = (id, x1, y1, x2, y2) => ({ id, type: 'line', layer: '0', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
      const def = (name, entities, extra) => app.doc.setBlock({ name, base: { x: 0, y: 0 }, entities, attdefs: [], ...extra });
      def('PUMP-1', [{ id: 'c', type: 'circle', layer: '0', c: { x: 0, y: 0 }, r: 12 }, line('t', 0, 12, 22, 12), line('b', -10, -20, 10, -20)], { auto: true, pid: { kind: 'pump' } });
      def('VLV', [line('a', -6, -4, 6, 4), line('b', -6, 4, 6, -4), line('c', -6, -4, -6, 4), line('d', 6, -4, 6, 4)], { pid: { kind: 'valve' } });
      const ins = (block, x, y, attribs = []) => app.doc.add({ type: 'insert', layer: '0', block, p: { x, y }, sx: 1, sy: 1, rot: 0, attribs }).id;
      return {
        pump: ins('PUMP-1', 80, 110),
        twin: ins('PUMP-1', 230, 110),
        text: app.doc.add({ type: 'text', layer: '0', p: { x: 65, y: 140 }, text: 'P-101', height: 6, rot: 0, align: 'left', valign: 'baseline' }).id,
        line: app.doc.add({ type: 'line', layer: 'PROCESS', p1: { x: 30, y: 80 }, p2: { x: 130, y: 80 } }).id,
        valve: ins('VLV', 130, 122, [{ tag: 'TAG', value: 'HV-7', p: { x: 0, y: 6 }, height: 4, rot: 0, align: 'center', valign: 'bottom' }]),
      };
    });
    app.view.fit({ minX: 0, minY: 0, maxX: 300, maxY: 220 }, 0.05);
    return ids;
  });
const state = (page, id) =>
  page.evaluate((id) => {
    const { doc, selection } = window.app;
    const e = doc.get(id);
    const def = e && doc.blocks.get(e.block);
    return { n: doc.entities.size, block: e?.block, parts: def?.entities.length, attribs: e?.attribs.map((a) => `${a.tag}=${a.value}`), selected: [...selection], active: window.app.active?.def.name, undo: doc.undoStack.length };
  }, id);
const hint = (page) => page.textContent('.hint-text');

{
  console.log('mouse');
  const { browser, page, errors } = await openApp();
  const ids = await setup(page);
  const pick = async (p) => (await clickWorld(page, p), await settle(page));
  const s0 = await state(page, ids.pump);
  const pump = { x: 80, y: 122 };

  await pick(pump);
  check((await page.textContent('.ctxbar')).includes('Add') && (await page.isVisible('.ctxbar [data-act=GROUPREMOVE]')), 'a picked group offers Add and Remove');
  await shot(page, '1-buttons');
  await page.click('.ctxbar [data-act=GROUPADD]');
  await settle(page);
  check(/^Click what to add to the group/.test(await hint(page)), 'the hint says what to do', await hint(page));
  await pick({ x: 72, y: 142 });
  await pick({ x: 50, y: 80 });
  await pick({ x: 130, y: 122 });
  check(/^3 to add/.test(await hint(page)), 'several things can be picked', await hint(page));
  await shot(page, '2-add');
  await page.click('.hint .done');
  await settle(page);
  let s = await state(page, ids.pump);
  check(s.n === 2 && s.parts === 5 && s.attribs.join() === 'TAG=P-101', 'text, line and valve are part of the group', s);
  check(s.selected.join() === ids.pump, 'the group stays picked');
  check((await state(page, ids.twin)).block === 'PUMP-1' && (await state(page, ids.twin)).parts === 3, 'the pump that looked the same did not change');
  await page.keyboard.press('Control+z');
  await settle(page);
  check((await state(page, ids.pump)).n === s0.n, 'one undo takes it back');
  await page.keyboard.press('Control+y');
  await settle(page);

  // new things
  await pick(pump);
  await page.click('.ctxbar [data-act=GROUPADD]');
  await page.click('.hint [data-opt="Write text"]');
  await settle(page);
  await clickWorld(page, { x: 60, y: 60 });
  await settle(page);
  await page.keyboard.type('SPARE');
  await page.keyboard.press('Enter');
  await settle(page);
  s = await state(page, ids.pump);
  check(s.n === 2 && s.attribs.includes('TEXT1=SPARE') && s.active === 'GROUPADD', 'text written there and then joins, and Add goes on', s);
  await page.click('.hint [data-opt="Draw line"]');
  await settle(page);
  await clickWorld(page, { x: 40, y: 50 });
  await settle(page);
  await clickWorld(page, { x: 110, y: 50 });
  await settle(page);
  await page.keyboard.press('Enter');
  await settle(page);
  s = await state(page, ids.pump);
  check(s.n === 2 && s.parts === 6, 'so does a line', s);
  await page.click('.hint [data-opt="Equipment"]');
  await page.click('.rls-tile >> nth=0');
  await settle(page);
  await clickWorld(page, { x: 150, y: 170 });
  await settle(page);
  await page.keyboard.press('Escape');
  await settle(page);
  s = await state(page, ids.pump);
  check(s.n === 2 && s.parts === 7 && s.active === 'GROUPADD' && !(await page.isVisible('.rls-picker')), 'so does equipment; Escape goes back to Add', s);
  await page.keyboard.press('Escape');
  await settle(page);
  s = await state(page, ids.pump);
  check(!s.active && s.parts === 7, 'Escape again ends it', s);

  // the valve in the group is still found
  await page.keyboard.press('Escape');
  await page.keyboard.press('/');
  await page.keyboard.type('hv-7');
  await page.keyboard.press('Enter');
  await settle(page);
  check((await state(page, ids.pump)).selected.join() === ids.pump, 'search finds a valve inside the group');
  await page.evaluate(() => window.app.view.fit({ minX: 0, minY: 0, maxX: 300, maxY: 220 }, 0.05));

  // remove
  const u0 = (await state(page, ids.pump)).undo;
  await page.click('.ctxbar [data-act=GROUPREMOVE]');
  await settle(page);
  check(/^Click what to remove from the group/.test(await hint(page)) && (await state(page, ids.twin)).n > 5, 'Remove opens the group', await hint(page));
  await pick({ x: 230, y: 122 });
  check(!/^\d/.test(await hint(page)), 'nothing outside the group can be picked');
  await page.keyboard.press('Escape');
  await settle(page);
  s = await state(page, ids.pump);
  check(s.n === 2 && s.parts === 7 && s.undo === u0, 'Escape leaves the group as it was, without an undo step', [u0, s]);
  await page.click('.ctxbar [data-act=GROUPREMOVE]');
  await settle(page);
  await pick({ x: 130, y: 122 });
  await pick({ x: 50, y: 80 });
  await pick({ x: 72, y: 142 });
  await shot(page, '3-remove');
  await page.click('.hint .done');
  await settle(page);
  s = await state(page, ids.pump);
  check(s.n === 5 && s.parts === 5 && s.attribs.join() === 'TEXT1=SPARE' && s.selected.length === 3, 'what was picked is loose again, and picked', s);
  check(await page.evaluate(() => [...window.app.doc.entities.values()].some((e) => e.block === 'VLV' && e.attribs[0].value === 'HV-7' && !e.data)), 'the valve comes out whole, with its tag');
  await shot(page, '4-removed');
  await page.keyboard.press('Control+z');
  await settle(page);
  check((await state(page, ids.pump)).n === 2, 'one undo puts them back');

  // starting another tool ends it; a dragged box takes everything
  await page.keyboard.press('Escape');
  await pick(pump);
  await page.click('.ctxbar [data-act=GROUPREMOVE]');
  await settle(page);
  await page.click('[data-tool=PIPE]');
  await settle(page);
  s = await state(page, ids.pump);
  check(s.active === 'PIPE' && s.n === 2, 'another tool closes the group first', s);
  await page.keyboard.press('Escape');
  await settle(page);
  await pick({ x: 230, y: 122 });
  await page.click('.ctxbar [data-act=GROUPREMOVE]');
  await settle(page);
  const [a, b] = [await worldToClient(page, { x: 205, y: 140 }), await worldToClient(page, { x: 270, y: 80 })];
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 5 });
  await page.mouse.up();
  await settle(page);
  await page.click('.hint .done');
  await settle(page);
  s = await state(page, ids.twin);
  check(!s.block && s.n === 4, 'taking everything out ends the group', s);
  check(!errors.length, 'no errors', errors);
  await closeApp(browser);
}

{
  console.log('create');
  const { browser, page, errors } = await openApp();
  const ids = await setup(page);
  const box = async (a, b) => {
    const [p, q] = [await worldToClient(page, a), await worldToClient(page, b)];
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.move(q.x, q.y, { steps: 5 });
    await page.mouse.up();
    await settle(page);
  };
  const picked = async () => (await state(page, '')).selected;
  await box({ x: 25, y: 160 }, { x: 145, y: 70 });
  check((await picked()).length === 4 && (await page.textContent('.ctxbar')).includes('Group'), 'several picked things offer Group', await page.textContent('.ctxbar'));
  await shot(page, '6-group-button');
  await page.click('.ctxbar [data-act=GROUP]');
  await settle(page);
  let id = (await picked())[0];
  let s = await state(page, id);
  check(s.n === 2 && s.block === 'GROUP-1' && s.attribs.join() === 'TAG=P-101' && s.parts === 3, 'one click makes a group, its text an attribute', s);

  await page.click('.ctxbar [data-act=TEXTEDIT]');
  await page.waitForSelector('.pidlib-att');
  await shot(page, '7-edit');
  const inputs = page.locator('.pidlib-att input[type=text]');
  check((await inputs.count()) === 2, 'the text and the tag of the valve inside can both be edited', await inputs.count());
  await inputs.nth(0).fill('P-205');
  await inputs.nth(1).fill('HV-9');
  await page.click('button:has-text("OK"):visible');
  await settle(page);
  s = await state(page, id);
  const shown = await page.evaluate((id) => window.app.scene.prims(window.app.doc.get(id)).filter((p) => p.k === 'text').map((p) => p.text).sort(), id);
  check(shown.join() === 'HV-9,P-205', 'and both change on the sheet', shown);

  // text written in the opened group
  await page.keyboard.press('Escape');
  await page.evaluate((id) => (window.app.select([id], false), void window.app.run('BEDIT')), id);
  await settle(page);
  await page.keyboard.press('t');
  await settle(page);
  await clickWorld(page, { x: 60, y: 60 });
  await settle(page);
  await page.keyboard.type('IN EDIT');
  await page.keyboard.press('Enter');
  await settle(page);
  await page.click('.ab-banner button:has-text("Save group")');
  await settle(page);
  s = await state(page, id);
  check(s.attribs.includes('TEXT1=IN EDIT'), 'text written in Edit Group can be edited too', s);

  // by keyboard, starting with nothing picked
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+g');
  await settle(page);
  check(/^Click what belongs together/.test(await hint(page)), 'without a selection it asks what to group', await hint(page));
  await clickWorld(page, { x: 230, y: 122 });
  await settle(page);
  await page.click('.hint .done');
  await settle(page);
  s = await state(page, (await picked())[0]);
  check(s.block === 'GROUP-2' && s.n === 2, 'Done makes the group', s);
  await page.keyboard.press('Control+z');
  await settle(page);
  check((await state(page, ids.twin)).block === 'PUMP-1', 'one undo takes it apart again');
  check(!errors.length, 'no errors', errors);
  await closeApp(browser);
}

{
  console.log('touch');
  const { browser, page, errors } = await openApp({ page: { viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true } });
  const ids = await setup(page);
  const tap = async (w) => {
    const p = await worldToClient(page, w);
    await page.touchscreen.tap(p.x, p.y);
    await page.waitForTimeout(400); // (not a double tap)
  };
  await tap({ x: 80, y: 122 });
  await page.tap('.ctxbar [data-act=GROUPADD]');
  await settle(page);
  check(/^Tap what to add/.test(await hint(page)), 'the hint talks about tapping', await hint(page));
  await tap({ x: 72, y: 142 });
  await tap({ x: 130, y: 122 });
  await shot(page, '5-touch');
  await page.tap('.hint .done');
  await settle(page);
  let s = await state(page, ids.pump);
  check(s.parts === 4 && s.attribs.join() === 'TAG=P-101', 'taps add', s);
  await page.tap('.ctxbar [data-act=GROUPREMOVE]');
  await settle(page);
  await tap({ x: 130, y: 122 });
  await tap({ x: 72, y: 142 });
  await page.tap('.hint .done');
  await settle(page);
  s = await state(page, ids.pump);
  check(s.parts === 3 && !s.attribs.length && s.n === 5, 'taps remove', s);
  await tap({ x: 80, y: 122 });
  await page.tap('.ctx-btn[data-act=PICKMORE]');
  await tap({ x: 72, y: 142 });
  await page.tap('.ctxbar [data-act=GROUP]');
  await settle(page);
  s = await page.evaluate(() => window.app.selectedEntities().map((e) => `${e.block} ${e.attribs.map((a) => a.value)}`));
  check(s.join() === 'GROUP-1 P-101', 'Pick more, then Group', s);
  const wide = await page.evaluate(() => [...document.querySelectorAll('.ctxbar, .hint')].every((e) => e.scrollWidth <= e.clientWidth + 1 && e.getBoundingClientRect().right <= innerWidth + 1));
  check(wide, 'the buttons fit on the screen');
  check(!errors.length, 'no errors', errors);
  await closeApp(browser);
}

{
  console.log('text in a group');
  const { browser, page, errors } = await openApp();
  await setup(page);
  // two tanks that look the same, drawn as loose lines and arcs, with a nozzle
  const [id, twin] = await page.evaluate(() => {
    const { app } = window;
    const out = app.doc.tx('tanks', () => {
      app.doc.removeMany([...app.doc.entities.keys()]);
      const line = (id, x1, y1, x2, y2) => ({ id, type: 'line', layer: '0', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
      const arc = (id, y, a0, a1) => ({ id, type: 'arc', layer: '0', c: { x: 30, y }, r: 30, a0, a1 });
      app.doc.setBlock({ name: 'TANK-1', base: { x: 0, y: 0 }, auto: true, attdefs: [], entities: [line('l', 0, 0, 0, 80), line('r', 60, 0, 60, 80), arc('t', 80, 0, Math.PI), arc('b', 0, Math.PI, 2 * Math.PI), line('n', 60, 60, 75, 60)] });
      return [40, 180].map((x) => app.doc.add({ type: 'insert', layer: '0', block: 'TANK-1', p: { x, y: 60 }, sx: 1, sy: 1, rot: 0, attribs: [] }).id);
    });
    return out;
  });
  const tank = { x: 40, y: 100 };
  const values = () => page.evaluate((id) => window.app.doc.get(id).attribs.map((a) => ({ v: a.value, x: a.p.x, y: a.p.y, h: a.height, align: a.align, valign: a.valign })), id);
  const near = (a, b) => Math.abs(a - b) < 0.01;
  await clickWorld(page, tank);
  await settle(page);
  await page.click('.ctxbar [data-act=GROUPTEXT]');
  await settle(page);
  check(/^Click where the new text goes/.test(await hint(page)), 'a group without text offers Add text', await hint(page));
  await clickWorld(page, { x: 71, y: 99.5 }); // (close to the middle of the tank, 70,100)
  await settle(page);
  await page.keyboard.type('TK-101');
  await page.keyboard.press('Enter');
  await settle(page);
  let v = await values();
  check(v.length === 1 && v[0].v === 'TK-101' && near(v[0].x, 30) && near(v[0].y, 40) && v[0].align === 'center', 'text written near the middle of the tank is centered in it', v);
  await page.click('.hint .done');
  await settle(page);

  // from Edit tag
  await page.click('.ctxbar [data-act=TEXTEDIT]');
  await page.waitForSelector('.pidlib-att');
  await page.locator('.pidlib-att input[type=text]').first().fill('TK-205');
  await shot(page, '8-edit-tag');
  await page.click('button:has-text("Add text"):visible >> nth=-1');
  await settle(page);
  await clickWorld(page, { x: 48, y: 130 });
  await settle(page);
  await page.keyboard.type('CAUSTIC');
  await page.keyboard.press('Enter');
  await settle(page);
  await clickWorld(page, { x: 118, y: 126 });
  await settle(page);
  await page.keyboard.type('N1');
  await page.keyboard.press('Enter');
  await settle(page);
  check(/^Click where the next text goes/.test(await hint(page)), 'it goes on until Done', await hint(page));
  await page.keyboard.press('Escape');
  await settle(page);
  v = await values();
  check(v.map((a) => a.v).join() === 'TK-205,CAUSTIC,N1', 'Edit tag changes a text and adds others where clicked', v);
  let s = await state(page, id);
  check(s.n === 2 && s.selected.join() === id && (await state(page, twin)).attribs.length === 0, 'they belong to this group only', s);

  // in the opened group
  await page.click('.ctxbar [data-act=BEDIT]');
  await settle(page);
  const find = (text) => page.evaluate((t) => [...window.app.doc.entities.values()].find((e) => e.text === t), text);
  const middle = (text) => page.evaluate((t) => { const b = window.app.scene.bbox([...window.app.doc.entities.values()].find((e) => e.text === t)); return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }; }, text);
  const drag = async (text, to) => {
    const [p, q] = [await worldToClient(page, await middle(text)), await worldToClient(page, to)];
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.move(q.x, q.y, { steps: 6 });
    await shot(page, `9-drag-${text}`);
    await page.mouse.up();
    await settle(page);
  };
  await drag('TK-205', { x: 71.2, y: 70 });
  let e = await find('TK-205');
  check(near(e.p.x, 70) && e.p.y < 75 && e.align === 'center', 'dragged text stays on the middle line of the tank', e);
  await drag('CAUSTIC', { x: 85, y: 112 });
  await page.click('.ctxbar [data-act=CENTERTEXT]');
  await settle(page);
  e = await find('CAUSTIC');
  check(near(e.p.x, 70) && near(e.p.y, 100), 'Center puts it in the middle of the tank', e);
  await shot(page, '10-center');
  await page.click('.ctxbar [aria-label=Smaller]');
  await settle(page);
  const small = await find('CAUSTIC');
  check(small.height < e.height && near(small.p.x, 70) && near(small.p.y, 100), 'and it stays there when it gets smaller', small);
  await page.keyboard.press('Escape');
  await clickWorld(page, await middle('N1'));
  await settle(page);
  await page.click('.ctxbar [data-act=ALIGNTEXT]');
  await settle(page);
  await clickWorld(page, { x: 108, y: 120 });
  await settle(page);
  await shot(page, '11-align');
  await page.click('.hint [data-opt="Above"]');
  await settle(page);
  e = await find('N1');
  check(near(e.p.x, 107.5) && e.p.y > 120 && e.align === 'center', 'Align puts it above the nozzle', e);
  await page.keyboard.press('Escape');
  await clickWorld(page, await middle('TK-205'));
  await page.keyboard.press('Delete');
  await settle(page);
  await page.click('.ab-banner button:has-text("Save group")');
  await settle(page);
  v = await values();
  check(v.map((a) => a.v).sort().join() === 'CAUSTIC,N1' && near(v[0].x, 30) && near(v[0].y, 40), 'the group is saved like that', v);
  s = await state(page, twin);
  check(s.attribs.length === 0 && s.parts === 5, 'and the tank that looks the same did not change', s);
  check(!errors.length, 'no errors', errors);
  await closeApp(browser);
}

console.log(failures ? `${failures} check(s) failed` : 'all ok');
process.exit(failures ? 1 : 0);
