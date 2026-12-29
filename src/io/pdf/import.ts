// PDF import pipeline (environment-neutral: works with the browser pdf.js build and
// with the legacy build under node for tests). UI lives in import-ui.ts.

import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { Drawing } from '../../core/document';
import { type BBox, type Mat, matMul } from '../../core/geom';
import type { DrawingJSON, Entity, ImageEnt, Layer, NewEntity } from '../../core/types';
import type { BuildStats, OcgInfo } from './build';
import { shxTexts } from './cad-plot';
import { type ImageReader, placeImages, readPageImages, trackImage, withImageLayers } from './images';
import { ASSET_PDF_IMPORT, ASSET_PDF_SOURCE, ASSET_UNDERLAY_PREFIX, DEFAULT_IMPORT_OPTIONS, PDF_LAYERS, type PdfImportOptions } from './options';
import { MM_PER_PT, bytesToDataUrl, hashString, textToDataUrl, yieldToUI } from './util';
import { type VectorJob, type VectorJobRunner, autoMode, operatorStats, runVectorJobInline } from './vector-job';
import type { OperatorListLike, OpsTable, VectorizeStats } from './vectorize';

/** Minimal surface of the pdf.js module used here. */
export interface PdfJsLike {
  getDocument: (src: any) => { promise: Promise<PDFDocumentProxy>; onPassword?: any; destroy?: () => Promise<void> };
  OPS: Record<string, number>;
  AnnotationMode?: Record<string, number>;
}

export type Progress = (text: string) => void;

export async function openPdfDocument(
  pdfjs: PdfJsLike,
  bytes: Uint8Array,
  askPassword?: (retry: boolean) => Promise<string | null>,
  /** Hand the buffer to pdf.js instead of copying it (the caller must not use bytes afterwards). */
  transfer = false,
): Promise<PDFDocumentProxy> {
  const task = pdfjs.getDocument({
    ...pdfDocParams,
    data: transfer ? bytes : bytes.slice(), // pdf.js transfers (detaches) the buffer
    isEvalSupported: false,
    verbosity: 0,
    stopAtErrors: false,
  });
  if (askPassword) {
    task.onPassword = async (cb: (pw: string) => void, reason: number) => {
      const pw = await askPassword(reason === 2);
      if (pw === null) {
        void task.destroy?.();
        return;
      }
      cb(pw);
    };
  }
  return task.promise;
}

/**
 * Where pdf.js finds its run-time assets: wasmUrl (CCITT fax / JBIG2 / JPEG 2000 image decoders; without it
 * scanned sheets render blank), standardFontDataUrl, cMapUrl and iccUrl. Set once by the platform loader.
 */
let pdfDocParams: Record<string, unknown> = {};
export function setPdfDocParams(p: Record<string, unknown>) {
  pdfDocParams = p;
}
export function getPdfDocParams(): Record<string, unknown> {
  return pdfDocParams;
}

/** Release a document and its worker (API differs between pdf.js versions). */
export async function closePdfDocument(pdf: PDFDocumentProxy | null | undefined): Promise<void> {
  if (!pdf) return;
  const p: any = pdf;
  try {
    if (typeof p.destroy === 'function') await p.destroy();
    else if (typeof p.loadingTask?.destroy === 'function') await p.loadingTask.destroy();
    else if (typeof p.cleanup === 'function') await p.cleanup();
  } catch {
    /* ignore */
  }
}

export interface PageInfo {
  /** 1-based. */
  page: number;
  /** Displayed (rotated) size in PDF points (including UserUnit). */
  widthPt: number;
  heightPt: number;
  rotate: number;
  userUnit: number;
  widthMm: number;
  heightMm: number;
  paper: string;
}

const PAPERS: [string, number, number][] = [
  ['A4', 210, 297],
  ['A3', 297, 420],
  ['A2', 420, 594],
  ['A1', 594, 841],
  ['A0', 841, 1189],
  ['Letter', 215.9, 279.4],
  ['Tabloid', 279.4, 431.8],
  ['ANSI C', 431.8, 558.8],
  ['ANSI D', 558.8, 863.6],
  ['ANSI E', 863.6, 1117.6],
  ['Arch D', 609.6, 914.4],
  ['Arch E', 914.4, 1219.2],
];

