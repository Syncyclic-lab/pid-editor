// FILLET / CHAMFER geometry on path segments (lines and circular arcs, incl. polyline
// bulge segments). Pure functions: the commands map the results back onto entities.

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
  mid,
  mul,
  norm,
  normAngle,
  perp,
  polar,
  sub,
} from '../../../core/geom';
import { A, type ASeg, L, type PSeg, type Path, isFullCircle, segLength, segTangent, shortArc } from './path';

/** Which original end of a segment survives the corner operation. */
export type Keep = 'a' | 'b';

export interface CornerResult {
  /** New geometry of the first / second segment (null = unchanged, e.g. a full circle). */
  s1: PSeg | null;
  s2: PSeg | null;
  /** Connecting fillet arc / chamfer line from T1 to T2 (null for a sharp corner). */
  conn: PSeg | null;
  keep1: Keep;
  keep2: Keep;
  T1: Vec2;
  T2: Vec2;
}

export type CornerError = { error: string };

export const isCornerError = (r: CornerResult | CornerError): r is CornerError => 'error' in r;

type Sup = { k: 'L'; p: Vec2; u: Vec2 } | { k: 'C'; c: Vec2; r: number };

function support(s: PSeg): Sup {
  return s.k === 'L' ? { k: 'L', p: s.a, u: norm(sub(s.b, s.a)) } : { k: 'C', c: s.c, r: s.r };
}

function project(sp: Sup, q: Vec2): Vec2 {
  if (sp.k === 'L') return add(sp.p, mul(sp.u, dot(sub(q, sp.p), sp.u)));
  const d = dist(q, sp.c);
  if (d < 1e-14) return polar(sp.c, 0, sp.r);
  return add(sp.c, mul(sub(q, sp.c), sp.r / d));
}

function offsets(sp: Sup, R: number): Sup[] {
  if (sp.k === 'L') {
    const n = perp(sp.u);
    return [
      { k: 'L', p: add(sp.p, mul(n, R)), u: sp.u },
      { k: 'L', p: sub(sp.p, mul(n, R)), u: sp.u },
    ];
  }
  const res: Sup[] = [{ k: 'C', c: sp.c, r: sp.r + R }];
  if (Math.abs(sp.r - R) > 1e-12) res.push({ k: 'C', c: sp.c, r: Math.abs(sp.r - R) });
  return res;
}

function meet(a: Sup, b: Sup): Vec2[] {
  if (a.k === 'L' && b.k === 'L') {
    const r = lineIntersect(a.p, add(a.p, a.u), b.p, add(b.p, b.u));
    return r ? [r.pt] : [];
  }
  if (a.k === 'L' && b.k === 'C') return lineCircleIntersect(a.p, add(a.p, a.u), b.c, b.r).map((h) => h.pt);
  if (a.k === 'C' && b.k === 'L') return lineCircleIntersect(b.p, add(b.p, b.u), a.c, a.r).map((h) => h.pt);
  if (a.k === 'C' && b.k === 'C') return circleCircleIntersect(a.c, a.r, b.c, b.r);
  return [];
}

/** Position of q along segment s (lines: length from a; arcs: signed angle from a in travel direction). */
function along(s: PSeg, q: Vec2): number {
  if (s.k === 'L') return dot(sub(q, s.a), norm(sub(s.b, s.a)));
  const sg = s.sw >= 0 ? 1 : -1;
  const asw = Math.abs(s.sw);
  let d = normAngle(sg * (angleOf(s.c, q) - s.a0));
  // beyond the end: decide whether it is "after b" or "before a"
  if (d > asw && TAU - d < d - asw) d -= TAU;
  return d * s.r;
}

/** Keep side implied by a pick point relative to the corner point T. */
export function keepFor(s: PSeg, pick: Vec2, T: Vec2): Keep {
  return along(s, pick) < along(s, T) ? 'a' : 'b';
}

/**
 * Trim or extend segment s so that its non-kept end lands on T (a point on its support).
 * Returns null when the result would be empty or reversed.
 */
