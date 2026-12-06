// 2D geometry primitives and helpers. World space is Y-up (CAD convention).

export interface Vec2 {
  x: number;
  y: number;
}

export const EPS = 1e-9;
export const TAU = Math.PI * 2;

export const v = (x: number, y: number): Vec2 => ({ x, y });
export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const mul = (a: Vec2, s: number): Vec2 => ({ x: a.x * s, y: a.y * s });
export const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
export const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
export const len = (a: Vec2): number => Math.hypot(a.x, a.y);
export const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
export const dist2 = (a: Vec2, b: Vec2): number => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
export const mid = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
export const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
export const perp = (a: Vec2): Vec2 => ({ x: -a.y, y: a.x });
export const angleOf = (a: Vec2, b: Vec2): number => Math.atan2(b.y - a.y, b.x - a.x);
export const polar = (p: Vec2, ang: number, d: number): Vec2 => ({ x: p.x + Math.cos(ang) * d, y: p.y + Math.sin(ang) * d });
export const eq = (a: Vec2, b: Vec2, eps = 1e-7): boolean => Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;
export const clone = (a: Vec2): Vec2 => ({ x: a.x, y: a.y });

export function norm(a: Vec2): Vec2 {
  const l = len(a);
  return l < EPS ? { x: 0, y: 0 } : { x: a.x / l, y: a.y / l };
}

export function rotate(p: Vec2, ang: number, about: Vec2 = { x: 0, y: 0 }): Vec2 {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const dx = p.x - about.x;
  const dy = p.y - about.y;
  return { x: about.x + dx * c - dy * s, y: about.y + dx * s + dy * c };
}

/** Mirror point p across the infinite line through a-b. */
export function mirrorPoint(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const d = norm(sub(b, a));
  const ap = sub(p, a);
  const proj = add(a, mul(d, dot(ap, d)));
  return { x: 2 * proj.x - p.x, y: 2 * proj.y - p.y };
}

export function normAngle(a: number): number {
  a %= TAU;
  if (a < 0) a += TAU;
  return a;
}

/** True when angle a lies on the CCW sweep from a0 to a1. */
export function angleInArc(a: number, a0: number, a1: number, eps = 1e-9): boolean {
  const s = normAngle(a1 - a0) || TAU;
  const t = normAngle(a - a0);
  return t <= s + eps || t >= TAU - eps;
}

export function arcSweep(a0: number, a1: number): number {
  const s = normAngle(a1 - a0);
  return s < EPS ? TAU : s;
}

export const deg = (r: number): number => (r * 180) / Math.PI;
export const rad = (d: number): number => (d * Math.PI) / 180;

