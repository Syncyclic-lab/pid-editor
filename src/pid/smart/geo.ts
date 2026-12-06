// Pure geometry for the smart P&ID tools (no DOM / app dependencies, unit tested).
//
// A "path" is the vertex/bulge representation shared by lines and polylines:
//   pts[i] -> pts[i+1] uses bulges[i] (0 = straight). bulges.length === pts.length.

import {
  type BBox,
  type Vec2,
  bboxEmpty,
  bboxExpand,
  bboxIntersects,
  bboxUnion,
  bboxWidth,
  bboxHeight,
  cross,
  dist,
  distPointSeg,
  dot,
  lerp,
  lineIntersect,
  norm,
  perp,
  projectOnLine,
  sub,
} from '../../core/geom';
import type { Entity, LineEnt, NewEntity, PolylineEnt } from '../../core/types';

export type LinearEnt = LineEnt | PolylineEnt;

export interface Path {
  pts: Vec2[];
  bulges: number[];
  closed: boolean;
}

const EPS = 1e-9;

export function isLinear(e: Entity | NewEntity | undefined | null): e is LinearEnt {
  return !!e && (e.type === 'line' || e.type === 'polyline');
}

export function pathOf(e: LinearEnt): Path {
  if (e.type === 'line') return { pts: [{ ...e.p1 }, { ...e.p2 }], bulges: [0, 0], closed: false };
  const n = e.pts.length;
  return {
    pts: e.pts.map((p) => ({ x: p.x, y: p.y })),
    bulges: Array.from({ length: n }, (_, i) => e.bulges?.[i] ?? 0),
    closed: !!e.closed && n > 2,
  };
}

export function segCount(p: Path): number {
  const n = p.pts.length;
  return p.closed ? n : Math.max(0, n - 1);
}

export function segOf(p: Path, i: number): { a: Vec2; b: Vec2; bulge: number } {
  const n = p.pts.length;
  return { a: p.pts[i], b: p.pts[(i + 1) % n], bulge: p.bulges[i] ?? 0 };
}

export function segLength(a: Vec2, b: Vec2, bulge = 0): number {
  const c = dist(a, b);
  if (Math.abs(bulge) < 1e-9) return c;
  const sweep = Math.abs(4 * Math.atan(bulge));
  const r = c / (2 * Math.sin(sweep / 2));
  return r * sweep;
}

export function pathLength(p: Path): number {
  let l = 0;
  for (let i = 0; i < segCount(p); i++) {
    const s = segOf(p, i);
    l += segLength(s.a, s.b, s.bulge);
  }
  return l;
}

/** Remove zero-length segments (consecutive duplicate points). */
export function cleanPath(p: Path, eps = 1e-7): Path {
  const n = p.pts.length;
  if (!n) return { pts: [], bulges: [], closed: p.closed };
  const pts: Vec2[] = [p.pts[0]];
  const bulges: number[] = [];
  for (let i = 1; i < n; i++) {
    if (dist(p.pts[i], pts[pts.length - 1]) <= eps) continue;
    bulges.push(p.bulges[i - 1] ?? 0);
    pts.push(p.pts[i]);
  }
  let closed = p.closed;
  if (closed) {
    if (pts.length > 1 && dist(pts[pts.length - 1], pts[0]) <= eps) {
      pts.pop();
      bulges.pop();
    }
    bulges.push(p.bulges[n - 1] ?? 0);
    if (pts.length < 3) closed = false;
  } else bulges.push(0);
  return { pts, bulges, closed };
}