export function cutTo(s: PSeg, T: Vec2, keep: Keep): PSeg | null {
  const tol = 1e-9 * Math.max(1, segLength(s));
  if (s.k === 'L') {
    const u = norm(sub(s.b, s.a));
    if (keep === 'a') return dot(sub(T, s.a), u) > tol ? L(s.a, T) : null;
    return dot(sub(s.b, T), u) > tol ? L(T, s.b) : null;
  }
  const sg = s.sw >= 0 ? 1 : -1;
  const asw = Math.abs(s.sw);
  const phi = angleOf(s.c, T);
  if (keep === 'a') {
    let e = normAngle(sg * (phi - s.a0));
    // "behind a" (closer going backwards than forwards past b) is invalid
    if (e > asw && TAU - e < e - asw) return null;
    if (e * s.r <= tol || e >= TAU - 1e-9) return null;
    const r = A(s.c, s.r, s.a0, sg * e);
    r.a = { ...s.a };
    r.b = { ...T };
    return r;
  }
  const endAng = s.a0 + s.sw;
  let e = normAngle(sg * (endAng - phi));
  if (e > asw && TAU - e < e - asw) return null;
  if (e * s.r <= tol || e >= TAU - 1e-9) return null;
  const r = A(s.c, s.r, endAng - sg * e, sg * e);
  r.a = { ...T };
  r.b = { ...s.b };
  return r;
}

export interface CornerOpts {
  /** Force the kept ends (used for polyline vertices); default: by pick point. */
  keep1?: Keep;
  keep2?: Keep;
}

/**
 * Fillet two segments with radius R (R = 0: sharp corner, i.e. trim/extend to the intersection).
 * p1/p2 are the pick points (they select the kept portions and the fillet quadrant).
 */
export function cornerFillet(s1: PSeg, p1: Vec2, s2: PSeg, p2: Vec2, R: number, o: CornerOpts = {}): CornerResult | CornerError {
  if (segLength(s1) < 1e-12 || segLength(s2) < 1e-12) return { error: 'Zero-length object.' };
  const sp1 = support(s1);
  const sp2 = support(s2);
  if (s1.k === 'L' && s2.k === 'L') {
    const u1 = (sp1 as any).u as Vec2;
    const u2 = (sp2 as any).u as Vec2;
    if (Math.abs(cross(u1, u2)) < 1e-10) {
      if (R <= 0 && Math.abs(cross(u1, sub(s2.a, s1.a))) < 1e-9 * Math.max(1, segLength(s1))) return { error: 'Lines are collinear.' };
      return parallelFillet(s1, p1, s2, p2, o);
    }
  }
  if (R <= 1e-12) {
    const cands = meet(sp1, sp2);
    if (!cands.length) return { error: 'Objects do not intersect.' };
    cands.sort((a, b) => dist(a, p1) + dist(a, p2) - (dist(b, p1) + dist(b, p2)));
    const X = cands[0];
    return finish(s1, p1, s2, p2, X, X, null, o, X, X);
  }
  // candidate centres: intersections of the offset supports
  const cands: { C: Vec2; T1: Vec2; T2: Vec2 }[] = [];
  for (const a of offsets(sp1, R)) for (const b of offsets(sp2, R)) for (const C of meet(a, b)) cands.push({ C, T1: project(sp1, C), T2: project(sp2, C) });
  if (!cands.length) return { error: 'Radius is too large.' };
  let best: { C: Vec2; T1: Vec2; T2: Vec2 } | null = null;
  let X: Vec2 | undefined;
  if (s1.k === 'L' && s2.k === 'L') {
    // the fillet lies in the quadrant spanned by the picked sides of the intersection
    X = meet(sp1, sp2)[0];
    // direction from the intersection towards the kept part of each line
    const k1 = o.keep1 ? sub(o.keep1 === 'a' ? s1.a : s1.b, X) : sub(p1, X);
    const k2 = o.keep2 ? sub(o.keep2 === 'a' ? s2.a : s2.b, X) : sub(p2, X);
    for (const c of cands) if (dot(sub(c.T1, X), k1) > 0 && dot(sub(c.T2, X), k2) > 0) best = c;
    if (!best) return { error: 'Cannot fillet: pick the sides to keep.' };
  } else {
    let bestScore = Infinity;
    for (const c of cands) {
      const sc = dist(c.T1, p1) + dist(c.T2, p2);
      if (sc < bestScore) {
        bestScore = sc;
        best = c;
      }
    }
  }
  const arc = shortArc(best!.C, best!.T1, best!.T2);
  return finish(s1, p1, s2, p2, best!.T1, best!.T2, arc, o, X, X);
}

