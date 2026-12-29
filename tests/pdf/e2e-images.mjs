// Browser test: images on drawings. Those of a PDF are read as objects; images are added, moved, sized, replaced,
// copied and deleted, and an export shows just that.
//   node tests/pdf/e2e-images.mjs   (app server must be running; APP_URL overrides the URL)
import { deflateSync } from 'node:zlib';
import { mkdirSync } from 'node:fs';
import { PDFDocument, rgb } from 'pdf-lib';
import { BASE_URL, launch } from '../../scripts/e2e-helpers.mjs';

const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
let failures = 0;
const check = (cond, msg) => {
  if (!cond) failures++;
  console.log((cond ? '  ok   ' : '  FAIL ') + msg);
};
const near = (a, b, tol = 0.3) => Math.abs(a - b) <= tol;

/** PNG of one color, `clear`: with a transparent left half. */
function png(w, h, [r, g, b], clear = false) {
  const crc = (buf) => {
    let c = ~0;
    for (const x of buf) for (let k = (c ^= x, 0); k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    return ~c >>> 0;
  };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 6, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), ...Array.from({ length: w }, (_, x) => Buffer.from([r, g, b, clear && x < w / 2 ? 0 : 255]))]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}

const MM = 72 / 25.4;
const pdf = await PDFDocument.create();
const [red, green, blue] = [await pdf.embedPng(png(60, 20, [220, 0, 0])), await pdf.embedPng(png(40, 40, [0, 160, 0], true)), await pdf.embedPng(png(80, 30, [0, 0, 220]))];
for (let n = 1; n <= 2; n++) {
  const p = pdf.addPage([420 * MM, 297 * MM]);
  const at = (x, y, width, height) => ({ x: x * MM, y: y * MM, width: width * MM, height: height * MM });
  p.drawRectangle({ ...at(10, 10, 400, 277), color: rgb(1, 1, 0.9), borderColor: rgb(0, 0, 0), borderWidth: 1 }); // a colored sheet
  // a logo cut into three strips, with a line across it
  for (let i = 0; i < 3; i++) p.drawImage(red, at(300, 20 + i * 10, 60, 10));
  p.drawLine({ start: { x: 280 * MM, y: 35 * MM }, end: { x: 390 * MM, y: 35 * MM }, thickness: 1.5 });
  // a seal with a transparent half
  p.drawImage(green, at(50, 50, 20, 20));
  // a picture on a colored panel
  p.drawRectangle({ ...at(95, 95, 60, 40), color: rgb(1, 1, 0.6) });
  p.drawImage(blue, at(100, 100, 40, 15));
  for (let i = 0; i < 45; i++) p.drawLine({ start: { x: (20 + i * 5) * MM, y: 200 * MM }, end: { x: (20 + i * 5) * MM, y: 204 * MM } });
}
const file = { name: 'Images.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) };
const photo = { name: 'photo.png', mimeType: 'image/png', buffer: png(300, 200, [200, 0, 200]) };
const wide = { name: 'wide.png', mimeType: 'image/png', buffer: png(400, 100, [0, 200, 200]) };

const browser = await launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1, acceptDownloads: true });
await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e?.stack ?? e)));
page.on('dialog', (d) => d.accept());
const shot = (name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const open = () => page.waitForFunction(() => window.sheets?.set && sheets.attached && sheets.active && !sheets.indexing.running && !app.active, null, { timeout: 30000 });
const go = (n) => page.evaluate((n) => sheets.openSheet(n).then(() => app.zoomExtents()), n);
const images = () => page.evaluate(() => app.doc.sorted().filter((e) => e.type === 'image').map(({ id, layer, p, w, h, rot, asset, z, name }) => ({ id, layer, p, w, h, rot, asset, z, name })));
const client = (p) =>
  page.evaluate((p) => {
    const s = app.view.toScreen(p);
    const r = app.renderer.over.getBoundingClientRect();
    return { x: r.left + s.x, y: r.top + s.y };
  }, p);
const middle = (e) => ({ x: e.p.x + e.w / 2, y: e.p.y + e.h / 2 });
const drag = async (a, b) => {
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(100);
};
const choose = async (start, f) => {
  const ch = page.waitForEvent('filechooser');
  await start();
  await (await ch).setFiles(f);
};
/** Colors of an exported page at points in mm. */
const exported = (points) =>
  page.evaluate(async (points) => {
    const blob = await new Promise((res) => {
      const save = app.saveBlob;
      app.saveBlob = async (b) => ((app.saveBlob = save), res(b));
      void app.run('SHEETEXPORT');
      const press = setInterval(() => {
        const b = document.querySelector('.dlg .btn.primary');
        if (b) clearInterval(press), b.click();
      }, 50);
    });
    const built = await window.sheets.pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
    const pg = await built.getPage(1);
    const s = 2;
    const vp = pg.getViewport({ scale: s });
    const c = Object.assign(document.createElement('canvas'), { width: vp.width, height: vp.height });
    const x = c.getContext('2d');
    await pg.render({ canvas: c, canvasContext: x, viewport: vp }).promise;
    const k = (72 / 25.4) * s;
    return points.map(([px, py]) => [...x.getImageData(px * k, vp.height - py * k, 1, 1).data].slice(0, 3).map((v) => Math.round(v / 64)).join(''));
  }, points);

try {
  await page.goto(BASE_URL);
  await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 30000 });
  console.log('images of a PDF');
  await choose(() => page.evaluate(() => void app.run('OPEN')), file);
  await open();
  await page.evaluate(() => app.zoomExtents());
  let im = await images();
  const logo = im.find((e) => near(e.p.x, 300));
  const seal = im.find((e) => near(e.p.x, 50));
  const pic = im.find((e) => near(e.p.x, 100));
  check(im.length === 3 && logo && seal && pic, `three images, the strips as one (${im.length})`);
  check(near(logo.p.y, 20) && near(logo.w, 60) && near(logo.h, 30), `the logo where it is on the page (${logo.w} x ${logo.h})`);
  const order = await page.evaluate(() => {
    const z = (f) => app.doc.sorted().findIndex(f);
    const near = (a, b) => Math.abs(a - b) < 1;
    const hatch = (x) => z((e) => e.type === 'hatch' && near(Math.min(...e.loops[0].map((p) => p.x)), x));
    return { sheet: hatch(10), panel: hatch(95), line: z((e) => e.type === 'line' && near(e.p1.y, 35)) };
  });
  check(logo.z - 1 > order.sheet && logo.z - 1 < order.line && pic.z - 1 > order.panel, 'over the colored areas they lie on, under the lines');
  check(!(await page.evaluate(() => app.doc.dirty)), 'reading them is no change');
  await shot('images-pdf');

  console.log('pick, move, size, delete');
  let c = await client({ x: 310, y: 28 });
  await page.mouse.click(c.x, c.y);
  check(await page.evaluate((id) => app.selection.has(id) && app.renderer.grips.length === 5, logo.id), 'a click picks it, with handles');
  check((await page.locator('.ctxbar:not([hidden]) [data-act="IMAGEREPLACE"]').count()) === 1 && (await page.locator('.ctxbar [data-act="ERASE"]').count()) === 1, 'Replace and Delete beside it');
  await shot('image-picked');
  await page.keyboard.press('Delete');
  check((await images()).length === 2, 'Delete removes it');
  await page.keyboard.press('Control+z');
  check((await images()).length === 3, 'undo brings it back');
  await page.keyboard.press('Escape');
  await drag(await client({ x: 65, y: 60 }), await client({ x: 125, y: 230 }));
  let s = (await images()).find((e) => e.id === seal.id);
  check(near(s.p.x, 110, 2) && near(s.p.y, 220, 2) && near(s.w, 20), 'dragged without picking it first');
  const corner = await page.evaluate(() => {
    const g = app.renderer.grips[2];
    const q = app.view.toScreen(g.p);
    const r = app.renderer.over.getBoundingClientRect();
    return { x: r.left + q.x + (g.dx ?? 0), y: r.top + q.y + (g.dy ?? 0) };
  });
  await drag(corner, { x: corner.x + 60, y: corner.y - 60 });
  s = (await images()).find((e) => e.id === seal.id);
  check(s.w > 30 && near(s.w / s.h, 1, 0.01) && near(s.p.x, 110, 2), `a corner sizes it in proportion (${s.w.toFixed(1)})`);

  console.log('export');
  await page.evaluate((id) => app.doc.tx('x', () => app.doc.remove(id)), logo.id);
  const px = await exported([[310, 28], [310, 35], [65, 60], [s.p.x + s.w * 0.75, s.p.y + s.h / 2], [s.p.x + s.w * 0.25, s.p.y + s.h / 2], [120, 107], [98, 98], [20, 202]]);
  check(px[0] === '444', `a deleted image is gone (${px[0]})`);
  check(px[1] === '000', `the line across it is whole (${px[1]})`);
  check(px[2] === '444' && px[3] === '030' && px[4] === '444', `a moved one is only in its new place (${px.slice(2, 5)})`);
  check(px[5] === '003' && px[6] === '442' && px[7] !== '444', `the others are as they were (${px.slice(5)})`);

  console.log('add');
  await choose(() => page.click('.belt-btn[data-tool="IMAGEATTACH"]'), photo);
  await page.waitForFunction(() => app.input.pending);
  c = await client({ x: 200, y: 230 });
  await page.mouse.move(c.x, c.y);
  await page.mouse.click(c.x, c.y);
  await page.waitForFunction(() => !app.active);
  let added = (await images()).at(-1);
  check(added.layer === 'IMAGES' && near(middle(added).x, 200, 1) && near(added.w / added.h, 1.5, 0.01) && added.w <= 106, 'an image from a file goes where the click is');
  check(await page.evaluate((id) => app.selection.has(id) && app.renderer.grips.length === 5, added.id), 'it is picked, ready to size');
  await shot('image-added');
  await choose(() => page.click('.ctxbar [data-act="IMAGEREPLACE"]'), wide);
  await page.waitForFunction(() => [...app.doc.entities.values()].some((e) => e.name === 'wide.png'));
  await page.waitForFunction(() => !app.active);
  const swapped = (await images()).find((e) => e.id === added.id);
  check(near(swapped.w, added.w) && near(swapped.w / swapped.h, 4, 0.01) && near(middle(swapped).y, middle(added).y, 0.01), 'Replace keeps its place');
  await page.evaluate((b64) => {
    const f = new File([Uint8Array.from(atob(b64), (x) => x.charCodeAt(0))], 'drop.png', { type: 'image/png' });
    const d = new DataTransfer();
    d.items.add(f);
    const q = app.view.toScreen({ x: 350, y: 150 });
    const r = app.canvasHost.getBoundingClientRect();
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: d, clientX: r.left + q.x, clientY: r.top + q.y, bubbles: true, cancelable: true }));
  }, photo.buffer.toString('base64'));
  await page.waitForFunction(() => [...app.doc.entities.values()].some((e) => e.name === 'drop.png'));
  const dropped = (await images()).at(-1);
  check(near(middle(dropped).x, 350, 1) && near(middle(dropped).y, 150, 1), 'a dropped file lands where it is dropped');

  console.log('clipboard');
  const n = (await images()).length;
  await page.evaluate(async (b64) => {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([Uint8Array.from(atob(b64), (x) => x.charCodeAt(0))], { type: 'image/png' }) })]);
    app.select([]);
  }, wide.buffer.toString('base64'));
  await page.keyboard.press('Control+v');
  await page.waitForFunction((n) => [...app.doc.entities.values()].filter((e) => e.type === 'image').length === n + 1, n, { timeout: 5000 }).catch(() => undefined);
  check((await images()).length === n + 1, 'Ctrl+V adds a picture copied elsewhere');
  await page.evaluate((id) => app.select([id], false), pic.id);
  await page.keyboard.press('Control+c');
  await page.waitForTimeout(100);
  await go(2);
  await open();
  check((await images()).length === 3, 'sheet 2 has its own');
  await page.keyboard.press('Control+v');
  await page.waitForFunction(() => app.input.pending, null, { timeout: 5000 });
  c = await client({ x: 200, y: 240 });
  await page.mouse.move(c.x, c.y);
  await page.mouse.click(c.x, c.y);
  await page.waitForFunction(() => !app.active);
  added = (await images()).at(-1);
  check((await images()).length === 4 && (await page.evaluate((a) => app.doc.assets.has(a), added.asset)), 'copied to another sheet with its picture');

  console.log('kept');
  await go(1);
  await page.reload();
  await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 30000 });
  const again = await page.evaluate(async (gone) => {
    const db = await new Promise((res) => (indexedDB.open('pid-editor').onsuccess = (e) => res(e.target.result)));
    const st = db.transaction('kv').objectStore('kv');
    const all = (q) => new Promise((res) => (q.onsuccess = () => res(q.result)));
    const [keys, vals] = await Promise.all([all(st.getAllKeys()), all(st.getAll())]);
    db.close();
    const j = vals[keys.findIndex((k) => /^set-sheet:.*:1$/.test(k))];
    return { images: j.entities.filter((e) => e.type === 'image').length, orphan: gone in j.assets, photo: j.entities.filter((e) => e.type === 'image').every((e) => j.assets[e.asset]) };
  }, logo.asset);
  check(again.images === n + 1 && again.photo, 'the sheet is stored with its images');
  check(!again.orphan, 'and without the picture of the deleted one');

  console.log('a sheet edited before images were read');
  await page.evaluate(async () => {
    if (!window.sheets.set) document.querySelector('.start-set')?.click();
  });
  await page.waitForFunction(() => window.sheets?.set && sheets.attached, null, { timeout: 15000 });
  await go(2);
  await page.evaluate(async () => {
    const strip = (j) => {
      const t = JSON.parse(atob(j.assets['pdf-import'].split(',')[1]));
      delete t.images;
      j.assets['pdf-import'] = 'data:application/json;base64,' + btoa(JSON.stringify(t));
      j.entities = j.entities.filter((e) => e.type !== 'image');
      return j;
    };
    await sheets.persistActive();
    await sheets.openSheet(1);
    sheets.parked.clear();
    const j = strip(await sheets.sheetJSON(2));
    const key = `set-sheet:${sheets.set.id}:2`;
    const db = await new Promise((res) => (indexedDB.open('pid-editor').onsuccess = (e) => res(e.target.result)));
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(j, key);
    await new Promise((res) => (tx.oncomplete = res));
    db.close();
    await sheets.openSheet(2);
  });
  im = await images();
  const dirty = await page.evaluate(() => app.doc.dirty);
  check(im.length === 3 && !dirty, `gets the images of its page (${im.length})`);
  await page.evaluate((id) => app.doc.tx('x', () => app.doc.remove(id)), im[0].id);
  await page.evaluate(async () => {
    await sheets.openSheet(1);
    sheets.parked.clear();
    await sheets.openSheet(2);
  });
  check((await images()).length === 2, 'one deleted there stays deleted');
  check(!errors.length, 'no page errors ' + errors.join('\n'));
} catch (e) {
  failures++;
  console.log('  FAIL', e, errors.join('\n'));
  await page.screenshot({ path: '/tmp/e2e-images-fail.png' }).catch(() => undefined);
} finally {
  await browser.close();
}
console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
