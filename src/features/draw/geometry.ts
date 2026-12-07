// Pure geometry helpers for the draw & annotation commands (no DOM access, unit tested).

import { type Curve, toCurves } from '../../core/entity-utils';
import {
  type Vec2,
  TAU,
  add,
  angleOf,
  arcSweep,
  bulgePoints,
  circleCircleIntersect,
  cross,
  dist,
  ellipsePoints,
  lerp,
  lineCircleIntersect,
  lineIntersect,
  mid,
  mul,
  norm,
  perp,
  polar,
  polygonArea,
  projectOnLine,
  rotate,
  sub,
} from '../../core/geom';
import { textAnchorOffset, textWidth } from '../../core/text-metrics';
import type { Entity, HAlign, MTextEnt, TextEnt, VAlign } from '../../core/types';

/** Normalize an angle to (-PI, PI]. */
export function signedAngle(a: number): number {
  let r = (((a + Math.PI) % TAU) + TAU) % TAU - Math.PI;
  if (r <= -Math.PI) r += TAU;
  return r;
}

// ------------------------------------------------------------------ circles / arcs

/** Circle through three points (null when collinear / coincident). */
export function circle3P(a: Vec2, b: Vec2, c: Vec2): { c: Vec2; r: number } | null {
  const bx = b.x - a.x;
  const by = b.y - a.y;
  const cx = c.x - a.x;
  const cy = c.y - a.y;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  if (b2 < 1e-24 || c2 < 1e-24) return null;
  const d = 2 * (bx * cy - by * cx);
  if (Math.abs(d) <= 1e-9 * 2 * Math.sqrt(b2 * c2)) return null;
  const ux = (cy * b2 - by * c2) / d;
  const uy = (bx * c2 - cx * b2) / d;
  return { c: { x: a.x + ux, y: a.y + uy }, r: Math.hypot(ux, uy) };
}

/** Arc through 3 points, returned as a CCW arc (a0 -> a1). */
export function arc3P(p1: Vec2, p2: Vec2, p3: Vec2): { c: Vec2; r: number; a0: number; a1: number } | null {
  const circ = circle3P(p1, p2, p3);
  if (!circ) return null;
  const ccw = cross(sub(p2, p1), sub(p3, p2)) > 0;
  const A = angleOf(circ.c, p1);
  const B = angleOf(circ.c, p3);
  return ccw ? { c: circ.c, r: circ.r, a0: A, a1: B } : { c: circ.c, r: circ.r, a0: B, a1: A };
}

/** Polyline bulge for the segment p1 -> p3 passing through p2 (0 when collinear). */
export function bulge3P(p1: Vec2, p2: Vec2, p3: Vec2): number {
  const a = arc3P(p1, p2, p3);
  if (!a) return 0;
  const sweep = arcSweep(a.a0, a.a1);
  const ccw = cross(sub(p2, p1), sub(p3, p2)) > 0;
  return (ccw ? 1 : -1) * Math.tan(sweep / 4);
}

/** Bulge of a tangent arc that starts at `start` heading `tangent` (radians) and ends at `end`. */
export function tangentBulge(start: Vec2, tangent: number, end: Vec2): number {
  const chord = angleOf(start, end);
  let d = signedAngle(chord - tangent);
  const lim = Math.PI - 1e-6;
  d = Math.max(-lim, Math.min(lim, d));
  // sweep = 2d ; bulge = tan(sweep / 4)
  return Math.tan(d / 2);
}

/** Tangent direction at the end of a (possibly curved) polyline segment. */
export function segmentEndTangent(start: Vec2, end: Vec2, bulge: number): number {
  return angleOf(start, end) + 2 * Math.atan(bulge);
}

/** CCW arc from start point with a given center and an end direction point. */
export function arcCenterStartEnd(c: Vec2, start: Vec2, endDir: Vec2): { c: Vec2; r: number; a0: number; a1: number } {
  return { c, r: dist(c, start), a0: angleOf(c, start), a1: angleOf(c, endDir) };
}