/** Drop interior vertices that sit on a straight run (both adjacent segments straight). */
export function simplifyCollinear(p: Path, angTol = 1e-6): Path {
  if (p.closed || p.pts.length < 3) return p;
  const pts: Vec2[] = [p.pts[0]];
  const bulges: number[] = [];
  let pendingBulge = p.bulges[0] ?? 0;
  for (let i = 1; i < p.pts.length - 1; i++) {
    const prev = pts[pts.length - 1];
    const cur = p.pts[i];
    const next = p.pts[i + 1];
    const bIn = pendingBulge;
    const bOut = p.bulges[i] ?? 0;
    const d1 = norm(sub(cur, prev));
    const d2 = norm(sub(next, cur));
    if (Math.abs(bIn) < 1e-9 && Math.abs(bOut) < 1e-9 && Math.abs(cross(d1, d2)) < angTol && dot(d1, d2) > 0) {
      // skip cur; segment prev->next stays straight
      pendingBulge = 0;
      continue;
    }
    bulges.push(bIn);
    pts.push(cur);
    pendingBulge = bOut;
  }
  bulges.push(pendingBulge);
  pts.push(p.pts[p.pts.length - 1]);
  bulges.push(0);
  return { pts, bulges, closed: false };
}

export function reversePath(p: Path): Path {
  if (p.closed) {
    // keep pts[0] as start, walk backwards
    const n = p.pts.length;
    const pts = [p.pts[0], ...p.pts.slice(1).reverse()];
    const bulges: number[] = [];
    for (let k = 0; k < n; k++) {
      // new segment k goes pts'[k] -> pts'[k+1] which is old segment (n-1-k) reversed
      bulges.push(-(p.bulges[(n - 1 - k + n) % n] ?? 0));
    }
    return { pts, bulges, closed: true };
  }
  const n = p.pts.length;
  const pts = [...p.pts].reverse();
  const bulges: number[] = [];
  for (let k = 0; k < n - 1; k++) bulges.push(-(p.bulges[n - 2 - k] ?? 0));
  bulges.push(0);
  return { pts, bulges, closed: false };
}

/** Concatenate two open paths with a straight segment between a's last and b's first point. */
export function joinPaths(a: Path, b: Path): Path {
  const pts = [...a.pts, ...b.pts];
  const bulges = [...a.bulges.slice(0, a.pts.length - 1), 0, ...b.bulges];
  return cleanPath({ pts, bulges, closed: false });
}

// ------------------------------------------------------------------ gaps

export interface Gap {
  seg: number;
  /** Parameters along the segment (0..1); order does not matter. */
  t0: number;
  t1: number;
}

/**
 * Cut gaps out of a path. Returns the remaining pieces in path order (open paths).
 * Gaps on arc (bulged) segments are ignored. Degenerate pieces are dropped.
 */
export function cutPath(path: Path, gaps: Gap[], minLen = 1e-7): Path[] {
  const n = path.pts.length;
  const segs = segCount(path);
  if (!gaps.length || n < 2) return [path];
  const pieces: Path[] = [];
  let cur: Vec2[] = [path.pts[0]];
  let curB: number[] = [];
  let cutCount = 0;
  const finish = () => {
    pieces.push({ pts: cur, bulges: [...curB, 0], closed: false });
  };
  for (let i = 0; i < segs; i++) {
    const { a, b, bulge } = segOf(path, i);
    const gs = Math.abs(bulge) > 1e-9
      ? []
      : gaps
          .filter((g) => g.seg === i)
          .map((g) => [Math.max(0, Math.min(1, Math.min(g.t0, g.t1))), Math.max(0, Math.min(1, Math.max(g.t0, g.t1)))] as [number, number])
          .filter(([g0, g1]) => g1 - g0 > EPS)
          .sort((x, y) => x[0] - y[0]);
    if (!gs.length) {
      curB.push(bulge);
      cur.push(b);
      continue;
    }
    let tPrev = 0;
    for (const [g0r, g1] of gs) {
      const g0 = Math.max(g0r, tPrev);
      if (g1 <= g0 + EPS) continue;
      curB.push(0);
      cur.push(lerp(a, b, g0));
      finish();
      cutCount++;
      cur = [lerp(a, b, g1)];
      curB = [];
      tPrev = g1;
    }
    curB.push(0);
    cur.push(b);
  }
  finish();
  if (!cutCount) return [path];
  let out = pieces;
  if (path.closed && out.length > 1) {
    // the last piece ends at pts[0] where the first piece starts: merge them
    const last = out.pop()!;
    const first = out.shift()!;
    out = [joinAtCommon(last, first), ...out];
  }
  return out.map((p) => cleanPath(p)).filter((p) => p.pts.length >= 2 && pathLength(p) > minLen);
}

