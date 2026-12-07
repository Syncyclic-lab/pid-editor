import { describe, expect, it } from 'vitest';
import type { CircleEnt, Entity, HatchEnt, LineEnt, PolylineEnt, TextEnt } from '../../src/core/types';
import { buildDrawingFromPdf, closePdfDocument, getPageInfo, openPdfDocument, readPidxAttachment } from '../../src/io/pdf/import';
import { DEFAULT_IMPORT_OPTIONS, type PdfImportOptions } from '../../src/io/pdf/options';
import { dataUrlToText } from '../../src/io/pdf/util';
import { PT, makeBig, makeJsPdf, makeRotated, makeSheet } from './fixtures';
import { nodePdfJs } from './node-pdfjs';

async function importBytes(bytes: Uint8Array, over: Partial<PdfImportOptions> = {}) {
  const pdfjs = await nodePdfJs();
  const pdf = await openPdfDocument(pdfjs, bytes);
  const opts = { ...DEFAULT_IMPORT_OPTIONS, ...over };
  const res = await buildDrawingFromPdf(pdfjs, pdf, bytes, 'test.pdf', opts);
  await closePdfDocument(pdf);
  return res;
}

const near = (a: number, b: number, tol = 0.05) => Math.abs(a - b) <= tol;
const byType = <T extends Entity['type']>(es: Entity[], t: T) => es.filter((e) => e.type === t) as Extract<Entity, { type: T }>[];

