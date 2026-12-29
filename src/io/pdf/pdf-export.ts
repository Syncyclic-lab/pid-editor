// PDF export with pdf-lib: draws the shared render primitives (render/flatten.ts) as real
// PDF vector graphics, searchable Helvetica text and embedded images, embeds the drawing
// as a .pidx attachment ("editable PDF") and supports overlaying changes on the original
// imported PDF page. Environment-neutral (runs in node for tests).

import { PDFDocument, type PDFFont, type PDFPage, StandardFonts } from 'pdf-lib';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Drawing } from '../../core/document';
import { type BBox, type Mat, type Vec2, TAU, bboxIntersects, matMul } from '../../core/geom';
import { textAnchorOffset } from '../../core/text-metrics';
import type { Entity } from '../../core/types';
import { type Prim, type TextPrim, primsBBox, textCorners } from '../../render/flatten';
import { arcToCubics } from './curves';
import { type ImportTracking, type PdfJsLike, closePdfDocument, entityHash, importPageVectors, importedId, openPdfDocument } from './import';
import { type Layout, type PlotOptions, type PrimsOf, type WorkMarks, computeLayout, defaultPrimsOf, isRevisionLayer, plotEntities, plotExtents, plottable } from './layout';
import { ASSET_PDF_IMPORT, ASSET_PDF_SOURCE } from './options';
import { AB_SRC, autoUnchanged } from '../../autoblock/apply';
import { readTracking } from './tracking';
import { dropUnusedImages } from '../../core/images';
import { stripWorkMarks } from '../../pha/work-marks';
export { readTracking };
import { PT_PER_MM, dataUrlToBytes, dataUrlToText, hexToRgb01, yieldToUI } from './util';

export interface PdfExportOptions extends PlotOptions {
  /** Embed the drawing as a .pidx attachment so the PDF re-opens losslessly. */
  embed: boolean;
  /** Use the original imported PDF page as background and draw only the changes. */
  overlay: boolean;
  /** PHA working checkboxes and notes (default: left out). */
  workMarks?: WorkMarks;
}

export interface PdfExportInput {
  doc: Drawing;
  opts: PdfExportOptions;
  primsOf?: PrimsOf;
  /** Plot area for opts.area === 'display'. */
  displayArea?: BBox;
  /** pdf.js (needed for overlay white-out masks: the original page is re-vectorized). */
  pdfjs?: PdfJsLike | null;
  progress?: (t: string) => void;
  /** Attachment file name (default: title + .pidx). */
  pidxName?: string;
  /** Original PDF bytes for overlay when the drawing keeps its source by reference (drawing sets). */
  sourceBytes?: Uint8Array | null;
  /** Pre-parsed original (pdf-lib), so a large package is parsed once for many sheets. */
  sourceDoc?: PDFDocument | null;
  /** Open pdf.js document of the original (white-out masks), so it is not re-opened per sheet. */
  sourcePdf?: PDFDocumentProxy | null;
}

export interface PdfExportStats {
  entities: number;
  texts: number;
  images: number;
  overlay: boolean;
  /** Overlay: changed + new entities drawn on top of the original. */
  changed: number;
  /** Overlay: white-out masks for deleted / modified / hidden imported entities. */
  masked: number;
  warnings: string[];
}

export interface PdfExportResult {
  bytes: Uint8Array;
  layout: Layout;
  stats: PdfExportStats;
}

/** A source that is part k of n of an original item (id~k/n). */
const CUT_RE = /^(.+)~(\d+)\/(\d+)$/;

/** Helvetica cap height / em. */
export const HELV_CAP = 0.718;