export function guessPaper(wMm: number, hMm: number): string {
  const a = Math.min(wMm, hMm);
  const b = Math.max(wMm, hMm);
  for (const [n, pw, ph] of PAPERS) if (Math.abs(a - pw) < 3 && Math.abs(b - ph) < 3) return `${n} ${wMm >= hMm ? 'landscape' : 'portrait'}`;
  return 'custom size';
}

export async function getPageInfo(pdf: PDFDocumentProxy, n: number): Promise<PageInfo> {
  const page = await pdf.getPage(n);
  const vp = page.getViewport({ scale: 1 });
  const widthMm = vp.width * MM_PER_PT;
  const heightMm = vp.height * MM_PER_PT;
  return { page: n, widthPt: vp.width, heightPt: vp.height, rotate: page.rotate, userUnit: (page as any).userUnit ?? 1, widthMm, heightMm, paper: guessPaper(widthMm, heightMm) };
}

/** Find an embedded P&ID Studio drawing (.pidx attachment written by our exporter). */
export async function readPidxAttachment(pdf: PDFDocumentProxy): Promise<{ name: string; json: DrawingJSON } | null> {
  let att: any;
  try {
    att = await pdf.getAttachments();
  } catch {
    return null;
  }
  if (!att) return null;
  const entries: [string, any][] = att instanceof Map ? [...att.entries()] : Object.entries(att);
  for (const [key, val] of entries) {
    const name = String(val?.filename ?? key);
    if (!/\.pidx$/i.test(name) && !/\.pidx$/i.test(key)) continue;
    let content: Uint8Array | null = val?.content ?? null;
    if (!content && typeof (pdf as any).getAttachmentContent === 'function') {
      try {
        content = await (pdf as any).getAttachmentContent(key);
      } catch {
        content = null;
      }
    }
    if (!content) continue;
    try {
      const json = JSON.parse(new TextDecoder().decode(content));
      if (json?.format === 'pidx') return { name, json };
    } catch {
      /* not ours */
    }
  }
  return null;
}

/** Optional content groups (PDF layers). */
export async function getOcgs(pdf: PDFDocumentProxy): Promise<Map<string, OcgInfo>> {
  const res = new Map<string, OcgInfo>();
  try {
    const cfg: any = await pdf.getOptionalContentConfig();
    if (!cfg) return res;
    for (const [id, g] of cfg as Iterable<[string, any]>) {
      if (g?.name) res.set(id, { name: String(g.name), visible: cfg.isVisible ? !!cfg.isVisible(g) : g.visible !== false });
    }
  } catch {
    /* no OCGs */
  }
  return res;
}

export interface PageGeometry {
  /** World-from-PDF-user matrix. */
  W: Mat;
  /** Paper mm per PDF user unit. */
  mmPerUser: number;
  /** Page rectangle in world units (origin 0,0). */
  page: BBox;
  /** Drawing units per paper mm. */
  scale: number;
}

/** World = (viewport y-flipped) * paper-mm-per-point * scale. */
export function pageGeometry(viewport: { transform: number[]; width: number; height: number }, userUnit: number, scale: number): PageGeometry {
  const f = scale > 0 ? scale : 1;
  const k = MM_PER_PT * f;
  const t = viewport.transform;
  const flip: Mat = [k, 0, 0, -k, 0, viewport.height * k];
  const W = matMul(flip, [t[0], t[1], t[2], t[3], t[4], t[5]]);
  return { W, mmPerUser: MM_PER_PT * (userUnit || 1), page: { minX: 0, minY: 0, maxX: viewport.width * k, maxY: viewport.height * k }, scale: f };
}