/**
 * Cut both segments to T1 / T2. The kept side of each is decided by the pick point relative
 * to the corner reference R1 / R2 (the line intersection; the tangent point for arcs).
 */
function finish(
  s1: PSeg,
  p1: Vec2,
  s2: PSeg,
  p2: Vec2,
  T1: Vec2,
  T2: Vec2,
  conn: PSeg | null,
  o: CornerOpts,
  R1: Vec2 = T1,
  R2: Vec2 = T2,
): CornerResult | CornerError {
  const keep1 = o.keep1 ?? keepFor(s1, p1, R1);
  const keep2 = o.keep2 ?? keepFor(s2, p2, R2);
  let n1: PSeg | null = null;
  let n2: PSeg | null = null;
  if (!isFullCircle(s1)) {
    n1 = cutTo(s1, T1, keep1);
    if (!n1) return { error: 'Radius or distance is too large.' };
  }
  if (!isFullCircle(s2)) {
    n2 = cutTo(s2, T2, keep2);
    if (!n2) return { error: 'Radius or distance is too large.' };
  }
  return { s1: n1, s2: n2, conn, keep1, keep2, T1, T2 };
}

/** Fillet of two parallel lines: a semicircle at the end of the first line nearest its pick. */
function parallelFillet(s1: PSeg, p1: Vec2, s2: PSeg, p2: Vec2, o: CornerOpts): CornerResult | CornerError {
  const keep1: Keep = o.keep1 ?? (dist(p1, s1.a) <= dist(p1, s1.b) ? 'b' : 'a');
  const T1 = keep1 === 'a' ? s1.b : s1.a;
  const sp2 = support(s2);
  const T2 = project(sp2, T1);
  if (dist(T1, T2) < 1e-12) return { error: 'Lines are collinear.' };
  const C = mid(T1, T2);
  // bulge outwards (away from the kept part of line 1)
  const out = keep1 === 'a' ? norm(sub(s1.b, s1.a)) : norm(sub(s1.a, s1.b));
  const a0 = angleOf(C, T1);
  const sw = cross(sub(T1, C), out) > 0 ? Math.PI : -Math.PI;
  const arc = A(C, dist(C, T1), a0, sw);
  arc.a = { ...T1 };
  arc.b = { ...T2 };
  // line 2 keeps the part on line 1's side of the semicircle
  void p2;
  const keep2: Keep = o.keep2 ?? (dot(sub(s2.b, s2.a), out) > 0 ? 'a' : 'b');
  const n2 = cutTo(s2, T2, keep2);
  if (!n2) return { error: 'Cannot fillet these lines.' };
  return { s1: { ...s1, a: { ...s1.a }, b: { ...s1.b } } as PSeg, s2: n2, conn: arc, keep1, keep2, T1, T2 };
}

export type ChamferSpec = { method: 'distance'; d1: number; d2: number } | { method: 'angle'; d1: number; angle: number };

