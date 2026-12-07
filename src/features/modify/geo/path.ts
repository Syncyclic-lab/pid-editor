// Path machinery shared by the modify tools: an entity's geometry as a chain of
// straight / circular segments with a continuous parameter (segment index + local t).
// Pure (no DOM) so it can be unit tested.

import type { Curve } from '../../../core/entity-utils';
import {
  type Vec2,
  TAU,
  angleInArc,
  angleOf,
  arcSweep,
  bulgeArc,
  circleCircleIntersect,
  cross,
  dist,
  dot,
  lerp,
  lineCircleIntersect,
  lineIntersect,
  norm,
  normAngle,
  polar,
  sub,
} from '../../../core/geom';
import type { Entity, NewEntity, PolylineEnt } from '../../../core/types';

export type LSeg = { k: 'L'; a: Vec2; b: Vec2 };
/** Circular arc from a to b: centre c, radius r, start angle a0, signed sweep sw (+ = CCW). */
export type ASeg = { k: 'A'; a: Vec2; b: Vec2; c: Vec2; r: number; a0: number; sw: number };
export type PSeg = LSeg | ASeg;

export interface Path {
  segs: PSeg[];
  closed: boolean;
}

/** Parameter tolerance. */
export const TEPS = 1e-9;

const cp = (p: Vec2): Vec2 => ({ x: p.x, y: p.y });

export function L(a: Vec2, b: Vec2): LSeg {
  return { k: 'L', a: cp(a), b: cp(b) };
}

export function A(c: Vec2, r: number, a0: number, sw: number): ASeg {
  return { k: 'A', a: polar(c, a0, r), b: polar(c, a0 + sw, r), c: cp(c), r, a0, sw };
}

/** Segment from a polyline vertex pair and bulge (tan(sweep/4), + = CCW). */
export function fromBulge(a: Vec2, b: Vec2, bulge: number): PSeg {
  if (Math.abs(bulge) < 1e-12 || dist(a, b) < 1e-14) return L(a, b);
  const arc = bulgeArc(a, b, bulge);
  return { k: 'A', a: cp(a), b: cp(b), c: arc.c, r: arc.r, a0: arc.a0, sw: 4 * Math.atan(bulge) };
}

export function segBulge(s: PSeg): number {
  return s.k === 'L' ? 0 : Math.tan(s.sw / 4);
}

export function segLength(s: PSeg): number {
  return s.k === 'L' ? dist(s.a, s.b) : s.r * Math.abs(s.sw);
}

export function segPoint(s: PSeg, t: number): Vec2 {
  if (t === 0) return cp(s.a);
  if (t === 1) return cp(s.b);
  if (s.k === 'L') return lerp(s.a, s.b, t);
  return polar(s.c, s.a0 + s.sw * t, s.r);
}

/** Unit tangent in the direction of travel. */
export function segTangent(s: PSeg, t: number): Vec2 {
  if (s.k === 'L') return norm(sub(s.b, s.a));
  const ang = s.a0 + s.sw * t;
  const sg = s.sw >= 0 ? 1 : -1;
  return { x: -Math.sin(ang) * sg, y: Math.cos(ang) * sg };
}

/** Local parameter of angle phi on arc segment s (may be <0 or >1 when outside). */
export function arcT(s: ASeg, phi: number): number {
  const d = s.sw >= 0 ? normAngle(phi - s.a0) : normAngle(s.a0 - phi);
  const asw = Math.abs(s.sw);
  if (asw < 1e-15) return 0;
  // just before the start (wrap-around) -> slightly negative
  if (d > asw && TAU - d < (d - asw)) return -(TAU - d) / asw;
  return d / asw;
}

export function subSeg(s: PSeg, t0: number, t1: number): PSeg {
  if (s.k === 'L') return L(segPoint(s, t0), segPoint(s, t1));
  const r = A(s.c, s.r, s.a0 + s.sw * t0, s.sw * (t1 - t0));
  if (t0 === 0) r.a = cp(s.a);
  if (t1 === 1) r.b = cp(s.b);
  return r;
}

export function reverseSeg(s: PSeg): PSeg {
  if (s.k === 'L') return L(s.b, s.a);
  return { k: 'A', a: cp(s.b), b: cp(s.a), c: cp(s.c), r: s.r, a0: s.a0 + s.sw, sw: -s.sw };
}

export function reversePath(p: Path): Path {
  return { segs: p.segs.map(reverseSeg).reverse(), closed: p.closed };
}

/** Signed angle wrapped into (-PI, PI]. */
export const wrapPI = (x: number): number => Math.atan2(Math.sin(x), Math.cos(x));