/**
 * Arc from start point with a center and an included angle (radians, + = CCW).
 * Returned as a CCW arc.
 */
export function arcCenterStartAngle(c: Vec2, start: Vec2, included: number): { c: Vec2; r: number; a0: number; a1: number } {
  const r = dist(c, start);
  const a = angleOf(c, start);
  return included >= 0 ? { c, r, a0: a, a1: a + included } : { c, r, a0: a + included, a1: a };
}

/** Arc from start to end with radius r (positive = minor arc CCW from start to end). */
export function arcStartEndRadius(s: Vec2, e: Vec2, r: number): { c: Vec2; r: number; a0: number; a1: number } | null {
  const chord = dist(s, e);
  const R = Math.abs(r);
  if (chord < 1e-12 || R < chord / 2 - 1e-12) return null;
  const h = Math.sqrt(Math.max(0, R * R - (chord * chord) / 4));
  const m = mid(s, e);
  const n = perp(norm(sub(e, s))); // left normal
  // CCW minor arc from s to e has its center on the left of s->e; negative r = major arc
  const c = add(m, mul(n, r >= 0 ? h : -h));
  return { c, r: R, a0: angleOf(c, s), a1: angleOf(c, e) };
}

/** Arc from start to end with an included angle (radians, + = CCW). Returned CCW. */
export function arcStartEndAngle(s: Vec2, e: Vec2, included: number): { c: Vec2; r: number; a0: number; a1: number } | null {
  const sweep = Math.abs(included);
  if (sweep < 1e-9 || sweep >= TAU - 1e-9) return null;
  const chord = dist(s, e);
  if (chord < 1e-12) return null;
  const R = chord / (2 * Math.sin(sweep / 2));
  const h = R * Math.cos(sweep / 2); // signed: negative for sweep > PI
  const m = mid(s, e);
  const n = perp(norm(sub(e, s)));
  const ccw = included > 0;
  const c = add(m, mul(n, ccw ? h : -h));
  const A = angleOf(c, s);
  const B = angleOf(c, e);
  return ccw ? { c, r: Math.abs(R), a0: A, a1: B } : { c, r: Math.abs(R), a0: B, a1: A };
}

// ------------------------------------------------------------------ TTR circle

export type TanObj = { k: 'line'; a: Vec2; b: Vec2 } | { k: 'circle'; c: Vec2; r: number };

function offsets(o: TanObj, r: number): TanObj[] {
  if (o.k === 'line') {
    const n = mul(perp(norm(sub(o.b, o.a))), r);
    return [
      { k: 'line', a: add(o.a, n), b: add(o.b, n) },
      { k: 'line', a: sub(o.a, n), b: sub(o.b, n) },
    ];
  }
  const res: TanObj[] = [{ k: 'circle', c: o.c, r: o.r + r }];
  if (Math.abs(o.r - r) > 1e-12) res.push({ k: 'circle', c: o.c, r: Math.abs(o.r - r) });
  return res;
}

function intersectObjs(a: TanObj, b: TanObj): Vec2[] {
  if (a.k === 'line' && b.k === 'line') {
    const r = lineIntersect(a.a, a.b, b.a, b.b);
    return r ? [r.pt] : [];
  }
  if (a.k === 'line' && b.k === 'circle') return lineCircleIntersect(a.a, a.b, b.c, b.r).map((x) => x.pt);
  if (a.k === 'circle' && b.k === 'line') return lineCircleIntersect(b.a, b.b, a.c, a.r).map((x) => x.pt);
  if (a.k === 'circle' && b.k === 'circle') return circleCircleIntersect(a.c, a.r, b.c, b.r);
  return [];
}

/** Point where a circle centered at c touches object o. */
export function tangentPoint(o: TanObj, c: Vec2): Vec2 {
  if (o.k === 'line') return projectOnLine(c, o.a, o.b).pt;
  const d = dist(c, o.c);
  if (d < 1e-12) return polar(o.c, 0, o.r);
  return add(o.c, mul(sub(c, o.c), o.r / d));
}

