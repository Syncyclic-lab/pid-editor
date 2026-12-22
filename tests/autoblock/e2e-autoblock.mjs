// Browser test for smart auto-block: import transform, AUTOBLOCK + undo, the block editor
// (BEDIT / BCLOSE save and discard), learning a sheet template and a legend into a profile.
//   node tests/autoblock/e2e-autoblock.mjs   (APP_URL defaults to the vite dev server)
import fs from 'node:fs';
import { BASE_URL, launch } from '../../scripts/e2e-helpers.mjs';

const SHEET = JSON.parse(fs.readFileSync(new URL('./sheet.json', import.meta.url), 'utf8'));
let failures = 0;
const check = (cond, msg) => {
  if (cond) console.log('  ok   ' + msg);
  else {
    failures++;
    console.log('  FAIL ' + msg);
  }
};

const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 850 } });
await page.addInitScript(() => {
  try {
    indexedDB.deleteDatabase('pid-editor');
    localStorage.removeItem('pid-editor.autoblock.v1');
  } catch {}
});
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e?.stack ?? e)));
await page.goto(BASE_URL);
await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 30000 });
await page.evaluate((sheet) => {
  const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
  window.__t = {
    tick,
    sheet,
    json(ents) {
      const j = app.doc.toJSON();
      return { ...j, entities: structuredClone(ents), blocks: [], info: { ...j.info, source: 'dxf' }, nextId: 1000 };
    },
    async start(name, inputs = []) {
      const run = app.run(name);
      for (const inp of inputs) {
        for (let i = 0; i < 200 && !app.input.pending; i++) await tick(10);
        app.input.submitText(inp);
        await tick();
      }
      return run;
    },
    async dialog(title) {
      for (let i = 0; i < 300; i++) {
        const d = [...document.querySelectorAll('.dlg')].find((x) => !title || x.querySelector('.dlg-head')?.textContent.includes(title));
        if (d) return d;
        await tick(15);
      }
      return null;
    },
    async press(title, label) {
      const d = await this.dialog(title);
      const b = d && [...d.querySelectorAll('.dlg-foot button')].find((x) => x.textContent.trim() === label);
      if (!b) return false;
      b.click();
      await tick(30);
      return true;
    },
    inserts: () => [...app.doc.entities.values()].filter((e) => e.type === 'insert'),
  };
}, SHEET);

