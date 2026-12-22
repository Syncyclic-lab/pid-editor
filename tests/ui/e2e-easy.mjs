// Browser test: the everyday work without a manual, by mouse, trackpad and touch.
// Run: node tests/ui/e2e-easy.mjs (server at APP_URL or http://localhost:5173/).
import { clickWorld, closeApp, openApp, worldToClient } from '../../scripts/e2e-helpers.mjs';

const only = process.argv[2];
let failures = 0;
const check = (cond, msg, extra) => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${msg}${cond || extra === undefined ? '' : '  -> ' + JSON.stringify(extra)}`);
};

/** A pipe from (40,100) to (240,100) that ends on a pump, with a valve cut into it, and a note. */
const setup = (page) =>
  page.evaluate(() => {
    const { app } = window;
    app.run('POINTER'); // leaves the start screen
    const box = (name, w, h, extra = {}) => ({ name, base: { x: 0, y: 0 }, entities: [{ id: 'r', type: 'polyline', layer: '0', closed: true, pts: [{ x: -w, y: -h }, { x: w, y: -h }, { x: w, y: h }, { x: -w, y: h }] }], attdefs: [], ...extra });
    const ids = app.doc.tx('setup', () => {
      app.doc.setBlock(box('PUMP', 10, 10, { pid: { kind: 'pump', ports: [{ x: -10, y: 0 }] } }));
      const pump = app.doc.add({ type: 'insert', layer: '0', block: 'PUMP', p: { x: 250, y: 100 }, sx: 1, sy: 1, rot: 0, attribs: [] }).id;
      const pipe = app.doc.add({ type: 'polyline', layer: 'PROCESS', pts: [{ x: 40, y: 100 }, { x: 240, y: 100 }], closed: false }).id;
      const text = app.doc.add({ type: 'text', layer: '0', p: { x: 40, y: 160 }, text: 'COOLING WATER', height: 6, rot: 0, align: 'left', valign: 'baseline' }).id;
      return { pump, pipe, text };
    });
    app.view.fit({ minX: 0, minY: 0, maxX: 300, maxY: 220 }, 0.05);
    return ids;
  });
const get = (page, id) => page.evaluate((id) => window.app.doc.get(id) ?? null, id);
const near = (a, b, tol = 1.5) => !!a && Math.hypot(a.x - b.x, a.y - b.y) < tol;
const selected = (page) => page.evaluate(() => window.app.selection.size);
const box = (page, id) => page.evaluate((id) => window.app.scene.bbox(window.app.doc.get(id)), id);
const count = (page, layer) => page.evaluate((l) => [...window.app.doc.entities.values()].filter((e) => e.layer === l).length, layer);
const settle = (page) => page.waitForTimeout(90);

if (!only || only === 'mouse') {
  console.log('mouse and keyboard');
  const { browser, page, errors } = await openApp();
  check(await page.isVisible('.start h1'), 'an empty window says how to start');
  const ids = await setup(page);
  check(!(await page.isVisible('.start')), 'the start screen leaves when there is something to see');
  const drag = async (a, b, steps = 6) => {
    const [p, q] = [await worldToClient(page, a), await worldToClient(page, b)];
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.move(q.x, q.y, { steps });
    await page.mouse.up();
    await settle(page);
  };

  await drag({ x: 250, y: 110 }, { x: 250, y: 140 });
  let pump = await get(page, ids.pump);
  let pipe = await get(page, ids.pipe);
  check(near(pump.p, { x: 250, y: 130 }), 'dragging a symbol moves it, without selecting it first', pump.p);
  check(near(pipe.pts.at(-1), { x: 240, y: 130 }), 'the pipe follows', pipe.pts);
  check(pipe.pts.every((p, i) => !i || Math.abs(p.x - pipe.pts[i - 1].x) < 1e-6 || Math.abs(p.y - pipe.pts[i - 1].y) < 1e-6), 'the pipe stays square', pipe.pts);
  await page.keyboard.press('Control+z');
  await settle(page);
  pump = await get(page, ids.pump);
  pipe = await get(page, ids.pipe);
  check(near(pump.p, { x: 250, y: 100 }) && pipe.pts.length === 2, 'one undo puts both back', pipe.pts);

  await clickWorld(page, { x: 250, y: 110 });
  await settle(page);
  check(await page.isVisible('.ctxbar'), 'the buttons for a picked thing appear');
  await page.click('.ctxbar [data-act=ROTATE]');
  await settle(page);
  check(Math.abs((await get(page, ids.pump)).rot) > 1.5, 'Turn turns it');
  await page.click('.ctxbar [data-act=DUPLICATE]');
  await settle(page);
  check((await count(page, '0')) === 3 && (await selected(page)) === 1, 'Duplicate makes a copy and picks it');
  await page.keyboard.press('Delete');
  await settle(page);
  check((await count(page, '0')) === 2, 'Delete removes it');

  const b0 = await box(page, ids.text);
  await clickWorld(page, { x: 50, y: 163 });
  await settle(page);
  const corner = await page.evaluate(() => {
    const g = window.app.renderer.grips[2];
    const s = window.app.view.toScreen(g.p);
    const r = window.app.canvasHost.getBoundingClientRect();
    return { x: s.x + g.dx + r.left, y: s.y + g.dy + r.top };
  });
  await page.mouse.move(corner.x, corner.y);
  await page.mouse.down();
  await page.mouse.move(corner.x + 60, corner.y - 40, { steps: 5 });
  await page.mouse.up();
  await settle(page);
  const b1 = await box(page, ids.text);
  check(b1.maxX - b1.minX > (b0.maxX - b0.minX) * 1.1 && near({ x: b1.minX, y: b1.minY }, { x: b0.minX, y: b0.minY }, 2), 'a corner handle resizes text like a picture', [b0, b1]);
  await clickWorld(page, { x: 150, y: 40 });
  await settle(page);
  check((await selected(page)) === 0 && !(await page.isVisible('.ctxbar')), 'a click on blank space lets go');

  // drawing
  await page.keyboard.press('p');
  await page.waitForSelector('.hint:not([hidden])');
  check(/^Click where the line starts$/.test(await page.textContent('.hint-text')), 'the hint says what to do in plain words', await page.textContent('.hint-text'));
  const n0 = await count(page, 'PROCESS');
  await clickWorld(page, { x: 60, y: 60 });
  await settle(page);
  await page.mouse.move(700, 500);
  await page.keyboard.type('50');
  check((await page.inputValue('.hint-field')) === '50', 'typing a length needs no field first');
  await page.keyboard.press('Enter');
  await settle(page);
  await page.click('.hint .done');
  await settle(page);
  check((await count(page, 'PROCESS')) === n0 + 1, 'Done finishes the line');
  check((await page.evaluate(() => window.app.active?.def.name)) === 'PIPE', 'the line tool stays on for the next line');
  await page.keyboard.press('Escape');
  await settle(page);
  check(await page.evaluate(() => !window.app.active) && (await page.getAttribute('[data-tool=POINTER]', 'aria-pressed')) === 'true', 'Escape goes back to Select');

  await page.click('[data-tool=ADDVALVE]');
  await page.click('.rls-tile[data-key*=VALVE_GATE]');
  await clickWorld(page, { x: 120, y: 100 });
  await settle(page);
  check((await page.evaluate(() => [...window.app.doc.entities.values()].filter((e) => e.type === 'insert' && /VALVE_GATE/.test(e.block)).length)) === 1, 'a valve is picked and placed with two clicks');
  check((await get(page, ids.pipe)).pts.at(-1).x < 120 || (await get(page, ids.pipe)).pts[0].x > 110, 'the pipe is cut for it', (await get(page, ids.pipe)).pts);
  await page.keyboard.press('Enter');
  await settle(page);
  await clickWorld(page, { x: 120, y: 100 });
  await settle(page);
  await page.click('.ctxbar [data-act=HEAL]');
  await settle(page);
  check((await count(page, 'PROCESS')) === n0 + 1, 'Remove and join pipe makes it whole again', await count(page, 'PROCESS'));

  await page.keyboard.press('t');
  await settle(page);
  await clickWorld(page, { x: 150, y: 190 });
  await settle(page);
  await page.keyboard.type('Hello there');
  await page.keyboard.press('Enter');
  await settle(page);
  check(await page.evaluate(() => [...window.app.doc.entities.values()].some((e) => e.text === 'Hello there')), 'text is click and type');
  await page.keyboard.press('Escape');

  // finding
  await page.keyboard.press('/');
  await page.keyboard.type('hello');
  await page.keyboard.press('Enter');
  await settle(page);
  check((await selected(page)) === 1 && (await page.isVisible('.ctxbar [data-act=TEXTEDIT]')), 'search finds text on the sheet and picks it');
  await page.keyboard.press('Control+k');
  await page.keyboard.type('mirror');
  check(/Mirror/.test(await page.textContent('.finder-hit')), 'search finds tools');
  await page.keyboard.press('Escape');
  check(!(await page.isVisible('.finder')), 'Escape closes the search');

  // eraser
  await page.keyboard.press('Escape');
  await page.keyboard.press('x');
  await settle(page);
  await drag({ x: 40, y: 163 }, { x: 60, y: 163 });
  check((await get(page, ids.text)) === null, 'the eraser removes what it goes over');
  await page.keyboard.press('Control+z');
  await settle(page);
  check(!!(await get(page, ids.text)) && (await page.evaluate(() => window.app.active?.def.name)) === 'ERASER', 'undo brings it back and the eraser stays on');
  await page.keyboard.press('Escape');

  console.log('trackpad');
  const view = () => page.evaluate(() => ({ s: window.app.view.scale, x: window.app.view.ox, y: window.app.view.oy }));
  const wheel = (o) => page.evaluate((o) => window.app.renderer.over.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 700, clientY: 450, ...o })), o);
  let v0 = await view();
  await wheel({ deltaX: 6, deltaY: 14 });
  let v1 = await view();
  check(v1.s === v0.s && v1.x !== v0.x && v1.y !== v0.y, 'two fingers slide the sheet');
  await wheel({ deltaY: -8, ctrlKey: true });
  check((await view()).s > v1.s, 'a pinch zooms');
  await page.waitForTimeout(300);
  v0 = await view();
  await wheel({ deltaY: -120 });
  check((await view()).s > v0.s, 'a mouse wheel zooms');
  await page.mouse.move(700, 450);
  v0 = await view();
  await page.keyboard.down(' ');
  await page.mouse.down();
  await page.mouse.move(760, 480, { steps: 3 });
  await page.mouse.up();
  await page.keyboard.up(' ');
  v1 = await view();
  check(Math.round(v1.x - v0.x) === 60 && Math.round(v1.y - v0.y) === 30, 'the space bar and a drag move the sheet');

  const doc = () => page.evaluate(() => JSON.stringify([...window.app.doc.entities.values()]));
  await page.click('.zoom-ctl button >> nth=1');
  await settle(page);
  check(!(await page.isVisible('.overview')), 'no map while the whole sheet is on screen');
  const before = await doc();
  for (const ws of ['edit', 'prep', 'update']) {
    await page.click(`[data-ws=${ws}]`);
    await settle(page);
    await page.evaluate(() => window.app.zoomExtents());
    await page.click('.belt:visible :is([data-tool=PAN], [data-cmd=PAN])');
    await settle(page);
    v0 = await view();
    await drag({ x: 250, y: 110 }, { x: 220, y: 90 });
    v1 = await view();
    check(v1.x < v0.x && v1.y > v0.y && (await selected(page)) === 0, `${ws}: View moves the sheet, also from a symbol`, [v0, v1]);
    const p = await worldToClient(page, { x: 200, y: 100 });
    await page.mouse.dblclick(p.x, p.y);
    await settle(page);
    check(Math.abs((await view()).s / v1.s - 2.2) < 0.01, `${ws}: a double click zooms in`, (await view()).s / v1.s);
    await page.keyboard.press('Escape');
    await settle(page);
    check(await page.evaluate(() => !window.app.panMode), `${ws}: Escape goes back to work`);
  }
  check((await doc()) === before, 'View changed nothing on the drawing');
  await page.click('[data-ws=edit]');
  await page.waitForSelector('.overview:visible');
  const map = await page.locator('.overview canvas').boundingBox();
  const middle = () => page.evaluate(() => {
    const b = window.app.view.freeBBox();
    return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  });
  await page.mouse.click(map.x + 6, map.y + map.height / 2);
  const west = await middle();
  await page.mouse.move(map.x + 6, map.y + map.height / 2);
  await page.mouse.down();
  await page.mouse.move(map.x + map.width - 6, map.y + map.height / 2, { steps: 4 });
  await page.mouse.up();
  const east = await middle();
  check(west.x < 60 && east.x > 220, 'the map goes where it is pressed and dragged', [west, east]);

  const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
  const was = await theme();
  await page.click('.theme-btn');
  const now = await theme();
  await page.click('.theme-btn');
  check(was !== now && (await theme()) === was, 'the button switches light and dark', [was, now]);
  check(!errors.length, 'no errors', errors);
  await closeApp(browser);
}

if (!only || only === 'touch') {
  console.log('touch');
  const { browser, page, errors } = await openApp({ page: { viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true } });
  const ids = await setup(page);
  const cdp = await page.context().newCDPSession(page);
  const send = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, id) => ({ ...p, id })) });
  const at = (w) => worldToClient(page, w);
  const slide = async (a, b, { hold = 0, steps = 6 } = {}) => {
    await send('touchStart', [a]);
    if (hold) await page.waitForTimeout(hold);
    for (let i = 1; i <= steps; i++) await send('touchMove', [{ x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps }]);
    await page.waitForTimeout(40);
    await send('touchEnd', []);
    await settle(page);
  };
  const tap = async (p) => {
    await send('touchStart', [p]);
    await send('touchEnd', []);
    await settle(page);
  };
  const view = () => page.evaluate(() => ({ s: window.app.view.scale, x: window.app.view.ox, y: window.app.view.oy }));

  let v0 = await view();
  await slide({ x: 600, y: 600 }, { x: 640, y: 560 });
  let v1 = await view();
  check(Math.abs(v1.x - v0.x - 40) < 2 && Math.abs(v1.y - v0.y + 40) < 2 && v1.s === v0.s, 'one finger on blank space slides the sheet', [v0, v1]);
  await send('touchStart', [{ x: 500, y: 400 }, { x: 600, y: 400 }]);
  await send('touchMove', [{ x: 480, y: 400 }, { x: 620, y: 400 }]);
  await send('touchMove', [{ x: 450, y: 400 }, { x: 650, y: 400 }]);
  await send('touchEnd', []);
  check(Math.abs((await view()).s / v1.s - 2) < 0.1, 'two fingers zoom', (await view()).s / v1.s);
  await page.evaluate(() => window.app.view.fit({ minX: 0, minY: 0, maxX: 300, maxY: 220 }, 0.05));

  const p = await at({ x: 250, y: 103 });
  await tap(p);
  check((await selected(page)) === 1, 'a tap picks, also a little off the line or inside a symbol');
  await slide(p, { x: p.x, y: p.y - 60 });
  const pump = await get(page, ids.pump);
  const pipe = await get(page, ids.pipe);
  check(pump.p.y > 110 && near(pipe.pts.at(-1), { x: pump.p.x - 10, y: pump.p.y }), 'what is picked moves with the finger and its pipe follows', [pump.p, pipe.pts]);
  const targets = await page.evaluate(() => [...document.querySelectorAll('.belt-btn, .ctx-btn, .tbtn, .tray-btn')].filter((b) => b.offsetWidth).map((b) => [b.title, b.offsetWidth, b.offsetHeight]).filter(([, w, h]) => w < 34 || h < 40));
  check(!targets.length, 'buttons are big enough for a finger', targets);
  await tap(await at({ x: 150, y: 40 }));
  check((await selected(page)) === 0, 'a tap on blank space lets go');

  await slide(await at({ x: 225, y: 60 }), await at({ x: 290, y: 175 }), { hold: 550 });
  check((await selected(page)) >= 1, 'hold, then drag, picks with a box', await selected(page));
  await tap(await at({ x: 150, y: 40 }));

  await page.tap('[data-tool=PAN]');
  v0 = await view();
  await slide(await at({ x: 250, y: 118 }), await at({ x: 230, y: 100 }));
  v1 = await view();
  check(v1.x < v0.x && (await selected(page)) === 0, 'View slides the sheet from anywhere');
  const spot = await at({ x: 200, y: 100 });
  await send('touchStart', [spot]);
  await send('touchEnd', []);
  await tap(spot);
  check(Math.abs((await view()).s / v1.s - 2.2) < 0.01, 'a double tap zooms in', (await view()).s / v1.s);
  await page.tap('.hint .done');
  await page.evaluate(() => window.app.view.fit({ minX: 0, minY: 0, maxX: 300, maxY: 220 }, 0.05));
  await settle(page);

  await tap(await at({ x: 250, y: 118 }));
  await page.tap('.ctx-btn[data-act=PICKMORE]');
  await tap(await at({ x: 100, y: 100 }));
  check((await selected(page)) === 2, 'Pick more adds the next tap', await selected(page));
  await tap(await at({ x: 150, y: 40 }));
  check((await selected(page)) === 2, 'a tap that misses then loses nothing');
  await page.tap('.ctx-btn[data-act=PICKMORE]');
  await tap(await at({ x: 150, y: 40 }));
  check((await selected(page)) === 0, 'switched off, a blank tap lets go', await page.evaluate(() => [app.selection.size, app.addMode]));

  await page.tap('[data-tool=PIPE]');
  await settle(page);
  check(/^Tap/.test(await page.textContent('.hint-text')), 'hints talk about tapping', await page.textContent('.hint-text'));
  const n0 = await count(page, 'PROCESS');
  await slide(await at({ x: 60, y: 60 }), await at({ x: 160, y: 60 }));
  check((await count(page, 'PROCESS')) === n0 + 1, 'one stroke draws a line');
  await page.tap('.hint .done');
  await page.tap('.hint >> text=Cancel');
  await settle(page);

  await page.tap('[data-tool=RLPEN]');
  await settle(page);
  await slide(await at({ x: 60, y: 200 }), await at({ x: 120, y: 180 }), { steps: 12 });
  check((await count(page, 'REDLINE')) === 1, 'the red pen draws with a finger');
  v0 = await view();
  await send('touchStart', [{ x: 500, y: 400 }, { x: 600, y: 400 }]);
  await send('touchMove', [{ x: 520, y: 420 }, { x: 620, y: 420 }]);
  await send('touchEnd', []);
  await settle(page);
  check((await view()).x !== v0.x && (await count(page, 'REDLINE')) === 1, 'two fingers move the sheet with the pen in hand, and leave no ink');
  await page.tap('.hint .done');
  await settle(page);

  await page.tap('[data-tool=RLPEN]');
  await page.tap('.tray [data-cmd=RLCLOUD]');
  await settle(page);
  await slide(await at({ x: 60, y: 45 }), await at({ x: 120, y: 80 }));
  check((await count(page, 'REDLINE')) === 2, 'one drag draws a cloud');
  const wide = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.topbar > *')].every((e) => e.getBoundingClientRect().right <= innerWidth + 1));
  check(wide, 'nothing runs off the screen');
  check(!errors.length, 'no errors', errors);
  await closeApp(browser);
}

console.log(failures ? `${failures} check(s) failed` : 'all ok');
process.exit(failures ? 1 : 0);