describe('PDF import (pdf-lib sheet)', () => {
  it('reads page info', async () => {
    const pdfjs = await nodePdfJs();
    const bytes = await makeSheet();
    const pdf = await openPdfDocument(pdfjs, bytes);
    const info = await getPageInfo(pdf, 1);
    expect(info.paper).toBe('A3 landscape');
    expect(near(info.widthMm, 420, 0.5)).toBe(true);
    await closePdfDocument(pdf);
  });

  it('converts lines, circles, arcs, fills and text', async () => {
    const { json, summary } = await importBytes(await makeSheet());
    const es = json.entities;
    // eslint-disable-next-line no-console
    console.log(summary);
    expect(json.settings.units).toBe('mm');

    // dashed red line, 50..250pt @ y=50
    const lines = byType(es, 'line') as LineEnt[];
    const dashed = lines.find((l) => near(l.p1.y, 50 * PT) && near(Math.min(l.p1.x, l.p2.x), 50 * PT));
    expect(dashed, 'dashed line').toBeTruthy();
    expect(near(Math.max(dashed!.p1.x, dashed!.p2.x), 250 * PT)).toBe(true);
    expect(dashed!.linetype).toBeTruthy();
    expect(dashed!.linetype).not.toBe('CONTINUOUS');

    // collinear lines merged into one 600..800 @ y=100
    const merged = lines.filter((l) => near(l.p1.y, 100 * PT) && near(l.p2.y, 100 * PT));
    expect(merged.length).toBe(1);
    expect(near(Math.abs(merged[0].p2.x - merged[0].p1.x), 200 * PT)).toBe(true);

    // circle r=50pt @ (300,300)
    const circles = byType(es, 'circle') as CircleEnt[];
    const c = circles.find((x) => near(x.c.x, 300 * PT, 0.1) && near(x.c.y, 300 * PT, 0.1));
    expect(c, 'circle').toBeTruthy();
    expect(near(c!.r, 50 * PT, 0.1)).toBe(true);

    // quarter arc r=40 @ (900,300): arc entity (or polyline with bulge)
    const arcs = byType(es, 'arc');
    const arc = arcs.find((a) => near(a.c.x, 900 * PT, 0.1) && near(a.c.y, 300 * PT, 0.1));
    expect(arc, 'arc').toBeTruthy();
    expect(near(arc!.r, 40 * PT, 0.1)).toBe(true);
    const sweep = (((arc!.a1 - arc!.a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    expect(near(sweep, Math.PI / 2, 0.01)).toBe(true);

    // blue fill (solid hatch), page white background skipped
    const hatches = byType(es, 'hatch') as HatchEnt[];
    expect(hatches.length).toBe(1);
    expect(hatches[0].pattern).toBe('SOLID');
    const xs = hatches[0].loops[0].map((p) => p.x);
    expect(near(Math.min(...xs), 100 * PT)).toBe(true);
    expect(near(Math.max(...xs), 180 * PT)).toBe(true);

    // outlined rect -> closed polyline with 4 verts
    const polys = byType(es, 'polyline') as PolylineEnt[];
    const rect = polys.find((p) => p.closed && p.pts.length === 4 && near(Math.min(...p.pts.map((q) => q.x)), 400 * PT));
    expect(rect, 'rect').toBeTruthy();

    // form xobject line @ (800,500)-(900,500), green, 2pt wide
    const fx = lines.find((l) => near(l.p1.y, 500 * PT) && near(Math.min(l.p1.x, l.p2.x), 800 * PT));
    expect(fx, 'form xobject line').toBeTruthy();
    expect(near(Math.max(fx!.p1.x, fx!.p2.x), 900 * PT)).toBe(true);

    // texts
    const texts = byType(es, 'text') as TextEnt[];
    const hello = texts.find((t) => t.text === 'HELLO P&ID');
    expect(hello, 'rotated text').toBeTruthy();
    expect(near(hello!.rot, Math.PI / 6, 0.01)).toBe(true);
    expect(near(hello!.p.x, 100 * PT, 0.2)).toBe(true);
    expect(near(hello!.p.y, 600 * PT, 0.2)).toBe(true);
    expect(near(hello!.height, 12 * PT * 0.7, 0.3)).toBe(true);
    const fv = texts.find((t) => t.text === 'FV-101');
    expect(fv).toBeTruthy();
    const fvColor = fv!.color ?? json.layers.find((l) => l.name === fv!.layer)?.color;
    expect(fvColor?.toLowerCase()).toBe('#ff0000');
    // fragments merged into one string with a space
    expect(texts.some((t) => t.text === 'PUMP P-101')).toBe(true);
  });

  it('honours scale (drawing units per paper mm)', async () => {
    const { json } = await importBytes(await makeSheet(), { scale: 10 });
    const circles = byType(json.entities, 'circle');
    expect(circles.some((c) => near(c.r, 500 * PT, 1))).toBe(true);
    expect(json.settings.symbolScale).toBe(10);
  });

  it('handles /Rotate 90 pages', async () => {
    const { json } = await importBytes(await makeRotated());
    // displayed page is landscape 841.89 x 595.28
    const lines = byType(json.entities, 'line');
    expect(lines.length).toBe(1);
    const l = lines[0];
    // rotated 90 deg clockwise for display: unrotated (x,y) -> display (y, Wpage - x) (y-up)
    const Wp = 595.28;
    expect(near(l.p1.x, l.p2.x)).toBe(true); // vertical after rotation
    expect(near(l.p1.x, 100 * PT, 0.1)).toBe(true);
    const ys = [l.p1.y, l.p2.y].sort((a, b) => a - b);
    expect(near(ys[0], (Wp - 300) * PT, 0.1)).toBe(true);
    expect(near(ys[1], (Wp - 100) * PT, 0.1)).toBe(true);
    const t = byType(json.entities, 'text')[0];
    expect(t.text).toBe('ROTATED');
    // text that ran along +x now runs downwards
    expect(near(t.rot, -Math.PI / 2, 0.01) || near(t.rot, 1.5 * Math.PI, 0.01)).toBe(true);
    expect(near(t.p.x, 200 * PT, 0.3)).toBe(true);
    expect(near(t.p.y, (Wp - 100) * PT, 0.3)).toBe(true);
  });

  it('imports jsPDF output (mm units, top-left origin)', async () => {
    const { json, summary } = await importBytes(makeJsPdf());
    // eslint-disable-next-line no-console
    console.log(summary);
    const H = 297; // A3 landscape height in mm
    const lines = byType(json.entities, 'line');
    const l1 = lines.find((l) => near(l.p1.y, H - 20, 0.1));
    expect(l1).toBeTruthy();
    expect(near(Math.min(l1!.p1.x, l1!.p2.x), 20, 0.1)).toBe(true);
    expect(near(l1!.lineweight ?? 0, 0.5, 0.06)).toBe(true);
    const dashed = lines.find((l) => near(l.p1.y, H - 40, 0.1));
    expect(dashed?.linetype && dashed.linetype !== 'CONTINUOUS').toBeTruthy();
    const circ = byType(json.entities, 'circle').find((c) => near(c.c.x, 200, 0.1) && near(c.c.y, H - 100, 0.1));
    expect(circ).toBeTruthy();
    expect(near(circ!.r, 25, 0.1)).toBe(true);
    const fills = byType(json.entities, 'hatch');
    expect(fills.length).toBe(1);
    const texts = byType(json.entities, 'text');
    const tag = texts.find((t) => t.text === 'TAG-42');
    expect(tag).toBeTruthy();
    expect(near(tag!.rot, Math.PI / 2, 0.01)).toBe(true);
    expect(texts.some((t) => t.text === 'LEVEL')).toBe(true);
  });

  it('keeps the source and writes tracking info', async () => {
    const { json } = await importBytes(await makeSheet());
    expect(json.assets['pdf-source']?.startsWith('data:application/pdf;base64,')).toBe(true);
    const track = JSON.parse(dataUrlToText(json.assets['pdf-import']));
    expect(track.count).toBe(json.entities.length);
    expect(track.hashes.length).toBe(track.count);
    expect(json.nextId).toBeGreaterThan(json.entities.length);
    expect(new Set(json.entities.map((e) => e.id)).size).toBe(json.entities.length);
  });

  it('finds no .pidx in a foreign PDF', async () => {
    const pdfjs = await nodePdfJs();
    const pdf = await openPdfDocument(pdfjs, await makeSheet());
    expect(await readPidxAttachment(pdf)).toBeNull();
    await closePdfDocument(pdf);
  });

  it('vectorizes ~100k operators quickly', async () => {
    const bytes = await makeBig(50000); // 50k paths = ~150k ops
    const t0 = performance.now();
    const { json } = await importBytes(bytes, { text: false });
    const dt = performance.now() - t0;
    // eslint-disable-next-line no-console
    console.log(`big import: ${json.entities.length} entities in ${Math.round(dt)} ms`);
    expect(json.entities.length).toBeGreaterThan(40000);
    expect(dt).toBeLessThan(20000);
  }, 60000);
});
