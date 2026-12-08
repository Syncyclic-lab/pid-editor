// Multi-sheet P&ID package generator: A1-ish landscape sheets with a title block (drawing
// number, title, revision), some process graphics and tags, bookmarks per area, an optional
// scanned (image-only) sheet and an optional rotated sheet.

import { PDFDocument, PDFHexString, PDFName, StandardFonts, TextRenderingMode, degrees, popGraphicsState, pushGraphicsState, rgb, setTextRenderingMode } from 'pdf-lib';
import { makePng } from '../pdf/fixtures';

export const AREAS = ['FEED SYSTEM', 'COOLING WATER SYSTEM', 'STEAM GENERATION', 'FLARE & RELIEF'];

export interface SetSheet {
  dn: string;
  title: string;
  rev: string;
  tags: string[];
  scanned?: boolean;
}

export function sheetSpec(i: number, n: number): SetSheet {
  const area = Math.floor((i * AREAS.length) / n);
  const series = (area + 1) * 100;
  const num = series + (i % 25) + 1;
  return {
    dn: `PID-${num}-${String(i + 1).padStart(3, '0')}`,
    title: `${AREAS[area]} SHEET ${i + 1}`,
    rev: String.fromCharCode(65 + (i % 4)),
    tags: [`P-${num}A`, `FIC-${num}`, `6"-CW-${1000 + i}-A1`],
  };
}

export async function makePidSet(n: number, opts: { scannedPage?: number; ocrPage?: number; scanTextPage?: number; rotatedPage?: number; bookmarks?: boolean; dense?: number } = {}): Promise<{ bytes: Uint8Array; sheets: SetSheet[] }> {
  const doc = await PDFDocument.create();
  doc.setTitle('P&ID package');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const sheets: SetSheet[] = [];
  const W = 1191; // A2 landscape (pt)
  const H = 842;
  const scanPng = opts.scannedPage || opts.ocrPage || opts.scanTextPage
    ? await doc.embedPng(Uint8Array.from(atob(makePng(240, 170, (x, y) => ((x * 7 + y * 13) % 29 < 3 ? [20, 20, 20] : [250, 250, 250])).split(',')[1]), (c) => c.charCodeAt(0)))
    : null;
  for (let i = 0; i < n; i++) {
    const spec = sheetSpec(i, n);
    const page = doc.addPage([W, H]);
    if (opts.scannedPage === i + 1 && scanPng) {
      // scanned sheet: one full-page image, no text
      page.drawImage(scanPng, { x: 0, y: 0, width: W, height: H });
      sheets.push({ ...spec, scanned: true });
      continue;
    }
    if ((opts.ocrPage === i + 1 || opts.scanTextPage === i + 1) && scanPng) {
      // scan plus a text layer: hidden (Tr 3, as OCR tools write it) or visible
      page.drawImage(scanPng, { x: 0, y: 0, width: W, height: H });
      const hidden = opts.ocrPage === i + 1;
      if (hidden) page.pushOperators(pushGraphicsState(), setTextRenderingMode(TextRenderingMode.Invisible));
      for (let k = 0; k < 30; k++) page.drawText(`OCR WORD ${k}`, { x: 60 + (k % 6) * 170, y: 120 + Math.floor(k / 6) * 120, size: 10, font });
      if (hidden) page.pushOperators(popGraphicsState());
      sheets.push({ ...spec, scanned: true });
      continue;
    }
    // border
    page.drawRectangle({ x: 20, y: 20, width: W - 40, height: H - 40, borderWidth: 1.5, borderColor: rgb(0, 0, 0) });
    // process graphics: a pump, a vessel and pipes with tags
    page.drawCircle({ x: 300, y: 400, size: 30, borderWidth: 1, borderColor: rgb(0, 0, 0) });
    page.drawRectangle({ x: 600, y: 330, width: 80, height: 200, borderWidth: 1, borderColor: rgb(0, 0, 0) });
    page.drawLine({ start: { x: 330, y: 400 }, end: { x: 600, y: 400 }, thickness: 1 });
    page.drawLine({ start: { x: 100, y: 400 }, end: { x: 270, y: 400 }, thickness: 1 });
    page.drawText(spec.tags[0], { x: 280, y: 350, size: 9, font });
    page.drawText(spec.tags[1], { x: 450, y: 450, size: 9, font });
    page.drawText(spec.tags[2], { x: 400, y: 405, size: 7, font });
    page.drawText('CONTINUED ON DWG ' + sheetSpec((i + 1) % n, n).dn, { x: 700, y: 400, size: 7, font });
    // optional dense linework (instrument bubbles, pipe runs) for timing tests
    for (let k = 0; k < (opts.dense ?? 0); k++) {
      const x = 60 + ((k * 37) % 650);
      const y = 200 + ((k * 53) % 560);
      page.drawLine({ start: { x, y }, end: { x: x + 8 + (k % 5) * 3, y: y + ((k % 3) - 1) * 4 }, thickness: 0.5 });
    }
    // title block (bottom right)
    const tx = W - 420;
    page.drawRectangle({ x: tx, y: 20, width: 400, height: 140, borderWidth: 1, borderColor: rgb(0, 0, 0) });
    page.drawText('ACME PROCESS PLANT', { x: tx + 10, y: 140, size: 8, font });
    page.drawText('TITLE:', { x: tx + 10, y: 120, size: 7, font });
    page.drawText(spec.title, { x: tx + 10, y: 100, size: 13, font: bold });
    page.drawText('PIPING & INSTRUMENTATION DIAGRAM', { x: tx + 10, y: 84, size: 9, font });
    page.drawText('DWG NO.', { x: tx + 10, y: 56, size: 7, font });
    page.drawText(spec.dn, { x: tx + 10, y: 36, size: 12, font: bold });
    page.drawText('REV', { x: tx + 300, y: 56, size: 7, font });
    page.drawText(spec.rev, { x: tx + 300, y: 36, size: 12, font: bold });
    page.drawText('SCALE NTS', { x: tx + 200, y: 56, size: 7, font });
    page.drawText('DATE 2026-03-14', { x: tx + 200, y: 36, size: 7, font });
    if (opts.rotatedPage === i + 1) page.setRotation(degrees(90));
    sheets.push(spec);
  }
  if (opts.bookmarks) addAreaBookmarks(doc, n);
  return { bytes: await doc.save(), sheets };
}