export interface VectorImport {
  entities: NewEntity[];
  layers: Layer[];
  stats: BuildStats;
  vstats: VectorizeStats;
  geom: PageGeometry;
  ocgCount: number;
  textItems: number;
}

let vectorRunner: VectorJobRunner = runVectorJobInline;

/** Install the function that runs vectorization jobs (the browser uses a Web Worker). */
export function setVectorJobRunner(r: VectorJobRunner | null) {
  vectorRunner = r ?? runVectorJobInline;
}

/** Vectorize one page into entities (world coordinates, origin at the page's lower-left corner). */
/** Page content the caller already read (with the same annotation mode), so it is not fetched twice. */
export interface PreloadedPage {
  operatorList?: unknown;
  textContent?: unknown;
}

export async function importPageVectors(pdfjs: PdfJsLike, pdf: PDFDocumentProxy, opts: PdfImportOptions, progress?: Progress, pre?: PreloadedPage): Promise<VectorImport> {
  const page = await pdf.getPage(opts.page);
  const vp = page.getViewport({ scale: 1 });
  const geom = pageGeometry(vp as any, (page as any).userUnit ?? 1, opts.scale);
  progress?.('Reading page content…');
  const am = pdfjs.AnnotationMode ?? { DISABLE: 0, ENABLE: 1 };
  const ol = (pre?.operatorList as Awaited<ReturnType<typeof page.getOperatorList>> | undefined) ?? (await page.getOperatorList({ annotationMode: opts.annotations ? am.ENABLE : am.DISABLE } as any));
  let text: VectorJob['text'] = null;
  if (opts.text) {
    progress?.('Reading text…');
    const tc: any = pre?.textContent ?? (await page.getTextContent());
    text = { items: tc.items, styles: tc.styles };
  }
  const shx = opts.text && opts.cadCleanup ? shxTexts(await page.getAnnotations()) : [];
  const ocgs = await getOcgs(pdf);
  await yieldToUI();
  const job: VectorJob = {
    ol: { fnArray: ol.fnArray, argsArray: ol.argsArray },
    ops: pdfjs.OPS as unknown as OpsTable,
    W: geom.W,
    mmPerUser: geom.mmPerUser,
    text,
    shx,
    opts,
    page: geom.page,
    ocgs: [...ocgs],
  };
  const r = await vectorRunner(job, progress);
  page.cleanup();
  return { entities: r.entities, layers: r.layers, stats: r.stats, vstats: r.vstats, geom, ocgCount: ocgs.size, textItems: r.textItems };
}

/**
 * Lettering of a page whose text is drawn as lines, in displayed page space (points, y up). Null for a
 * scanned page. Only reads: neither the file nor a drawing changes.
 */
export async function readPageLettering(pdfjs: PdfJsLike, pdf: PDFDocumentProxy, n: number, run: VectorJobRunner): Promise<{ str: string; x: number; y: number; h: number; w: number }[] | null> {
  const page = await pdf.getPage(n);
  try {
    const am = pdfjs.AnnotationMode ?? { DISABLE: 0, ENABLE: 1 };
    const ol = await page.getOperatorList({ annotationMode: am.DISABLE } as any);
    const ops = pdfjs.OPS as unknown as OpsTable;
    if (autoMode(operatorStats(ol, ops), 0) !== 'vector') return null;
    const geom = pageGeometry(page.getViewport({ scale: 1 }) as any, (page as any).userUnit ?? 1, 1);
    const opts: PdfImportOptions = { ...DEFAULT_IMPORT_OPTIONS, page: n, mode: 'vector' };
    const r = await run({ ol: { fnArray: ol.fnArray, argsArray: ol.argsArray }, ops, W: geom.W, mmPerUser: geom.mmPerUser, text: null, opts, page: geom.page, ocgs: [], readOnly: true });
    return (r.lettering ?? []).map((f) => ({ str: f.text, x: f.p.x / MM_PER_PT, y: f.p.y / MM_PER_PT, h: f.fs / MM_PER_PT, w: f.width / MM_PER_PT }));
  } finally {
    page.cleanup();
  }
}

