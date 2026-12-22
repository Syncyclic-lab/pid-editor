// Browser test: leaving a selection with Escape or a click on blank space, also after the
// Properties panel had the focus. Run: node tests/core/e2e-deselect.mjs
// (server at APP_URL or http://localhost:5173/).
import { clickWorld, closeApp, openApp, worldToClient } from '../../scripts/e2e-helpers.mjs';

const { browser, page, errors } = await openApp();
let failures = 0;
const check = (cond, msg, extra) => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${msg}${cond || extra === undefined ? '' : '  -> ' + JSON.stringify(extra)}`);
};

const id = await page.evaluate(() => {
  const { doc, view } = window.app;
  const text = { p: { x: 0, y: 30 }, height: 3, rot: 0, align: 'center', valign: 'bottom' };
  const id = doc.tx('setup', () => {
    doc.setBlock({
      name: 'VESSEL',
      base: { x: 0, y: 0 },
      entities: [{ id: 'r', type: 'polyline', layer: '0', closed: true, pts: [{ x: -15, y: -25 }, { x: 15, y: -25 }, { x: 15, y: 25 }, { x: -15, y: 25 }] }],
      attdefs: [{ ...text, tag: 'TAG', prompt: 'Tag', value: 'V-1' }],
    });
    doc.add({ type: 'line', layer: '0', p1: { x: 150, y: 80 }, p2: { x: 150, y: 120 } });
    return doc.add({ type: 'insert', layer: '0', block: 'VESSEL', p: { x: 100, y: 100 }, sx: 1, sy: 1, rot: 0, attribs: [{ ...text, tag: 'TAG', value: 'V-1' }] }).id;
  });
  view.fit({ minX: 0, minY: 0, maxX: 250, maxY: 200 }, 0.05);
  return id;
});

await page.evaluate(() => window.app.run('PROPERTIES'));
await page.waitForSelector('.props');
const openGeometry = () => page.evaluate(() => [...document.querySelectorAll('.props details:not([open]) summary')].find((x) => x.textContent === 'Geometry')?.click());

const BLANK = { x: 200, y: 40 };
const ATTRIB = '.props details:has(summary:text-is("Attributes")) input';
const NUMBER = '.props label:text-is("Position X") + input';
const settle = () => page.waitForTimeout(80);
const state = () =>
  page.evaluate((id) => {
    const app = window.app;
    return {
      selected: app.selection.size,
      title: document.querySelector('.pp-title').textContent,
      tag: app.doc.get(id).attribs[0].value,
      x: app.doc.get(id).p.x,
      undo: app.doc.peekUndo()?.label,
    };
  }, id);
const isClear = (s) => s.selected === 0 && s.title === 'No selection';
const selectBlock = async () => {
  await page.evaluate(() => {
    document.activeElement?.blur();
    window.app.clearSelection();
  });
  await clickWorld(page, { x: 85, y: 110 });
  await settle();
  if ((await state()).selected !== 1) throw new Error('the block was not selected');
  await openGeometry();
};
const press = async (key) => (await page.keyboard.press(key), await settle());
const drag = async (a, b, key) => {
  const [p, q] = [await worldToClient(page, a), await worldToClient(page, b)];
  if (key) await page.keyboard.down(key);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(q.x, q.y, { steps: 4 });
  await page.mouse.up();
  if (key) await page.keyboard.up(key);
  await settle();
};

console.log('nothing edited');
const before = (await state()).undo;
for (const [name, field] of [['attribute', ATTRIB], ['number', NUMBER], ['layer list', '.props label:text-is("Layer") + select']]) {
  await selectBlock();
  await page.focus(field);
  await press('Escape');
  let s = await state();
  check(isClear(s), `Escape in the ${name} field deselects`, s);
  await selectBlock();
  await page.focus(field);
  await clickWorld(page, BLANK);
  await settle();
  s = await state();
  check(isClear(s), `a blank click after the ${name} field deselects`, s);
}
check((await state()).undo === before, 'the drawing was not changed');

console.log('something edited');
await selectBlock();
await page.fill(ATTRIB, 'V-2');
await press('Escape');
let s = await state();
check(s.selected === 1 && s.tag === 'V-1' && (await page.inputValue(ATTRIB)) === 'V-1', 'Escape takes back what was typed and keeps the block selected', s);
await press('Escape');
s = await state();
check(isClear(s) && s.tag === 'V-1', 'the next Escape deselects', s);
await selectBlock();
await page.fill(NUMBER, '170');
await press('Escape');
await press('Escape');
s = await state();
check(isClear(s) && s.x === 100, 'the same for a number', s);
await selectBlock();
await page.fill(ATTRIB, 'V-3');
await clickWorld(page, BLANK);
await settle();
s = await state();
check(isClear(s) && s.tag === 'V-3', 'a blank click keeps what was typed and deselects', s);

console.log('selection windows');
await selectBlock();
await drag({ x: 140, y: 60 }, { x: 160, y: 140 });
check((await state()).selected === 1, 'a dragged window replaces the selection');
await selectBlock();
await drag({ x: 140, y: 60 }, { x: 160, y: 140 }, 'Shift');
check((await state()).selected === 2, 'a dragged window with Shift adds to it');
await page.keyboard.down('Shift');
await clickWorld(page, BLANK);
await page.keyboard.up('Shift');
s = await state();
check(s.selected === 2, 'a Shift click on blank space keeps the selection', s);
await press('Escape');
await clickWorld(page, BLANK);
check((await state()).selected === 0, 'a blank click clears all of it');
await clickWorld(page, { x: 60, y: 50 });
await clickWorld(page, { x: 170, y: 150 });
check((await state()).selected === 0, 'two clicks on blank space select nothing');

console.log('running command');
await page.evaluate(() => void window.app.run('MOVE'));
await page.waitForFunction(() => !!window.app.input.pending);
await page.focus('.props select');
await press('Escape');
check(await page.evaluate(() => !window.app.active), 'Escape in the panel cancels the command');

check(!errors.filter((e) => !/favicon|net::/i.test(e)).length, 'no console / page errors', errors);
await closeApp(browser);
console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
process.exit(failures ? 1 : 0);
