// Plot layout shared by PDF / SVG / PNG export and the print preview:
// paper sizes, plot area, scale and the world -> paper(mm) transform. Pure (no DOM).

import type { Drawing } from '../../core/document';
import { type BBox, type Mat, bboxEmpty, bboxIsEmpty, bboxUnion } from '../../core/geom';
import type { Entity } from '../../core/types';
import { isWorkMark } from '../../pha/context';
import { type Prim, flattenRoot, primsBBox } from '../../render/flatten';

export interface Paper {
  id: string;
  label: string;
  /** Portrait width / height in mm (0 for FIT / CUSTOM). */
  w: number;
  h: number;
}

export const PAPERS: Paper[] = [
  { id: 'A4', label: 'ISO A4 (210 × 297 mm)', w: 210, h: 297 },
  { id: 'A3', label: 'ISO A3 (297 × 420 mm)', w: 297, h: 420 },
  { id: 'A2', label: 'ISO A2 (420 × 594 mm)', w: 420, h: 594 },
  { id: 'A1', label: 'ISO A1 (594 × 841 mm)', w: 594, h: 841 },
  { id: 'A0', label: 'ISO A0 (841 × 1189 mm)', w: 841, h: 1189 },
  { id: 'ANSI_A', label: 'ANSI A / Letter (8.5 × 11 in)', w: 215.9, h: 279.4 },
  { id: 'ANSI_B', label: 'ANSI B / Tabloid (11 × 17 in)', w: 279.4, h: 431.8 },
  { id: 'ANSI_C', label: 'ANSI C (17 × 22 in)', w: 431.8, h: 558.8 },
  { id: 'ANSI_D', label: 'ANSI D (22 × 34 in)', w: 558.8, h: 863.6 },
  { id: 'ANSI_E', label: 'ANSI E (34 × 44 in)', w: 863.6, h: 1117.6 },
  { id: 'ARCH_D', label: 'Arch D (24 × 36 in)', w: 609.6, h: 914.4 },
  { id: 'FIT', label: 'Fit to drawing extents', w: 0, h: 0 },
  { id: 'CUSTOM', label: 'Custom…', w: 0, h: 0 },
];

export interface PlotOptions {
  paper: string;
  customW: number;
  customH: number;
  orientation: 'auto' | 'portrait' | 'landscape';
  area: 'extents' | 'display';
  /** Drawing units per paper mm (1:N -> N); 0 = fit to paper. */
  scale: number;
  center: boolean;
  /** Paper margin in mm. */
  margin: number;
  mono: boolean;
  /** In monochrome, keep the colours of the REVISION layer (red clouds). */
  keepRevision: boolean;
  lineweights: boolean;
  /** Honour layer on / frozen / plot flags. */
  honourLayers: boolean;
}

export const DEFAULT_PLOT: PlotOptions = {
  paper: 'A3',
  customW: 420,
  customH: 297,
  orientation: 'auto',
  area: 'extents',
  scale: 0,
  center: true,
  margin: 5,
  mono: false,
  keepRevision: true,
  lineweights: true,
  honourLayers: true,
};

export interface Layout {
  /** Paper size in mm (as plotted, orientation applied). */
  paperW: number;
  paperH: number;
  /** Drawing units per paper mm actually used. */
  scale: number;
  /** World -> paper mm (y-up, origin lower-left of the sheet). */
  m: Mat;
  area: BBox;
  landscape: boolean;
}

/** PHA working checkboxes and notes in an export: left out, only in the embedded editable copy, or printed too. */
export type WorkMarks = 'none' | 'copy' | 'print';
/** What to do with PHA working checkboxes and notes. Asked for every export and never remembered. */
export const WORK_OPTIONS: { label: string; value: WorkMarks }[] = [
  { label: 'Leave out', value: 'none' },
  { label: 'Not printed, but kept in the editable copy', value: 'copy' },
  { label: 'Print them', value: 'print' },
];

/**
 * Entity plots (layer on, not frozen, plot flag) unless honour is false. PHA working marks never do,
 * whatever their layer says, unless `work` asks for them.
 */