export interface UnderlayImage {
  dataUrl: string;
  pxW: number;
  pxH: number;
  dpi: number;
}

/** Hook that rasterizes a page (browser only; injected so the pipeline stays testable in node). */
export type UnderlayRenderer = (page: PDFPageProxy, opts: PdfImportOptions) => Promise<UnderlayImage>;

export function entityHash(e: Entity | NewEntity): string {
  const { z: _z, ...rest } = e as any;
  void _z;
  return hashString(JSON.stringify(rest));
}

export interface ImportTracking {
  v: 1;
  fileName: string;
  page: number;
  opts: PdfImportOptions;
  W: Mat;
  mmPerUser: number;
  page_mm: { w: number; h: number };
  /** Number of tracked vector entities (ids '1'..count in base 36). */
  count: number;
  hashes: string[];
  underlay?: string;
  /** Images of the page, each an object of the drawing. Missing on drawings imported before they were read. */
  images?: { id: string; hash: string; box: BBox }[];
  /** Source PDF kept by reference (drawing-set source store key) instead of embedded bytes. */
  sourceRef?: string;
}

/** Id of the i-th (0-based) imported vector entity. */
export const importedId = (i: number) => (i + 1).toString(36).toUpperCase();

export interface BuiltDrawing {
  json: DrawingJSON;
  summary: string;
  vec: VectorImport | null;
}