/** All centers of circles of radius r tangent to both objects. */
export function ttrCenters(o1: TanObj, o2: TanObj, r: number): Vec2[] {
  const res: Vec2[] = [];
  for (const a of offsets(o1, r)) for (const b of offsets(o2, r)) res.push(...intersectObjs(a, b));
  return res;
}

/** Tangent-tangent-radius circle: the solution whose tangent points are closest to the picks. */
export function solveTTR(o1: TanObj, pick1: Vec2, o2: TanObj, pick2: Vec2, r: number): { c: Vec2; r: number } | null {
  if (!(r > 0)) return null;
  let best: Vec2 | null = null;
  let bestD = Infinity;
  for (const c of ttrCenters(o1, o2, r)) {
    const d = dist(tangentPoint(o1, c), pick1) + dist(tangentPoint(o2, c), pick2);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best ? { c: best, r } : null;
}

/** Tangent object (line or circle) of an entity nearest to a pick point. */
export function tanObjFromEntity(e: Entity, pick: Vec2): TanObj | null {
  if (e.type === 'circle' || e.type === 'arc') return { k: 'circle', c: e.c, r: e.r };
  const curves: Curve[] = toCurves(e);
  let best: TanObj | null = null;
  let bestD = Infinity;
  for (const cv of curves) {
    let d: number;
    let o: TanObj;
    if (cv.k === 'seg') {
      const t = projectOnLine(pick, cv.a, cv.b).t;
      const q = lerp(cv.a, cv.b, Math.max(0, Math.min(1, t)));
      d = dist(q, pick);
      o = { k: 'line', a: cv.a, b: cv.b };
    } else {
      d = Math.abs(dist(pick, cv.c) - cv.r);
      o = { k: 'circle', c: cv.c, r: cv.r };
    }
    if (d < bestD) {
      bestD = d;
      best = o;
    }
  }
  return best;
}

// ------------------------------------------------------------------ polygons

/** Regular polygon with a vertex at `vertex` (inscribed in the circle through it). */
export function polygonInscribed(c: Vec2, vertex: Vec2, n: number): Vec2[] {
  const R = dist(c, vertex);
  const a0 = angleOf(c, vertex);
  const pts: Vec2[] = [];
  for (let i = 0; i < n; i++) pts.push(polar(c, a0 + (i * TAU) / n, R));
  return pts;
}

/** Regular polygon whose edge midpoint lies at `edgeMid` (circumscribed about the circle through it). */
export function polygonCircumscribed(c: Vec2, edgeMid: Vec2, n: number): Vec2[] {
  const apothem = dist(c, edgeMid);
  const R = apothem / Math.cos(Math.PI / n);
  const a0 = angleOf(c, edgeMid) + Math.PI / n;
  const pts: Vec2[] = [];
  for (let i = 0; i < n; i++) pts.push(polar(c, a0 + (i * TAU) / n, R));
  return pts;
}

/** Regular polygon built CCW on edge p1 -> p2 (polygon lies to the left of the edge). */
export function polygonFromEdge(p1: Vec2, p2: Vec2, n: number): Vec2[] {
  const s = dist(p1, p2);
  if (s < 1e-12) return [];
  const apothem = s / (2 * Math.tan(Math.PI / n));
  const c = add(mid(p1, p2), mul(perp(norm(sub(p2, p1))), apothem));
  const pts: Vec2[] = [];
  for (let i = 0; i < n; i++) pts.push(rotate(p1, (i * TAU) / n, c));
  pts[1] = { ...p2 };
  return pts;
}

/** Rectangle corners from two opposite corners, optionally rotated about the first corner. */
export function rectCorners(p1: Vec2, p2: Vec2, rot = 0): Vec2[] {
  const d = rotate(sub(p2, p1), -rot);
  return [p1, add(p1, rotate({ x: d.x, y: 0 }, rot)), add(p1, rotate(d, rot)), add(p1, rotate({ x: 0, y: d.y }, rot))];
}

export function ensureCCW(pts: Vec2[]): Vec2[] {
  return polygonArea(pts) < 0 ? [...pts].reverse() : [...pts];
}

/** Round the corners of a closed polygon with radius r. Returns polyline vertices and bulges. */
export function filletPolygon(poly: Vec2[], r: number): { pts: Vec2[]; bulges: number[] } {
  const n = poly.length;
  if (!(r > 0) || n < 3) return { pts: [...poly], bulges: poly.map(() => 0) };
  const pts: Vec2[] = [];
  const bulges: number[] = [];
  for (let i = 0; i < n; i++) {
    const prev = poly[(i - 1 + n) % n];
    const cur = poly[i];
    const next = poly[(i + 1) % n];
    const d1 = norm(sub(cur, prev));
    const d2 = norm(sub(next, cur));
    const turn = signedAngle(Math.atan2(d2.y, d2.x) - Math.atan2(d1.y, d1.x));
    if (Math.abs(turn) < 1e-9) {
      pts.push(cur);
      bulges.push(0);
      continue;
    }
    let t = r * Math.tan(Math.abs(turn) / 2);
    t = Math.min(t, dist(prev, cur) / 2, dist(cur, next) / 2);
    pts.push(sub(cur, mul(d1, t)), add(cur, mul(d2, t)));
    bulges.push(Math.tan(turn / 4), 0);
  }
  return { pts, bulges };
}

// ------------------------------------------------------------------ ellipse

/** Ellipse from center, an axis endpoint and the other half-axis length (normalized so rx >= ry). */
export function ellipseFromAxis(c: Vec2, axisPt: Vec2, other: number): { c: Vec2; rx: number; ry: number; rot: number } {
  let rx = dist(c, axisPt);
  let ry = Math.abs(other);
  let rot = angleOf(c, axisPt);
  if (ry > rx) {
    [rx, ry] = [ry, rx];
    rot += Math.PI / 2;
  }
  rot = signedAngle(rot);
  return { c, rx, ry, rot };
}

export function ellipseOutline(e: { c: Vec2; rx: number; ry: number; rot: number }, n = 72): Vec2[] {
  const pts = ellipsePoints(e.c, e.rx, e.ry, e.rot, 0, TAU, n);
  pts.pop();
  return pts;
}

// ------------------------------------------------------------------ spline

function dedupe(pts: Vec2[], eps = 1e-9): Vec2[] {
  const out: Vec2[] = [];
  for (const p of pts) if (!out.length || dist(out[out.length - 1], p) > eps) out.push(p);
  return out;
}

/**
 * Centripetal Catmull-Rom spline through fit points, tessellated into a polyline.
 * Closed splines wrap around; open splines use reflected end tangents.
 */
export function catmullRom(input: Vec2[], closed: boolean, segsPerSpan = 16): Vec2[] {
  let P = dedupe(input);
  if (closed && P.length > 2 && dist(P[0], P[P.length - 1]) < 1e-9) P = P.slice(0, -1);
  const n = P.length;
  if (n < 2) return [...P];
  if (n === 2) return closed ? [...P] : [...P];
  const get = (i: number): Vec2 => {
    if (closed) return P[((i % n) + n) % n];
    if (i < 0) return sub(mul(P[0], 2), P[1]);
    if (i >= n) return sub(mul(P[n - 1], 2), P[n - 2]);
    return P[i];
  };
  const out: Vec2[] = [];
  const spans = closed ? n : n - 1;
  const knot = (a: Vec2, b: Vec2) => Math.max(1e-6, Math.sqrt(dist(a, b)));
  for (let i = 0; i < spans; i++) {
    const p0 = get(i - 1);
    const p1 = get(i);
    const p2 = get(i + 1);
    const p3 = get(i + 2);
    const t0 = 0;
    const t1 = t0 + knot(p0, p1);
    const t2 = t1 + knot(p1, p2);
    const t3 = t2 + knot(p2, p3);
    for (let j = 0; j < segsPerSpan; j++) {
      const t = t1 + ((t2 - t1) * j) / segsPerSpan;
      const A1 = add(mul(p0, (t1 - t) / (t1 - t0)), mul(p1, (t - t0) / (t1 - t0)));
      const A2 = add(mul(p1, (t2 - t) / (t2 - t1)), mul(p2, (t - t1) / (t2 - t1)));
      const A3 = add(mul(p2, (t3 - t) / (t3 - t2)), mul(p3, (t - t2) / (t3 - t2)));
      const B1 = add(mul(A1, (t2 - t) / (t2 - t0)), mul(A2, (t - t0) / (t2 - t0)));
      const B2 = add(mul(A2, (t3 - t) / (t3 - t1)), mul(A3, (t - t1) / (t3 - t1)));
      const C = add(mul(B1, (t2 - t) / (t2 - t1)), mul(B2, (t - t1) / (t2 - t1)));
      out.push(j === 0 ? { ...p1 } : C);
    }
  }
  if (!closed) out.push({ ...P[n - 1] });
  return out;
}

// ------------------------------------------------------------------ polylines

/** Tessellate a polyline with bulges into points (closed: last point not repeated). */
export function polyPoints(pts: Vec2[], bulges: number[] | undefined, closed: boolean): Vec2[] {
  const n = pts.length;
  if (n < 2) return [...pts];
  const out: Vec2[] = [pts[0]];
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const bu = bulges?.[i] ?? 0;
    if (Math.abs(bu) > 1e-9) out.push(...bulgePoints(a, b, bu).slice(1));
    else out.push(b);
  }
  if (closed) out.pop();
  return out;
}

