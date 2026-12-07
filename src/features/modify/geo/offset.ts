// OFFSET geometry: lines, arcs, circles, ellipses (approximate) and polylines with
// mitred joins for straight segments and concentric offsets for arc segments.

import {
  type Vec2,
  TAU,
  add,
  angleOf,
  circleCircleIntersect,
  cross,
  dist,
  dot,
  lineCircleIntersect,
  lineIntersect,
  mul,
  norm,
  perp,
  rotate,
  sub,
} from '../../../core/geom';
import type { Entity, NewEntity, PolylineEnt } from '../../../core/types';
import { A, type ASeg, L, type PSeg, type Path, closestParam, entityToPath, segLength, segsToPolyData, sideOf, stripId } from './path';

export const OFFSETTABLE = new Set(['line', 'arc', 'circle', 'ellipse', 'polyline']);

/** Shortest distance from p to the entity's geometry. */
export function distanceTo(e: Entity, p: Vec2): number {
  if (e.type === 'ellipse') {
    // sample
    let best = Infinity;
    const N = 720;
    for (let i = 0; i <= N; i++) {
      const t = (TAU * i) / N;
      const q = add(e.c, rotate({ x: e.rx * Math.cos(t), y: e.ry * Math.sin(t) }, e.rot));
      best = Math.min(best, dist(q, p));
    }
    return best;
  }
  const path = entityToPath(e);
  return path ? closestParam(path, p).d : Infinity;
}

/**
 * Offset e by distance d (> 0) towards the side of point `side`.
 * Returns the new entities or null if not possible (e.g. radius would become <= 0).
 */
export function offsetEntity(e: Entity, d: number, side: Vec2): NewEntity[] | null {
  if (!(d > 0)) return null;
  switch (e.type) {
    case 'line': {
      const dir = sub(e.p2, e.p1);
      if (Math.hypot(dir.x, dir.y) < 1e-12) return null;
      const s = cross(dir, sub(side, e.p1)) >= 0 ? 1 : -1;
      const off = mul(perp(norm(dir)), d * s);
      return [{ ...stripId(e), p1: add(e.p1, off), p2: add(e.p2, off) }];
    }
    case 'circle':
    case 'arc': {
      const inside = dist(side, e.c) < e.r;
      const r = inside ? e.r - d : e.r + d;
      if (r <= 1e-12) return null;
      return [{ ...stripId(e), r } as NewEntity];
    }
    case 'ellipse': {
      const loc = rotate(sub(side, e.c), -e.rot);
      const inside = (loc.x / e.rx) ** 2 + (loc.y / e.ry) ** 2 < 1;
      const rx = inside ? e.rx - d : e.rx + d;
      const ry = inside ? e.ry - d : e.ry + d;
      if (rx <= 1e-12 || ry <= 1e-12) return null;
      return [{ ...stripId(e), rx, ry }];
    }
    case 'polyline': {
      const path = entityToPath(e);
      if (!path) return null;
      const s = sideOf(path, side);
      if (!s) return null;
      const segs = offsetPath(path, d * s);
      if (!segs || !segs.length || !validOffset(path, segs, d)) return null;
      const { pts, bulges } = segsToPolyData(segs, path.closed);
      const r: any = { ...stripId(e), pts, closed: path.closed };
      if (bulges.some((b) => Math.abs(b) > 1e-12)) r.bulges = bulges;
      else delete r.bulges;
      return [r as PolylineEnt];
    }
  }
  return null;
}

/**
 * Global sanity check: every point of a correct offset lies at least |d| away from the
 * source path. Over-large offsets (collapsed / inverted shapes) fail this test.
 */
export function validOffset(src: Path, segs: PSeg[], d: number): boolean {
  const need = Math.abs(d) * (1 - 1e-6) - 1e-9;
  for (const s of segs) {
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const q = s.k === 'L' ? { x: s.a.x + (s.b.x - s.a.x) * t, y: s.a.y + (s.b.y - s.a.y) * t } : polarPt(s, t);
      if (closestParam(src, q).d < need) return false;
    }
  }
  return true;
}

function polarPt(s: ASeg, t: number): Vec2 {
  const a = s.a0 + s.sw * t;
  return { x: s.c.x + Math.cos(a) * s.r, y: s.c.y + Math.sin(a) * s.r };
}

/** Offset of a single segment by signed distance d (+ = left of travel). Null when it collapses. */
export function offsetSeg(s: PSeg, d: number): PSeg | null {
  if (s.k === 'L') {
    const dir = sub(s.b, s.a);
    if (Math.hypot(dir.x, dir.y) < 1e-12) return null;
    const off = mul(perp(norm(dir)), d);
    return L(add(s.a, off), add(s.b, off));
  }
  const r = s.r - Math.sign(s.sw) * d;
  if (r <= 1e-9 * Math.max(1, s.r)) return null;
  return A(s.c, r, s.a0, s.sw);
}

const wrapPI = (x: number) => Math.atan2(Math.sin(x), Math.cos(x));