function joinAtCommon(a: Path, b: Path): Path {
  // a's last point == b's first point
  const pts = [...a.pts, ...b.pts.slice(1)];
  const bulges = [...a.bulges.slice(0, a.pts.length - 1), ...b.bulges];
  return { pts, bulges, closed: false };
}

// ------------------------------------------------------------------ hops

export interface HopSpan {
  seg: number;
  t0: number;
  t1: number;
}

/** Bulge (+1/-1) for a semicircular hop on a segment with direction d, preferring "up" (or "right" for vertical runs). */
export function hopBulge(d: Vec2): number {
  const dir = norm(d);
  const pref = Math.abs(dir.x) >= Math.abs(dir.y) - 1e-9 ? { x: 0, y: 1 } : { x: 1, y: 0 };
  const left = perp(dir);
  // positive bulge puts the arc on the right of the direction of travel
  return dot(left, pref) > 0 ? -1 : 1;
}

/** Insert semicircular hops (arc jumps) into straight segments. */
export function hopPath(path: Path, hops: HopSpan[]): Path {
  const n = path.pts.length;
  const segs = segCount(path);
  const pts: Vec2[] = [path.pts[0]];
  const bulges: number[] = [];
  for (let i = 0; i < segs; i++) {
    const { a, b, bulge } = segOf(path, i);
    const isLastClosing = path.closed && i === n - 1;
    const hs = Math.abs(bulge) > 1e-9
      ? []
      : hops
          .filter((h) => h.seg === i)
          .map((h) => [Math.min(h.t0, h.t1), Math.max(h.t0, h.t1)] as [number, number])
          .filter(([t0, t1]) => t0 > EPS && t1 < 1 - EPS && t1 - t0 > EPS)
          .sort((x, y) => x[0] - y[0]);
    let tPrev = 0;
    const hb = hopBulge(sub(b, a));
    for (const [t0, t1] of hs) {
      if (t0 < tPrev + EPS) continue;
      bulges.push(0);
      pts.push(lerp(a, b, t0));
      bulges.push(hb);
      pts.push(lerp(a, b, t1));
      tPrev = t1;
    }
    bulges.push(hs.length ? 0 : bulge);
    if (!isLastClosing) pts.push(b);
  }
  if (!path.closed) bulges.push(0);
  return { pts, bulges, closed: path.closed };
}

// ------------------------------------------------------------- crossings

export interface OtherSeg {
  a: Vec2;
  b: Vec2;
  /** Open ends of the path this segment belongs to (tees are not crossings). */
  ends: Vec2[];
}

/** Straight segments of a path with the path's open ends attached. */
export function straightSegs(p: Path): OtherSeg[] {
  const ends = p.closed || !p.pts.length ? [] : [p.pts[0], p.pts[p.pts.length - 1]];
  const res: OtherSeg[] = [];
  for (let i = 0; i < segCount(p); i++) {
    const s = segOf(p, i);
    if (Math.abs(s.bulge) > 1e-9 || dist(s.a, s.b) < EPS) continue;
    res.push({ a: s.a, b: s.b, ends });
  }
  return res;
}

/**
 * Find where a path's straight segments cross other segments and return the spans
 * (half-width r each side) to hop or gap. Crossings closer than 2r merge into one span.
 * Crossings at tees (either line ends there) are ignored; spans that do not fit
 * inside their segment are counted in `skipped`.
 */