// ------------------------------------------------------------------ paths

/** Total length of a path. */
export function pathLength(P: Vec2[], closed: boolean): number {
  let l = 0;
  for (let i = 1; i < P.length; i++) l += dist(P[i - 1], P[i]);
  if (closed && P.length > 2) l += dist(P[P.length - 1], P[0]);
  return l;
}

/** Point at arc length s along an open path. */
function pointAlong(P: Vec2[], s: number): Vec2 {
  let acc = 0;
  for (let i = 1; i < P.length; i++) {
    const l = dist(P[i - 1], P[i]);
    if (acc + l >= s) return lerp(P[i - 1], P[i], l < 1e-15 ? 0 : (s - acc) / l);
    acc += l;
  }
  return { ...P[P.length - 1] };
}

/** k points evenly spaced along an open path, from its start (inclusive) to its end (exclusive). */
export function samplePath(P: Vec2[], k: number): Vec2[] {
  const L = pathLength(P, false);
  const out: Vec2[] = [];
  for (let j = 0; j < k; j++) out.push(pointAlong(P, (L * j) / k));
  return out;
}

/** Vertices where a path turns sharply (open paths always include both ends). */
export function cornerIndices(P: Vec2[], closed: boolean, minTurn = (35 * Math.PI) / 180): number[] {
  const n = P.length;
  const res: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) {
      res.push(i);
      continue;
    }
    const a = P[(i - 1 + n) % n];
    const b = P[i];
    const c = P[(i + 1) % n];
    const turn = Math.abs(signedAngle(angleOf(b, c) - angleOf(a, b)));
    if (turn > minTurn) res.push(i);
  }
  return res;
}