/** Arc segment from a to b about centre c, taking the shorter way round (|sweep| <= PI). */
export function shortArc(c: Vec2, a: Vec2, b: Vec2): ASeg {
  const a0 = angleOf(c, a);
  const sw = wrapPI(angleOf(c, b) - a0);
  const r = A(c, dist(c, a), a0, sw);
  r.a = cp(a);
  r.b = cp(b);
  return r;
}

/** Is the segment a full circle? */
export const isFullCircle = (s: PSeg): boolean => s.k === 'A' && Math.abs(Math.abs(s.sw) - TAU) < 1e-9;

export function pathLength(p: Path): number {
  let l = 0;
  for (const s of p.segs) l += segLength(s);
  return l;
}

// ------------------------------------------------------------------ entity <-> path

export function polylinePath(pl: PolylineEnt): Path {
  const n = pl.pts.length;
  const cnt = pl.closed ? n : n - 1;
  const segs: PSeg[] = [];
  for (let i = 0; i < cnt; i++) segs.push(fromBulge(pl.pts[i], pl.pts[(i + 1) % n], pl.bulges?.[i] ?? 0));
  return { segs, closed: pl.closed && segs.length >= 2 };
}

/** Geometry of line / arc / circle / polyline entities as a path (null for other types). */
export function entityToPath(e: Entity | NewEntity): Path | null {
  switch (e.type) {
    case 'line':
      return { segs: [L(e.p1, e.p2)], closed: false };
    case 'arc':
      return { segs: [A(e.c, e.r, e.a0, arcSweep(e.a0, e.a1))], closed: false };
    case 'circle':
      return { segs: [A(e.c, e.r, 0, TAU)], closed: true };
    case 'polyline':
      return e.pts.length >= 2 ? polylinePath(e as PolylineEnt) : null;
    default:
      return null;
  }
}

/** Polyline vertex data for a chain of segments. */
export function segsToPolyData(segs: PSeg[], closed: boolean): { pts: Vec2[]; bulges: number[] } {
  const pts: Vec2[] = segs.length ? [cp(segs[0].a)] : [];
  const bulges: number[] = [];
  for (const s of segs) {
    pts.push(cp(s.b));
    bulges.push(segBulge(s));
  }
  if (closed && pts.length > 1) pts.pop();
  else bulges.push(0);
  return { pts, bulges };
}

/** Strip id/z (to create new entities from a template). */
export function stripId<T extends object>(e: T): T {
  const c = structuredClone(e) as any;
  delete c.id;
  delete c.z;
  return c;
}

/**
 * Turn a chain of segments into an entity of the template's kind
 * (line -> line, arc/circle -> arc, polyline -> polyline). Keeps the template's properties.
 */
export function segsToEntity(segs: PSeg[], template: Entity | NewEntity, closed = false): NewEntity | null {
  if (!segs.length) return null;
  const base = stripId(template) as any;
  const kind = template.type;
  if (kind === 'line' && segs.length === 1 && segs[0].k === 'L') {
    return { ...base, p1: cp(segs[0].a), p2: cp(segs[0].b) };
  }
  if ((kind === 'arc' || kind === 'circle') && segs.every((s) => s.k === 'A')) {
    const f = segs[0] as ASeg;
    let sw = 0;
    for (const s of segs) sw += (s as ASeg).sw;
    const props = { ...base };
    delete props.c;
    delete props.r;
    delete props.a0;
    delete props.a1;
    if (Math.abs(Math.abs(sw) - TAU) < 1e-9) return { ...props, type: 'circle', c: cp(f.c), r: f.r };
    const a0 = sw >= 0 ? f.a0 : f.a0 + sw;
    return { ...props, type: 'arc', c: cp(f.c), r: f.r, a0: normAngle(a0), a1: normAngle(a0 + Math.abs(sw)) };
  }
  // polyline (also when a line/arc result can't be expressed as its own type)
  const { pts, bulges } = segsToPolyData(segs, closed);
  const pl: any = kind === 'polyline' ? { ...base } : pickProps(base);
  pl.type = 'polyline';
  pl.pts = pts;
  pl.closed = closed;
  if (bulges.some((b) => Math.abs(b) > 1e-12)) pl.bulges = bulges;
  else delete pl.bulges;
  return pl as NewEntity;
}

/** Common (non-geometric) entity properties. */
export function pickProps(e: any): any {
  const o: any = { type: e.type, layer: e.layer };
  for (const k of ['color', 'linetype', 'lineweight', 'ltscale', 'data']) if (e[k] !== undefined) o[k] = structuredClone(e[k]);
  return o;
}

// ------------------------------------------------------------------ path parameter helpers

/** Number of segments (parameter domain is [0, n]). */
export const pathN = (p: Path): number => p.segs.length;

function snapInt(x: number): number {
  const r = Math.round(x);
  return Math.abs(x - r) < 1e-9 ? r : x;
}

