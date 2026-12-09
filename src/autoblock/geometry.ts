// Geometry helpers for auto-block detection: entity boxes, curves, touching tests, sampling.
// Pure (no DOM): runs in tests and could run in a worker.

import { type Curve, toCurves } from '../core/entity-utils';
import { type BBox, type Vec2, TAU, bboxOf, bulgeArc, circleCircleIntersect, distPointSeg, lineCircleIntersect, normAngle, segIntersect } from '../core/geom';
import { textAnchorOffset, textWidth } from '../core/text-metrics';
import type { Entity, MTextEnt, TextEnt } from '../core/types';

export type ItemKind = 'text' | 'closed' | 'open' | 'other';

export interface Item {
  e: Entity;
  i: number;
  box: BBox;
  curves: Curve[];
  kind: ItemKind;
  /** Total curve length (drawing units). */
  len: number;
  /** Largest dimension of the box. */
  size: number;
  /** Axis-aligned straight segment (line / 2-point polyline). */
  straight?: 'h' | 'v' | 'd';
  /** Set when this item is one piece of a circle drawn as several arcs (PDF bubbles). */
  circle?: { c: Vec2; r: number };
  /** The piece that stands for the whole circle (as a container). */
  circleRep?: boolean;
}

const angIn = (a: number, a0: number, a1: number) => {
  const s = normAngle(a1 - a0) || TAU;
  return normAngle(a - a0) <= s + 1e-9;
};

export function arcEnds(c: Extract<Curve, { k: 'arc' }>): [Vec2, Vec2] {
  return [
    { x: c.c.x + c.r * Math.cos(c.a0), y: c.c.y + c.r * Math.sin(c.a0) },
    { x: c.c.x + c.r * Math.cos(c.a1), y: c.c.y + c.r * Math.sin(c.a1) },
  ];
}

function curveBox(c: Curve, b: BBox) {
  const add = (p: Vec2) => {
    if (p.x < b.minX) b.minX = p.x;
    if (p.y < b.minY) b.minY = p.y;
    if (p.x > b.maxX) b.maxX = p.x;
    if (p.y > b.maxY) b.maxY = p.y;
  };
  if (c.k === 'seg') {
    add(c.a);
    add(c.b);
    return;
  }
  if (c.full) {
    add({ x: c.c.x - c.r, y: c.c.y - c.r });
    add({ x: c.c.x + c.r, y: c.c.y + c.r });
    return;
  }
  const [p, q] = arcEnds(c);
  add(p);
  add(q);
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2;
    if (angIn(a, c.a0, c.a1)) add({ x: c.c.x + c.r * Math.cos(a), y: c.c.y + c.r * Math.sin(a) });
  }
}

export function curveLength(c: Curve): number {
  if (c.k === 'seg') return Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y);
  return c.r * (c.full ? TAU : normAngle(c.a1 - c.a0) || TAU);
}

/** Corner points of a single-line text (or the first lines of mtext) in world coordinates. */
export function textCorners(e: TextEnt | MTextEnt): Vec2[] {
  const lines = e.text.split('\n');
  const w = Math.max(...lines.map((l) => textWidth(l, e.height, undefined, (e as TextEnt).widthFactor ?? 1)), e.height * 0.3);
  const hTot = e.height * (1 + (lines.length - 1) * 1.6);
  let x0: number;
  let y0: number;
  if (e.type === 'text') {
    const o = textAnchorOffset(w, e.height, e.align, e.valign);
    x0 = o.dx;
    y0 = o.dy;
  } else {
    const at = (e.attach ?? 1) - 1;
    const col = at % 3;
    const row = Math.floor(at / 3);
    x0 = col === 0 ? 0 : col === 1 ? -w / 2 : -w;
    y0 = row === 0 ? -e.height : row === 1 ? hTot / 2 - e.height : hTot - e.height;
  }
  const loc = [
    { x: x0, y: y0 - (hTot - e.height) },
    { x: x0 + w, y: y0 - (hTot - e.height) },
    { x: x0 + w, y: y0 + e.height },
    { x: x0, y: y0 + e.height },
  ];
  const c = Math.cos(e.rot || 0);
  const s = Math.sin(e.rot || 0);
  return loc.map((p) => ({ x: e.p.x + p.x * c - p.y * s, y: e.p.y + p.x * s + p.y * c }));
}

