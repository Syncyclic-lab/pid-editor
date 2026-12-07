// Bézier helpers: evaluation, adaptive flattening, and recognition of circular
// arcs (CAD PDFs draw circles as 4 cubic Béziers and arcs as 1..n Béziers).

import { type Vec2, TAU, lineIntersect, normAngle } from '../../core/geom';

export function cubicAt(p0: Vec2, c1: Vec2, c2: Vec2, p3: Vec2, t: number): Vec2 {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return { x: a * p0.x + b * c1.x + c * c2.x + d * p3.x, y: a * p0.y + b * c1.y + c * c2.y + d * p3.y };
}

function distToLine(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l = Math.hypot(dx, dy);
  if (l < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
  return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / l;
}

/** True when both control points lie on the chord (a straight "curve"). */
export function cubicIsStraight(p0: Vec2, c1: Vec2, c2: Vec2, p3: Vec2, tol: number): boolean {
  if (distToLine(c1, p0, p3) > tol || distToLine(c2, p0, p3) > tol) return false;
  // control points must also be within the segment span (no overshoot loops)
  const dx = p3.x - p0.x;
  const dy = p3.y - p0.y;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-18) return Math.hypot(c1.x - p0.x, c1.y - p0.y) <= tol && Math.hypot(c2.x - p0.x, c2.y - p0.y) <= tol;
  const t1 = ((c1.x - p0.x) * dx + (c1.y - p0.y) * dy) / l2;
  const t2 = ((c2.x - p0.x) * dx + (c2.y - p0.y) * dy) / l2;
  return t1 > -0.01 && t1 < 1.01 && t2 > -0.01 && t2 < 1.01;
}

/** Adaptive flattening of a cubic; appends points after p0 (p3 included). */
export function flattenCubic(p0: Vec2, c1: Vec2, c2: Vec2, p3: Vec2, tol: number, out: Vec2[], depth = 0) {
  const flat = distToLine(c1, p0, p3) <= tol && distToLine(c2, p0, p3) <= tol;
  if (flat || depth >= 9) {
    out.push(p3);
    return;
  }
  // de Casteljau split at t = 0.5
  const m01 = { x: (p0.x + c1.x) / 2, y: (p0.y + c1.y) / 2 };
  const m12 = { x: (c1.x + c2.x) / 2, y: (c1.y + c2.y) / 2 };
  const m23 = { x: (c2.x + p3.x) / 2, y: (c2.y + p3.y) / 2 };
  const a = { x: (m01.x + m12.x) / 2, y: (m01.y + m12.y) / 2 };
  const b = { x: (m12.x + m23.x) / 2, y: (m12.y + m23.y) / 2 };
  const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  flattenCubic(p0, m01, a, m, tol, out, depth + 1);
  flattenCubic(m, b, m23, p3, tol, out, depth + 1);
}

export interface ArcFit {
  c: Vec2;
  r: number;
  /** Signed sweep in radians (positive = CCW in the coordinate system of the points). */
  sweep: number;
}

/**
 * If the cubic is (within tol) a circular arc, return its center, radius and signed sweep.
 * tol is an absolute distance; a small relative tolerance is added for big radii.
 */