export function findCrossingSpans(path: Path, others: OtherSeg[], r: number, tol: number): { spans: HopSpan[]; skipped: number; points: Vec2[] } {
  const own = path.closed || !path.pts.length ? [] : [path.pts[0], path.pts[path.pts.length - 1]];
  const spans: HopSpan[] = [];
  const points: Vec2[] = [];
  const skippedPts: Vec2[] = [];
  for (let i = 0; i < segCount(path); i++) {
    const { a, b, bulge } = segOf(path, i);
    if (Math.abs(bulge) > 1e-9) continue;
    const L = dist(a, b);
    if (L < EPS) continue;
    const ss: number[] = [];
    for (const o of others) {
      const x = lineIntersect(a, b, o.a, o.b);
      if (!x) continue;
      if (x.t < -1e-9 || x.t > 1 + 1e-9 || x.u < -1e-9 || x.u > 1 + 1e-9) continue;
      if (o.ends.some((q) => dist(q, x.pt) <= tol)) continue;
      if (own.some((q) => dist(q, x.pt) <= tol)) continue;
      ss.push(x.t * L);
    }
    if (!ss.length) continue;
    ss.sort((p, q) => p - q);
    const merged: [number, number, number[]][] = [];
    for (const s of ss) {
      const last = merged[merged.length - 1];
      if (last && s - r <= last[1] + 1e-9) {
        last[1] = Math.max(last[1], s + r);
        last[2].push(s);
      } else merged.push([s - r, s + r, [s]]);
    }
    for (const [s0, s1, list] of merged) {
      const ptsHere = list.map((s) => lerp(a, b, s / L));
      if (s0 < -1e-9 || s1 > L + 1e-9) {
        for (const q of ptsHere) if (!skippedPts.some((k) => dist(k, q) < tol)) skippedPts.push(q);
        continue;
      }
      spans.push({ seg: i, t0: s0 / L, t1: s1 / L });
      points.push(...ptsHere);
    }
  }
  return { spans, skipped: skippedPts.length, points };
}

// ----------------------------------------------------------- pipe lookup

export interface SegHit<T> {
  item: T;
  seg: number;
  t: number;
  d: number;
  a: Vec2;
  b: Vec2;
}

/** Nearest straight segment of a path to p. */
export function nearestStraightSeg(p: Path, q: Vec2): { seg: number; t: number; d: number; a: Vec2; b: Vec2 } | null {
  type Rec = { seg: number; t: number; d: number; a: Vec2; b: Vec2 };
  let best: Rec | null = null;
  let fallback: Rec | null = null;
  for (let i = 0; i < segCount(p); i++) {
    const { a, b, bulge } = segOf(p, i);
    if (dist(a, b) < EPS) continue;
    const pr = projectOnLine(q, a, b);
    const t = Math.max(0, Math.min(1, pr.t));
    const d = dist(q, lerp(a, b, t));
    const rec = { seg: i, t, d, a, b };
    if (Math.abs(bulge) > 1e-9) {
      if (!fallback || d < fallback.d) fallback = rec;
      continue;
    }
    if (!best || d < best.d) best = rec;
  }
  return best ?? fallback;
}

/**
 * Pick the best pipe segment passing through point p (within tol). If dir is given, the
 * segment must be roughly parallel to it. Candidates with a lower rank win, then distance.
 */
export function pickSegmentAt<T>(cands: { item: T; path: Path; rank: number }[], p: Vec2, dir: Vec2 | null, tol: number, parallelSin = 0.2): SegHit<T> | null {
  let best: SegHit<T> | null = null;
  let bestRank = Infinity;
  const nd = dir ? norm(dir) : null;
  for (const c of cands) {
    for (let i = 0; i < segCount(c.path); i++) {
      const { a, b, bulge } = segOf(c.path, i);
      if (Math.abs(bulge) > 1e-9) continue;
      const L = dist(a, b);
      if (L < EPS) continue;
      const d = distPointSeg(p, a, b);
      if (d > tol) continue;
      if (nd && Math.abs(cross(norm(sub(b, a)), nd)) > parallelSin) continue;
      const t = projectOnLine(p, a, b).t;
      if (c.rank < bestRank || (c.rank === bestRank && (!best || d < best.d))) {
        best = { item: c.item, seg: i, t, d, a, b };
        bestRank = c.rank;
      }
    }
  }
  return best;
}

// --------------------------------------------------------------- clouds

/**
 * Revision cloud around a box: a closed CCW path with outward arcs (positive bulge = arc on
 * the right of travel = outside for CCW). arc = target chord length of each scallop.
 */
