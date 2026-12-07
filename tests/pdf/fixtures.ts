// Test PDF generators (pdf-lib and jsPDF) used by the PDF import/export tests.

import { jsPDF } from 'jspdf';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';

export const PT = 25.4 / 72;

/** Append a raw content stream to a pdf-lib page. */
export function rawContent(doc: PDFDocument, page: ReturnType<PDFDocument['addPage']>, content: string) {
  const ref = doc.context.register(doc.context.flateStream(content));
  page.node.addContentStream(ref);
}

/**
 * A3 landscape test sheet:
 *  - full-page white background rect (must be skipped)
 *  - red dashed line (50,50)-(250,50) width 1pt, dash [6 3]
 *  - black circle center (300,300) r=50 (4 Béziers), width 0.5
 *  - blue filled rect (100,400) 80x40
 *  - black outlined rect (400,400) 100x50
 *  - two collinear touching black lines (600,100)-(700,100) and (700,100)-(800,100) -> merged
 *  - a 90° arc (svg path) centered (900,300) r=40
 *  - text "HELLO P&ID" at (100,600) size 12 rotated 30°
 *  - text "FV-101" at (700,600) size 10, red
 *  - text split into fragments "PUMP" + "P-101" on one baseline (separate Tj)
 *  - form XObject (embedded page) drawn with translation (800,500): contains a line (0,0)-(100,0)
 */
export async function makeSheet(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle('Test sheet');
  const page = doc.addPage([1190.55, 841.89]);
  page.drawRectangle({ x: 0, y: 0, width: 1190.55, height: 841.89, color: rgb(1, 1, 1) });
  page.drawLine({ start: { x: 50, y: 50 }, end: { x: 250, y: 50 }, thickness: 1, color: rgb(1, 0, 0), dashArray: [6, 3] });
  page.drawCircle({ x: 300, y: 300, size: 50, borderColor: rgb(0, 0, 0), borderWidth: 0.5 });
  page.drawRectangle({ x: 100, y: 400, width: 80, height: 40, color: rgb(0, 0, 1) });
  page.drawRectangle({ x: 400, y: 400, width: 100, height: 50, borderColor: rgb(0, 0, 0), borderWidth: 0.7 });
  rawContent(doc, page, '0 0 0 RG 0.5 w 600 100 m 700 100 l S 700 100 m 800 100 l S');
  // quarter arc from (940,300) CCW to (900,340) around (900,300) as one cubic
  const k = 0.5522847498 * 40;
  rawContent(doc, page, `0 0 0 RG 0.35 w 940 300 m 940 ${300 + k} ${900 + k} 340 900 340 c S`);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('HELLO P&ID', { x: 100, y: 600, size: 12, font, rotate: degrees(30) });
  page.drawText('FV-101', { x: 700, y: 600, size: 10, font, color: rgb(1, 0, 0) });
  // fragments on one baseline: separate BT/ET blocks
  const fname = page.node.newFontDictionary('Hx', font.ref).toString();
  rawContent(doc, page, `BT ${fname} 10 Tf 1 0 0 1 100 700 Tm (PUMP) Tj ET BT ${fname} 10 Tf 1 0 0 1 132 700 Tm (P-101) Tj ET`);
  // form xobject
  const other = await PDFDocument.create();
  const op = other.addPage([200, 200]);
  op.drawLine({ start: { x: 0, y: 0 }, end: { x: 100, y: 0 }, thickness: 2, color: rgb(0, 0.5, 0) });
  const [emb] = await doc.embedPdf(await other.save());
  page.drawPage(emb, { x: 800, y: 500 });
  return doc.save();
}

/** Portrait A4 page with /Rotate 90 containing a horizontal line and text. */
export async function makeRotated(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]);
  page.setRotation(degrees(90));
  page.drawLine({ start: { x: 100, y: 100 }, end: { x: 300, y: 100 }, thickness: 1, color: rgb(0, 0, 0) });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('ROTATED', { x: 100, y: 200, size: 14, font });
  return doc.save();
}

/** jsPDF sheet (mm units): lines, circle, dashed line, rotated text, filled rect. */
export function makeJsPdf(): Uint8Array {
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a3' });
  pdf.setDrawColor(0, 0, 0);
  pdf.setLineWidth(0.5);
  pdf.line(20, 20, 120, 20); // jsPDF uses top-left origin (y down)
  pdf.circle(200, 100, 25, 'S');
  pdf.setLineDashPattern([4, 2], 0);
  pdf.line(20, 40, 120, 40);
  pdf.setLineDashPattern([], 0);
  pdf.setFillColor(0, 128, 0);
  pdf.rect(250, 150, 30, 20, 'F');
  pdf.setFontSize(20);
  pdf.text('TAG-42', 50, 200, { angle: 90 });
  pdf.text('LEVEL', 100, 250);
  return new Uint8Array(pdf.output('arraybuffer'));
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Minimal PNG encoder (RGB, stored deflate blocks) -> data URL. */
export function makePng(w: number, h: number, pixel: (x: number, y: number) => [number, number, number]): string {
  const raw = new Uint8Array(h * (1 + w * 3));
  let o = 0;
  for (let y = 0; y < h; y++) {
    raw[o++] = 0;
    for (let x = 0; x < w; x++) {
      const [r, g, b] = pixel(x, y);
      raw[o++] = r;
      raw[o++] = g;
      raw[o++] = b;
    }
  }
  // zlib stream with stored blocks
  const blocks: number[] = [0x78, 0x01];
  for (let i = 0; i < raw.length; i += 65535) {
    const len = Math.min(65535, raw.length - i);
    blocks.push(i + len >= raw.length ? 1 : 0, len & 255, len >> 8, ~len & 255, (~len >> 8) & 255);
    for (let j = 0; j < len; j++) blocks.push(raw[i + j]);
  }
  let a = 1;
  let b2 = 0;
  for (const v of raw) {
    a = (a + v) % 65521;
    b2 = (b2 + a) % 65521;
  }
  const adler = ((b2 << 16) | a) >>> 0;
  blocks.push(adler >>> 24, (adler >>> 16) & 255, (adler >>> 8) & 255, adler & 255);
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', new Uint8Array(blocks)), chunk('IEND', new Uint8Array(0))];
  const total = parts.reduce((s, p) => s + p.length, 0);
  const png = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    png.set(p, off);
    off += p.length;
  }
  let bin = '';
  for (const v of png) bin += String.fromCharCode(v);
  return 'data:image/png;base64,' + btoa(bin);
}

/** Big synthetic CAD-like sheet with n short line segments (raw content stream). */
export async function makeBig(n: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([2383.94, 1683.78]); // A1 landscape
  const parts: string[] = ['0 0 0 RG 0.3 w'];
  for (let i = 0; i < n; i++) {
    const x = 20 + ((i * 7.3) % 2300);
    const y = 20 + ((i * 3.1) % 1600);
    parts.push(`${x.toFixed(2)} ${y.toFixed(2)} m ${(x + 5).toFixed(2)} ${(y + (i % 3)).toFixed(2)} l S`);
  }
  rawContent(doc, page, parts.join('\n'));
  return doc.save();
}