export function cubicToArc(p0: Vec2, c1: Vec2, c2: Vec2, p3: Vec2, tol: number): ArcFit | null {
  let t0 = { x: c1.x - p0.x, y: c1.y - p0.y };
  if (Math.hypot(t0.x, t0.y) < 1e-12) t0 = { x: c2.x - p0.x, y: c2.y - p0.y };
  let t1 = { x: p3.x - c2.x, y: p3.y - c2.y };
  if (Math.hypot(t1.x, t1.y) < 1e-12) t1 = { x: p3.x - c1.x, y: p3.y - c1.y };
  const l0 = Math.hypot(t0.x, t0.y);
  const l1 = Math.hypot(t1.x, t1.y);
  const chord = Math.hypot(p3.x - p0.x, p3.y - p0.y);
  if (l0 < 1e-12 || l1 < 1e-12 || chord < 1e-9) return null;
  // Center = intersection of the normals at both ends.
  const n0 = { x: -t0.y, y: t0.x };
  const n1 = { x: -t1.y, y: t1.x };
  const hit = lineIntersect(p0, { x: p0.x + n0.x, y: p0.y + n0.y }, p3, { x: p3.x + n1.x, y: p3.y + n1.y });
  let c: Vec2;
  if (hit) c = hit.pt;
  else {
    // parallel normals: possible half circle (tangents anti-parallel, perpendicular to the chord)
    const dot = (t0.x * t1.x + t0.y * t1.y) / (l0 * l1);
    if (dot > -0.999) return null;
    c = { x: (p0.x + p3.x) / 2, y: (p0.y + p3.y) / 2 };
  }
  const r0 = Math.hypot(p0.x - c.x, p0.y - c.y);
  const r1 = Math.hypot(p3.x - c.x, p3.y - c.y);
  const r = (r0 + r1) / 2;
  if (!(r > 1e-9) || r > chord * 2000) return null;
  const tolR = Math.max(tol, r * 0.002);
  if (Math.abs(r0 - r1) > tolR) return null;
  for (const t of [0.25, 0.5, 0.75]) {
    const q = cubicAt(p0, c1, c2, p3, t);
    if (Math.abs(Math.hypot(q.x - c.x, q.y - c.y) - r) > tolR) return null;
  }
  // direction: tangent at start relative to the radius vector
  const rx = p0.x - c.x;
  const ry = p0.y - c.y;
  const ccw = rx * t0.y - ry * t0.x > 0;
  const a0 = Math.atan2(ry, rx);
  const a1 = Math.atan2(p3.y - c.y, p3.x - c.x);
  let sweep = ccw ? normAngle(a1 - a0) : -normAngle(a0 - a1);
  if (Math.abs(sweep) < 1e-6) return null;
  // check the curve midpoint lies on the swept side (guards against picking the complementary arc)
  const mid = cubicAt(p0, c1, c2, p3, 0.5);
  const am = Math.atan2(mid.y - c.y, mid.x - c.x);
  const expect = a0 + sweep / 2;
  if (Math.abs(Math.atan2(Math.sin(am - expect), Math.cos(am - expect))) > 0.35) {
    // the direction test was ambiguous; use the complementary sweep
    sweep = sweep > 0 ? sweep - TAU : sweep + TAU;
    const exp2 = a0 + sweep / 2;
    if (Math.abs(Math.atan2(Math.sin(am - exp2), Math.cos(am - exp2))) > 0.35) return null;
  }
  if (Math.abs(sweep) > Math.PI * 1.25) return null;
  return { c, r, sweep };
}

/** Bulge value for a signed arc sweep (polyline arc segment). */
export const sweepToBulge = (sweep: number): number => Math.tan(sweep / 4);

/** Cubic Bézier control points approximating a CCW/CW arc (|sweep| <= 90°). */
export function arcToCubics(c: Vec2, r: number, a0: number, sweep: number): [Vec2, Vec2, Vec2, Vec2][] {
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const step = sweep / n;
  const k = (4 / 3) * Math.tan(step / 4);
  const res: [Vec2, Vec2, Vec2, Vec2][] = [];
  for (let i = 0; i < n; i++) {
    const s = a0 + step * i;
    const e = s + step;
    const p0 = { x: c.x + r * Math.cos(s), y: c.y + r * Math.sin(s) };
    const p3 = { x: c.x + r * Math.cos(e), y: c.y + r * Math.sin(e) };
    const c1 = { x: p0.x - k * r * Math.sin(s), y: p0.y + k * r * Math.cos(s) };
    const c2 = { x: p3.x + k * r * Math.sin(e), y: p3.y - k * r * Math.cos(e) };
    res.push([p0, c1, c2, p3]);
  }
  return res;
}