try {
  // 0. default upload mode: the drawing stays as drawn and auto-block is offered (one undoable step)
  const r0 = await page.evaluate(async () => {
    const mode = autoBlock.getSettings().onUpload;
    app.doc.load(await app.transformImport(__t.json(__t.sheet), { source: 'dxf' }));
    await __t.tick(50);
    const bar = document.querySelector('.ab-offer');
    const shown = !!bar && !bar.hidden;
    const text = bar?.textContent ?? '';
    const loose = __t.inserts().length;
    const before = app.doc.entities.size;
    [...bar.querySelectorAll('button')].find((b) => b.textContent === 'Make editable').click();
    for (let i = 0; i < 100 && !__t.inserts().length; i++) await __t.tick(20);
    const blocked = __t.inserts().length;
    const hidden = bar.hidden;
    app.doc.undo();
    return { mode, shown, text, loose, blocked, hidden, restored: app.doc.entities.size === before };
  });
  check(r0.mode === 'ask' && r0.shown && r0.loose === 0, `uploads are offered auto-block, not changed (${r0.text})`);
  check(r0.blocked === 6 && r0.hidden && r0.restored, `the offer blocks in one undoable step (${r0.blocked} objects)`);

  // 1. import transform (as a DXF upload)
  const r1 = await page.evaluate(async () => {
    autoBlock.setSettings({ onUpload: 'auto' });
    app.doc.load(await app.transformImport(__t.json(__t.sheet), { source: 'dxf' }));
    const ins = __t.inserts();
    const frame = ins.find((e) => e.data?.['ab.kind'] === 'frame');
    const clouds = [...app.doc.entities.values()].filter((e) => e.type === 'polyline' && e.cloud);
    const inst = ins.find((e) => e.data?.['ab.kind'] === 'instrument');
    return {
      n: ins.length,
      names: ins.map((e) => e.block).sort(),
      dwg: frame?.attribs.find((a) => a.tag === 'DWG_NO')?.value,
      title: frame?.attribs.find((a) => a.tag === 'TITLE1')?.value,
      clouds: clouds.length,
      func: inst?.attribs.find((a) => a.tag === 'FUNC')?.value,
      loop: inst?.attribs.find((a) => a.tag === 'LOOP')?.value,
      unique: new Set(ins.map((e) => e.block)).size,
      msg: document.querySelector('.cmd-history')?.textContent ?? '',
    };
  });
  check(r1.n === 6 && r1.unique === 6, `automatic mode auto-blocks the upload, one block per object (${r1.n} inserts, ${r1.unique} blocks): ${r1.names.join(', ')}`);
  check(r1.names.some((n) => /^GATE VALVE-\d+$/.test(n)) && r1.names.some((n) => /^GLOBE VALVE-\d+$/.test(n)), 'valves named from the library');
  check(r1.dwg === 'PID-100-001' && r1.title === 'COOLING WATER', `title block attributes: DWG_NO=${r1.dwg}, TITLE1=${r1.title}`);
  check(r1.clouds === 1, 'revision cloud becomes a cloud polyline');
  check(r1.func === 'FT' && r1.loop === '101', `instrument attributes FUNC=${r1.func} LOOP=${r1.loop}`);

  // 2. AUTOBLOCK on a raw drawing, then undo
  const r2 = await page.evaluate(async () => {
    app.doc.load(__t.json(__t.sheet));
    const before = app.doc.entities.size;
    await __t.start('AUTOBLOCK');
    const after = app.doc.entities.size;
    const n = __t.inserts().length;
    await __t.start('UNDO');
    return { before, after, n, undone: app.doc.entities.size, left: __t.inserts().length };
  });
  check(r2.n === 6 && r2.after < r2.before, `AUTOBLOCK blocks the drawing (${r2.before} → ${r2.after} entities)`);
  check(r2.undone === r2.before && r2.left === 0, 'UNDO restores the loose geometry');

  // 3. BEDIT: add a line to the gate valve and save
  const r3 = await page.evaluate(async () => {
    await __t.start('REDO');
    const v = __t.inserts().find((e) => /^GATE VALVE/.test(e.block));
    const n0 = app.doc.blocks.get(v.block).entities.length;
    app.select([v.id]);
    await __t.start('BEDIT');
    const banner = !document.querySelector('.ab-banner').hidden;
    const focus = !!app.renderer.focus;
    const temps = [...app.doc.entities.values()].filter((e) => e.data?.bedit).length;
    const gone = !app.doc.get(v.id);
    const c = { x: v.p.x, y: v.p.y };
    await __t.start('LINE', [`${c.x},${c.y}`, `${c.x},${c.y + 10}`, '']);
    [...document.querySelectorAll('.ab-banner button')].find((b) => b.textContent === 'Save block').click();
    await __t.tick(100);
    const back = app.doc.get(v.id);
    return { banner, focus, temps, gone, n0, n1: app.doc.blocks.get(v.block).entities.length, back: back?.type, closed: document.querySelector('.ab-banner').hidden && !app.renderer.focus, left: [...app.doc.entities.values()].filter((e) => e.data?.bedit).length };
  });
  check(r3.banner && r3.focus && r3.gone && r3.temps > 0, `BEDIT opens the block in place (${r3.temps} editable objects, rest faded)`);
  check(r3.n1 === r3.n0 + 1 && r3.back === 'insert' && r3.closed && r3.left === 0, `Save block adds the new line to the definition (${r3.n0} → ${r3.n1}) and restores the reference`);

  // 4. BEDIT discard: erase everything, discard, nothing changes
  const r4 = await page.evaluate(async () => {
    const v = __t.inserts().find((e) => /^GLOBE VALVE/.test(e.block));
    const n0 = app.doc.blocks.get(v.block).entities.length;
    app.select([v.id]);
    await __t.start('BEDIT');
    const temps = [...app.doc.entities.values()].filter((e) => e.data?.bedit).map((e) => e.id);
    app.doc.tx('erase', () => app.doc.removeMany(temps));
    [...document.querySelectorAll('.ab-banner button')].find((b) => b.textContent === 'Discard').click();
    await __t.tick(100);
    return { n0, n1: app.doc.blocks.get(v.block).entities.length, back: !!app.doc.get(v.id) };
  });
  check(r4.n1 === r4.n0 && r4.back, 'Discard leaves the block unchanged');

  // 5. ABTEMPLATE: learn the frame into a new profile and rebuild the title block
  const r5 = await page.evaluate(async () => {
    const run = __t.start('ABTEMPLATE');
    const d = await __t.dialog('Sheet template');
    const fields = d ? d.querySelectorAll('.ab-table tr').length - 1 : 0;
    await __t.press('Sheet template', 'Save to profile');
    const nd = await __t.dialog('New client profile');
    nd.querySelector('input').value = 'Test Client';
    await __t.press('New client profile', 'Create');
    await __t.press('Re-block the title block', 'Rebuild');
    await run;
    const s = autoBlock.getSettings();
    const p = await autoBlock.getProfile(s.profile);
    const frame = __t.inserts().filter((e) => e.data?.['ab.kind'] === 'frame');
    return { fields, name: p?.name, tpl: p?.template?.fields.length, frames: frame.length, dwg: frame[0]?.attribs.find((a) => a.tag === 'DWG_NO')?.value };
  });
  check(r5.fields >= 3 && r5.name === 'Test Client' && r5.tpl === r5.fields, `ABTEMPLATE saves ${r5.tpl} field(s) to profile "${r5.name}"`);
  check(r5.frames === 1 && r5.dwg === 'PID-100-001', 'title block rebuilt from the template');

  // 6. ABLEGEND: descriptions beside the blocked symbols, then a new upload uses them
  const r6 = await page.evaluate(async () => {
    const syms = __t.inserts().filter((e) => ['valve', 'equipment'].includes(e.data?.['ab.kind']));
    app.doc.tx('legend text', () => {
      for (const e of syms) {
        const b = app.scene.bbox(e);
        app.doc.add({ type: 'text', layer: '0', p: { x: b.maxX + 4, y: (b.minY + b.maxY) / 2 }, text: `Client ${e.block.replace(/-\d+$/, '').toLowerCase()}`, height: 2.5, rot: 0, align: 'left', valign: 'middle' });
      }
    });
    const run = __t.start('ABLEGEND');
    const d = await __t.dialog('Legend symbols');
    const rows = d ? d.querySelectorAll('.ab-table tr').length - 1 : 0;
    const descs = d ? [...d.querySelectorAll('.ab-table input[type=text]')].map((i) => i.value) : [];
    await __t.press('Legend symbols', 'Save to profile');
    await run;
    const p = await autoBlock.getProfile(autoBlock.getSettings().profile);
    app.doc.load(await app.transformImport(__t.json(__t.sheet), { source: 'dxf' }));
    return { rows, descs, legend: p?.legend.length, names: __t.inserts().map((e) => e.block).sort() };
  });
  check(r6.rows >= 2 && r6.descs.every((d) => /^Client /.test(d)), `ABLEGEND finds ${r6.rows} symbol(s): ${r6.descs.join(' | ')}`);
  check(r6.legend === r6.rows, `legend saved (${r6.legend} symbols)`);
  // (the gate valve was edited in step 3, so its legend shape no longer matches the raw one)
  check(r6.names.some((n) => /^CLIENT GLOBE VALVE-\d+$/.test(n)) && r6.names.some((n) => /^CLIENT CENTRIFUGAL PUMP-\d+$/.test(n)),'next upload names objects from the legend: ' + r6.names.join(', '));

  // 7. settings: off means uploads are left alone
  const r7 = await page.evaluate(async () => {
    autoBlock.setSettings({ enabled: false });
    app.doc.load(await app.transformImport(__t.json(__t.sheet), { source: 'dxf' }));
    const n = __t.inserts().length;
    autoBlock.setSettings({ enabled: true });
    return n;
  });
  check(r7 === 0, 'auto-block off leaves uploads as loose geometry');
} catch (e) {
  failures++;
  console.log('  FAIL ' + (e?.stack ?? e));
}
const errs = errors.filter((e) => !/favicon/.test(e));
check(!errs.length, 'no console errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
await browser.close();
console.log(failures ? `${failures} failure(s)` : 'all passed');
process.exit(failures ? 1 : 0);
