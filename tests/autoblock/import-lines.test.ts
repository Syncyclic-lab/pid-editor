// Signal lines come in whole on import, and an untouched one still stands for its page content on export.
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { autoBlockDoc, joinSheetLines, sourcesOf } from '../../src/autoblock/apply';
import { Drawing } from '../../src/core/document';
import type { DrawingJSON, LineEnt, PolylineEnt } from '../../src/core/types';
import { buildDrawingFromPdf, closePdfDocument, openPdfDocument } from '../../src/io/pdf/import';
import { DEFAULT_PLOT } from '../../src/io/pdf/layout';
import { DEFAULT_IMPORT_OPTIONS } from '../../src/io/pdf/options';
import { appendSheet } from '../../src/io/pdf/pdf-export';
import { captureBaseline, computeChanges, readBaseline, rebaseline } from '../../src/pid/smart/revisions';
import { nodePdfJs } from '../pdf/node-pdfjs';

const PT = 72 / 25.4;

/** A sheet with a data link into a boxed bubble; its last stroke runs on as the divider of the bubble. */
async function sheet() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([1191, 842]);
  const line = (x1: number, y1: number, x2: number, y2: number) => page.drawLine({ start: { x: x1 * PT, y: y1 * PT }, end: { x: x2 * PT, y: y2 * PT }, thickness: 0.4 });
  const circle = (x: number, y: number, r: number) => page.drawCircle({ x: x * PT, y: y * PT, size: r * PT, borderWidth: 0.4 });
  for (let k = 0; k < 5; k++) {
    line(100 + 6 * k, 100, 103.6 + 6 * k, 100);
    circle(104.8 + 6 * k, 100, 0.3);
  }
  line(130, 100, 142, 100);
  circle(139, 100, 3);
  for (const [a, b, c, d] of [[136, 97, 142, 97], [142, 97, 142, 103], [142, 103, 136, 103], [136, 103, 136, 97]]) line(a, b, c, d);
  line(20, 20, 200, 20);
  return pdf.save();
}

const load = (json: DrawingJSON) => {
  const doc = new Drawing();
  doc.load(structuredClone(json));
  return doc;
};
const link = (doc: Drawing) => [...doc.entities.values()].filter((e): e is PolylineEnt => e.type === 'polyline' && e.linetype === 'ISA_SOFTWARE');

describe('signal lines on import', () => {
  it('one line up to the bubble; the divider stays; export keeps the page until something changes', async () => {
    const bytes = await sheet();
    const pdfjs = await nodePdfJs();
    const pdf = await openPdfDocument(pdfjs, bytes);
    const { json } = await buildDrawingFromPdf(pdfjs, pdf, null, 's.pdf', { ...DEFAULT_IMPORT_OPTIONS, page: 1 }, { sourceRef: 'S' });
    const joined = joinSheetLines(json, 1);
    // once per sheet: what is taken apart later stays apart
    expect(joinSheetLines(joined, 1)).toBe(joined);

    const doc = load(joined);
    expect(link(doc)).toHaveLength(1);
    const xs = link(doc)[0].pts.map((p) => p.x);
    expect(Math.min(...xs)).toBeCloseTo(100, 1);
    expect(Math.max(...xs)).toBeCloseTo(136, 1);
    const divider = [...doc.entities.values()].find((e): e is LineEnt => e.type === 'line' && e.data?.['ab.kind'] === 'part')!;
    expect(Math.abs(divider.p1.x - divider.p2.x)).toBeCloseTo(6, 1);

    const plot = async (d: Drawing) => {
      const out = await PDFDocument.create();
      return (await appendSheet(out, { doc: d, opts: { ...DEFAULT_PLOT, embed: false, overlay: true }, pdfjs, sourceDoc: await PDFDocument.load(bytes), sourceBytes: bytes, sourcePdf: pdf })).stats;
    };
    expect(await plot(doc)).toMatchObject({ changed: 0, masked: 0 });

    // blocked: the bubble takes the divider, still nothing to redraw
    autoBlockDoc(doc, { unit: 1 });
    const bubble = [...doc.entities.values()].find((e) => e.data?.['ab.kind'] === 'instrument')!;
    expect(bubble.data!['ab.src']).toContain('~');
    expect(await plot(doc)).toMatchObject({ changed: 0, masked: 0 });

    // the line moves: its strokes go, and the bubble is drawn again because one of them was its divider
    const moved = load(doc.toJSON());
    moved.tx('m', () => moved.modify(link(moved)[0].id, (e: any) => void (e.pts = e.pts.map((p: any) => ({ x: p.x, y: p.y + 10 })))));
    const s = await plot(moved);
    expect(s.masked).toBe(11);
    expect(s.changed).toBe(2);

    // the bubble goes: the stroke it shared goes too, and the line is drawn again
    const erased = load(doc.toJSON());
    erased.tx('e', () => erased.remove(bubble.id));
    expect((await plot(erased)).changed).toBe(1);
    await closePdfDocument(pdf);
  });

  it('a sheet saved in pieces under change tracking opens with whole lines and no changes', async () => {
    const pdfjs = await nodePdfJs();
    const pdf = await openPdfDocument(pdfjs, await sheet());
    const { json } = await buildDrawingFromPdf(pdfjs, pdf, null, 's.pdf', { ...DEFAULT_IMPORT_OPTIONS, page: 1 }, { sourceRef: 'S' });
    await closePdfDocument(pdf);
    const old = load(json);
    old.silently(() => captureBaseline(old));
    old.tx('n', () => old.add({ type: 'line', layer: '0', p1: { x: 5, y: 5 }, p2: { x: 60, y: 9 } } as any));
    const saved = old.toJSON();
    const doc = load(rebaseline(saved, joinSheetLines(saved, 1), sourcesOf));
    expect(link(doc)).toHaveLength(1);
    const d = computeChanges(doc, readBaseline(doc)!);
    expect([d.added.length, d.modified.length, d.deleted.length]).toEqual([1, 0, 0]);
  });
});
