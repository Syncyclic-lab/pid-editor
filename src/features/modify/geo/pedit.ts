// PEDIT / REVERSE helpers on polyline data.

import { type Vec2, TAU, arcSweep, dist, polar } from '../../../core/geom';
import type { Entity, NewEntity, PolylineEnt } from '../../../core/types';
import { pickProps } from './path';

/** Convert a line or arc into an equivalent polyline (no id). */
export function toPolyline(e: Entity): NewEntity | null {
  if (e.type === 'line') return { ...pickProps(e), type: 'polyline', pts: [{ ...e.p1 }, { ...e.p2 }], closed: false };
  if (e.type === 'arc') {
    const sw = arcSweep(e.a0, e.a1);
    if (sw >= TAU - 1e-9) return null;
    return { ...pickProps(e), type: 'polyline', pts: [polar(e.c, e.a0, e.r), polar(e.c, e.a1, e.r)], bulges: [Math.tan(sw / 4), 0], closed: false };
  }
  if (e.type === 'circle') {
    // two half circles
    return { ...pickProps(e), type: 'polyline', pts: [polar(e.c, 0, e.r), polar(e.c, Math.PI, e.r)], bulges: [1, 1], closed: true };
  }
  return null;
}

/** Reverse the vertex order (bulges follow their segments with the sign flipped). */
export function reversePolyline<T extends PolylineEnt>(pl: T): T {
  const n = pl.pts.length;
  const pts = [...pl.pts].reverse().map((p) => ({ ...p }));
  const r: T = { ...pl, pts };
  if (pl.bulges && pl.bulges.some((b) => Math.abs(b) > 1e-12)) {
    const ob = (i: number) => pl.bulges![((i % n) + n) % n] ?? 0;
    const nb: number[] = [];
    for (let j = 0; j < n; j++) nb.push(-ob(n - 2 - j));
    if (!pl.closed) nb[n - 1] = 0;
    r.bulges = nb;
  }
  return r;
}

/** Reverse lines and polylines (REVERSE). Other types: null. */
export function reverseEntity(e: Entity): Entity | null {
  if (e.type === 'line') return { ...e, p1: { ...e.p2 }, p2: { ...e.p1 } };
  if (e.type === 'polyline' && e.pts.length >= 2) return reversePolyline(e);
  return null;
}

export function decurve(pl: PolylineEnt): PolylineEnt {
  const r = { ...pl };
  delete r.bulges;
  return r;
}

export function setClosed(pl: PolylineEnt, closed: boolean): PolylineEnt {
  if (pl.closed === closed) return pl;
  const r: PolylineEnt = { ...pl, pts: pl.pts.map((p) => ({ ...p })), closed };
  if (closed && r.pts.length > 2 && dist(r.pts[0], r.pts[r.pts.length - 1]) < 1e-9) {
    r.pts.pop();
    if (r.bulges) r.bulges = r.bulges.slice(0, r.pts.length);
  }
  if (r.bulges) {
    const b = [...r.bulges];
    while (b.length < r.pts.length) b.push(0);
    if (!closed) b[r.pts.length - 1] = 0;
    r.bulges = b;
  }
  return r;
}

/** Insert a vertex after index i (the split segment becomes two straight segments). */
export function insertVertex(pl: PolylineEnt, i: number, p: Vec2): PolylineEnt {
  const pts = pl.pts.map((q) => ({ ...q }));
  pts.splice(i + 1, 0, { ...p });
  const r: PolylineEnt = { ...pl, pts };
  if (pl.bulges) {
    const b = pl.pts.map((_, k) => pl.bulges![k] ?? 0);
    b[i] = 0;
    b.splice(i + 1, 0, 0);
    r.bulges = b;
  }
  return r;
}

/** Remove vertex i (needs at least 3 vertices; 2 for open polylines would leave 1). */
export function removeVertex(pl: PolylineEnt, i: number): PolylineEnt | null {
  if (pl.pts.length <= 2) return null;
  const pts = pl.pts.filter((_, k) => k !== i).map((q) => ({ ...q }));
  const r: PolylineEnt = { ...pl, pts };
  if (pl.bulges) {
    const b = pl.pts.map((_, k) => pl.bulges![k] ?? 0);
    const n = pl.pts.length;
    // the merged segment (previous vertex -> next vertex) becomes straight
    b[(i - 1 + n) % n] = 0;
    b.splice(i, 1);
    r.bulges = b;
  }
  return r;
}

export function moveVertex(pl: PolylineEnt, i: number, p: Vec2): PolylineEnt {
  const pts = pl.pts.map((q, k) => (k === i ? { ...p } : { ...q }));
  return { ...pl, pts };
}

export function setWidth(pl: PolylineEnt, w: number): PolylineEnt {
  const r = { ...pl };
  if (w > 0) r.width = w;
  else delete r.width;
  return r;
}

export type ArrowKey = 'start' | 'end' | 'mid';

/** Toggle one flow-arrow flag ('none' clears all). */
export function toggleArrow(pl: PolylineEnt, k: ArrowKey | 'none', size?: number): PolylineEnt {
  const r = { ...pl };
  if (k === 'none') {
    delete r.arrows;
    return r;
  }
  const ar = { ...(pl.arrows ?? {}) };
  ar[k] = !ar[k];
  if (size !== undefined) ar.size = size;
  if (ar.start || ar.end || ar.mid) r.arrows = ar;
  else delete r.arrows;
  return r;
}