/** Build a complete drawing (open mode) from a PDF page. */
export async function buildDrawingFromPdf(
  pdfjs: PdfJsLike,
  pdf: PDFDocumentProxy,
  bytes: Uint8Array | null,
  fileName: string,
  opts: PdfImportOptions,
  deps: {
    renderUnderlay?: UnderlayRenderer;
    /** Paints one image of the page (browser only). */
    readImage?: ImageReader;
    progress?: Progress;
    /** Embed the whole source PDF in the drawing (single-sheet files; default true). */
    keepSource?: boolean;
    /** Reference to the source PDF in the drawing-set store (replaces embedding). */
    sourceRef?: string;
    /** Content of the page already read by the caller. */
    preloaded?: PreloadedPage;
  } = {},
): Promise<BuiltDrawing> {
  const base = new Drawing().toJSON();
  const page = await pdf.getPage(opts.page);
  const vp = page.getViewport({ scale: 1 });
  const geom = pageGeometry(vp as any, (page as any).userUnit ?? 1, opts.scale);
  const f = geom.scale;
  let vec: VectorImport | null = null;
  // (before the vectors: those clean up the page)
  let found: Awaited<ReturnType<typeof readPageImages>> = [];
  if (opts.mode === 'vector' && deps.readImage) {
    const am = pdfjs.AnnotationMode ?? { DISABLE: 0, ENABLE: 1 };
    const ol = (deps.preloaded?.operatorList ?? (await page.getOperatorList({ annotationMode: opts.annotations ? am.ENABLE : am.DISABLE } as any))) as OperatorListLike;
    deps.preloaded = { ...deps.preloaded, operatorList: ol };
    deps.progress?.('Reading images…');
    try {
      found = await readPageImages(page, ol, pdfjs.OPS as unknown as OpsTable & Record<string, number>, geom, opts.annotations, deps.readImage);
    } catch (e) {
      console.warn('Reading the images of the page failed', e);
    }
  }
  if (opts.mode !== 'underlay') vec = await importPageVectors(pdfjs, pdf, opts, deps.progress, deps.preloaded);
  const layers = new Map<string, Layer>(base.layers.map((l) => [l.name, l]));
  for (const l of vec?.layers ?? []) if (!layers.has(l.name)) layers.set(l.name, l);
  const entities: Entity[] = [];
  const assets: Record<string, string> = {};
  const vecEnts: Entity[] = (vec?.entities ?? []).map((e, i) => ({ ...(e as any), id: importedId(i) }));
  const nVec = vecEnts.length;
  let underlayKey: string | undefined;
  if (opts.mode !== 'vector' && deps.renderUnderlay) {
    deps.progress?.('Rendering underlay…');
    await yieldToUI();
    const img = await deps.renderUnderlay(page, opts);
    underlayKey = `${ASSET_UNDERLAY_PREFIX}-${opts.page}`;
    assets[underlayKey] = img.dataUrl;
    if (!layers.has(PDF_LAYERS.underlay)) layers.set(PDF_LAYERS.underlay, underlayLayer());
    const im: ImageEnt = {
      id: importedId(nVec),
      type: 'image',
      layer: PDF_LAYERS.underlay,
      p: { x: 0, y: 0 },
      w: geom.page.maxX,
      h: geom.page.maxY,
      rot: 0,
      asset: underlayKey,
      opacity: opts.mode === 'both' ? 0.6 : 1,
      name: `${fileName} p${opts.page}`,
    };
    entities.push(im);
  }
  const images = found.map((i, k) => ({ ...i, ent: { ...i.ent, id: importedId(nVec + k) } as ImageEnt }));
  for (const i of images) assets[i.ent.asset] = i.dataUrl;
  entities.push(...placeImages(vecEnts, images));
  if (!deps.sourceRef && bytes && deps.keepSource !== false) assets[ASSET_PDF_SOURCE] = bytesToDataUrl(bytes, 'application/pdf');
  const tracking: ImportTracking = {
    v: 1,
    fileName,
    page: opts.page,
    opts,
    W: geom.W,
    mmPerUser: geom.mmPerUser,
    page_mm: { w: vp.width * MM_PER_PT, h: vp.height * MM_PER_PT },
    count: nVec,
    hashes: vecEnts.map(entityHash),
    underlay: underlayKey,
    ...(deps.readImage && opts.mode === 'vector' && { images: images.map((i) => trackImage(i.ent)) }),
    sourceRef: deps.sourceRef,
  };
  assets[ASSET_PDF_IMPORT] = textToDataUrl(JSON.stringify(tracking));
  const title = fileName.replace(/\.[^.]+$/, '');
  const json: DrawingJSON = {
    ...base,
    info: { title, fileName, source: 'pdf', props: { 'pdf.page': String(opts.page), 'pdf.pages': String(pdf.numPages) } },
    settings: { ...base.settings, units: 'mm', symbolScale: f, gridSpacing: 10 * f, snapSpacing: 2.5 * f, currentLayer: '0' },
    layers: withImageLayers([...layers.values()], images.map((i) => i.ent)),
    entities,
    assets,
    nextId: nVec + images.length + 2,
  };
  const s = vec?.stats;
  const parts: string[] = [];
  if (s) {
    const add = (n: number, label: string) => n && parts.push(`${n.toLocaleString()} ${label}`);
    add(s.lines, 'lines');
    add(s.polylines, 'polylines');
    add(s.circles, 'circles');
    add(s.arcs, 'arcs');
    add(s.hatches, 'fills');
    add(s.wipeouts, 'wipeouts');
    add(s.texts, 'texts');
  }
  if (underlayKey) parts.push('1 underlay image');
  if (images.length) parts.push(`${images.length} image${images.length === 1 ? '' : 's'}`);
  let summary = `PDF page ${opts.page}/${pdf.numPages} (${guessPaper(vp.width * MM_PER_PT, vp.height * MM_PER_PT)}): ${parts.join(', ') || 'nothing imported'}.`;
  if (vec?.vstats.images && !images.length && !deps.readImage) summary += ` ${vec.vstats.images} raster image(s) not converted.`;
  if (s?.merged) summary += ` ${s.merged.toLocaleString()} collinear segments merged.`;
  page.cleanup();
  return { json, summary, vec };
}

export function underlayLayer(): Layer {
  return { name: PDF_LAYERS.underlay, color: '#808080', linetype: 'CONTINUOUS', lineweight: 0.18, on: true, frozen: false, locked: true, plot: true, description: 'Imported PDF / raster underlay' };
}