/**
 * Re-cut a segment to new start/end points lying on its supporting line/circle.
 * Returns null when the segment collapses (its new end lies before its new start).
 */
export function recut(s: PSeg, a: Vec2, b: Vec2): PSeg | null {
  if (s.k === 'L') {
    const u = norm(sub(s.b, s.a));
    const len = dot(sub(b, a), u);
    if (len <= 1e-9 * Math.max(1, segLength(s))) return null;
    return L(a, b);
  }
  const sg = s.sw >= 0 ? 1 : -1;
  const asw = Math.abs(s.sw);
  const rel = (q: Vec2) => sg * (angleOf(s.c, q) - s.a0);
  // positions in "travel angle" from the original start; joins stay within PI of their end
  const ua = wrapPI(rel(a));
  const ub = asw + wrapPI(rel(b) - asw);
  const sweep = ub - ua;
  if (sweep <= 1e-9 || sweep >= TAU) return null;
  const r = A(s.c, s.r, s.a0 + sg * ua, sg * sweep);
  r.a = { ...a };
  r.b = { ...b };
  return r;
}

/** Join point of two consecutive offset segments (intersection of their supports nearest the gap). */
function joinPoint(s1: PSeg, s2: PSeg): Vec2 | null {
  if (dist(s1.b, s2.a) < 1e-9 * Math.max(1, Math.abs(s1.b.x) + Math.abs(s1.b.y))) return { x: (s1.b.x + s2.a.x) / 2, y: (s1.b.y + s2.a.y) / 2 };
  const ref = { x: (s1.b.x + s2.a.x) / 2, y: (s1.b.y + s2.a.y) / 2 };
  let cands: Vec2[] = [];
  if (s1.k === 'L' && s2.k === 'L') {
    const r = lineIntersect(s1.a, s1.b, s2.a, s2.b);
    if (r) cands = [r.pt];
  } else if (s1.k === 'L' && s2.k === 'A') {
    cands = lineCircleIntersect(s1.a, s1.b, s2.c, s2.r).map((h) => h.pt);
  } else if (s1.k === 'A' && s2.k === 'L') {
    cands = lineCircleIntersect(s2.a, s2.b, s1.c, s1.r).map((h) => h.pt);
  } else if (s1.k === 'A' && s2.k === 'A') {
    if (dist(s1.c, s2.c) < 1e-12 && Math.abs(s1.r - s2.r) < 1e-12) return ref;
    cands = circleCircleIntersect(s1.c, s1.r, (s2 as ASeg).c, (s2 as ASeg).r);
  }
  if (!cands.length) return null;
  cands.sort((p, q) => dist(p, ref) - dist(q, ref));
  return cands[0];
}

/**
 * Offset a path by signed distance d (+ = left of the direction of travel).
 * Returns the new segment chain (closed if the path is closed) or null.
 */
export function offsetPath(path: Path, d: number): PSeg[] | null {
  // drop zero-length segments
  const src = path.segs.filter((s) => segLength(s) > 1e-12);
  if (!src.length) return null;
  const closed = path.closed;
  // working list of (original segment, offset segment)
  let items = src.map((s) => ({ o: s, s: offsetSeg(s, d) })).filter((x) => x.s) as { o: PSeg; s: PSeg }[];
  for (let iter = 0; iter < src.length + 2; iter++) {
    if (!items.length) return null;
    const n = items.length;
    const res: (PSeg | null)[] = [];
    const extra: (PSeg | null)[] = new Array(n).fill(null); // connector after item i
    const starts: Vec2[] = items.map((it) => it.s.a);
    const ends: Vec2[] = items.map((it) => it.s.b);
    const joins = closed ? n : n - 1;
    for (let i = 0; i < joins; i++) {
      const a = items[i];
      const b = items[(i + 1) % n];
      const v = a.o.b;
      const j = joinPoint(a.s, b.s);
      if (j) {
        ends[i] = j;
        starts[(i + 1) % n] = j;
      } else {
        // no intersection: round the gap with an arc about the original vertex
        const p = a.s.b;
        const q = b.s.a;
        const a1 = angleOf(v, p);
        let sw = angleOf(v, q) - a1;
        sw = Math.atan2(Math.sin(sw), Math.cos(sw));
        const r = dist(v, p);
        if (r > 1e-12 && Math.abs(sw) > 1e-9) {
          const arc = A(v, r, a1, sw);
          arc.a = { ...p };
          arc.b = { ...q };
          extra[i] = arc;
        } else extra[i] = L(p, q);
      }
    }
    let collapsed = -1;
    for (let i = 0; i < n; i++) {
      const r = recut(items[i].s, starts[i], ends[i]);
      if (!r) {
        collapsed = i;
        break;
      }
      res.push(r);
    }
    if (collapsed >= 0) {
      if (n <= (closed ? 2 : 1)) return null;
      items = items.filter((_, i) => i !== collapsed);
      continue;
    }
    const out: PSeg[] = [];
    for (let i = 0; i < n; i++) {
      out.push(res[i]!);
      if (extra[i]) out.push(extra[i]!);
    }
    return out;
  }
  return null;
}
