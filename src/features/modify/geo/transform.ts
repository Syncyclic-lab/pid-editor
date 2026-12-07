// Matrices for MOVE / ROTATE / SCALE / MIRROR / ALIGN / ARRAY.

import { type Mat, type Vec2, angleOf, dist, matIdentity, matMul, matRotate, matScale, matTranslate } from '../../../core/geom';

export function rotateAbout(base: Vec2, ang: number): Mat {
  return matMul(matTranslate(base.x, base.y), matMul(matRotate(ang), matTranslate(-base.x, -base.y)));
}

export function scaleAbout(base: Vec2, f: number): Mat {
  return matMul(matTranslate(base.x, base.y), matMul(matScale(f), matTranslate(-base.x, -base.y)));
}

/**
 * ALIGN: move s1 onto d1; with a second pair also rotate (and optionally scale) so that
 * the direction s1->s2 matches d1->d2.
 */
export function alignMatrix(s1: Vec2, d1: Vec2, s2?: Vec2 | null, d2?: Vec2 | null, scale = false): Mat {
  let m = matTranslate(d1.x - s1.x, d1.y - s1.y);
  if (!s2 || !d2 || dist(s1, s2) < 1e-12 || dist(d1, d2) < 1e-12) return m;
  const ang = angleOf(d1, d2) - angleOf(s1, s2);
  m = matMul(rotateAbout(d1, ang), m);
  if (scale) m = matMul(scaleAbout(d1, dist(d1, d2) / dist(s1, s2)), m);
  return m;
}

/** Rectangular array cells (row-major), excluding the original at (0, 0). */
export function rectArrayMats(rows: number, cols: number, rowSp: number, colSp: number, ang = 0): Mat[] {
  const out: Mat[] = [];
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  for (let r = 0; r < rows; r++)
    for (let k = 0; k < cols; k++) {
      if (!r && !k) continue;
      const x = k * colSp;
      const y = r * rowSp;
      out.push(matTranslate(x * c - y * s, x * s + y * c));
    }
  return out;
}

/**
 * Polar array: `count` items (incl. the original) over `fill` radians (+ = CCW).
 * A full circle spaces items evenly; otherwise first and last are `fill` apart.
 * Without rotation the items are only translated (by the motion of `ref`).
 */
export function polarArrayMats(center: Vec2, count: number, fill: number, rotate: boolean, ref: Vec2): Mat[] {
  const out: Mat[] = [];
  if (count < 2) return out;
  const full = Math.abs(Math.abs(fill) - Math.PI * 2) < 1e-9;
  const step = full ? fill / count : fill / (count - 1);
  for (let i = 1; i < count; i++) {
    const R = rotateAbout(center, step * i);
    if (rotate) out.push(R);
    else {
      const q = { x: R[0] * ref.x + R[2] * ref.y + R[4], y: R[1] * ref.x + R[3] * ref.y + R[5] };
      out.push(matTranslate(q.x - ref.x, q.y - ref.y));
    }
  }
  return out;
}

export { matIdentity };