// ---------------------------------------------------------------- bboxes

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export const bboxEmpty = (): BBox => ({ minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
export const bboxIsEmpty = (b: BBox): boolean => !(b.maxX >= b.minX && b.maxY >= b.minY);

export function bboxAdd(b: BBox, p: Vec2): BBox {
  if (p.x < b.minX) b.minX = p.x;
  if (p.y < b.minY) b.minY = p.y;
  if (p.x > b.maxX) b.maxX = p.x;
  if (p.y > b.maxY) b.maxY = p.y;
  return b;
}

export function bboxUnion(a: BBox, b: BBox): BBox {
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

export function bboxOf(pts: Vec2[]): BBox {
  const b = bboxEmpty();
  for (const p of pts) bboxAdd(b, p);
  return b;
}

export function bboxFrom2(a: Vec2, b: Vec2): BBox {
  return { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) };
}

export function bboxExpand(b: BBox, d: number): BBox {
  return { minX: b.minX - d, minY: b.minY - d, maxX: b.maxX + d, maxY: b.maxY + d };
}

export const bboxIntersects = (a: BBox, b: BBox): boolean =>
  a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;

export const bboxContains = (outer: BBox, inner: BBox): boolean =>
  inner.minX >= outer.minX && inner.maxX <= outer.maxX && inner.minY >= outer.minY && inner.maxY <= outer.maxY;

export const bboxContainsPt = (b: BBox, p: Vec2): boolean => p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY;

export const bboxCenter = (b: BBox): Vec2 => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
export const bboxWidth = (b: BBox): number => b.maxX - b.minX;
export const bboxHeight = (b: BBox): number => b.maxY - b.minY;

export function bboxCorners(b: BBox): Vec2[] {
  return [v(b.minX, b.minY), v(b.maxX, b.minY), v(b.maxX, b.maxY), v(b.minX, b.maxY)];
}

// --------------------------------------------------------------- matrices

/** Affine matrix [a, b, c, d, e, f]: x' = a*x + c*y + e ; y' = b*x + d*y + f (same layout as canvas). */
export type Mat = [number, number, number, number, number, number];

export const matIdentity = (): Mat => [1, 0, 0, 1, 0, 0];

/** Returns m1 * m2 (apply m2 first, then m1). */
export function matMul(m1: Mat, m2: Mat): Mat {
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

export function matApply(m: Mat, p: Vec2): Vec2 {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

/** Apply only the linear part (for direction vectors). */
export function matApplyVec(m: Mat, p: Vec2): Vec2 {
  return { x: m[0] * p.x + m[2] * p.y, y: m[1] * p.x + m[3] * p.y };
}

export function matInvert(m: Mat): Mat {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-300) return matIdentity();
  const id = 1 / det;
  return [d * id, -b * id, -c * id, a * id, (c * f - d * e) * id, (b * e - a * f) * id];
}

export const matTranslate = (tx: number, ty: number): Mat => [1, 0, 0, 1, tx, ty];
export const matScale = (sx: number, sy: number = sx): Mat => [sx, 0, 0, sy, 0, 0];
export function matRotate(a: number): Mat {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [c, s, -s, c, 0, 0];
}

export const matDet = (m: Mat): number => m[0] * m[3] - m[1] * m[2];

/** Uniform-ish scale factor of a matrix (geometric mean of axis scales). */
export function matScaleFactor(m: Mat): number {
  return Math.sqrt(Math.abs(matDet(m)));
}

/** Rotation angle of the matrix x-axis. */
export const matRotation = (m: Mat): number => Math.atan2(m[1], m[0]);

/** Block insertion transform: translate(-base) -> scale -> rotate -> translate(p). */
export function matInsert(p: Vec2, sx: number, sy: number, rot: number, base: Vec2 = { x: 0, y: 0 }): Mat {
  return matMul(matTranslate(p.x, p.y), matMul(matRotate(rot), matMul(matScale(sx, sy), matTranslate(-base.x, -base.y))));
}

/** Mirror matrix across line a-b. */
export function matMirror(a: Vec2, b: Vec2): Mat {
  const ang = angleOf(a, b);
  const c = Math.cos(2 * ang);
  const s = Math.sin(2 * ang);
  const reflect: Mat = [c, s, s, -c, 0, 0];
  return matMul(matTranslate(a.x, a.y), matMul(reflect, matTranslate(-a.x, -a.y)));
}

export function matIsUniform(m: Mat, eps = 1e-6): boolean {
  const sx = Math.hypot(m[0], m[1]);
  const sy = Math.hypot(m[2], m[3]);
  const orth = Math.abs(m[0] * m[2] + m[1] * m[3]);
  return Math.abs(sx - sy) <= eps * Math.max(1, sx) && orth <= eps * Math.max(1, sx * sy);
}

// ---------------------------------------------------- segments / curves

export function closestOnSeg(p: Vec2, a: Vec2, b: Vec2): { pt: Vec2; t: number } {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  if (l2 < EPS) return { pt: clone(a), t: 0 };
  let t = dot(sub(p, a), ab) / l2;
  t = Math.max(0, Math.min(1, t));
  return { pt: { x: a.x + ab.x * t, y: a.y + ab.y * t }, t };
}

export function distPointSeg(p: Vec2, a: Vec2, b: Vec2): number {
  return dist(p, closestOnSeg(p, a, b).pt);
}

/** Foot of perpendicular from p onto the infinite line a-b. */
export function projectOnLine(p: Vec2, a: Vec2, b: Vec2): { pt: Vec2; t: number } {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  if (l2 < EPS) return { pt: clone(a), t: 0 };
  const t = dot(sub(p, a), ab) / l2;
  return { pt: { x: a.x + ab.x * t, y: a.y + ab.y * t }, t };
}

/**
 * Intersection of lines a1-a2 and b1-b2. t is the parameter along a, u along b.
 * Returns null for parallel lines. Caller checks t/u in [0,1] for segment tests.
 */
export function lineIntersect(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2): { pt: Vec2; t: number; u: number } | null {
  const r = sub(a2, a1);
  const s = sub(b2, b1);
  const den = cross(r, s);
  if (Math.abs(den) < 1e-12 * Math.max(1, len(r) * len(s))) return null;
  const qp = sub(b1, a1);
  const t = cross(qp, s) / den;
  const u = cross(qp, r) / den;
  return { pt: { x: a1.x + r.x * t, y: a1.y + r.y * t }, t, u };
}

export function segIntersect(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2, eps = 1e-9): Vec2 | null {
  const r = lineIntersect(a1, a2, b1, b2);
  if (!r) return null;
  if (r.t < -eps || r.t > 1 + eps || r.u < -eps || r.u > 1 + eps) return null;
  return r.pt;
}

/** Intersections of infinite line a-b with circle (c, r). Returns parameters t along a->b. */
export function lineCircleIntersect(a: Vec2, b: Vec2, c: Vec2, r: number): { pt: Vec2; t: number }[] {
  const d = sub(b, a);
  const f = sub(a, c);
  const A = dot(d, d);
  if (A < EPS) return [];
  const B = 2 * dot(f, d);
  const C = dot(f, f) - r * r;
  let disc = B * B - 4 * A * C;
  if (disc < -1e-12) return [];
  if (disc < 0) disc = 0;
  const sq = Math.sqrt(disc);
  const t1 = (-B - sq) / (2 * A);
  const t2 = (-B + sq) / (2 * A);
  const res = [{ pt: lerp(a, b, t1), t: t1 }];
  if (sq > 1e-12) res.push({ pt: lerp(a, b, t2), t: t2 });
  return res;
}

export function circleCircleIntersect(c1: Vec2, r1: number, c2: Vec2, r2: number): Vec2[] {
  const d = dist(c1, c2);
  if (d < EPS || d > r1 + r2 + 1e-9 || d < Math.abs(r1 - r2) - 1e-9) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const h2 = r1 * r1 - a * a;
  const h = h2 > 0 ? Math.sqrt(h2) : 0;
  const pm = lerp(c1, c2, a / d);
  const off = mul(perp(norm(sub(c2, c1))), h);
  if (h < 1e-12) return [pm];
  return [add(pm, off), sub(pm, off)];
}

/** Tessellate a CCW arc into points. */
export function arcPoints(c: Vec2, r: number, a0: number, a1: number, maxSegAngle = Math.PI / 32): Vec2[] {
  const sweep = arcSweep(a0, a1);
  const n = Math.max(2, Math.ceil(sweep / maxSegAngle));
  const pts: Vec2[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (sweep * i) / n;
    pts.push({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) });
  }
  return pts;
}

export function circlePoints(c: Vec2, r: number, n = 64): Vec2[] {
  const pts: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const a = (TAU * i) / n;
    pts.push({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) });
  }
  return pts;
}

