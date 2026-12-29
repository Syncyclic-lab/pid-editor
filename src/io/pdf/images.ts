// Images inside a PDF page (logos, seals, photos) as objects of the drawing. They are found by walking the
// operator list; the picture itself is what pdf.js paints when everything but the images is left out, so
// masks, clipping, colors and pages sliced into strips come out as they look on the page.

import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { type BBox, type Mat, type Vec2, bboxExpand, bboxIntersects, bboxUnion, matApply, matMul } from '../../core/geom';
import type { DrawingJSON, Entity, ImageEnt, Layer } from '../../core/types';
import { type ImportTracking, type PdfJsLike, entityHash, underlayLayer } from './import';
import { ASSET_PDF_IMPORT, PDF_LAYERS } from './options';
import { MM_PER_PT, dataUrlToText, hashString, textToDataUrl } from './util';
import type { OperatorListLike, OpsTable } from './vectorize';

/** Layer of images that can be picked. */
export const IMAGE_LAYER = 'IMAGES';
export const imageLayer = (): Layer => ({ name: IMAGE_LAYER, color: 'FG', linetype: 'CONTINUOUS', lineweight: 0.25, on: true, frozen: false, locked: false, plot: true, description: 'Images: logos, seals, photos' });

/** Asset key of a picture: the same picture is stored once. */
export const imageKey = (dataUrl: string) => `image-${hashString(dataUrl)}`;

/** An image, or several that touch (a picture cut into strips), on the page. */
export interface ImageSpot {
  /** World coordinates. */
  box: BBox;
  /** Image pixels per world unit. */
  res: number;
  /** The colored area it is painted on, which would hide it from below. */
  on?: BBox;
  /** First and last operator that paints it. */
  from: number;
  to: number;
}

type Ops = OpsTable & Record<string, number>;
const MAX_IMAGES = 60;

const boxOf = (m: Mat, x0: number, y0: number, x1: number, y1: number): BBox => {
  const c = [matApply(m, { x: x0, y: y0 }), matApply(m, { x: x1, y: y0 }), matApply(m, { x: x1, y: y1 }), matApply(m, { x: x0, y: y1 })];
  const xs = c.map((p) => p.x);
  const ys = c.map((p) => p.y);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
};
const overlap = (a: BBox, b: BBox): BBox => ({ minX: Math.max(a.minX, b.minX), minY: Math.max(a.minY, b.minY), maxX: Math.min(a.maxX, b.maxX), maxY: Math.min(a.maxY, b.maxY) });
const area = (b: BBox) => Math.max(0, b.maxX - b.minX) * Math.max(0, b.maxY - b.minY);

/** Images of a page. `unit`: world units per paper millimetre. */
export function findImages(ol: OperatorListLike, ops: Ops, W: Mat, page: BBox, unit: number): ImageSpot[] {
  const image = new Set([ops.paintImageXObject, ops.paintInlineImageXObject, ops.paintImageMaskXObject]);
  let ctm: Mat = [1, 0, 0, 1, 0, 0];
  let clip = page;
  let fill = '#000000';
  const stack: [Mat, BBox, string][] = [];
  const push = () => stack.push([ctm, clip, fill]);
  const pop = () => {
    const s = stack.pop();
    if (s) [ctm, clip, fill] = s;
  };
  const spots: ImageSpot[] = [];
  const fills: { i: number; box: BBox; seen: BBox }[] = [];
  const six = (a: any): Mat => [a[0], a[1], a[2], a[3], a[4], a[5]];
  let clipping = false;
  for (let i = 0; i < ol.fnArray.length; i++) {
    const fn = ol.fnArray[i];
    const a = ol.argsArray[i];
    if (fn === ops.save || fn === ops.beginGroup) push();
    else if (fn === ops.restore || fn === ops.endGroup || fn === ops.paintFormXObjectEnd || fn === ops.endAnnotation) pop();
    else if (fn === ops.transform) ctm = matMul(ctm, six(a));
    else if (fn === ops.paintFormXObjectBegin) {
      push();
      if (a?.[0]?.length >= 6) ctm = matMul(ctm, six(a[0]));
      if (a?.[1]?.length >= 4) clip = overlap(clip, boxOf(matMul(W, ctm), a[1][0], a[1][1], a[1][2], a[1][3]));
    } else if (fn === ops.beginAnnotation) {
      push();
      ctm = matMul(six(a?.[2] ?? [1, 0, 0, 1, 0, 0]), six(a?.[3] ?? [1, 0, 0, 1, 0, 0]));
      clip = page;
    } else if (fn === ops.clip || fn === ops.eoClip) clipping = true;
    else if (fn === ops.setFillRGBColor) fill = typeof a?.[0] === 'string' ? a[0] : '';
    else if (fn === ops.setFillColorN || fn === ops.setFillTransparent) fill = '';
    else if (fn === ops.constructPath) {
      const mm = a?.[2];
      const known = mm?.length >= 4 && [0, 1, 2, 3].every((k) => Number.isFinite(mm[k]));
      if (known) {
        const whole = boxOf(matMul(W, ctm), mm[0], mm[1], mm[2], mm[3]);
        const box = overlap(clip, whole);
        const filled = [ops.fill, ops.eoFill, ops.fillStroke, ops.eoFillStroke, ops.closeFillStroke, ops.closeEOFillStroke].includes(a[0]);
        // (white areas are left out of the drawing, so they hide nothing)
        if (filled && fill !== '#ffffff') fills.push({ i, box: whole, seen: box });
        if (clipping) clip = box;
      }
      clipping = false;
    } else if (image.has(fn)) {
      const m = matMul(W, ctm);
      const box = overlap(clip, boxOf(m, 0, 0, 1, 1));
      if (box.maxX <= box.minX || box.maxY <= box.minY) continue;
      const src = typeof a?.[0] === 'string' ? { width: a[1], height: a[2] } : a?.[0];
      const res = Math.max((src?.width || 1) / (Math.hypot(m[0], m[1]) || 1), (src?.height || 1) / (Math.hypot(m[2], m[3]) || 1));
      spots.push({ box, res, from: i, to: i });
    }
  }
  // strips and tiles of one picture lie edge to edge
  const near = 0.05 * unit;
  const out: ImageSpot[] = [];
  for (let s of spots) {
    for (let k = 0; k < out.length; ) {
      const o = out[k];
      if (!bboxIntersects(bboxExpand(o.box, near), s.box)) k++;
      else {
        s = { box: bboxUnion(o.box, s.box), res: Math.max(o.res, s.res), from: Math.min(o.from, s.from), to: Math.max(o.to, s.to) };
        out.splice(k, 1);
        k = 0; // (it has grown)
      }
    }
    out.push(s);
  }
  // plotters also write dots and hairlines as images
  const seen = out.filter((s) => Math.min(s.box.maxX - s.box.minX, s.box.maxY - s.box.minY) >= unit);
  for (const s of seen) s.on = fills.findLast((p) => p.i < s.from && bboxIntersects(p.seen, s.box))?.box;
  if (seen.length <= MAX_IMAGES) return seen;
  const big = new Set([...seen].sort((a, b) => area(b.box) - area(a.box)).slice(0, MAX_IMAGES));
  return seen.filter((s) => big.has(s));
}