/** Chamfer two straight segments. */
export function cornerChamfer(s1: PSeg, p1: Vec2, s2: PSeg, p2: Vec2, spec: ChamferSpec, o: CornerOpts = {}): CornerResult | CornerError {
  if (s1.k !== 'L' || s2.k !== 'L') return { error: 'Chamfer works on lines and straight polyline segments only.' };
  if (segLength(s1) < 1e-12 || segLength(s2) < 1e-12) return { error: 'Zero-length object.' };
  const u1 = norm(sub(s1.b, s1.a));
  const u2 = norm(sub(s2.b, s2.a));
  const r = lineIntersect(s1.a, s1.b, s2.a, s2.b);
  if (!r) return { error: 'Lines are parallel.' };
  const X = r.pt;
  const keep1 = o.keep1 ?? keepFor(s1, p1, X);
  const keep2 = o.keep2 ?? keepFor(s2, p2, X);
  const k1 = keep1 === 'a' ? mul(u1, -1) : u1; // direction from X towards the kept part
  const k2 = keep2 === 'a' ? mul(u2, -1) : u2;
  const d1 = spec.d1;
  let d2: number;
  if (spec.method === 'distance') d2 = spec.d2;
  else {
    const theta = Math.acos(Math.max(-1, Math.min(1, dot(k1, k2))));
    const s = Math.sin(Math.PI - theta - spec.angle);
    if (s <= 1e-12) return { error: 'Chamfer angle is too large.' };
    d2 = (d1 * Math.sin(spec.angle)) / s;
  }
  if (d1 <= 1e-12 && d2 <= 1e-12) return finish(s1, p1, s2, p2, X, X, null, { keep1, keep2 });
  const T1 = add(X, mul(k1, d1));
  const T2 = add(X, mul(k2, d2));
  return finish(s1, p1, s2, p2, T1, T2, L(T1, T2), { keep1, keep2 });
}

// ------------------------------------------------------------------ polyline vertices

export interface VertexOpResult {
  segs: PSeg[];
  done: number;
  /** Vertices skipped because the segments are too short. */
  tooShort: number;
}

/**
 * Fillet (spec = radius) or chamfer every vertex of a polyline path between two straight
 * segments (POLYLINE option). Existing arc segments are left alone.
 */
export function cornersAll(path: Path, op: { kind: 'fillet'; R: number } | { kind: 'chamfer'; spec: ChamferSpec }): VertexOpResult {
  const segs = path.segs.filter((s) => segLength(s) > 1e-12);
  const n = segs.length;
  const closed = path.closed;
  const nv = closed ? n : n - 1; // vertex k joins segs[k] and segs[(k+1) % n]
  // remaining usable length at each segment's start / end
  const used = segs.map(() => ({ s: 0, e: 0 }));
  const results: (CornerResult | null)[] = new Array(Math.max(0, nv)).fill(null);
  let done = 0;
  let tooShort = 0;
  for (let k = 0; k < nv; k++) {
    const i = k;
    const j = (k + 1) % n;
    const a = segs[i];
    const b = segs[j];
    if (a.k !== 'L' || b.k !== 'L') continue;
    const turn = cross(segTangent(a, 1), segTangent(b, 0));
    if (Math.abs(turn) < 1e-10) continue; // collinear vertex
    const r =
      op.kind === 'fillet' ? cornerFillet(a, a.a, b, b.b, op.R, { keep1: 'a', keep2: 'b' }) : cornerChamfer(a, a.a, b, b.b, op.spec, { keep1: 'a', keep2: 'b' });
    if (isCornerError(r) || !r.conn) {
      if (isCornerError(r)) tooShort++;
      continue;
    }
    const da = dist(r.T1, a.b);
    const db = dist(r.T2, b.a);
    const la = segLength(a);
    const lb = segLength(b);
    if (used[i].s + da > la + 1e-9 || used[j].e + db > lb + 1e-9) {
      tooShort++;
      continue;
    }
    used[i].e = da;
    used[j].s = db;
    results[k] = r;
    done++;
  }
  if (!done) return { segs: path.segs, done, tooShort };
  // rebuild: trim each straight segment by its start / end consumption and insert connectors
  const out: PSeg[] = [];
  for (let i = 0; i < n; i++) {
    const s = segs[i];
    const prevK = closed ? (i - 1 + n) % n : i - 1;
    const prev = prevK >= 0 && prevK < nv ? results[prevK] : null;
    const next = i < nv ? results[i] : null;
    let a = s.a;
    let b = s.b;
    if (prev) a = prev.T2;
    if (next) b = next.T1;
    if (s.k === 'L') {
      if (dist(a, b) > 1e-12) out.push(L(a, b));
    } else out.push(s);
    if (next && next.conn) out.push(next.conn);
  }
  return { segs: out, done, tooShort };
}