export function plottable(doc: Drawing, e: Entity, honour = true, work = false): boolean {
  if (isWorkMark(e)) {
    const l = doc.layers.get(e.layer);
    return work && (!honour || !l || (l.on && !l.frozen));
  }
  if (!honour) return true;
  const l = doc.layers.get(e.layer);
  if (!l) return true;
  return l.on && !l.frozen && l.plot !== false;
}

export type PrimsOf = (e: Entity) => Prim[];

export const defaultPrimsOf =
  (doc: Drawing): PrimsOf =>
  (e) =>
    flattenRoot(doc, e);

/** Entities to plot in draw order. */
export function plotEntities(doc: Drawing, honour = true, work = false): Entity[] {
  return doc.sorted().filter((e) => plottable(doc, e, honour, work));
}

/** Extents of the plotted entities. */
export function plotExtents(doc: Drawing, primsOf: PrimsOf, honour = true, work = false): BBox {
  let b = bboxEmpty();
  for (const e of plotEntities(doc, honour, work)) b = bboxUnion(b, primsBBox(primsOf(e)));
  return b;
}

/** Compute the sheet and the world -> paper transform. */
export function computeLayout(area0: BBox, o: PlotOptions, symbolScale = 1): Layout {
  const area = bboxIsEmpty(area0) ? { minX: 0, minY: 0, maxX: 420 * (symbolScale || 1), maxY: 297 * (symbolScale || 1) } : { ...area0 };
  let aw = area.maxX - area.minX;
  let ah = area.maxY - area.minY;
  if (aw < 1e-9) {
    area.minX -= 0.5;
    area.maxX += 0.5;
    aw = 1;
  }
  if (ah < 1e-9) {
    area.minY -= 0.5;
    area.maxY += 0.5;
    ah = 1;
  }
  const margin = Math.max(0, Number.isFinite(o.margin) ? o.margin : 0);
  let scale = o.scale > 0 ? o.scale : 0;
  let pw: number;
  let ph: number;
  if (o.paper === 'FIT') {
    const s = scale || symbolScale || 1;
    scale = s;
    pw = Math.max(10, aw / s + 2 * margin);
    ph = Math.max(10, ah / s + 2 * margin);
  } else {
    const p = PAPERS.find((x) => x.id === o.paper);
    let w = p && p.w ? p.w : Math.max(10, o.customW || 420);
    let h = p && p.h ? p.h : Math.max(10, o.customH || 297);
    const wantLandscape = o.orientation === 'landscape' || (o.orientation === 'auto' && aw >= ah);
    if (p && p.w) {
      // table sizes are portrait
      if (wantLandscape) [w, h] = [h, w];
    } else if (o.orientation !== 'auto') {
      const isLand = w >= h;
      if (isLand !== wantLandscape) [w, h] = [h, w];
    }
    pw = w;
    ph = h;
  }
  const iw = Math.max(1, pw - 2 * margin);
  const ih = Math.max(1, ph - 2 * margin);
  if (!scale) scale = Math.max(aw / iw, ah / ih) || 1;
  const dw = aw / scale;
  const dh = ah / scale;
  const ox = o.center ? (pw - dw) / 2 : margin;
  const oy = o.center ? (ph - dh) / 2 : margin;
  const k = 1 / scale;
  return { paperW: pw, paperH: ph, scale, m: [k, 0, 0, k, ox - area.minX * k, oy - area.minY * k], area, landscape: pw >= ph };
}

/** Human readable scale (drawing units per paper mm), e.g. "1:50" or "1:12.34". */
export function scaleLabel(units: number): string {
  const r = units;
  if (Math.abs(r - 1) < 1e-6) return '1:1';
  if (r > 1) return `1:${+r.toFixed(r >= 100 ? 0 : 2)}`;
  return `${+(1 / r).toFixed(2)}:1`;
}

/** Colour of a REVISION-type layer (kept in monochrome plots when requested). */
export const isRevisionLayer = (name: string) => /REV|CLOUD/i.test(name);