/** Paints one image; null when nothing of it can be seen. The box may grow to whole pixels. */
export type ImageReader = (page: PDFPageProxy, spot: ImageSpot, scale: number, ops: Ops, annotations: boolean) => Promise<{ dataUrl: string; box: BBox } | null>;

/** The images of a page as entities (without ids), their pictures, and the colored areas they lie on. */
export async function readPageImages(
  page: PDFPageProxy,
  ol: OperatorListLike,
  ops: Ops,
  geom: { W: Mat; page: BBox; scale: number },
  annotations: boolean,
  read: ImageReader,
): Promise<{ ent: Omit<ImageEnt, 'id'>; on?: BBox; dataUrl: string }[]> {
  const out: { ent: Omit<ImageEnt, 'id'>; on?: BBox; dataUrl: string }[] = [];
  for (const s of findImages(ol, ops, geom.W, geom.page, geom.scale)) {
    const pic = await read(page, s, geom.scale, ops, annotations);
    if (!pic) continue;
    const r = (v: number) => Math.round(v * 1e6) / 1e6;
    const { box } = pic;
    // a picture behind the whole sheet would be picked by every click beside a line
    const backdrop = area(box) > 0.6 * area(geom.page);
    out.push({
      ent: { type: 'image', layer: backdrop ? PDF_LAYERS.underlay : IMAGE_LAYER, p: { x: r(box.minX), y: r(box.minY) }, w: r(box.maxX - box.minX), h: r(box.maxY - box.minY), rot: 0, asset: imageKey(pic.dataUrl), opacity: 1, name: 'Image from the PDF' },
      on: s.on,
      dataUrl: pic.dataUrl,
    });
  }
  return out;
}

const MAX_PIXELS = 24e6;

