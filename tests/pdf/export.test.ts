import { describe, expect, it } from 'vitest';
import { Drawing } from '../../src/core/document';
import type { Entity, LineEnt, NewEntity } from '../../src/core/types';
import { buildDrawingFromPdf, closePdfDocument, openPdfDocument, readPidxAttachment } from '../../src/io/pdf/import';
import { DEFAULT_PLOT, computeLayout, plotExtents, defaultPrimsOf } from '../../src/io/pdf/layout';
import { DEFAULT_IMPORT_OPTIONS } from '../../src/io/pdf/options';
import { type PdfExportOptions, buildPdf, readTracking } from '../../src/io/pdf/pdf-export';
import { DEFAULT_SVG, buildSvg } from '../../src/io/pdf/svg-export';
import { PT, makePng, makeSheet } from './fixtures';
import { nodePdfJs } from './node-pdfjs';

const PNG = makePng(8, 8, (x, y) => ((x + y) % 2 ? [255, 0, 0] : [255, 255, 255]));

const near = (a: number, b: number, tol = 0.05) => Math.abs(a - b) <= tol;
const opts = (o: Partial<PdfExportOptions> = {}): PdfExportOptions => ({ ...DEFAULT_PLOT, embed: true, overlay: false, ...o });

function sampleDrawing(): Drawing {
  const d = new Drawing();
  d.tx('setup', () => {
    d.setInfo({ title: 'Sample P&ID', fileName: 'sample.pidx' });
    d.setLayer({ name: 'PROCESS', color: 'FG', linetype: 'CONTINUOUS', lineweight: 0.5, on: true, frozen: false, locked: false, plot: true });
    d.setLayer({ name: 'REVISION', color: '#ff0000', linetype: 'CONTINUOUS', lineweight: 0.35, on: true, frozen: false, locked: false, plot: true });
    d.setLayer({ name: 'HIDDEN', color: '#00ff00', linetype: 'CONTINUOUS', lineweight: 0.25, on: false, frozen: false, locked: false, plot: true });
    const add = (e: NewEntity) => d.add(e);
    add({ type: 'polyline', layer: '0', pts: [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 280 }, { x: 0, y: 280 }], closed: true });
    add({ type: 'line', layer: 'PROCESS', p1: { x: 20, y: 100 }, p2: { x: 300, y: 100 } });
    add({ type: 'line', layer: 'PROCESS', linetype: 'DASHED', p1: { x: 20, y: 60 }, p2: { x: 300, y: 60 } });
    add({ type: 'circle', layer: 'PROCESS', c: { x: 200, y: 180 }, r: 30 });
    add({ type: 'arc', layer: 'PROCESS', c: { x: 320, y: 180 }, r: 20, a0: 0, a1: Math.PI / 2 });
    add({ type: 'text', layer: 'PROCESS', p: { x: 50, y: 200 }, text: 'PUMP P-101', height: 5, rot: 0, align: 'left', valign: 'baseline' });
    add({ type: 'text', layer: 'PROCESS', p: { x: 100, y: 240 }, text: 'ROTATED TAG', height: 3.5, rot: Math.PI / 2, align: 'center', valign: 'middle' });
    add({ type: 'text', layer: 'PROCESS', p: { x: 10, y: 10 }, text: 'Δp 5 bar ±1', height: 2.5, rot: 0, align: 'left', valign: 'baseline' });
    add({ type: 'hatch', layer: 'PROCESS', color: '#0000ff', pattern: 'SOLID', loops: [[{ x: 250, y: 220 }, { x: 290, y: 220 }, { x: 290, y: 250 }, { x: 250, y: 250 }]] });
    add({ type: 'wipeout', layer: 'PROCESS', pts: [{ x: 30, y: 90 }, { x: 40, y: 90 }, { x: 40, y: 110 }, { x: 30, y: 110 }] });
    add({ type: 'polyline', layer: 'REVISION', cloud: true, pts: [{ x: 180, y: 140 }, { x: 230, y: 140 }, { x: 230, y: 220 }], closed: false });
    add({ type: 'line', layer: 'HIDDEN', p1: { x: 0, y: 0 }, p2: { x: 1000, y: 1000 } });
    d.setAsset('img1', PNG);
    add({ type: 'image', layer: '0', p: { x: 340, y: 20 }, w: 40, h: 40, rot: 0, asset: 'img1', opacity: 0.5 });
  });
  return d;
}

async function textOf(bytes: Uint8Array): Promise<string[]> {
  const pdfjs = await nodePdfJs();
  const pdf = await openPdfDocument(pdfjs, bytes);
  const page = await pdf.getPage(1);
  const tc: any = await page.getTextContent();
  await closePdfDocument(pdf);
  return tc.items.map((i: any) => i.str).filter((s: string) => s);
}