/** Liberation Sans Regular (SIL OFL, shipped with pdfjs-dist), loaded only when needed. */
async function loadUnicodeFont(): Promise<Uint8Array> {
  const proc = (globalThis as { process?: { versions?: { node?: string } } }).process;
  if (typeof window === 'undefined' && proc?.versions?.node) {
    const fs = 'node:fs/promises';
    const { readFile } = (await import(/* @vite-ignore */ fs)) as { readFile: (u: URL) => Promise<Uint8Array> };
    return new Uint8Array(await readFile(new URL('../../../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf', import.meta.url)));
  }
  const url = (await import('pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf?url')).default;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`font HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}
const MIN_LW_PT = 0.12;
const NO_LW_MM = 0.18;

const n3 = (v: number) => {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) || !Number.isFinite(r) ? '0' : String(r);
};

/** Import tracking written by the PDF importer (null when the drawing did not come from a PDF). */
type ColorFn = (c: string, e: Entity | null) => string;

/** White-out box of a text: a little larger than the text, whose original letters may be of another font. */
function maskCorners(t: TextPrim): Vec2[] {
  const [a, b, c, d] = textCorners(t);
  const cos = Math.cos(t.rot);
  const sin = Math.sin(t.rot);
  const by = (p: Vec2, x: number, y: number): Vec2 => ({ x: p.x + (x * cos - y * sin) * t.h, y: p.y + (x * sin + y * cos) * t.h });
  return [by(a, -0.12, 0), by(b, 0.12, 0), by(c, 0.12, 0.35), by(d, -0.12, 0.35)];
}

const boxPts = (b: BBox): Vec2[] => [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY }];

/** Low-level content stream writer (world -> page points). */
class Writer {
  parts: string[] = [];
  private sc = '';
  private fc = '';
  private lw = -1;
  private dash = '';
  private gsCache = new Map<number, string>();
  private imgCache = new Map<string, string | null>();
  texts = 0;
  images = 0;
  warnings: string[] = [];

  constructor(
    private pdf: PDFDocument,
    private page: PDFPage,
    private font: PDFFont,
    private fontName: string,
    /** world -> pt */
    public M: Mat,
    private assets: Map<string, string>,
    private lineweights: boolean,
  ) {}

  private get k() {
    return Math.hypot(this.M[0], this.M[1]);
  }

  private P(p: Vec2): string {
    const M = this.M;
    return n3(M[0] * p.x + M[2] * p.y + M[4]) + ' ' + n3(M[1] * p.x + M[3] * p.y + M[5]);
  }

  private stroke(rgb: string, wPt: number, dash: number[] | null) {
    if (rgb !== this.sc) {
      this.parts.push(rgb + ' RG');
      this.sc = rgb;
    }
    const w = Math.max(MIN_LW_PT, wPt);
    if (Math.abs(w - this.lw) > 1e-4) {
      this.parts.push(n3(w) + ' w');
      this.lw = w;
    }
    let d = '[] 0 d';
    if (dash && dash.length) {
      const k = this.k;
      const pd = dash.map((x) => x * k);
      const total = pd.reduce((a, b) => a + b, 0);
      if (total >= 1) d = '[' + pd.map(n3).join(' ') + '] 0 d';
    }
    if (d !== this.dash) {
      this.parts.push(d);
      this.dash = d;
    }
  }

  private op = 1;
  /** Set the constant opacity for following strokes/fills (ExtGState). */
  private opacity(o: number) {
    const v = Math.round(Math.min(1, Math.max(0, o)) * 100) / 100;
    if (v === this.op) return;
    this.parts.push(this.gs(v) + ' gs');
    this.op = v;
  }

  private fill(rgb: string) {
    if (rgb !== this.fc) {
      this.parts.push(rgb + ' rg');
      this.fc = rgb;
    }
  }

  private pathPts(pts: Vec2[], closed: boolean) {
    let start = true;
    const out = this.parts;
    for (const q of pts) {
      if (Number.isNaN(q.x)) {
        if (closed && !start) out.push('h');
        start = true;
        continue;
      }
      out.push(this.P(q) + (start ? ' m' : ' l'));
      start = false;
    }
    if (closed && !start) out.push('h');
  }

  private pathArc(c: Vec2, r: number, a0: number, sweep: number, move: boolean) {
    const segs = arcToCubics(c, r, a0, sweep);
    if (!segs.length) return;
    if (move) this.parts.push(this.P(segs[0][0]) + ' m');
    for (const [, c1, c2, p3] of segs) this.parts.push(this.P(c1) + ' ' + this.P(c2) + ' ' + this.P(p3) + ' c');
  }

  /** Draw something that shows only inside these outlines. */
  within(areas: Vec2[][], draw: () => void) {
    const { sc, fc, lw, dash, op } = this;
    this.parts.push('q');
    for (const a of areas) this.pathPts(a, true);
    this.parts.push('W n');
    draw();
    this.parts.push('Q');
    Object.assign(this, { sc, fc, lw, dash, op });
  }

  lwPt(lwMm: number, worldWidth = 0): number {
    const mm = this.lineweights ? lwMm : NO_LW_MM;
    return Math.max(mm * PT_PER_MM, worldWidth * this.k);
  }

  /** Draw primitives. mask = white-out (wider strokes, text boxes). */
  prims(prims: Prim[], color: (c: string) => string, mask = false) {
    const extra = mask ? 0.8 : 0;
    for (const p of prims) {
      this.opacity(!mask && (p.k === 'poly' || p.k === 'arc') ? (p.op ?? 1) : 1);
      switch (p.k) {
        case 'poly': {
          if (p.pts.length < 2) break;
          if (p.fill) {
            this.fill(color(p.color));
            this.pathPts(p.pts, true);
            if (mask) {
              this.stroke(color(p.color), extra, null);
              this.parts.push('b*');
            } else this.parts.push('f*');
          } else {
            this.stroke(color(p.color), this.lwPt(p.lw, p.width ?? 0) + extra, mask ? null : p.dash);
            this.pathPts(p.pts, p.closed);
            this.parts.push('S');
          }
          break;
        }
        case 'arc': {
          if (!(p.r > 0)) break;
          let sweep = p.full ? TAU : p.a1 - p.a0;
          if (!p.full) {
            sweep %= TAU;
            if (sweep <= 1e-12) sweep += TAU;
          }
          if (p.fill) {
            this.fill(color(p.color));
            this.pathArc(p.c, p.r, p.a0, sweep, true);
            this.parts.push('h', 'f');
          } else {
            this.stroke(color(p.color), this.lwPt(p.lw) + extra, mask ? null : p.dash);
            this.pathArc(p.c, p.r, p.a0, sweep, true);
            if (p.full) this.parts.push('h');
            this.parts.push('S');
          }
          break;
        }
        case 'wipe': {
          if (p.pts.length < 3) break;
          this.fill('1 1 1');
          this.pathPts(p.pts, true);
          this.parts.push('f');
          if (p.frame && !mask) {
            this.stroke(color(p.color), this.lwPt(p.lw), null);
            this.pathPts(p.pts, true);
            this.parts.push('S');
          }
          break;
        }
        case 'text':
          if (mask) {
            this.fill(color(p.color));
            this.pathPts(maskCorners(p), true);
            this.parts.push('f');
          } else this.text(p, color(p.color));
          break;
        case 'image':
          if (!mask) this.image(p);
          break;
      }
    }
  }

  private encOk = new Map<number, boolean>();
  /** True when the current font cannot encode some character of `s`. */
  needsWiderFont(s: string): boolean {
    return this.sanitize(s) !== s.replace(/[\u0000-\u001f\u007f]/g, ' ');
  }
  /** Switch the text font (e.g. to an embedded Unicode font). */
  setFont(font: PDFFont, fontName: string) {
    this.font = font;
    this.fontName = fontName;
    this.encOk.clear();
  }
  private sanitize(s: string): string {
    let out = '';
    for (const ch of s.replace(/[\u0000-\u001f\u007f]/g, ' ')) {
      const cp = ch.codePointAt(0)!;
      let ok = this.encOk.get(cp);
      if (ok === undefined) {
        try {
          this.font.encodeText(ch);
          ok = true;
        } catch {
          ok = false;
        }
        this.encOk.set(cp, ok);
      }
      out += ok ? ch : '?';
    }
    return out;
  }

  private text(t: TextPrim, rgb: string) {
    const k = this.k;
    const hPt = t.h * k;
    if (!(hPt > 0.05) || !t.text) return;
    const s = this.sanitize(t.text);
    if (!s.trim()) return;
    const fs = hPt / HELV_CAP;
    const wf = t.wf || 1;
    let w = 0;
    try {
      w = this.font.widthOfTextAtSize(s, fs) * wf;
    } catch {
      w = s.length * fs * 0.55 * wf;
    }
    const { dx, dy } = textAnchorOffset(w, hPt, t.align, t.valign);
    const M = this.M;
    const px = M[0] * t.p.x + M[2] * t.p.y + M[4];
    const py = M[1] * t.p.x + M[3] * t.p.y + M[5];
    const c = Math.cos(t.rot);
    const sn = Math.sin(t.rot);
    const local: Mat = [wf, 0, Math.tan(t.oblique || 0), 1, dx, dy];
    const tm = matMul([c, sn, -sn, c, px, py], local);
    this.fill(rgb);
    let hex: string;
    try {
      hex = this.font.encodeText(s).toString();
    } catch {
      return;
    }
    this.parts.push(`BT ${this.fontName} ${n3(fs)} Tf ${tm.map(n3).join(' ')} Tm ${hex} Tj ET`);
    this.texts++;
  }

  async prepareImages(assetKeys: Iterable<string>) {
    for (const key of assetKeys) {
      if (this.imgCache.has(key)) continue;
      const url = this.assets.get(key);
      if (!url) {
        this.imgCache.set(key, null);
        continue;
      }
      try {
        const { mime, bytes } = dataUrlToBytes(url);
        const isPng = /png/i.test(mime) || (bytes[0] === 0x89 && bytes[1] === 0x50);
        const isJpg = /jpe?g/i.test(mime) || (bytes[0] === 0xff && bytes[1] === 0xd8);
        if (!isPng && !isJpg) throw new Error(`unsupported image type ${mime}`);
        const img = isPng ? await this.pdf.embedPng(bytes) : await this.pdf.embedJpg(bytes);
        this.imgCache.set(key, this.page.node.newXObject('Im', img.ref).toString());
      } catch (e) {
        this.imgCache.set(key, null);
        this.warnings.push(`Image "${key}" could not be embedded (${(e as Error).message}).`);
      }
    }
  }

  private gs(opacity: number): string {
    const o = Math.round(Math.min(1, Math.max(0, opacity)) * 100) / 100;
    let name = this.gsCache.get(o);
    if (!name) {
      const dict = this.pdf.context.obj({ Type: 'ExtGState', ca: o, CA: o });
      name = this.page.node.newExtGState('GS', this.pdf.context.register(dict)).toString();
      this.gsCache.set(o, name);
    }
    return name;
  }

  private image(p: Extract<Prim, { k: 'image' }>) {
    const name = this.imgCache.get(p.asset);
    const M = this.M;
    const k = this.k;
    const x = M[0] * p.p.x + M[2] * p.p.y + M[4];
    const y = M[1] * p.p.x + M[3] * p.p.y + M[5];
    const w = p.w * k;
    const h = p.h * k;
    const c = Math.cos(p.rot);
    const s = Math.sin(p.rot);
    if (!name) {
      // frame only
      this.stroke('0.5 0.5 0.5', 0.5, null);
      const pts = [
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: w, y: h },
        { x: 0, y: h },
      ].map((q) => `${n3(x + q.x * c - q.y * s)} ${n3(y + q.x * s + q.y * c)}`);
      this.parts.push(`${pts[0]} m ${pts[1]} l ${pts[2]} l ${pts[3]} l h S`);
      return;
    }
    const op = p.opacity ?? 1;
    const g = op < 0.995 ? this.gs(op) + ' gs ' : '';
    this.parts.push(`q ${g}${n3(w * c)} ${n3(w * s)} ${n3(-h * s)} ${n3(h * c)} ${n3(x)} ${n3(y)} cm ${name} Do Q`);
    this.images++;
  }
}

/** Colour function for the plot options. */
export function plotColor(o: Pick<PlotOptions, 'mono' | 'keepRevision'>): ColorFn {
  const cache = new Map<string, string>();
  const rgb = (c: string) => {
    let v = cache.get(c);
    if (!v) {
      v = c === 'FG' || !c.startsWith('#') ? '0 0 0' : hexToRgb01(c).map((x) => n3(x)).join(' ');
      cache.set(c, v);
    }
    return v;
  };
  return (c, e) => {
    if (o.mono && !(o.keepRevision && e && isRevisionLayer(e.layer))) return '0 0 0';
    return rgb(c);
  };
}

/** Build the PDF. */
export async function buildPdf(inp: PdfExportInput): Promise<PdfExportResult> {
  const { doc, opts } = inp;
  const progress = inp.progress ?? (() => undefined);
  const pdf = await PDFDocument.create();
  const title = doc.info.title || 'Drawing';
  pdf.setTitle(title, { showInWindowTitleBar: true });
  pdf.setCreator('P&ID Studio');
  pdf.setProducer('P&ID Studio (pdf-lib)');
  pdf.setSubject('P&ID drawing');
  pdf.setKeywords(['P&ID', 'P&ID Studio', doc.info.fileName ?? title]);
  const now = new Date();
  pdf.setCreationDate(now);
  pdf.setModificationDate(now);
  const r = await appendSheet(pdf, inp);
  if (opts.embed) {
    progress('Embedding editable drawing…');
    await attachPidx(pdf, doc, inp.pidxName ?? `${(doc.info.fileName || title).replace(/\.[^.]+$/, '')}.pidx`, now, opts.workMarks);
  }
  progress('Saving PDF…');
  const bytes = await pdf.save({ useObjectStreams: true });
  return { bytes, layout: r.layout, stats: r.stats };
}

/** Embed a drawing as a .pidx attachment (editable PDF). */
export async function attachPidx(pdf: PDFDocument, doc: Drawing, name: string, when = new Date(), work: WorkMarks = 'none') {
  const full = dropUnusedImages(doc.toJSON());
  const json = JSON.stringify(work === 'none' ? stripWorkMarks(full) : full);
  await pdf.attach(new TextEncoder().encode(json), name, {
    mimeType: 'application/json',
    description: 'P&ID Studio drawing – open this PDF in P&ID Studio to edit it losslessly',
    creationDate: when,
    modificationDate: when,
  });
}

/** Draw one drawing as a new page of pdf (shared by single-sheet export and drawing-set packages). */
export async function appendSheet(pdf: PDFDocument, inp: PdfExportInput): Promise<{ layout: Layout; stats: PdfExportStats; page: PDFPage }> {
  const { doc, opts } = inp;
  const primsOf = inp.primsOf ?? defaultPrimsOf(doc);
  const progress = inp.progress ?? (() => undefined);
  const warnings: string[] = [];
  const work = opts.workMarks === 'print';
  const tracking = opts.overlay ? readTracking(doc) : null;
  if (opts.overlay && !tracking) warnings.push('Overlay requested but the drawing has no imported PDF source; plotting normally.');

  let layout: Layout;
  let srcBytes: Uint8Array | null = null;
  let embedded: { ref: any } | null = null;
  let embedMat: Mat | null = null;
  if (tracking) {
    try {
      const embeddedSrc = doc.assets.get(ASSET_PDF_SOURCE);
      srcBytes = inp.sourceBytes ?? (embeddedSrc ? dataUrlToBytes(embeddedSrc).bytes : null);
      const src = inp.sourceDoc ?? (srcBytes ? await PDFDocument.load(srcBytes, { ignoreEncryption: true, updateMetadata: false }) : null);
      if (!src) throw new Error('the original PDF is not stored in this browser');
      if (src.isEncrypted) throw new Error('the original PDF is encrypted');
      const sp = src.getPage(tracking.page - 1);
      const cb = sp.getCropBox();
      embedded = await pdf.embedPage(sp, { left: cb.x, bottom: cb.y, right: cb.x + cb.width, top: cb.y + cb.height }, [1, 0, 0, 1, 0, 0]);
      const sc = tracking.opts.scale > 0 ? tracking.opts.scale : 1;
      layout = { paperW: tracking.page_mm.w, paperH: tracking.page_mm.h, scale: sc, m: [1 / sc, 0, 0, 1 / sc, 0, 0], area: { minX: 0, minY: 0, maxX: tracking.page_mm.w * sc, maxY: tracking.page_mm.h * sc }, landscape: tracking.page_mm.w >= tracking.page_mm.h };
      const k = PT_PER_MM / sc;
      embedMat = matMul([k, 0, 0, k, 0, 0], tracking.W);
    } catch (e) {
      warnings.push(`Overlay not possible (${(e as Error).message}); plotting normally.`);
      embedded = null;
    }
  }
  const overlay = !!(tracking && embedded);
  if (!overlay) {
    const area = opts.area === 'display' && inp.displayArea ? inp.displayArea : plotExtents(doc, primsOf, opts.honourLayers, work);
    layout = computeLayout(area, opts, doc.settings.symbolScale || 1);
  }
  layout = layout!;
  const page = pdf.addPage([layout.paperW * PT_PER_MM, layout.paperH * PT_PER_MM]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const fontName = page.node.newFontDictionary('F', font.ref).toString();
  const M: Mat = matMul([PT_PER_MM, 0, 0, PT_PER_MM, 0, 0], layout.m);
  const w = new Writer(pdf, page, font, fontName, M, doc.assets, opts.lineweights);
  const colorOf = plotColor(opts);
  w.parts.push('q', '1 J', '1 j');
  if (overlay && embedded && embedMat) {
    const name = page.node.newXObject('Pg', embedded.ref).toString();
    w.parts.push(`q ${embedMat.map(n3).join(' ')} cm ${name} Do Q`);
  }

  // ------------------------------------------------ entities to draw
  let toDraw: Entity[] = plotEntities(doc, opts.honourLayers, work);
  let masked = 0;
  /** Boxes of images that were changed or removed, and what else is to be seen there. */
  const covered: BBox[] = [];
  let redraw: Entity[] = [];
  if (overlay && tracking) {
    const n = tracking.count;
    const idxOf = (id: string) => {
      const i = parseInt(id, 36) - 1;
      return i >= 0 && i < n && importedId(i) === id ? i : -1;
    };
    const unchanged = new Set<string>();
    const maskIdx: number[] = [];
    // auto-blocked objects that are still exactly as created stand for their original page content
    const autoKept = new Set<string>();
    const autoSkip = new Set<string>();
    const parts = new Map<string, Map<string, string>>();
    for (const e of doc.entities.values()) {
      const src = e.data?.[AB_SRC];
      if (!src || !autoUnchanged(e, (b) => doc.blocks.get(b))) continue;
      if (!plottable(doc, e, opts.honourLayers)) continue;
      autoSkip.add(e.id);
      for (const id of src.split(',')) {
        const cut = CUT_RE.exec(id);
        if (!cut) autoKept.add(id);
        else {
          // a part of a line that was cut: the original stands only while every part does
          const at = parts.get(cut[1]) ?? new Map<string, string>();
          parts.set(cut[1], at.set(cut[2], e.id));
          if (at.size === Number(cut[3])) autoKept.add(cut[1]);
        }
      }
    }
    for (const [id, at] of parts) if (!autoKept.has(id)) for (const owner of at.values()) autoSkip.delete(owner);
    for (let i = 0; i < n; i++) {
      const id = importedId(i);
      const cur = doc.get(id);
      if (!cur) {
        if (!autoKept.has(id)) maskIdx.push(i);
        continue;
      }
      const same = entityHash(cur) === tracking.hashes[i];
      if (!plottable(doc, cur, opts.honourLayers)) maskIdx.push(i);
      else if (same) unchanged.add(id);
      else maskIdx.push(i);
    }
    // an image that was changed or removed is painted over; what lay on or under it is drawn again
    for (const im of tracking.images ?? []) {
      const cur = doc.get(im.id);
      if (cur && plottable(doc, cur, opts.honourLayers) && entityHash(cur) === im.hash) unchanged.add(im.id);
      else covered.push(im.box);
    }
    if (covered.length) {
      for (const b of covered) w.prims([{ k: 'wipe', pts: boxPts(b), color: '#ffffff', lw: 0 } as Prim], () => '1 1 1', true);
      redraw = toDraw.filter((e) => (unchanged.has(e.id) || autoSkip.has(e.id)) && covered.some((b) => bboxIntersects(b, primsBBox(primsOf(e)))));
      masked += covered.length;
    }
    toDraw = toDraw.filter((e) => !unchanged.has(e.id) && !autoSkip.has(e.id) && !(e.type === 'image' && tracking.underlay && e.asset === tracking.underlay));
    if (maskIdx.length) {
      if (!inp.pdfjs || (!srcBytes && !inp.sourcePdf)) warnings.push(`${maskIdx.length} deleted/modified original item(s) could not be masked (PDF engine unavailable).`);
      else {
        progress('Computing white-out masks…');
        const src = inp.sourcePdf ?? (await openPdfDocument(inp.pdfjs, srcBytes!));
        try {
          const vec = await importPageVectors(inp.pdfjs, src, { ...tracking.opts, mode: 'vector' });
          let mismatch = 0;
          for (const i of maskIdx) {
            const ne = vec.entities[i];
            if (!ne) {
              mismatch++;
              continue;
            }
            const orig = { ...(ne as any), id: importedId(i) } as Entity;
            if (entityHash(orig) !== tracking.hashes[i]) mismatch++;
            w.prims(primsOf(orig), () => '1 1 1', true);
            masked++;
          }
          if (mismatch) warnings.push(`${mismatch} white-out mask(s) are approximate (the original page re-imported slightly differently).`);
        } finally {
          if (src !== inp.sourcePdf) await closePdfDocument(src);
        }
      }
    }
  }

  // ------------------------------------------------ draw
  const imageAssets = new Set<string>();
  let wideText = false;
  for (const e of [...redraw, ...toDraw])
    for (const p of primsOf(e)) {
      if (p.k === 'image') imageAssets.add(p.asset);
      else if (p.k === 'text' && !wideText && w.needsWiderFont(p.text)) wideText = true;
    }
  if (wideText) {
    // Helvetica (WinAnsi) cannot encode some characters: embed a subset of Liberation Sans
    // (metric-compatible with Helvetica; Latin, Greek and Cyrillic).
    try {
      const bytes = await loadUnicodeFont();
      const fontkit = (await import('@pdf-lib/fontkit')).default;
      pdf.registerFontkit(fontkit);
      const uf = await pdf.embedFont(bytes, { subset: true });
      w.setFont(uf, page.node.newFontDictionary('FU', uf.ref).toString());
    } catch (e) {
      warnings.push(`Unicode font unavailable (${(e as Error).message}); unsupported characters are written as '?'.`);
    }
  }
  await w.prepareImages(imageAssets);
  // (only there: the rest of a big object must not cover what is on it elsewhere)
  if (redraw.length) w.within(covered.map(boxPts), () => redraw.forEach((e) => w.prims(primsOf(e), (c) => colorOf(c, e))));
  let count = 0;
  for (const e of toDraw) {
    w.prims(primsOf(e), (c) => colorOf(c, e));
    if (++count % 20000 === 0) {
      progress(`Writing PDF… ${count.toLocaleString()} / ${toDraw.length.toLocaleString()}`);
      await yieldToUI();
    }
  }
  w.parts.push('Q');
  warnings.push(...w.warnings);
  const content = w.parts.join('\n');
  const ref = pdf.context.register(pdf.context.flateStream(content));
  page.node.addContentStream(ref);

  return {
    page,
    layout,
    stats: { entities: toDraw.length, texts: w.texts, images: w.images, overlay, changed: overlay ? toDraw.length : 0, masked, warnings },
  };
}