/** Geometric path of a curve-like entity (tessellated), or null for other entity types. */
export function entityToPath(e: Entity): { pts: Vec2[]; closed: boolean } | null {
  switch (e.type) {
    case 'line':
      return { pts: [e.p1, e.p2], closed: false };
    case 'polyline':
      return e.pts.length >= 2 ? { pts: polyPoints(e.pts, e.bulges, e.closed), closed: e.closed } : null;
    case 'circle':
      return { pts: ellipseOutline({ c: e.c, rx: e.r, ry: e.r, rot: 0 }, 96), closed: true };
    case 'arc': {
      const sweep = arcSweep(e.a0, e.a1);
      const n = Math.max(4, Math.ceil(sweep / (Math.PI / 48)));
      const pts: Vec2[] = [];
      for (let i = 0; i <= n; i++) pts.push(polar(e.c, e.a0 + (sweep * i) / n, e.r));
      return { pts, closed: false };
    }
    case 'ellipse': {
      const full = Math.abs(arcSweep(e.a0, e.a1) - TAU) < 1e-9;
      if (full) return { pts: ellipseOutline(e, 96), closed: true };
      return { pts: ellipsePoints(e.c, e.rx, e.ry, e.rot, e.a0, e.a1, 96), closed: false };
    }
    case 'wipeout':
      return e.pts.length >= 3 ? { pts: [...e.pts], closed: true } : null;
    default:
      return null;
  }
}

