// Browser test: a tablet with a pencil. The hand resting on the screen must never draw, move the
// sheet or press a button; fingers keep working beside the pencil.
// Run: node tests/ui/e2e-pencil.mjs (server at APP_URL or http://localhost:5173/).
import { closeApp, openApp, worldToClient } from '../../scripts/e2e-helpers.mjs';

let failures = 0;
const check = (cond, msg, extra) => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${msg}${cond || extra === undefined ? '' : '  -> ' + JSON.stringify(extra)}`);
};

const { browser, page, errors } = await openApp({ page: { viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true } });
const cdp = await page.context().newCDPSession(page);
const settle = () => page.waitForTimeout(90);
/** Longer than the hand is ignored after the pencil was lifted. */
const rest = () => page.waitForTimeout(450);

const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, id) => ({ radiusX: 20, radiusY: 20, ...p, id: p.id ?? id })) });
const PALM = { radiusX: 55, radiusY: 70 };
const pen = (type, p, buttons = 1) => cdp.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : buttons, clickCount: 1, pointerType: 'pen' });
const down = (p) => pen('mousePressed', p);
const move = (p) => pen('mouseMoved', p);
const up = (p) => pen('mouseReleased', p);
const along = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const stroke = async (a, b, during = async () => {}) => {
  await down(a);
  for (let i = 1; i <= 8; i++) {
    await move(along(a, b, i / 8));
    if (i === 4) await during();
  }
  await up(b);
  await settle();
};
const tapPen = async (p) => {
  await down(p);
  await up(p);
};
const slide = async (a, b, size = {}) => {
  await touch('touchStart', [{ ...a, ...size }]);
  for (let i = 1; i <= 6; i++) await touch('touchMove', [{ ...along(a, b, i / 6), ...size }]);
  await page.waitForTimeout(50);
  await touch('touchEnd', []);
  await settle();
};
const tap = async (p, size = {}) => {
  await touch('touchStart', [{ ...p, ...size }]);
  await touch('touchEnd', []);
  await settle();
};
const at = (x, y) => worldToClient(page, { x, y });
const view = () => page.evaluate(() => ({ s: window.app.view.scale, x: window.app.view.ox, y: window.app.view.oy }));
const same = (a, b) => a.s === b.s && a.x === b.x && a.y === b.y;
const ink = () => page.evaluate(() => [...window.app.doc.entities.values()].filter((e) => e.layer === 'REDLINE').map((e) => e.pts));
const active = () => page.evaluate(() => window.app.active?.def.name ?? null);
const selected = () => page.evaluate(() => window.app.selection.size);
const get = (id) => page.evaluate((id) => window.app.doc.get(id) ?? null, id);

const ids = await page.evaluate(() => {
  const { app } = window;
  app.run('POINTER');
  return app.doc.tx('setup', () => {
    const add = (e) => app.doc.add({ layer: '0', ...e }).id;
    app.doc.setBlock({ name: 'PUMP', base: { x: 0, y: 0 }, entities: [{ id: 'r', type: 'polyline', layer: '0', closed: true, pts: [{ x: -10, y: -10 }, { x: 10, y: -10 }, { x: 10, y: 10 }, { x: -10, y: 10 }] }], attdefs: [] });
    return {
      pump: add({ type: 'insert', block: 'PUMP', p: { x: 250, y: 100 }, sx: 1, sy: 1, rot: 0, attribs: [] }),
      text: add({ type: 'text', p: { x: 40, y: 160 }, text: 'COOLING WATER', height: 6, rot: 0, align: 'left', valign: 'baseline' }),
    };
  });
});
const fit = () => page.evaluate(() => window.app.view.fit({ minX: 0, minY: 0, maxX: 300, maxY: 220 }, 0.05));
await fit();

console.log('the hand while drawing');
await page.tap('[data-tool=RLPEN]');
await settle();
let v0 = await view();
const a = await at(60, 120);
const b = await at(140, 100);
const hand = { x: b.x + 60, y: b.y + 90, ...PALM };
await stroke(a, b, async () => {
  // it lands and slips while the pencil is drawing, in two places, and the system takes one back
  await touch('touchStart', [hand]);
  await touch('touchMove', [{ ...hand, x: hand.x + 30, y: hand.y + 20 }]);
  await touch('touchStart', [{ ...hand, x: hand.x + 30, y: hand.y + 20 }, { x: hand.x + 90, y: hand.y + 60, id: 1 }]);
  await touch('touchMove', [{ ...hand, x: hand.x + 60, y: hand.y + 40 }, { x: hand.x + 140, y: hand.y + 90, id: 1 }]);
  await touch('touchCancel', []);
});
let lines = await ink();
check(lines.length === 1, 'the line survives a hand that lands on the screen', lines.length);
check(same(await view(), v0), 'the sheet stays where it is', [v0, await view()]);

await rest();
await touch('touchStart', [hand]);
await touch('touchMove', [{ ...hand, x: hand.x + 4 }]);
await stroke(await at(60, 90), await at(140, 80));
await touch('touchMove', [{ ...hand, x: hand.x + 50 }]);
await touch('touchEnd', []);
await settle();
check((await ink()).length === 2 && same(await view(), v0), 'a hand that is there before the pencil draws nothing', (await ink()).length);
await rest();
await tap(hand, PALM);
await slide(hand, { x: hand.x - 120, y: hand.y }, PALM);
check((await ink()).length === 2 && same(await view(), v0), 'a hand without the pencil does nothing either', [(await ink()).length, await view()]);

const belt = await page.locator('[data-tool=ERASER]').boundingBox();
const onBelt = { x: belt.x + belt.width / 2, y: belt.y + belt.height / 2 };
await stroke(await at(60, 70), await at(140, 60), () => tap(onBelt));
check((await active()) === 'RLPEN', 'a hand on the tool bar while drawing presses nothing', await active());
await rest();
await touch('touchStart', [onBelt]);
await stroke(await at(60, 50), await at(140, 45));
await touch('touchEnd', []);
await settle();
check((await active()) === 'RLPEN' && (await ink()).length === 4, 'nor one that was resting on it before', [await active(), (await ink()).length]);

console.log('fingers beside the pencil');
await rest();
await slide({ x: 400, y: 300 }, { x: 460, y: 340 });
let v1 = await view();
check((await ink()).length === 4 && Math.abs(v1.x - v0.x - 60) < 2 && Math.abs(v1.y - v0.y - 40) < 2, 'one finger moves the sheet with the pen in hand', [v0, v1]);
await tap({ x: 400, y: 300 });
check((await ink()).length === 4, 'a finger tap leaves no dot');
await touch('touchStart', [{ x: 500, y: 400 }, { x: 600, y: 400 }]);
await touch('touchMove', [{ x: 480, y: 400 }, { x: 620, y: 400 }]);
await touch('touchMove', [{ x: 450, y: 400 }, { x: 650, y: 400 }]);
await touch('touchEnd', []);
check(Math.abs((await view()).s / v1.s - 2) < 0.1, 'two fingers zoom', (await view()).s / v1.s);
await fit();
await page.tap('.hint-finger');
await slide(await at(200, 60), await at(260, 50));
check((await ink()).length === 5, 'Draw with finger lets a finger draw again', (await ink()).length);
await tap(hand, PALM);
check((await ink()).length === 5, 'but not the hand');
await page.tap('.hint-finger');
await slide(await at(200, 60), await at(210, 55));
check((await ink()).length === 5, 'and can be switched off');
await fit();
await page.tap('.hint .done');
await settle();

console.log('pencil');
await page.tap('[data-tool=PIPE]');
await settle();
const pipes = () => page.evaluate(() => [...window.app.doc.entities.values()].filter((e) => e.layer === 'PROCESS').map((e) => e.pts));
await tap(await at(60, 80));
check((await page.textContent('.hint-text')) === 'Tap where the line starts', 'with a tool on, a finger places nothing');
await stroke(await at(60, 80), await at(160, 80));
let p = await pipes();
check(p.length === 1 && Math.abs(p[0][1].x - 160) < 2, 'one pencil stroke draws a line', p);
await page.tap('.hint .done');
await page.tap('.hint >> text=Cancel');
await settle();
await rest();

await down(await at(250, 110));
await move(await at(251, 110.5));
await up(await at(251, 110.5));
await settle();
check((await selected()) === 1 && (await get(ids.pump)).p.x === 250, 'a pencil tap that wobbles picks and moves nothing', (await get(ids.pump)).p);
await stroke(await at(250, 110), await at(250, 140));
check(Math.abs((await get(ids.pump)).p.y - 130) < 2, 'the pencil drags a symbol', (await get(ids.pump)).p);
await down(await at(250, 130));
await page.waitForTimeout(600);
await up(await at(250, 130));
await settle();
check(await page.isVisible('.ctxmenu'), 'holding the pencil still opens the menu');
await tapPen(await at(150, 200));
await settle();
check(!(await page.isVisible('.ctxmenu')), 'and a tap beside it closes it');
await page.waitForTimeout(400);
const words = await at(60, 163);
await tapPen(words);
await page.waitForTimeout(80);
await tapPen(words);
await settle();
check(await page.isVisible('.draw-inline-edit'), 'a double tap edits text');
await page.keyboard.press('Escape');
await settle();

await page.tap('[data-tool=RLPEN]');
await settle();
await stroke(await at(60, 190), await at(120, 190));
await page.tap('.hint .done');
await settle();
check((await active()) === null, 'Done can be tapped as soon as the pencil is up', await active());

console.log('tablet');
await rest();
await fit();
v0 = await view();
await touch('touchStart', [{ x: 500, y: 600 }]);
for (let i = 1; i <= 6; i++) {
  await touch('touchMove', [{ x: 500 + i * 15, y: 600 }]);
  if (i < 6) await page.waitForTimeout(12);
}
await touch('touchEnd', []);
await page.waitForTimeout(500);
v1 = await view();
check(v1.x - v0.x > 100, 'a flick lets the sheet glide on', v1.x - v0.x);
for (const [width, height] of [[1366, 1024], [1180, 820], [820, 1180], [744, 1133]]) {
  await page.setViewportSize({ width, height });
  await settle();
  const bad = await page.evaluate(() => {
    const seen = [...document.querySelectorAll('.topbar button, .belt-btn, .tray-btn, .zoom-ctl button')].filter((x) => x.offsetWidth).map((x) => [x.title || x.textContent, x.getBoundingClientRect()]);
    return { small: seen.filter(([, r]) => r.width < 40 || r.height < 40).map(([t, r]) => [t, r.width, r.height]), off: [...document.querySelectorAll('.topbar > *')].filter((x) => x.getBoundingClientRect().right > innerWidth + 1).length, wide: document.documentElement.scrollWidth > innerWidth };
  });
  check(!bad.small.length && !bad.off && !bad.wide, `${width} x ${height}: everything fits and is big enough for a finger`, bad);
}
check(!errors.length, 'no errors', errors);
await closeApp(browser);
console.log(failures ? `${failures} check(s) failed` : 'all ok');
process.exit(failures ? 1 : 0);