describe('plot layout', () => {
  it('fits extents onto landscape A3 and centers', () => {
    const L = computeLayout({ minX: 0, minY: 0, maxX: 400, maxY: 200 }, { ...DEFAULT_PLOT, paper: 'A3', margin: 10 });
    expect(L.paperW).toBe(420);
    expect(L.paperH).toBe(297);
    expect(near(L.scale, 1)).toBe(true); // 400 / (420-20)
    // the area is centered vertically
    const y0 = L.m[3] * 0 + L.m[5];
    const y1 = L.m[3] * 200 + L.m[5];
    expect(near(y0 + (297 - y1), 2 * y0)).toBe(true);
  });
  it('uses a fixed scale and portrait when asked', () => {
    const L = computeLayout({ minX: 0, minY: 0, maxX: 1000, maxY: 500 }, { ...DEFAULT_PLOT, paper: 'A4', orientation: 'portrait', scale: 10, center: false, margin: 5 });
    expect(L.paperW).toBe(210);
    expect(L.paperH).toBe(297);
    expect(L.scale).toBe(10);
    expect(near(L.m[4], 5)).toBe(true);
  });
  it('sizes the paper to the extents in FIT mode', () => {
    const L = computeLayout({ minX: 100, minY: 100, maxX: 600, maxY: 300 }, { ...DEFAULT_PLOT, paper: 'FIT', margin: 5 }, 1);
    expect(near(L.paperW, 510)).toBe(true);
    expect(near(L.paperH, 210)).toBe(true);
  });
});