// ------------------------------------------------------------------ revision cloud

/** Default bulge of a cloud arc (sweep ~ 120 degrees). */
export const CLOUD_BULGE = Math.tan((120 * Math.PI) / 180 / 4);

/**
 * Turn a path into a revision cloud: points spaced ~arcLen along the path joined by arcs
 * that bulge outward (closed paths are normalized CCW so positive bulges face out).
 * Sharp corners of the path are kept as cloud vertices; smooth (tessellated) runs are
 * resampled by arc length so a circle gives evenly sized scallops.
 */
export function cloudFromPath(path: Vec2[], closed: boolean, arcLen: number, opts: { reverse?: boolean; bulge?: number } = {}): { pts: Vec2[]; bulges: number[] } {
  let P = dedupe(path);
  if (closed && P.length > 2 && dist(P[0], P[P.length - 1]) < 1e-9) P = P.slice(0, -1);
  if (P.length < 2) return { pts: P, bulges: [] };
  if (closed && P.length < 3) closed = false;
  if (closed) P = ensureCCW(P);
  if (opts.reverse) P = [...P].reverse();
  const L = Math.max(arcLen, 1e-12);
  const n = P.length;
  const out: Vec2[] = [];
  const corners = cornerIndices(P, closed);
  if (closed && !corners.length) {
    // smooth closed loop: uniform spacing around the whole loop
    const loop = [...P, P[0]];
    const k = Math.max(3, Math.round(pathLength(loop, false) / L));
    out.push(...samplePath(loop, k));
  } else {
    const runs = closed ? corners.length : corners.length - 1;
    for (let r = 0; r < runs; r++) {
      const i0 = corners[r];
      const i1 = corners[(r + 1) % corners.length];
      const run: Vec2[] = [];
      for (let i = i0; ; i = (i + 1) % n) {
        run.push(P[i]);
        if (i === i1 && run.length > 1) break;
        if (run.length > n + 1) break;
      }
      const k = Math.max(1, Math.round(pathLength(run, false) / L));
      out.push(...samplePath(run, k));
    }
    if (!closed) out.push({ ...P[n - 1] });
  }
  const bu = opts.bulge ?? CLOUD_BULGE;
  const bulges = out.map((_, i) => (closed || i < out.length - 1 ? bu : 0));
  return { pts: out, bulges };
}

// ------------------------------------------------------------------ text justification

export const JUSTIFY_OPTIONS = ['Left', 'Center', 'Right', 'Middle', 'TL', 'TC', 'TR', 'ML', 'MC', 'MR', 'BL', 'BC', 'BR'];

export function justifyToAlign(kw: string): { align: HAlign; valign: VAlign } {
  switch (kw.toUpperCase()) {
    case 'CENTER':
    case 'C':
      return { align: 'center', valign: 'baseline' };
    case 'RIGHT':
    case 'R':
      return { align: 'right', valign: 'baseline' };
    case 'MIDDLE':
    case 'M':
      return { align: 'center', valign: 'middle' };
    case 'TL':
      return { align: 'left', valign: 'top' };
    case 'TC':
      return { align: 'center', valign: 'top' };
    case 'TR':
      return { align: 'right', valign: 'top' };
    case 'ML':
      return { align: 'left', valign: 'middle' };
    case 'MC':
      return { align: 'center', valign: 'middle' };
    case 'MR':
      return { align: 'right', valign: 'middle' };
    case 'BL':
      return { align: 'left', valign: 'bottom' };
    case 'BC':
      return { align: 'center', valign: 'bottom' };
    case 'BR':
      return { align: 'right', valign: 'bottom' };
    default:
      return { align: 'left', valign: 'baseline' };
  }
}

