// Browser test: the shortcut index, by workspace, and running things from it.
// Run: node tests/ui/e2e-shortcuts.mjs (server at APP_URL or http://localhost:5173/).
import { closeApp, openApp } from '../../scripts/e2e-helpers.mjs';

let failures = 0;
const check = (cond, msg, extra) => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${msg}${cond || extra === undefined ? '' : '  -> ' + JSON.stringify(extra)}`);
};
const { browser, page, errors } = await openApp();
const settle = () => page.waitForTimeout(120);
const state = () => page.evaluate(() => ({ ws: document.body.dataset.workspace, running: window.app.active?.def.name ?? null, open: !!document.querySelector('.keys') }));
const tab = (w) => page.click(`.keys-tab[data-ws=${w}]`);
const listed = () => page.$$eval('.keys-list [data-cmd]', (els) => els.map((e) => e.dataset.cmd));
const letters = () => page.$$eval('.keys-list [data-key]', (els) => els.map((e) => e.dataset.key).join(''));

await page.evaluate(() => {
  const { app } = window;
  app.run('POINTER');
  app.doc.tx('setup', () => app.doc.add({ type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } }));
});
await page.keyboard.press('?');
await settle();
check((await state()).open, '? opens the index');
check((await page.$$eval('.keys-tab', (b) => b.map((x) => x.textContent))).join() === 'Edit,PHA Prep,PHA Update', 'a tab for each workspace');
check((await letters()) === 'vhpaietgmx', 'Edit lists its tools', await letters());
const seen = new Set(await listed());
await tab('prep');
check((await letters()) === 'vhlabnctx', 'PHA Prep lists its tools', await letters());
const prep = await listed();
prep.forEach((c) => seen.add(c));
await tab('update');
check((await letters()) === 'vhpcnlaiedxt', 'PHA Update lists its tools', await letters());
(await listed()).forEach((c) => seen.add(c));
const missing = await page.evaluate((seen) => window.app.commands.all().map((d) => d.name).filter((n) => !seen.includes(n)), [...seen]);
check(missing.sort().join() === 'CADPLACE,GRIPEDIT,RLNOTEEDIT,WORKNOTEEDIT' || missing.sort().join() === 'CADPLACE,RLNOTEEDIT,WORKNOTEEDIT', 'every command is in the index', missing);

await page.click('.keys-list [data-key=p]');
await settle();
let s = await state();
check(s.ws === 'update' && s.running === 'RLPEN' && !s.open, 'a click switches to that workspace and starts the tool', s);
const refused = await page.evaluate((cmds) => (window.app.run('PHAPREP'), cmds.filter((c) => c !== 'FINDER' && c !== 'UNDO' && c !== 'REDO' && c !== 'OOPS' && window.app.refuses(c))), prep);
check(!refused.length, 'nothing listed under PHA Prep is refused there', refused);

await page.click('.keys-btn');
await settle();
check((await page.getAttribute('.keys-tab[data-ws=prep]', 'aria-selected')) === 'true', 'it opens on the workspace in use');
await tab('edit');
await page.click('.keys-list [data-key=p]');
await settle();
s = await state();
check(s.ws === 'edit' && s.running === 'PIPE', 'Line starts in Edit', s);
await page.keyboard.press('Escape');
await page.keyboard.press('Escape');
await settle();

await page.keyboard.press('?');
await settle();
await page.keyboard.type('trim');
await settle();
check((await listed()).includes('TRIM'), 'search narrows the list', await listed());
await page.keyboard.press('Enter');
await settle();
s = await state();
check(s.running === 'TRIM' && !s.open, 'Enter runs the first one found', s);
await page.keyboard.press('Escape');
await settle();
await page.keyboard.press('Control+a');
await settle();
check((await page.evaluate(() => window.app.selection.size)) === 1, 'keys work again afterwards');

await page.keyboard.press('F1');
await settle();
await page.click('.help-all summary');
await page.fill('.help-filter', 'GRID');
await page.click('.help-row[title="Run GRID"]');
await page.keyboard.press('Escape');
await page.keyboard.press('Control+a');
await settle();
check((await page.evaluate(() => window.app.selection.size)) === 1, 'and after running a command from Getting around');

await page.keyboard.press('/');
await settle();
check(await page.isVisible('.finder'), '/ still opens the search');
await page.keyboard.type('TR');
await page.keyboard.press('Enter');
await settle();
check((await state()).running === 'TRIM', 'a typed shortcut runs from there');
await page.keyboard.press('Escape');

if (process.env.SHOTS)
  for (const w of ['edit', 'prep', 'update']) {
    await page.evaluate(() => window.app.run('SHORTCUTS'));
    await tab(w);
    await page.screenshot({ path: `${process.env.SHOTS}/${w}.png` });
    await page.keyboard.press('Escape');
  }
await page.setViewportSize({ width: 390, height: 800 });
await page.evaluate(() => window.app.run('SHORTCUTS'));
await settle();
check(await page.evaluate(() => document.querySelector('.dlg-body').scrollWidth <= document.querySelector('.dlg-body').clientWidth), 'it fits a phone');
if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/phone.png` });
check(!errors.length, 'no errors', errors);
await closeApp(browser);
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
