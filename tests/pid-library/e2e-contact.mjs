// Browser test: contact sheet of every built-in symbol, placed through the library's own commit path.
//   node tests/pid-library/e2e-contact.mjs            (all categories)
//   node tests/pid-library/e2e-contact.mjs Valves     (one category)
import { closeApp, openApp } from '../../scripts/e2e-helpers.mjs';
import { check, shot, sleep, summary, zoom } from './helpers.mjs';

const only = process.argv[2];
const { browser, page, errors } = await openApp({ page: { viewport: { width: 2100, height: 1300 } } });
const COLS = 8;
const ROWS_PER_SHOT = 3;

try {
  const res = await page.evaluate(
    async ({ COLS, only }) => {
      const app = window.app;
      const S = await import('/src/pid/library/symbols/index.ts');
      const L = await import('/src/pid/library/logic.ts');
      const P = await import('/src/pid/library/place.ts');
      const all = S.builtinSymbols().filter((d) => d.category !== 'Sheets');
      const cats = S.CATEGORY_ORDER.filter((c) => c !== 'Sheets' && (!only || c === only));
      const shots = [];
      let y0 = 0;
      const placed = [];
      const used = L.usedTagNumbers(app.doc);
      app.doc.beginGroup('contact');
      try {
        for (const cat of cats) {
          const defs = all.filter((d) => d.category === cat);
          let cell = 0;
          for (const d of defs) {
            const b = L.geometryBBox(d);
            cell = Math.max(cell, b.maxX - b.minX, b.maxY - b.minY);
          }
          cell = Math.max(24, cell + 14);
          const rows = Math.ceil(defs.length / COLS);
          app.doc.tx('title', () => app.doc.add({ type: 'text', layer: 'TEXT', p: { x: 0, y: y0 }, text: cat.toUpperCase(), height: 4, rot: 0, align: 'left', valign: 'top' }));
          defs.forEach((d, i) => {
            const r = Math.floor(i / COLS);
            const cx = (i % COLS) * cell + cell / 2;
            const cy = y0 - 8 - r * cell - cell / 2;
            const sym = P.resolveSym(app, { source: 'builtin', name: d.name });
            const vals = L.autoValues(app.doc, d, used);
            const id = P.commitPlacement(app, sym, d, { p: { x: cx, y: cy }, rot: 0, sx: sym.baseScale, sy: sym.baseScale, aligned: null }, S.layerForSymbol(d), vals, used);
            placed.push({ name: d.name, id });
            app.doc.tx('label', () =>
              app.doc.add({ type: 'text', layer: 'TEXT', p: { x: cx, y: cy - cell / 2 + 1 }, text: d.name.replace(/^PID_/, ''), height: 1.3, rot: 0, align: 'center', valign: 'bottom', color: '#8a94a6' }),
            );
            // cell frame (light) to judge size / centring
            app.doc.tx('frame', () =>
              app.doc.add({ type: 'polyline', layer: 'TEXT', closed: true, color: '#353c48', pts: [{ x: cx - cell / 2, y: cy - cell / 2 }, { x: cx + cell / 2, y: cy - cell / 2 }, { x: cx + cell / 2, y: cy + cell / 2 }, { x: cx - cell / 2, y: cy + cell / 2 }] }),
            );
          });
          for (let r = 0; r < rows; r += 3) {
            const top = y0 - 8 - r * cell;
            const nr = Math.min(3, rows - r);
            shots.push({ cat, part: r / 3, box: { minX: 0, maxX: COLS * cell, minY: top - nr * cell, maxY: top + (r === 0 ? 7 : 0) } });
          }
          y0 -= 8 + rows * cell + 14;
        }
      } finally {
        app.doc.endGroup();
      }
      const missing = placed.filter((p) => !p.id || !app.doc.get(p.id)).map((p) => p.name);
      const inserts = [...app.doc.entities.values()].filter((e) => e.type === 'insert');
      const badAttr = inserts.filter((e) => e.attribs.some((a) => !Number.isFinite(a.p.x) || !Number.isFinite(a.p.y))).map((e) => e.block);
      const tags = inserts.flatMap((e) => e.attribs.filter((a) => a.tag === 'TAG').map((a) => a.value)).filter(Boolean);
      return { n: placed.length, missing, badAttr, shots, tags, blocks: app.doc.blocks.size, layers: [...new Set(inserts.map((e) => e.layer))].sort() };
    },
    { COLS, only },
  );
  if (!only) check(res.n >= 90, `placed ${res.n} symbols`);
  check(res.missing.length === 0, 'every symbol committed', res.missing);
  check(res.badAttr.length === 0, 'all attribute positions finite', res.badAttr);
  check(res.blocks >= res.n, 'block definitions copied into the drawing', res.blocks);
  const dups = res.tags.filter((t, i) => res.tags.indexOf(t) !== i);
  check(dups.length === 0, 'auto-numbered tags are unique', dups);
  if (!only) check(res.layers.includes('VALVES') && res.layers.includes('INSTRUMENT') && res.layers.includes('EQUIPMENT'), 'symbols go to their P&ID layers', res.layers);
  console.log('  tags: ' + res.tags.slice(0, 12).join(', ') + ' ...');

  const clip = await page.evaluate(() => {
    const r = window.app.renderer.over.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  });
  for (const s of res.shots) {
    await zoom(page, s.box, 0.01);
    await shot(page, `contact-${s.cat.replace(/\W+/g, '_')}-${s.part}.png`, { clip });
  }
  await sleep(100);
} catch (e) {
  console.log('EXCEPTION', e);
  errors.push(String(e));
} finally {
  const f = summary(errors);
  await closeApp(browser);
  process.exit(f ? 1 : 0);
}