export function alignToJustify(align: HAlign, valign: VAlign): string {
  if (valign === 'baseline') return align === 'left' ? 'Left' : align === 'center' ? 'Center' : 'Right';
  const row = valign === 'top' ? 'T' : valign === 'middle' ? 'M' : 'B';
  const col = align === 'left' ? 'L' : align === 'center' ? 'C' : 'R';
  return row + col;
}

/** MText attachment (1..9 = TL..BR) for a justification keyword. */
export function justifyToAttach(kw: string): number {
  const { align, valign } = justifyToAlign(kw);
  const col = align === 'left' ? 1 : align === 'center' ? 2 : 3;
  const row = valign === 'top' ? 0 : valign === 'middle' ? 1 : 2;
  return row * 3 + col;
}

export function attachToJustify(attach: number): string {
  return ['TL', 'TC', 'TR', 'ML', 'MC', 'MR', 'BL', 'BC', 'BR'][Math.max(1, Math.min(9, attach || 1)) - 1];
}

export const LINE_SPACING = 5 / 3;

/** Baseline-left start of a single-line text (world). */
export function textStart(e: Pick<TextEnt, 'p' | 'text' | 'height' | 'rot' | 'align' | 'valign' | 'font' | 'widthFactor'>): Vec2 {
  const w = textWidth(e.text, e.height, e.font, e.widthFactor ?? 1);
  const { dx, dy } = textAnchorOffset(w, e.height, e.align, e.valign);
  return add(e.p, rotate({ x: dx, y: dy }, e.rot));
}

/** Change the justification of a text without moving it. */
export function realignText(e: TextEnt, align: HAlign, valign: VAlign): TextEnt {
  const start = textStart(e);
  const w = textWidth(e.text, e.height, e.font, e.widthFactor ?? 1);
  const { dx, dy } = textAnchorOffset(w, e.height, align, valign);
  return { ...e, align, valign, p: sub(start, rotate({ x: dx, y: dy }, e.rot)) };
}

/** Lines of an mtext after wrapping (same rules as the renderer). */
export function mtextLines(e: Pick<MTextEnt, 'text' | 'width' | 'height' | 'font'>): string[] {
  const lines: string[] = [];
  for (const para of e.text.split(/\r?\n/)) {
    if (!e.width || e.width <= 0) {
      lines.push(para);
      continue;
    }
    const words = para.split(/(\s+)/);
    let cur = '';
    for (const w of words) {
      const trial = cur + w;
      if (cur.trim() && textWidth(trial.trimEnd(), e.height, e.font) > e.width) {
        lines.push(cur.trimEnd());
        cur = w.trimStart();
      } else cur = trial;
    }
    lines.push(cur.trimEnd());
  }
  return lines;
}

/** Box size of an mtext (width, total height from top to last baseline). */
export function mtextBox(e: MTextEnt): { w: number; h: number; lines: string[] } {
  const lines = mtextLines(e);
  const lh = e.height * LINE_SPACING * (e.lineSpacing ?? 1);
  const w = e.width > 0 ? e.width : Math.max(0, ...lines.map((l) => textWidth(l, e.height, e.font)));
  return { w, h: e.height + (lines.length - 1) * lh, lines };
}

/** Local offset of the attachment point from the box's top-left corner. */
function attachOffset(attach: number, w: number, h: number): Vec2 {
  const a = Math.max(1, Math.min(9, attach || 1));
  const col = (a - 1) % 3;
  const row = Math.floor((a - 1) / 3);
  return { x: (col / 2) * w, y: -(row / 2) * h };
}