export function cloudPath(b: BBox, arc: number, bulge = 0.5): Path {
  let box = b;
  const minSize = arc * 1.5;
  if (bboxWidth(box) < minSize) {
    const c = (box.minX + box.maxX) / 2;
    box = { ...box, minX: c - minSize / 2, maxX: c + minSize / 2 };
  }
  if (bboxHeight(box) < minSize) {
    const c = (box.minY + box.maxY) / 2;
    box = { ...box, minY: c - minSize / 2, maxY: c + minSize / 2 };
  }
  const corners: Vec2[] = [
    { x: box.minX, y: box.minY },
    { x: box.maxX, y: box.minY },
    { x: box.maxX, y: box.maxY },
    { x: box.minX, y: box.maxY },
  ];
  const pts: Vec2[] = [];
  for (let k = 0; k < 4; k++) {
    const a = corners[k];
    const c = corners[(k + 1) % 4];
    const n = Math.max(1, Math.round(dist(a, c) / arc));
    for (let i = 0; i < n; i++) pts.push(lerp(a, c, i / n));
  }
  return { pts, bulges: pts.map(() => bulge), closed: true };
}

/** Merge boxes that lie within `gap` of each other into clusters. */
export function clusterBoxes(boxes: BBox[], gap: number): { box: BBox; members: number[] }[] {
  let clusters = boxes.map((b, i) => ({ box: { ...b }, members: [i] }));
  const half = gap / 2;
  let merged = true;
  while (merged && clusters.length > 1) {
    merged = false;
    const next: typeof clusters = [];
    const used = new Array(clusters.length).fill(false);
    for (let i = 0; i < clusters.length; i++) {
      if (used[i]) continue;
      let c = clusters[i];
      used[i] = true;
      let grew = true;
      while (grew) {
        grew = false;
        for (let j = i + 1; j < clusters.length; j++) {
          if (used[j]) continue;
          if (bboxIntersects(bboxExpand(c.box, half), bboxExpand(clusters[j].box, half))) {
            c = { box: bboxUnion(c.box, clusters[j].box), members: [...c.members, ...clusters[j].members] };
            used[j] = true;
            grew = true;
            merged = true;
          }
        }
      }
      next.push(c);
    }
    clusters = next;
  }
  return clusters.map((c) => ({ box: c.box, members: c.members.sort((a, b) => a - b) }));
}

export function unionBoxes(boxes: BBox[]): BBox {
  return boxes.reduce((acc, b) => bboxUnion(acc, b), bboxEmpty());
}

// -------------------------------------------------------------- ordering

/**
 * Order items for sequential numbering.
 *  'columns': left -> right, items in the same column (x within band) top -> bottom.
 *  'rows':    top -> bottom, items in the same row (y within band) left -> right.
 */
export function orderByPosition(items: { id: string; p: Vec2 }[], mode: 'columns' | 'rows', band: number): string[] {
  const primary = (q: Vec2) => (mode === 'columns' ? q.x : -q.y);
  const secondary = (q: Vec2) => (mode === 'columns' ? -q.y : q.x);
  const sorted = [...items].sort((a, b) => primary(a.p) - primary(b.p) || secondary(a.p) - secondary(b.p));
  const groups: { id: string; p: Vec2 }[][] = [];
  let start = -Infinity;
  for (const it of sorted) {
    const v = primary(it.p);
    if (!groups.length || v - start > band) {
      groups.push([it]);
      start = v;
    } else groups[groups.length - 1].push(it);
  }
  return groups.flatMap((g) => g.sort((a, b) => secondary(a.p) - secondary(b.p) || primary(a.p) - primary(b.p)).map((it) => it.id));
}

// ------------------------------------------------------------- text angle

/** Normalise an angle so text drawn along it reads left-to-right or bottom-to-top. */
export function readableAngle(a: number): number {
  const TAU = Math.PI * 2;
  let r = ((a % TAU) + TAU) % TAU;
  if (r > Math.PI / 2 + 1e-9 && r <= (3 * Math.PI) / 2 + 1e-9) r -= Math.PI;
  if (r > Math.PI) r -= TAU;
  return r;
}