describe('PDF export', () => {
  it('writes vectors, searchable text, images and an editable .pidx', async () => {
    const d = sampleDrawing();
    const r = await buildPdf({ doc: d, opts: opts({ paper: 'A3', margin: 10 }) });
    expect(r.bytes.length).toBeGreaterThan(1000);
    expect(r.stats.images).toBe(1);
    expect(r.stats.texts).toBe(3);
    expect(r.stats.warnings).toEqual([]);
    // hidden layer is not plotted: extents are the 400x280 frame
    expect(near(r.layout.area.maxX, 400, 1)).toBe(true);
    const texts = await textOf(r.bytes);
    expect(texts.join('|')).toContain('PUMP P-101');
    expect(texts.join('|')).toContain('ROTATED TAG');
    expect(texts.join('|')).toContain('Δp 5 bar ±1');
    // lossless attachment
    const pdfjs = await nodePdfJs();
    const pdf = await openPdfDocument(pdfjs, r.bytes);
    const att = await readPidxAttachment(pdf);
    await closePdfDocument(pdf);
    expect(att).toBeTruthy();
    expect(att!.name).toBe('sample.pidx');
    expect(att!.json.entities.length).toBe(d.entities.size);
    expect(att!.json.assets.img1).toBe(PNG);
  });

  it('round-trips geometry through vector import', async () => {
    const d = sampleDrawing();
    const r = await buildPdf({ doc: d, opts: opts({ paper: 'FIT', margin: 0, scale: 1, embed: false }) });
    // paper = extents at 1:1 -> world (0,0) maps to the sheet's lower-left corner
    const pdfjs = await nodePdfJs();
    const pdf = await openPdfDocument(pdfjs, r.bytes);
    expect(await readPidxAttachment(pdf)).toBeNull();
    const { json } = await buildDrawingFromPdf(pdfjs, pdf, r.bytes, 'out.pdf', { ...DEFAULT_IMPORT_OPTIONS });
    await closePdfDocument(pdf);
    const ox = -r.layout.area.minX;
    const oy = -r.layout.area.minY;
    const lines = json.entities.filter((e) => e.type === 'line') as LineEnt[];
    const solid = lines.find((l) => near(l.p1.y, 100 + oy, 0.05) && near(Math.min(l.p1.x, l.p2.x), 20 + ox, 0.05));
    expect(solid, 'process line').toBeTruthy();
    expect(near(Math.max(solid!.p1.x, solid!.p2.x), 300 + ox, 0.05)).toBe(true);
    expect(solid!.lineweight).toBe(0.5);
    const dashed = lines.find((l) => near(l.p1.y, 60 + oy, 0.05));
    expect(dashed?.linetype).toBeTruthy();
    const circle = json.entities.find((e) => e.type === 'circle') as Extract<Entity, { type: 'circle' }>;
    expect(circle).toBeTruthy();
    expect(near(circle.r, 30, 0.05)).toBe(true);
    expect(near(circle.c.x, 200 + ox, 0.05)).toBe(true);
    const arc = json.entities.find((e) => e.type === 'arc') as Extract<Entity, { type: 'arc' }>;
    expect(arc && near(arc.r, 20, 0.05)).toBe(true);
    const fills = json.entities.filter((e) => e.type === 'hatch');
    expect(fills.length).toBe(1);
    const t = json.entities.find((e) => e.type === 'text' && e.text === 'PUMP P-101') as Extract<Entity, { type: 'text' }>;
    expect(t).toBeTruthy();
    expect(near(t.p.x, 50 + ox, 0.2)).toBe(true);
    expect(near(t.p.y, 200 + oy, 0.2)).toBe(true);
    expect(near(t.height, 5, 0.3)).toBe(true);
    const rt = json.entities.find((e) => e.type === 'text' && e.text === 'ROTATED TAG') as Extract<Entity, { type: 'text' }>;
    expect(near(rt.rot, Math.PI / 2, 0.01)).toBe(true);
  });

  it('monochrome keeps the REVISION layer red when asked', async () => {
    const d = sampleDrawing();
    const r = await buildPdf({ doc: d, opts: opts({ mono: true, keepRevision: true, embed: false }) });
    const pdfjs = await nodePdfJs();
    const pdf = await openPdfDocument(pdfjs, r.bytes);
    const { json } = await buildDrawingFromPdf(pdfjs, pdf, r.bytes, 'm.pdf', { ...DEFAULT_IMPORT_OPTIONS, layering: 'color' });
    await closePdfDocument(pdf);
    const layers = new Set(json.entities.map((e) => e.layer));
    expect(layers.has('PDF_RED')).toBe(true);
    expect(layers.has('PDF_BLUE')).toBe(false);
  });

  it('overlays changes on the original PDF with white-out masks', async () => {
    const pdfjs = await nodePdfJs();
    const src = await makeSheet();
    const pdf = await openPdfDocument(pdfjs, src);
    const built = await buildDrawingFromPdf(pdfjs, pdf, src, 'sheet.pdf', { ...DEFAULT_IMPORT_OPTIONS });
    await closePdfDocument(pdf);
    const d = new Drawing();
    d.load(built.json);
    expect(readTracking(d)?.count).toBe(built.json.entities.length);
    // delete the circle, move a text, add a new line
    const circle = [...d.entities.values()].find((e) => e.type === 'circle')!;
    const fv = [...d.entities.values()].find((e) => e.type === 'text' && e.text === 'FV-101')!;
    d.tx('edit', () => {
      d.remove(circle.id);
      d.modify(fv.id, (e) => void ((e as any).p = { x: 20, y: 20 }));
      d.add({ type: 'line', layer: 'PDF_GEOMETRY', color: '#ff0000', p1: { x: 10, y: 10 }, p2: { x: 100, y: 10 } });
    });
    const r = await buildPdf({ doc: d, opts: opts({ overlay: true, embed: false }), pdfjs });
    expect(r.stats.overlay).toBe(true);
    expect(r.stats.changed).toBe(2); // moved text + new line
    expect(r.stats.masked).toBe(2); // deleted circle + old text position
    expect(r.stats.warnings).toEqual([]);
    // page = original page
    expect(near(r.layout.paperW, 1190.55 * PT, 0.1)).toBe(true);
    const out = await openPdfDocument(pdfjs, r.bytes);
    const page = await out.getPage(1);
    const vp = page.getViewport({ scale: 1 });
    expect(near(vp.width, 1190.55, 0.5)).toBe(true);
    const again = await buildDrawingFromPdf(pdfjs, out, r.bytes, 'o.pdf', { ...DEFAULT_IMPORT_OPTIONS, whiteFills: 'keep' });
    await closePdfDocument(out);
    const es = again.json.entities;
    // original geometry still there (from the embedded page) + the new red line
    expect(es.some((e) => e.type === 'line' && near(e.p1.y, 10, 0.05) && near(Math.abs(e.p2.x - e.p1.x), 90, 0.05))).toBe(true);
    expect(es.some((e) => e.type === 'text' && e.text === 'HELLO P&ID')).toBe(true);
    // white masks were painted (kept as white hatches here)
    expect(es.filter((e) => e.type === 'hatch' && (e.color ?? '').toLowerCase() === '#ffffff').length).toBeGreaterThan(0);
  });
});

describe('SVG export', () => {
  it('writes layer groups, text and a flipped viewBox', () => {
    const d = sampleDrawing();
    const { svg, area } = buildSvg(d, { ...DEFAULT_SVG, margin: 0 });
    expect(svg.startsWith('<?xml')).toBe(true);
    expect(svg).toContain('inkscape:label="PROCESS"');
    expect(svg).toContain('inkscape:label="REVISION"');
    expect(svg).not.toContain('inkscape:label="HIDDEN"');
    expect(svg).toContain('>PUMP P-101</text>');
    expect(svg).toContain('stroke-dasharray');
    expect(svg).toContain('<circle');
    expect(svg).toContain('<image');
    expect(svg).toContain(`viewBox="${area.minX} ${-area.maxY} ${area.maxX - area.minX} ${area.maxY - area.minY}"`);
    // the 400 x 280 frame: y flipped
    expect(svg).toContain('M0 0L400 0L400 -280L0 -280Z');
    const n = (svg.match(/<text /g) ?? []).length;
    expect(n).toBe(3);
    expect(plotExtents(d, defaultPrimsOf(d)).maxX).toBeLessThan(401);
  });
});
