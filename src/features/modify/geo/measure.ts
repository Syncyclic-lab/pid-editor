// DIVIDE / MEASURE: points (with tangent angles) at given lengths along an object.

import { type Vec2, TAU, ellipsePoints } from '../../../core/geom';
import type { Entity } from '../../../core/types';
import { L, type Path, entityToPath, paramAtLength, pathLength, pathPoint, pathTangent, reversePath } from './path';

export const MEASURABLE = (e: Entity) => ['line', 'arc', 'circle', 'polyline', 'ellipse'].includes(e.type);

/** Path for any measurable entity (ellipses are approximated by a dense polyline). */
export function measurePath(e: Entity): Path | null {
  if (e.type === 'ellipse') {
    const full = Math.abs(((e.a1 - e.a0) % TAU + TAU) % TAU) < 1e-9 || Math.abs(e.a1 - e.a0 - TAU) < 1e-9;
    const pts = ellipsePoints(e.c, e.rx, e.ry, e.rot, e.a0, full ? e.a0 + TAU : e.a1, 720);
    const segs = [];
    for (let i = 1; i < pts.length; i++) segs.push(L(pts[i - 1], pts[i]));
    return { segs, closed: full };
  }
  return entityToPath(e);
}

export interface Station {
  p: Vec2;
  /** Tangent angle (radians). */
  ang: number;
}

export function stationsAt(path: Path, lengths: number[]): Station[] {
  return lengths.map((s) => {
    const T = paramAtLength(path, s);
    const t = pathTangent(path, T);
    return { p: pathPoint(path, T), ang: Math.atan2(t.y, t.x) };
  });
}

/** n equal segments: n-1 points on open objects, n points on closed ones (starting at the start). */
export function divideLengths(total: number, n: number, closed: boolean): number[] {
  const res: number[] = [];
  if (n < 2 || !(total > 0)) return res;
  const step = total / n;
  for (let i = closed ? 0 : 1; i < n; i++) res.push(i * step);
  return res;
}

/** Marks every `seg` units from the start (not at the start; the end only if exact on closed=false). */
export function measureLengths(total: number, seg: number): number[] {
  const res: number[] = [];
  if (!(seg > 0) || !(total > 0)) return res;
  const tol = seg * 1e-9;
  for (let s = seg; s <= total + tol && res.length < 100000; s += seg) {
    if (Math.abs(s - total) <= tol) {
      res.push(total);
      break;
    }
    res.push(s);
  }
  return res;
}

/** Path oriented so that it starts at the end nearest `from` (open objects only). */
export function orientFrom(path: Path, from: Vec2): Path {
  if (path.closed || !path.segs.length) return path;
  const a = path.segs[0].a;
  const b = path.segs[path.segs.length - 1].b;
  const da = Math.hypot(from.x - a.x, from.y - a.y);
  const db = Math.hypot(from.x - b.x, from.y - b.y);
  return db < da ? reversePath(path) : path;
}

export { pathLength };