/** Top-level bookmark per area (pointing at its first sheet) with one child per sheet. */
function addAreaBookmarks(doc: PDFDocument, n: number) {
  const ctx = doc.context;
  const pages = doc.getPages();
  const root = ctx.nextRef();
  const areaFirst: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i * AREAS.length) / n);
    if (areaFirst[a] === undefined) areaFirst[a] = i;
  }
  const areaRefs = areaFirst.map(() => ctx.nextRef());
  areaFirst.forEach((first, a) => {
    const last = a + 1 < areaFirst.length ? areaFirst[a + 1] - 1 : n - 1;
    const kids = Array.from({ length: last - first + 1 }, (_, k) => first + k);
    const kidRefs = kids.map(() => ctx.nextRef());
    kids.forEach((pi, k) => {
      const d: Record<string, any> = { Title: PDFHexString.fromText(sheetSpec(pi, n).dn), Parent: areaRefs[a], Dest: ctx.obj([pages[pi].ref, PDFName.of('Fit')]) };
      if (k > 0) d.Prev = kidRefs[k - 1];
      if (k < kids.length - 1) d.Next = kidRefs[k + 1];
      ctx.assign(kidRefs[k], ctx.obj(d));
    });
    const d: Record<string, any> = {
      Title: PDFHexString.fromText(AREAS[a]),
      Parent: root,
      Dest: ctx.obj([pages[first].ref, PDFName.of('Fit')]),
      First: kidRefs[0],
      Last: kidRefs[kidRefs.length - 1],
      Count: kidRefs.length,
    };
    if (a > 0) d.Prev = areaRefs[a - 1];
    if (a < areaRefs.length - 1) d.Next = areaRefs[a + 1];
    ctx.assign(areaRefs[a], ctx.obj(d));
  });
  ctx.assign(root, ctx.obj({ Type: 'Outlines', First: areaRefs[0], Last: areaRefs[areaRefs.length - 1], Count: areaRefs.length }));
  doc.catalog.set(PDFName.of('Outlines'), root);
}
