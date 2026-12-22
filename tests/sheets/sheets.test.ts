import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { Drawing } from '../../src/core/document';
import type { TextEnt } from '../../src/core/types';
import { buildDrawingFromPdf, closePdfDocument, openPdfDocument } from '../../src/io/pdf/import';
import { ASSET_PDF_SOURCE, DEFAULT_IMPORT_OPTIONS } from '../../src/io/pdf/options';
import { appendSheet } from '../../src/io/pdf/pdf-export';
import { DEFAULT_PLOT } from '../../src/io/pdf/layout';
import { readTracking } from '../../src/io/pdf/tracking';
import { autoMode, operatorStats } from '../../src/io/pdf/vector-job';
import { extractSheetText, extractTags, looksLikeDrawingNo, normRef, seriesOf, toPageText } from '../../src/sheets/titleblock';
import { nodePdfJs } from '../pdf/node-pdfjs';
import { makePidSet } from './fixtures';

async function pageText(pdf: any, n: number) {
  const pg = await pdf.getPage(n);
  const vp = pg.getViewport({ scale: 1 });
  const tc = await pg.getTextContent();
  const runs = toPageText(tc.items, vp.transform, vp.height);
  return { runs, info: extractSheetText(runs, vp.width, vp.height), pg };
}

describe('title block indexing', () => {
  it('extracts drawing number, title, revision and tags from every sheet', async () => {
    const { bytes, sheets } = await makePidSet(8);
    const pdfjs = await nodePdfJs();
    const pdf = await openPdfDocument(pdfjs, bytes);
    for (let i = 0; i < sheets.length; i++) {
      const { info } = await pageText(pdf, i + 1);
      expect(info.drawingNo).toBe(sheets[i].dn);
      expect(info.rev).toBe(sheets[i].rev);
      expect(info.title).toContain(sheets[i].title);
      for (const t of sheets[i].tags) expect(info.tags).toContain(t);
      expect(info.text).toContain('ACME PROCESS PLANT');
    }
    await closePdfDocument(pdf);
  });

  it('still finds the drawing number on a rotated sheet', async () => {
    const { bytes, sheets } = await makePidSet(3, { rotatedPage: 2 });
    const pdfjs = await nodePdfJs();
    const pdf = await openPdfDocument(pdfjs, bytes);
    const { info } = await pageText(pdf, 2);
    expect(info.drawingNo).toBe(sheets[1].dn);
    await closePdfDocument(pdf);
  });

  it('indexes a 60-sheet package quickly (text only, no rendering)', async () => {
    const { bytes } = await makePidSet(60);
    const pdfjs = await nodePdfJs();
    const pdf = await openPdfDocument(pdfjs, bytes);
    const t0 = performance.now();
    let found = 0;
    for (let p = 1; p <= pdf.numPages; p += 6) {
      const batch = [];
      for (let q = p; q < p + 6 && q <= pdf.numPages; q++) batch.push(pageText(pdf, q));
      for (const r of await Promise.all(batch)) {
        if (r.info.drawingNo) found++;
        r.pg.cleanup();
      }
    }
    const ms = performance.now() - t0;
    expect(found).toBe(60);
    expect(ms).toBeLessThan(15000);
    await closePdfDocument(pdf);
  });

  it('reads bookmarks and page labels from the package', async () => {
    const { bytes } = await makePidSet(12, { bookmarks: true });
    const pdfjs = await nodePdfJs();
    const pdf = await openPdfDocument(pdfjs, bytes);
    const outline = await pdf.getOutline();
    expect(outline.map((o: any) => o.title)).toEqual(['FEED SYSTEM', 'COOLING WATER SYSTEM', 'STEAM GENERATION', 'FLARE & RELIEF']);
    const dest = outline[1].dest as any[];
    expect((await pdf.getPageIndex(dest[0])) + 1).toBe(4);
    await closePdfDocument(pdf);
  });

  it('takes neither the owner for the title nor REVISIONS for a revision', () => {
    const at = (str: string, x: number, y: number, h: number) => ({ str, x, y, h, w: str.length * h * 0.6 });
    const t = extractSheetText([at('EXAMPLE CHEMICAL COMPANY', 900, 60, 12), at('COOLING LOOP', 900, 90, 9), at('DRAWING NO.', 900, 40, 4), at('11-204', 960, 40, 9), at('REVISIONS', 650, 20, 4), at('NONE', 900, 20, 4)], 1224, 792);
    expect(t).toMatchObject({ drawingNo: '11-204', title: 'COOLING LOOP', rev: '' });
  });

  it('classifies drawing numbers, tags and series', () => {
    expect(looksLikeDrawingNo('PID-101-001')).toBe(true);
    expect(looksLikeDrawingNo('10-P-2001-A')).toBe(true);
    expect(looksLikeDrawingNo('2026-03-14')).toBe(false);
    expect(looksLikeDrawingNo('1:50')).toBe(false);
    expect(looksLikeDrawingNo('SHEET')).toBe(false);
    expect(extractTags('PUMP P-101A DISCHARGE 6"-CW-1001-A1 TO V-2001 VIA FIC101 REV-1')).toEqual(['6"-CW-1001-A1', 'P-101A', 'V-2001', 'FIC101']);
    expect(seriesOf('PID-1203-01')).toBe('PID 1200-series');
    expect(seriesOf('104-001')).toBe('100-series');
    expect(normRef('pid 101-001')).toBe('PID101001');
  });
});