/** ImageReader of the browser. */
export const renderImage: ImageReader = async (page, spot, scale, ops, annotations) => {
  const k = MM_PER_PT * scale;
  const vp1 = page.getViewport({ scale: 1 });
  const wPt = (spot.box.maxX - spot.box.minX) / k;
  const hPt = (spot.box.maxY - spot.box.minY) / k;
  // its own resolution, within reason
  const s = Math.min(Math.max(spot.res * k, 150 / 72), Math.sqrt(MAX_PIXELS / (wPt * hPt)), 8000 / Math.max(wPt, hPt));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(wPt * s - 0.01));
  canvas.height = Math.max(1, Math.ceil(hPt * s - 0.01));
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const viewport = page.getViewport({ scale: s, offsetX: (-spot.box.minX / k) * s, offsetY: -(vp1.height - spot.box.maxY / k) * s });
  const skip = new Set([ops.showText, ops.showSpacedText, ops.nextLineShowText, ops.nextLineSetSpacingShowText, ops.shadingFill]);
  const operationsFilter = (i: number, ol: OperatorListLike) => {
    const fn = ol.fnArray[i];
    // (a path that is not painted sets the clipping)
    return fn === ops.constructPath ? ol.argsArray[i]?.[0] === ops.endPath : !skip.has(fn);
  };
  await page.render({ canvas, canvasContext: ctx, viewport, background: 'rgba(0,0,0,0)', annotationMode: annotations ? 1 : 0, operationsFilter } as any).promise;
  const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let shown = false;
  let opaque = true;
  for (let i = 0; i < d.length && (!shown || opaque); i += 4) {
    if (d[i + 3] < 255) opaque = false;
    if (d[i + 3] > 8 && (d[i] < 250 || d[i + 1] < 250 || d[i + 2] < 250)) shown = true;
  }
  let dataUrl = canvas.toDataURL('image/png');
  if (opaque && dataUrl.length > 400_000) {
    const jpg = canvas.toDataURL('image/jpeg', 0.92);
    if (jpg.length < dataUrl.length / 2) dataUrl = jpg;
  }
  const box = { minX: spot.box.minX, maxY: spot.box.maxY, maxX: spot.box.minX + (canvas.width / s) * k, minY: spot.box.maxY - (canvas.height / s) * k };
  canvas.width = canvas.height = 1;
  return shown ? { dataUrl, box } : null;
};

const readTrackingJSON = (json: DrawingJSON): ImportTracking | null => {
  const raw = json.assets?.[ASSET_PDF_IMPORT];
  try {
    return raw ? (JSON.parse(dataUrlToText(raw)) as ImportTracking) : null;
  } catch {
    return null;
  }
};

/** Put the images of the page into a drawing imported before images were read. Its other objects stay as they are. */
export async function addPageImages(json: DrawingJSON, pdfjs: PdfJsLike, pdf: PDFDocumentProxy, read: ImageReader): Promise<{ json: DrawingJSON; added: ImageEnt[] }> {
  const t = readTrackingJSON(json);
  if (!t || t.images || t.opts?.mode !== 'vector') return { json, added: [] };
  const page = await pdf.getPage(t.page);
  const am = pdfjs.AnnotationMode ?? { DISABLE: 0, ENABLE: 1 };
  const ol = await page.getOperatorList({ annotationMode: t.opts.annotations ? am.ENABLE : am.DISABLE } as any);
  const scale = t.opts.scale > 0 ? t.opts.scale : 1;
  const box = { minX: 0, minY: 0, maxX: t.page_mm.w * scale, maxY: t.page_mm.h * scale };
  const found = await readPageImages(page, ol, pdfjs.OPS as Ops, { W: t.W, page: box, scale }, t.opts.annotations, read);
  page.cleanup();
  let next = Math.max(json.nextId, ...json.entities.map((e) => (/^[0-9A-Z]{1,9}$/.test(e.id) ? parseInt(e.id, 36) + 1 : 1)));
  const images = found.map((f) => ({ ...f, ent: { ...f.ent, id: (next++).toString(36).toUpperCase() } as ImageEnt }));
  const assets: Record<string, string> = { ...json.assets, [ASSET_PDF_IMPORT]: textToDataUrl(JSON.stringify({ ...t, images: images.map((i) => trackImage(i.ent)) })) };
  for (const i of images) assets[i.ent.asset] = i.dataUrl;
  return { json: { ...json, nextId: next, layers: withImageLayers(json.layers, images.map((i) => i.ent)), entities: placeImages(json.entities, images), assets }, added: images.map((i) => i.ent) };
}

export const trackImage = (e: ImageEnt) => ({ id: e.id, hash: entityHash(e), box: { minX: e.p.x, minY: e.p.y, maxX: e.p.x + e.w, maxY: e.p.y + e.h } });

export function withImageLayers(layers: Layer[], images: ImageEnt[]): Layer[] {
  const need = [imageLayer(), underlayLayer()].filter((l) => images.some((i) => i.layer === l.name) && !layers.some((x) => x.name === l.name));
  return [...layers, ...need];
}

/** The entities (in paint order) with the images under them, except that each stays above the colored area it lies on. */
export function placeImages(ents: Entity[], images: { ent: ImageEnt; on?: BBox }[]): Entity[] {
  const after = new Map<number, ImageEnt[]>();
  for (const { ent, on } of images) {
    const tol = on ? 0.01 * Math.max(on.maxX - on.minX, on.maxY - on.minY) : 0;
    const i = on ? ents.findLastIndex((e) => e.type === 'hatch' && sameBox(e.loops.flat(), on, tol)) : -1;
    after.set(i, [...(after.get(i) ?? []), ent]);
  }
  return after.size ? [...(after.get(-1) ?? []), ...ents.flatMap((e, i) => [e, ...(after.get(i) ?? [])])] : ents;
}

function sameBox(pts: Vec2[], b: BBox, tol: number): boolean {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of pts) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  return [x0 - b.minX, y0 - b.minY, x1 - b.maxX, y1 - b.maxY].every((d) => Math.abs(d) <= tol);
}