/** Wrap a parameter into [0, n) for closed paths, clamp into [0, n] for open ones. */
export function normT(p: Path, T: number): number {
  const n = p.segs.length;
  if (p.closed) {
    T = ((T % n) + n) % n;
    if (n - T < 1e-12) T = 0;
    return T;
  }
  return Math.max(0, Math.min(n, T));
}

export function pathPoint(p: Path, T: number): Vec2 {
  const n = p.segs.length;
  T = snapInt(p.closed ? normT(p, T) : Math.max(0, Math.min(n, T)));
  const i = Math.min(n - 1, Math.floor(T));
  return segPoint(p.segs[i], T - i);
}

export function pathTangent(p: Path, T: number): Vec2 {
  const n = p.segs.length;
  T = snapInt(p.closed ? normT(p, T) : Math.max(0, Math.min(n, T)));
  const i = Math.min(n - 1, Math.floor(T));
  return segTangent(p.segs[i], T - i);
}

/**
 * Sub-chain between parameters T0 < T1. For closed paths T1 may exceed n (wraps around).
 */
export function pathSub(p: Path, T0: number, T1: number): PSeg[] {
  const n = p.segs.length;
  T0 = snapInt(T0);
  T1 = snapInt(T1);
  const out: PSeg[] = [];
  if (!n || T1 - T0 < 1e-12) return out;
  let T = T0;
  let guard = 0;
  while (T < T1 - 1e-12 && guard++ < 4 * n + 4) {
    const i = Math.floor(T + 1e-12);
    const end = Math.min(i + 1, T1);
    const s = p.segs[((i % n) + n) % n];
    const t0 = Math.max(0, T - i);
    const t1 = Math.min(1, end - i);
    if (t1 - t0 > 1e-12) out.push(subSeg(s, t0 < 1e-12 ? 0 : t0, 1 - t1 < 1e-12 ? 1 : t1));
    T = end;
  }
  return out;
}

/** Closest parameter on a path to p. */
export function closestParam(p: Path, q: Vec2): { T: number; d: number; pt: Vec2 } {
  let best = { T: 0, d: Infinity, pt: q };
  p.segs.forEach((s, i) => {
    let t: number;
    if (s.k === 'L') {
      const ab = sub(s.b, s.a);
      const l2 = dot(ab, ab);
      t = l2 < 1e-24 ? 0 : Math.max(0, Math.min(1, dot(sub(q, s.a), ab) / l2));
    } else {
      t = dist(q, s.c) < 1e-14 ? 0 : arcT(s, angleOf(s.c, q));
      if (t < 0 || t > 1) t = dist(q, s.a) <= dist(q, s.b) ? 0 : 1;
    }
    const pt = segPoint(s, t);
    const d = dist(pt, q);
    if (d < best.d - 1e-12) best = { T: i + t, d, pt };
  });
  return best;
}

/** Arc length from the path start to parameter T. */
export function lengthAt(p: Path, T: number): number {
  let l = 0;
  const n = p.segs.length;
  for (let i = 0; i < n && i < T; i++) {
    const s = p.segs[i];
    const f = Math.min(1, T - i);
    l += segLength(s) * f;
  }
  return l;
}

/** Parameter at arc length s from the start. */
export function paramAtLength(p: Path, s: number): number {
  let acc = 0;
  const n = p.segs.length;
  for (let i = 0; i < n; i++) {
    const l = segLength(p.segs[i]);
    if (acc + l >= s - 1e-12) return i + (l < 1e-15 ? 0 : Math.max(0, Math.min(1, (s - acc) / l)));
    acc += l;
  }
  return n;
}

// ------------------------------------------------------------------ intersections

/** Is angle phi on the arc curve (with angular tolerance)? */
function onCurveArc(cv: Extract<Curve, { k: 'arc' }>, phi: number, angEps: number): boolean {
  return cv.full || angleInArc(phi, cv.a0, cv.a1, angEps);
}

/**
 * Local parameters on segment s (within [0, 1]) where it meets the curve cv
 * (within cv's extent).
 */
export function segCurveHits(s: PSeg, cv: Curve, eps = 1e-7): number[] {
  const res: number[] = [];
  const push = (t: number) => {
    if (t >= -eps && t <= 1 + eps) res.push(Math.max(0, Math.min(1, t)));
  };
  if (s.k === 'L') {
    if (cv.k === 'seg') {
      const r = lineIntersect(s.a, s.b, cv.a, cv.b);
      if (r && r.u >= -eps && r.u <= 1 + eps) push(r.t);
    } else {
      for (const h of lineCircleIntersect(s.a, s.b, cv.c, cv.r)) {
        const angEps = eps * 4 + 1e-9;
        if (onCurveArc(cv, angleOf(cv.c, h.pt), angEps)) push(h.t);
      }
    }
    return res;
  }
  // arc segment
  if (cv.k === 'seg') {
    for (const h of lineCircleIntersect(cv.a, cv.b, s.c, s.r)) {
      if (h.t < -eps || h.t > 1 + eps) continue;
      pushArc(s, angleOf(s.c, h.pt), push);
    }
  } else {
    for (const pt of circleCircleIntersect(s.c, s.r, cv.c, cv.r)) {
      if (!onCurveArc(cv, angleOf(cv.c, pt), eps * 4 + 1e-9)) continue;
      pushArc(s, angleOf(s.c, pt), push);
    }
  }
  return res;
}