/** Top-left corner of the mtext box (world). */
export function mtextTopLeft(e: MTextEnt): Vec2 {
  const { w, h } = mtextBox(e);
  return sub(e.p, rotate(attachOffset(e.attach, w, h), e.rot));
}

/** Change the attachment of an mtext without moving its box. */
export function realignMText(e: MTextEnt, attach: number): MTextEnt {
  const { w, h } = mtextBox(e);
  const tl = sub(e.p, rotate(attachOffset(e.attach, w, h), e.rot));
  return { ...e, attach, p: add(tl, rotate(attachOffset(attach, w, h), e.rot)) };
}

/** Point of a text's box for a justification keyword (used as a fixed base when scaling). */
export function textJustifyPoint(e: TextEnt, kw: string): Vec2 {
  const { align, valign } = justifyToAlign(kw);
  return realignText(e, align, valign).p;
}

/** Scale a text/mtext height, keeping the given base point (or the insertion point) fixed. */
export function scaleTextEntity<T extends TextEnt | MTextEnt>(e: T, newH: number, baseKw: string | null): T {
  if (!(newH > 0) || !(e.height > 0)) return e;
  const k = newH / e.height;
  let base: Vec2;
  if (!baseKw || baseKw === 'Existing') base = e.p;
  else if (e.type === 'text') base = textJustifyPoint(e, baseKw);
  else base = realignMText(e, justifyToAttach(baseKw)).p;
  const scaled = { ...e, height: newH } as T;
  if (e.type === 'mtext' && e.width > 0) (scaled as MTextEnt).width = e.width * k;
  // insertion point moves so that `base` stays fixed: p' = base + k (p - base)
  scaled.p = add(base, mul(sub(e.p, base), k));
  return scaled;
}

// ------------------------------------------------------------------ dimensions

/** Horizontal or vertical linear dimension chosen by where the cursor is relative to the two points. */
export function linearDimKind(p1: Vec2, p2: Vec2, pos: Vec2): 'horizontal' | 'vertical' {
  const minX = Math.min(p1.x, p2.x);
  const maxX = Math.max(p1.x, p2.x);
  const minY = Math.min(p1.y, p2.y);
  const maxY = Math.max(p1.y, p2.y);
  const outX = pos.x < minX ? minX - pos.x : pos.x > maxX ? pos.x - maxX : 0;
  const outY = pos.y < minY ? minY - pos.y : pos.y > maxY ? pos.y - maxY : 0;
  if (outX === 0 && outY === 0) return maxX - minX >= maxY - minY ? 'horizontal' : 'vertical';
  return outY >= outX ? 'horizontal' : 'vertical';
}

/** Measured value of a dimension (same as the renderer). */
export function dimMeasurement(kind: 'aligned' | 'horizontal' | 'vertical', p1: Vec2, p2: Vec2): number {
  if (kind === 'horizontal') return Math.abs(p2.x - p1.x);
  if (kind === 'vertical') return Math.abs(p2.y - p1.y);
  return dist(p1, p2);
}

// ------------------------------------------------------------------ leaders

/**
 * Leader geometry: arrowhead -> landing, then a short horizontal dogleg toward the text.
 * Returns the vertices ordered from the text end to the arrowhead (so `arrows.end` marks the tip).
 */
export function leaderGeometry(
  pts: Vec2[],
  dogleg: number,
  gap: number,
): { path: Vec2[]; textPt: Vec2; attach: number } {
  const landing = pts[pts.length - 1];
  const prev = pts[pts.length - 2] ?? landing;
  const right = landing.x >= prev.x;
  const end = { x: landing.x + (right ? dogleg : -dogleg), y: landing.y };
  const path = [end, ...[...pts].reverse()];
  const textPt = { x: end.x + (right ? gap : -gap), y: end.y };
  return { path: dedupe(path), textPt, attach: right ? 4 : 6 };
}