export function ellipsePoints(c: Vec2, rx: number, ry: number, rot: number, a0 = 0, a1 = TAU, n = 72): Vec2[] {
  const sweep = Math.abs(a1 - a0 - TAU) < 1e-9 || Math.abs(a1 - a0) < 1e-12 ? TAU : arcSweep(a0, a1);
  const segs = Math.max(8, Math.ceil((n * sweep) / TAU));
  const cr = Math.cos(rot);
  const sr = Math.sin(rot);
  const pts: Vec2[] = [];
  for (let i = 0; i <= segs; i++) {
    const t = a0 + (sweep * i) / segs;
    const x = rx * Math.cos(t);
    const y = ry * Math.sin(t);
    pts.push({ x: c.x + x * cr - y * sr, y: c.y + x * sr + y * cr });
  }
  return pts;
}

/** Convert a polyline bulge segment to arc parameters. bulge = tan(sweep/4), positive = CCW. */
export function bulgeArc(p1: Vec2, p2: Vec2, bulge: number): { c: Vec2; r: number; a0: number; a1: number; ccw: boolean } {
  const chord = dist(p1, p2);
  const sweep = 4 * Math.atan(bulge);
  const r = chord / (2 * Math.sin(Math.abs(sweep) / 2));
  const m = mid(p1, p2);
  const sagDir = perp(norm(sub(p2, p1)));
  const h = r * Math.cos(sweep / 2); // signed distance from chord midpoint to center
  const c = add(m, mul(sagDir, bulge > 0 ? h : -h));
  const ccw = bulge > 0;
  return { c, r: Math.abs(r), a0: angleOf(c, p1), a1: angleOf(c, p2), ccw };
}

export function bulgePoints(p1: Vec2, p2: Vec2, bulge: number, maxSegAngle = Math.PI / 24): Vec2[] {
  if (Math.abs(bulge) < 1e-9) return [p1, p2];
  const { c, r, a0, ccw } = bulgeArc(p1, p2, bulge);
  const sweep = 4 * Math.atan(bulge); // signed
  const n = Math.max(2, Math.ceil(Math.abs(sweep) / maxSegAngle));
  const pts: Vec2[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (sweep * i) / n;
    pts.push({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) });
  }
  void ccw;
  pts[0] = clone(p1);
  pts[pts.length - 1] = clone(p2);
  return pts;
}

export function polylineLength(pts: Vec2[], closed = false): number {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += dist(pts[i - 1], pts[i]);
  if (closed && pts.length > 2) l += dist(pts[pts.length - 1], pts[0]);
  return l;
}

/** Point and tangent angle at arc length s along polyline. */
export function pointAtLength(pts: Vec2[], s: number): { p: Vec2; ang: number; seg: number } {
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const l = dist(pts[i - 1], pts[i]);
    if (acc + l >= s || i === pts.length - 1) {
      const t = l < EPS ? 0 : Math.max(0, Math.min(1, (s - acc) / l));
      return { p: lerp(pts[i - 1], pts[i], t), ang: angleOf(pts[i - 1], pts[i]), seg: i - 1 };
    }
    acc += l;
  }
  return { p: clone(pts[0] ?? v(0, 0)), ang: 0, seg: 0 };
}

export function polygonArea(pts: Vec2[]): number {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += (pts[j].x + pts[i].x) * (pts[j].y - pts[i].y);
  return -a / 2;
}

export function pointInPolygon(p: Vec2, pts: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Parse number allowing feet/inch style is out of scope; plain floats only. */
export function fmt(n: number, digits = 4): string {
  if (!isFinite(n)) return String(n);
  const r = Number(n.toFixed(digits));
  return String(Object.is(r, -0) ? 0 : r);
}