export function makeItem(e: Entity, i: number): Item | null {
  if (e.type === 'text' || e.type === 'mtext') {
    if (!e.text.trim()) return null;
    const box = bboxOf(textCorners(e));
    return { e, i, box, curves: [], kind: 'text', len: 0, size: Math.max(box.maxX - box.minX, box.maxY - box.minY) };
  }
  if (e.type === 'insert' || e.type === 'image' || e.type === 'dimension' || e.type === 'point') return null;
  let curves: Curve[];
  if (e.type === 'ellipse') {
    // approximate by its bounding circle-ish polygon: a few segments are enough for touching tests
    const n = 24;
    const full = Math.abs(normAngle(e.a1 - e.a0)) < 1e-9 || Math.abs(e.a1 - e.a0 - TAU) < 1e-9;
    const span = full ? TAU : normAngle(e.a1 - e.a0);
    const pts: Vec2[] = [];
    for (let k = 0; k <= n; k++) {
      const t = e.a0 + (span * k) / n;
      const x = e.rx * Math.cos(t);
      const y = e.ry * Math.sin(t);
      pts.push({ x: e.c.x + x * Math.cos(e.rot) - y * Math.sin(e.rot), y: e.c.y + x * Math.sin(e.rot) + y * Math.cos(e.rot) });
    }
    curves = pts.slice(1).map((b, k) => ({ k: 'seg' as const, a: pts[k], b }));
  } else curves = toCurves(e);
  if (!curves.length) return null;
  const box: BBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  let len = 0;
  for (const c of curves) {
    curveBox(c, box);
    len += curveLength(c);
  }
  let kind: ItemKind = 'open';
  if (e.type === 'circle' || e.type === 'hatch' || e.type === 'wipeout') kind = 'closed';
  else if (e.type === 'polyline') {
    const a = e.pts[0];
    const b = e.pts[e.pts.length - 1];
    if (e.closed || (e.pts.length > 2 && Math.hypot(a.x - b.x, a.y - b.y) < 1e-6 * (1 + len))) kind = 'closed';
  } else if (e.type === 'ellipse' && curves.length) {
    const a = (curves[0] as any).a as Vec2;
    const b = (curves[curves.length - 1] as any).b as Vec2;
    if (Math.hypot(a.x - b.x, a.y - b.y) < 1e-6 * (1 + len)) kind = 'closed';
  }
  const it: Item = { e, i, box, curves, kind, len, size: Math.max(box.maxX - box.minX, box.maxY - box.minY) };
  if (curves.length === 1 && curves[0].k === 'seg') {
    const { a, b } = curves[0];
    const dx = Math.abs(b.x - a.x);
    const dy = Math.abs(b.y - a.y);
    it.straight = dy <= dx * 0.01 ? 'h' : dx <= dy * 0.01 ? 'v' : 'd';
  }
  return it;
}

// ------------------------------------------------------------------ distances

export function distPointCurve(p: Vec2, c: Curve): number {
  if (c.k === 'seg') return distPointSeg(p, c.a, c.b);
  const d = Math.hypot(p.x - c.c.x, p.y - c.c.y);
  if (c.full) return Math.abs(d - c.r);
  const a = Math.atan2(p.y - c.c.y, p.x - c.c.x);
  if (angIn(a, c.a0, c.a1)) return Math.abs(d - c.r);
  const [e0, e1] = arcEnds(c);
  return Math.min(Math.hypot(p.x - e0.x, p.y - e0.y), Math.hypot(p.x - e1.x, p.y - e1.y));
}

const ends = (c: Curve): Vec2[] => (c.k === 'seg' ? [c.a, c.b] : c.full ? [] : arcEnds(c));

function curvesTouch(a: Curve, b: Curve, tol: number): boolean {
  for (const p of ends(a)) if (distPointCurve(p, b) <= tol) return true;
  for (const p of ends(b)) if (distPointCurve(p, a) <= tol) return true;
  if (a.k === 'seg' && b.k === 'seg') return !!segIntersect(a.a, a.b, b.a, b.b);
  if (a.k === 'seg' || b.k === 'seg') {
    const s = (a.k === 'seg' ? a : b) as Extract<Curve, { k: 'seg' }>;
    const r = (a.k === 'seg' ? b : a) as Extract<Curve, { k: 'arc' }>;
    for (const h of lineCircleIntersect(s.a, s.b, r.c, r.r)) {
      if (h.t < -1e-9 || h.t > 1 + 1e-9) continue;
      if (r.full || angIn(Math.atan2(h.pt.y - r.c.y, h.pt.x - r.c.x), r.a0, r.a1)) return true;
    }
    return false;
  }
  const A = a as Extract<Curve, { k: 'arc' }>;
  const B = b as Extract<Curve, { k: 'arc' }>;
  for (const p of circleCircleIntersect(A.c, A.r, B.c, B.r)) {
    const okA = A.full || angIn(Math.atan2(p.y - A.c.y, p.x - A.c.x), A.a0, A.a1);
    const okB = B.full || angIn(Math.atan2(p.y - B.c.y, p.x - B.c.x), B.a0, B.a1);
    if (okA && okB) return true;
  }
  return false;
}