function pushArc(s: ASeg, phi: number, push: (t: number) => void) {
  const t = arcT(s, phi);
  push(t);
  // full circles: angle 0 == angle 2PI
  if (Math.abs(Math.abs(s.sw) - TAU) < 1e-12 && t < 1e-9) push(1);
}

/** Sorted, de-duplicated path parameters where the path meets any of the curves. */
export function pathHits(p: Path, curves: Curve[], eps = 1e-7): number[] {
  const ts: number[] = [];
  p.segs.forEach((s, i) => {
    for (const cv of curves) for (const t of segCurveHits(s, cv, eps)) ts.push(i + t);
  });
  return uniqParams(p, ts);
}

export function uniqParams(p: Path, ts: number[]): number[] {
  const n = p.segs.length;
  const vals = ts.map((t) => (p.closed ? normT(p, t) : Math.max(0, Math.min(n, t)))).sort((a, b) => a - b);
  const out: number[] = [];
  for (const t of vals) {
    if (out.length && Math.abs(t - out[out.length - 1]) < 1e-7) continue;
    // also compare by position (vertex hits reported on two segments)
    if (out.length && dist(pathPoint(p, t), pathPoint(p, out[out.length - 1])) < 1e-9) continue;
    out.push(t);
  }
  if (p.closed && out.length > 1 && n - out[out.length - 1] + out[0] < 1e-7) out.pop();
  return out;
}

/** Distances (>0) along a ray from o in unit direction u to where it meets curve cv. */
export function rayHits(o: Vec2, u: Vec2, cv: Curve, eps = 1e-7): number[] {
  const far = { x: o.x + u.x, y: o.y + u.y };
  const res: number[] = [];
  if (cv.k === 'seg') {
    const r = lineIntersect(o, far, cv.a, cv.b);
    if (r && r.u >= -eps && r.u <= 1 + eps) res.push(r.t);
  } else {
    for (const h of lineCircleIntersect(o, far, cv.c, cv.r)) if (onCurveArc(cv, angleOf(cv.c, h.pt), eps * 4 + 1e-9)) res.push(h.t);
  }
  return res;
}

/** Angles on the full circle (c, r) where it meets curve cv. */
export function circleHitAngles(c: Vec2, r: number, cv: Curve, eps = 1e-7): number[] {
  const res: number[] = [];
  if (cv.k === 'seg') {
    for (const h of lineCircleIntersect(cv.a, cv.b, c, r)) if (h.t >= -eps && h.t <= 1 + eps) res.push(angleOf(c, h.pt));
  } else {
    for (const pt of circleCircleIntersect(c, r, cv.c, cv.r)) if (onCurveArc(cv, angleOf(cv.c, pt), eps * 4 + 1e-9)) res.push(angleOf(c, pt));
  }
  return res;
}

/** Signed side of q relative to the path near its closest point: +1 left, -1 right, 0 on. */
export function sideOf(p: Path, q: Vec2): number {
  const c = closestParam(p, q);
  if (c.d < 1e-12) return 0;
  const n = p.segs.length;
  // at a vertex: use the bisector of the two tangents to decide
  const T = c.T;
  let tan = pathTangent(p, T);
  const atVertex = Math.abs(T - Math.round(T)) < 1e-9;
  if (atVertex) {
    const i = Math.round(T);
    const hasPrev = p.closed || i > 0;
    const hasNext = p.closed || i < n;
    if (hasPrev && hasNext) {
      const t1 = segTangent(p.segs[(i - 1 + n) % n], 1);
      const t2 = segTangent(p.segs[i % n], 0);
      const turn = cross(t1, t2);
      const d = sub(q, c.pt);
      const s1 = cross(t1, d);
      const s2 = cross(t2, d);
      // convex side (outside of turn) when either says so
      if (turn > 0) return s1 > 0 && s2 > 0 ? 1 : -1;
      if (turn < 0) return s1 < 0 && s2 < 0 ? -1 : 1;
      tan = t2;
    }
  }
  const s = cross(tan, sub(q, c.pt));
  return s > 0 ? 1 : s < 0 ? -1 : 0;
}
