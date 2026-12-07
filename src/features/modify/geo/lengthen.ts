// LENGTHEN: change the length of lines, arcs and the end segment of open polylines.

import { type Vec2, TAU, add, angleOf, dot, mul, norm, normAngle, sub } from '../../../core/geom';
import type { Entity } from '../../../core/types';
import { A, L, type PSeg, closestParam, entityToPath, lengthAt, pathLength, reverseSeg, segLength } from './path';
import { applySegs } from './trim';

export type End = 'start' | 'end';

export const LENGTHENABLE = (e: Entity) => e.type === 'line' || e.type === 'arc' || (e.type === 'polyline' && !e.closed && e.pts.length >= 2);

/** Total length (lines, arcs, polylines, circles) or null. */
export function entityLength(e: Entity): number | null {
  const p = entityToPath(e);
  return p ? pathLength(p) : null;
}

/** The end of an open entity nearest a pick point (by distance along the object). */
export function endNear(e: Entity, pick: Vec2): End {
  const path = entityToPath(e);
  if (!path) return 'end';
  const T = closestParam(path, pick).T;
  return lengthAt(path, T) <= pathLength(path) / 2 ? 'start' : 'end';
}

/** Segment at the given end, oriented so that its b end is the free end. */
function endSeg(e: Entity, end: End): { segs: PSeg[]; seg: PSeg } | null {
  const path = entityToPath(e);
  if (!path || path.closed || !path.segs.length) return null;
  const segs = path.segs;
  const seg = end === 'end' ? segs[segs.length - 1] : reverseSeg(segs[0]);
  return { segs, seg };
}

function rebuild(e: Entity, end: End, segs: PSeg[], newSeg: PSeg): Entity {
  const all = [...segs];
  if (end === 'end') all[all.length - 1] = newSeg;
  else all[0] = reverseSeg(newSeg);
  return applySegs(e, all);
}

/** Resize the end segment by `delta` (length units, may be negative). */
export function lengthenBy(e: Entity, end: End, delta: number): Entity | null {
  const r = endSeg(e, end);
  if (!r) return null;
  const s = r.seg;
  const l = segLength(s);
  const nl = l + delta;
  if (nl <= 1e-9 * Math.max(1, l)) return null;
  let ns: PSeg;
  if (s.k === 'L') {
    const u = norm(sub(s.b, s.a));
    ns = L(s.a, add(s.a, mul(u, nl)));
  } else {
    const sw = (nl / s.r) * Math.sign(s.sw);
    if (Math.abs(sw) >= TAU - 1e-9) return null;
    ns = A(s.c, s.r, s.a0, sw);
    ns.a = { ...s.a };
  }
  return rebuild(e, end, r.segs, ns);
}

/** Resize an arc (or arc end segment) by a delta angle (radians). */
export function lengthenByAngle(e: Entity, end: End, dAng: number): Entity | null {
  const r = endSeg(e, end);
  if (!r || r.seg.k !== 'A') return null;
  return lengthenBy(e, end, dAng * r.seg.r);
}

/** Set the total length of the object (by changing its end segment). */
export function lengthenTo(e: Entity, end: End, total: number): Entity | null {
  const cur = entityLength(e);
  if (cur === null) return null;
  return lengthenBy(e, end, total - cur);
}

/** Dynamic: drag the end to (the projection of) point p. */
export function lengthenToPoint(e: Entity, end: End, p: Vec2): Entity | null {
  const r = endSeg(e, end);
  if (!r) return null;
  const s = r.seg;
  if (s.k === 'L') {
    const u = norm(sub(s.b, s.a));
    const t = dot(sub(p, s.a), u);
    if (t <= 1e-9) return null;
    return rebuild(e, end, r.segs, L(s.a, add(s.a, mul(u, t))));
  }
  const sg = s.sw >= 0 ? 1 : -1;
  const sw = normAngle(sg * (angleOf(s.c, p) - s.a0));
  if (sw <= 1e-9 || sw >= TAU - 1e-9) return null;
  const ns = A(s.c, s.r, s.a0, sg * sw);
  ns.a = { ...s.a };
  return rebuild(e, end, r.segs, ns);
}

/** Included angle of an arc entity in radians (for the measure report). */
export function arcAngle(e: Entity): number | null {
  if (e.type !== 'arc') return null;
  return normAngle(e.a1 - e.a0) || TAU;
}