export const boxesNear = (a: BBox, b: BBox, tol: number) => a.minX <= b.maxX + tol && b.minX <= a.maxX + tol && a.minY <= b.maxY + tol && b.minY <= a.maxY + tol;

export function itemsTouch(a: Item, b: Item, tol: number): boolean {
  if (!boxesNear(a.box, b.box, tol)) return false;
  for (const ca of a.curves) for (const cb of b.curves) if (curvesTouch(ca, cb, tol)) return true;
  return false;
}

export const boxInside = (inner: BBox, outer: BBox, tol = 0) =>
  inner.minX >= outer.minX - tol && inner.minY >= outer.minY - tol && inner.maxX <= outer.maxX + tol && inner.maxY <= outer.maxY + tol;

export const boxCenter = (b: BBox): Vec2 => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });

/** Outline polygon of a closed item (circle: sampled), for point-in-shape tests. */
export function outlineOf(it: Item): Vec2[] | null {
  const e = it.e;
  if (e.type === 'circle') return null;
  const pts: Vec2[] = [];
  for (const c of it.curves) {
    if (c.k === 'seg') pts.push(c.a);
    else {
      const n = 8;
      const s = c.full ? TAU : normAngle(c.a1 - c.a0) || TAU;
      for (let k = 0; k < n; k++) pts.push({ x: c.c.x + c.r * Math.cos(c.a0 + (s * k) / n), y: c.c.y + c.r * Math.sin(c.a0 + (s * k) / n) });
    }
  }
  return pts.length >= 3 ? pts : null;
}

// ------------------------------------------------------------------ sampling (shape signatures)

/** Points spaced evenly along all curves (n total). */
export function samplePoints(curves: Curve[], n: number): Vec2[] {
  const lens = curves.map(curveLength);
  const total = lens.reduce((s, l) => s + l, 0);
  if (!(total > 0)) return [];
  const out: Vec2[] = [];
  const step = total / n;
  let carry = step / 2;
  curves.forEach((c, i) => {
    const L = lens[i];
    while (carry <= L) {
      const t = L > 0 ? carry / L : 0;
      if (c.k === 'seg') out.push({ x: c.a.x + (c.b.x - c.a.x) * t, y: c.a.y + (c.b.y - c.a.y) * t });
      else {
        const s = c.full ? TAU : normAngle(c.a1 - c.a0) || TAU;
        const a = c.a0 + s * t;
        out.push({ x: c.c.x + c.r * Math.cos(a), y: c.c.y + c.r * Math.sin(a) });
      }
      carry += step;
    }
    carry -= L;
  });
  return out.slice(0, n);
}

/** Curves of a polyline bulge segment list, used for cloud chains. */
export function polylineArcs(pts: Vec2[], bulges: number[] | undefined, closed: boolean) {
  const out: { c: Vec2; r: number }[] = [];
  const n = pts.length;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const b = bulges?.[i] ?? 0;
    if (Math.abs(b) < 1e-9) return null;
    const arc = bulgeArc(pts[i], pts[(i + 1) % n], b);
    out.push({ c: arc.c, r: arc.r });
  }
  return out;
}

/** Uniform grid over item boxes for neighbour queries. */
export class Grid {
  private cells = new Map<string, number[]>();
  constructor(
    private cell: number,
    private maxCells = 400,
  ) {}
  private keys(b: BBox, pad: number): string[] {
    const c = this.cell;
    const x0 = Math.floor((b.minX - pad) / c);
    const x1 = Math.floor((b.maxX + pad) / c);
    const y0 = Math.floor((b.minY - pad) / c);
    const y1 = Math.floor((b.maxY + pad) / c);
    const out: string[] = [];
    // very large boxes are not gridded cell by cell
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > this.maxCells) return ['big'];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push(x + ',' + y);
    return out;
  }
  private all: number[] = [];
  add(i: number, b: BBox) {
    this.all.push(i);
    for (const k of this.keys(b, 0)) {
      let a = this.cells.get(k);
      if (!a) this.cells.set(k, (a = []));
      a.push(i);
    }
  }
  query(b: BBox, pad: number): Set<number> {
    const ks = this.keys(b, pad);
    // a query box too large to walk cell by cell sees everything
    if (ks.length === 1 && ks[0] === 'big') return new Set(this.all);
    const out = new Set<number>();
    for (const k of ks) for (const i of this.cells.get(k) ?? []) out.add(i);
    for (const i of this.cells.get('big') ?? []) out.add(i);
    return out;
  }
}