describe('scanned sheet detection', () => {
  it('tells vector sheets from scanned ones by their operator list', async () => {
    const { bytes } = await makePidSet(4, { scannedPage: 2, ocrPage: 3, scanTextPage: 4 });
    const pdfjs = await nodePdfJs();
    const pdf = await openPdfDocument(pdfjs, bytes);
    const kind = async (n: number) => {
      const pg = await pdf.getPage(n);
      const ol = await pg.getOperatorList();
      const tc = await pg.getTextContent();
      return autoMode(operatorStats(ol as any, pdfjs.OPS as any), tc.items.length);
    };
    expect(await kind(1)).toBe('vector');
    expect(await kind(2)).toBe('underlay');
    // a hidden OCR layer is not drawn over the scan; visible text on a scan is kept
    expect(await kind(3)).toBe('underlay');
    expect(await kind(4)).toBe('both');
    await closePdfDocument(pdf);
  });
});

describe('sheet switching state', () => {
  it('parks and restores a drawing with its undo history, and loads do not wipe parked sheets', () => {
    const d = new Drawing();
    d.tx('a', () => d.add({ type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }));
    d.tx('b', () => d.add({ type: 'line', layer: '0', p1: { x: 0, y: 5 }, p2: { x: 10, y: 5 } }));
    expect(d.dirty).toBe(true);
    const parked = d.detachState();
    expect(d.entities.size).toBe(0);
    d.load(new Drawing().toJSON()); // another sheet becomes current
    d.tx('c', () => d.add({ type: 'circle', layer: '0', c: { x: 0, y: 0 }, r: 3 }));
    expect(parked.entities.size).toBe(2);
    const other = d.detachState();
    let beforeLoad = 0;
    d.on('beforeload', () => beforeLoad++);
    d.attachState(parked);
    expect(beforeLoad).toBe(1);
    expect(d.entities.size).toBe(2);
    expect(d.dirty).toBe(true);
    expect(d.undoLabel()).toBe('b');
    d.undo();
    expect(d.entities.size).toBe(1);
    // new ids do not collide with the restored ones
    const e = d.add({ type: 'line', layer: '0', p1: { x: 1, y: 1 }, p2: { x: 2, y: 2 } });
    expect(d.entities.size).toBe(2);
    expect(e.id).not.toBe('1');
    d.attachState(other);
    expect([...d.entities.values()].map((x) => x.type)).toEqual(['circle']);
  });

  it('snapshotJSON shares entities and round-trips through load', () => {
    const d = new Drawing();
    d.tx('a', () => d.add({ type: 'line', layer: 'P', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }));
    const snap = d.snapshotJSON();
    expect(snap.entities[0]).toBe([...d.entities.values()][0]);
    const d2 = new Drawing();
    d2.load(structuredClone(snap));
    expect(d2.entities.size).toBe(1);
    expect(d2.layers.has('P')).toBe(true);
  });
});

describe('drawing-set source by reference and package splicing', () => {
  it('keeps the source by reference (no base64 PDF) and splices edited sheets into the package', async () => {
    const { bytes, sheets } = await makePidSet(5);
    const pdfjs = await nodePdfJs();
    const pdf = await openPdfDocument(pdfjs, bytes);
    const built = await buildDrawingFromPdf(pdfjs, pdf, null, 'set.pdf', { ...DEFAULT_IMPORT_OPTIONS, page: 3 }, { sourceRef: 'SET1' });
    expect(built.json.assets[ASSET_PDF_SOURCE]).toBeUndefined();
    const json = built.json;
    expect(JSON.stringify(json).length).toBeLessThan(bytes.length * 2);
    const doc = new Drawing();
    doc.load(json);
    const tr = readTracking(doc);
    expect(tr?.sourceRef).toBe('SET1');
    expect(tr?.page).toBe(3);
    // edit sheet 3: add a note
    doc.tx('note', () => doc.add({ type: 'text', layer: '0', p: { x: 50, y: 50 }, text: 'MOC-042 NEW BYPASS', height: 5, rot: 0, align: 'left', valign: 'baseline' } as Omit<TextEnt, 'id'>));

    // package: pages 1, 2, 4, 5 copied, page 3 plotted as an overlay on its original page
    const src = await PDFDocument.load(bytes);
    const out = await PDFDocument.create();
    const keep = [0, 1, 3, 4];
    const copied = await out.copyPages(src, keep);
    for (let i = 0; i < 2; i++) out.addPage(copied[i]);
    const r = await appendSheet(out, { doc, opts: { ...DEFAULT_PLOT, embed: false, overlay: true }, pdfjs, sourceDoc: src, sourceBytes: bytes, sourcePdf: pdf });
    expect(r.stats.overlay).toBe(true);
    expect(r.stats.changed).toBe(1);
    for (let i = 2; i < 4; i++) out.addPage(copied[i]);
    const outBytes = await out.save();
    await closePdfDocument(pdf);

    const res = await openPdfDocument(pdfjs, outBytes);
    expect(res.numPages).toBe(5);
    const texts: string[] = [];
    for (let p = 1; p <= 5; p++) {
      const tc = await (await res.getPage(p)).getTextContent();
      texts.push(tc.items.map((i: any) => i.str).join(' '));
    }
    expect(texts[2]).toContain('MOC-042 NEW BYPASS');
    expect(texts[2]).toContain(sheets[2].dn); // original page underneath
    for (const p of [0, 1, 3, 4]) {
      expect(texts[p]).toContain(sheets[p].dn);
      expect(texts[p]).not.toContain('MOC-042');
    }
    await closePdfDocument(res);
  });
});
