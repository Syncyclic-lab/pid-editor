// B-spline / NURBS evaluation (de Boor) and fit-point interpolation for SPLINE import.

import type { Vec2 } from '../../core/geom';

function findSpan(n: number, p: number, u: number, U: number[]): number {
  // n = number of control points - 1
  if (u >= U[n + 1]) return n;
  if (u <= U[p]) return p;
  let lo = p;
  let hi = n + 1;
  let mid = (lo + hi) >> 1;
  while (u < U[mid] || u >= U[mid + 1]) {
    if (u < U[mid]) hi = mid;
    else lo = mid;
    mid = (lo + hi) >> 1;
  }
  return mid;
}

/** Clamped uniform knot vector for n control points of degree p. */
export function clampedKnots(n: number, p: number): number[] {
  const m = n + p + 1;
  const U: number[] = [];
  const inner = n - p;
  for (let i = 0; i < m; i++) {
    if (i <= p) U.push(0);
    else if (i >= n) U.push(1);
    else U.push((i - p) / inner);
  }
  return U;
}

/**
 * Evaluate a (rational) B-spline into a polyline. segsPerSpan points are produced for each
 * non-empty knot span.
 */
export function evalBSpline(degree: number, knots: number[], ctrl: Vec2[], weights?: number[], segsPerSpan = 10): Vec2[] {
  const nCtrl = ctrl.length;
  if (nCtrl < 2) return ctrl.slice();
  let p = Math.max(1, Math.min(degree | 0, nCtrl - 1));
  let U = knots;
  if (!U || U.length !== nCtrl + p + 1 || U.some((k, i) => i > 0 && k < U[i - 1] - 1e-12)) {
    U = clampedKnots(nCtrl, p);
  }
  if (p === 1) {
    // linear spline: the control polygon (restricted to the knot range)
    return ctrl.slice();
  }
  const w = weights && weights.length === nCtrl && weights.every((x) => x > 0) ? weights : null;
  const n = nCtrl - 1;
  const u0 = U[p];
  const u1 = U[n + 1];
  const pts: Vec2[] = [];
  const evalAt = (u: number): Vec2 => {
    const k = findSpan(n, p, u, U);
    // de Boor on homogeneous coordinates
    const dx: number[] = [];
    const dy: number[] = [];
    const dw: number[] = [];
    for (let j = 0; j <= p; j++) {
      const c = ctrl[k - p + j];
      const ww = w ? w[k - p + j] : 1;
      dx.push(c.x * ww);
      dy.push(c.y * ww);
      dw.push(ww);
    }
    for (let r = 1; r <= p; r++) {
      for (let j = p; j >= r; j--) {
        const i = k - p + j;
        const den = U[i + p - r + 1] - U[i];
        const a = den === 0 ? 0 : (u - U[i]) / den;
        dx[j] = (1 - a) * dx[j - 1] + a * dx[j];
        dy[j] = (1 - a) * dy[j - 1] + a * dy[j];
        dw[j] = (1 - a) * dw[j - 1] + a * dw[j];
      }
    }
    const W = dw[p] || 1;
    return { x: dx[p] / W, y: dy[p] / W };
  };
  for (let i = p; i <= n; i++) {
    const a = U[i];
    const b = U[i + 1];
    if (b - a <= 1e-14) continue;
    const startJ = pts.length ? 1 : 0;
    for (let j = startJ; j <= segsPerSpan; j++) pts.push(evalAt(a + ((b - a) * j) / segsPerSpan));
  }
  if (!pts.length) {
    pts.push(evalAt(u0), evalAt(u1));
  }
  return pts;
}

/** Centripetal Catmull-Rom curve through fit points. */
export function catmullRom(fit: Vec2[], closed = false, segs = 8): Vec2[] {
  const n = fit.length;
  if (n < 3) return fit.slice();
  const P = (i: number): Vec2 => {
    if (closed) return fit[((i % n) + n) % n];
    if (i < 0) return { x: 2 * fit[0].x - fit[1].x, y: 2 * fit[0].y - fit[1].y };
    if (i >= n) return { x: 2 * fit[n - 1].x - fit[n - 2].x, y: 2 * fit[n - 1].y - fit[n - 2].y };
    return fit[i];
  };
  const out: Vec2[] = [fit[0]];
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const p0 = P(i - 1);
    const p1 = P(i);
    const p2 = P(i + 1);
    const p3 = P(i + 2);
    const t01 = Math.pow(Math.hypot(p1.x - p0.x, p1.y - p0.y), 0.5) || 1e-6;
    const t12 = Math.pow(Math.hypot(p2.x - p1.x, p2.y - p1.y), 0.5) || 1e-6;
    const t23 = Math.pow(Math.hypot(p3.x - p2.x, p3.y - p2.y), 0.5) || 1e-6;
    const m1 = {
      x: p2.x - p1.x + t12 * ((p1.x - p0.x) / t01 - (p2.x - p0.x) / (t01 + t12)),
      y: p2.y - p1.y + t12 * ((p1.y - p0.y) / t01 - (p2.y - p0.y) / (t01 + t12)),
    };
    const m2 = {
      x: p2.x - p1.x + t12 * ((p3.x - p2.x) / t23 - (p3.x - p1.x) / (t12 + t23)),
      y: p2.y - p1.y + t12 * ((p3.y - p2.y) / t23 - (p3.y - p1.y) / (t12 + t23)),
    };
    for (let j = 1; j <= segs; j++) {
      const t = j / segs;
      const t2 = t * t;
      const t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1;
      const h10 = t3 - 2 * t2 + t;
      const h01 = -2 * t3 + 3 * t2;
      const h11 = t3 - t2;
      out.push({ x: h00 * p1.x + h10 * m1.x + h01 * p2.x + h11 * m2.x, y: h00 * p1.y + h10 * m1.y + h01 * p2.y + h11 * m2.y });
    }
  }
  return out;
}

/** Remove consecutive duplicate points. */
export function dedupe(pts: Vec2[], eps = 1e-9): Vec2[] {
  const out: Vec2[] = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || Math.abs(q.x - p.x) > eps || Math.abs(q.y - p.y) > eps) out.push(p);
  }
  return out;
}
