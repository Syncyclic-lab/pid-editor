// TRIM / EXTEND / BREAK geometry on lines, arcs, circles and polylines (incl. bulges).

import type { Curve } from '../../../core/entity-utils';
import { type BBox, type Vec2, TAU, add, bboxContainsPt, dist, mul, norm, normAngle, sub } from '../../../core/geom';
import type { Entity, NewEntity, PolylineEnt } from '../../../core/types';
import {
  A,
  L,
  type PSeg,
  type Path,
  circleHitAngles,
  closestParam,
  entityToPath,
  lengthAt,
  pathHits,
  pathLength,
  pathPoint,
  pathSub,
  rayHits,
  reversePath,
  segLength,
  segsToEntity,
  segsToPolyData,
} from './path';

export interface Piece {
  T0: number;
  T1: number;
}

export const TRIMMABLE = new Set(['line', 'arc', 'circle', 'polyline']);
export const EXTENDABLE = new Set(['line', 'arc', 'polyline']);

/** Cut parameters strictly inside the parameter domain. */
export function cutParams(path: Path, edges: Curve[]): number[] {
  const hits = pathHits(path, edges);
  if (path.closed) return hits;
  const n = path.segs.length;
  const total = pathLength(path);
  const tol = Math.max(1e-9, total * 1e-9);
  return hits.filter((t) => lengthAt(path, t) > tol && total - lengthAt(path, t) > tol && t > 0 && t < n);
}

/** Split the domain at the cut parameters. Closed paths need >= 1 cut (otherwise one whole-loop piece). */
export function splitPieces(path: Path, cuts: number[]): Piece[] {
  const n = path.segs.length;
  if (!path.closed) {
    const ts = [0, ...cuts, n];
    const res: Piece[] = [];
    for (let i = 1; i < ts.length; i++) res.push({ T0: ts[i - 1], T1: ts[i] });
    return res;
  }
  if (!cuts.length) return [{ T0: 0, T1: n }];
  return cuts.map((c, i) => ({ T0: c, T1: i + 1 < cuts.length ? cuts[i + 1] : cuts[0] + n }));
}

export function pieceContains(path: Path, pc: Piece, T: number, eps = 1e-9): boolean {
  if (T >= pc.T0 - eps && T <= pc.T1 + eps) return true;
  const n = path.segs.length;
  return path.closed && T + n >= pc.T0 - eps && T + n <= pc.T1 + eps;
}

export interface TrimOutcome {
  /** Replacement entities ([] = the entity is deleted). */
  result: NewEntity[];
  /** Geometry of the removed portions (for previews). */
  removed: PSeg[][];
}

export interface TrimOpts {
  /** Quick mode: an object without any cutting edge is deleted when picked. */
  deleteIfNoCuts?: boolean;
}

/**
 * Generic trim: split at the cutting edges and remove the pieces for which flag() is true.
 * Kept neighbouring pieces are merged again. Returns null when nothing would change.
 */
export function trimEntity(e: Entity, edges: Curve[], flag: (pc: Piece, path: Path) => boolean, opts: TrimOpts = {}): TrimOutcome | null {
  const path = entityToPath(e);
  if (!path || !path.segs.length) return null;
  const cuts = cutParams(path, edges);
  if (!cuts.length && !opts.deleteIfNoCuts) return null;
  if (path.closed && cuts.length === 1) return null;
  const pcs = splitPieces(path, cuts);
  const rm = pcs.map((pc) => flag(pc, path));
  if (!rm.some(Boolean)) return null;
  return { result: rebuild(e, path, pcs, rm), removed: pcs.filter((_, i) => rm[i]).map((pc) => pathSub(path, pc.T0, pc.T1)) };
}

/** Trim the piece of e nearest to the pick point. */
export function trimAtPoint(e: Entity, edges: Curve[], pick: Vec2, opts: TrimOpts = {}): TrimOutcome | null {
  const path = entityToPath(e);
  if (!path) return null;
  const tp = closestParam(path, pick).T;
  let done = false;
  return trimEntity(
    e,
    edges,
    (pc, p) => {
      if (done) return false;
      const hit = pieceContains(p, pc, tp);
      if (hit) done = true;
      return hit;
    },
    opts,
  );
}

/** Trim every piece of e crossed by the fence (open polyline of points). */
export function trimByFence(e: Entity, edges: Curve[], fence: Vec2[], opts: TrimOpts = {}): TrimOutcome | null {
  const path = entityToPath(e);
  if (!path || fence.length < 2) return null;
  const fc: Curve[] = [];
  for (let i = 1; i < fence.length; i++) fc.push({ k: 'seg', a: fence[i - 1], b: fence[i] });
  const hits = pathHits(path, fc);
  if (!hits.length) return null;
  return trimEntity(e, edges, (pc, p) => hits.some((t) => pieceContains(p, pc, t, 1e-12) && !isCut(pc, t, p)), opts);
}

function isCut(pc: Piece, t: number, p: Path): boolean {
  const n = p.segs.length;
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-9 || (p.closed && Math.abs(Math.abs(a - b) - n) < 1e-9);
  return near(t, pc.T0) || near(t, pc.T1);
}

/** Trim every piece of e that lies (partly) inside the box. */
export function trimByWindow(e: Entity, edges: Curve[], box: BBox, opts: TrimOpts = {}): TrimOutcome | null {
  const path = entityToPath(e);
  if (!path) return null;
  const corners = [
    { x: box.minX, y: box.minY },
    { x: box.maxX, y: box.minY },
    { x: box.maxX, y: box.maxY },
    { x: box.minX, y: box.maxY },
  ];
  const bc: Curve[] = corners.map((a, i) => ({ k: 'seg' as const, a, b: corners[(i + 1) % 4] }));
  const hits = pathHits(path, bc);
  return trimEntity(
    e,
    edges,
    (pc, p) => {
      for (let k = 1; k < 8; k++) if (bboxContainsPt(box, pathPoint(p, pc.T0 + ((pc.T1 - pc.T0) * k) / 8))) return true;
      return hits.some((t) => pieceContains(p, pc, t, 1e-12) && !isCut(pc, t, p));
    },
    opts,
  );
}

/** Build entities for the kept pieces (adjacent kept pieces are merged). */
export function rebuild(e: Entity, path: Path, pcs: Piece[], rm: boolean[]): NewEntity[] {
  const n = path.segs.length;
  const runs: Piece[] = [];
  if (path.closed) {
    if (rm.every(Boolean)) return [];
    const start = rm.findIndex((r) => r);
    let cur: Piece | null = null;
    for (let k = 1; k <= pcs.length; k++) {
      const i = (start + k) % pcs.length;
      if (rm[i]) {
        if (cur) runs.push(cur);
        cur = null;
        continue;
      }
      const pc = pcs[i];
      if (cur) cur.T1 += pc.T1 - pc.T0;
      else cur = { T0: pc.T0, T1: pc.T1 };
    }
    if (cur) runs.push(cur);
  } else {
    let cur: Piece | null = null;
    pcs.forEach((pc, i) => {
      if (rm[i]) {
        if (cur) runs.push(cur);
        cur = null;
        return;
      }
      if (cur) cur.T1 = pc.T1;
      else cur = { T0: pc.T0, T1: pc.T1 };
    });
    if (cur) runs.push(cur);
  }
  const out: NewEntity[] = [];
  for (const r of runs) {
    const segs = pathSub(path, r.T0, r.T1);
    if (!segs.length || segs.reduce((a, s) => a + segLength(s), 0) < 1e-12) continue;
    const ent = segsToEntity(segs, e, false);
    if (!ent) continue;
    if (ent.type === 'polyline' && e.type === 'polyline' && e.arrows) {
      const ar = { ...e.arrows };
      if (path.closed) {
        ar.start = false;
        ar.end = false;
      } else {
        if (r.T0 > 1e-12) ar.start = false;
        if (r.T1 < n - 1e-12) ar.end = false;
      }
      (ent as PolylineEnt).arrows = ar;
      if (!ar.start && !ar.end && !ar.mid) delete (ent as any).arrows;
    }
    out.push(ent);
  }
  return out;
}

// ------------------------------------------------------------------ extend

export interface ExtendOutcome {
  entity: Entity;
  /** Added geometry (for previews). */
  added: PSeg;
  end: 'start' | 'end';
}

/** Extend the end of the path to the nearest boundary. Returns the new last segment or null. */
export function extendPathEnd(path: Path, edges: Curve[]): PSeg | null {
  const s = path.segs[path.segs.length - 1];
  if (!s) return null;
  if (s.k === 'L') {
    const l = dist(s.a, s.b);
    if (l < 1e-12) return null;
    const u = norm(sub(s.b, s.a));
    let best = Infinity;
    const tol = Math.max(1e-9, l * 1e-9);
    for (const cv of edges) for (const d of rayHits(s.b, u, cv)) if (d > tol && d < best) best = d;
    if (!isFinite(best)) return null;
    return L(s.a, add(s.b, mul(u, best)));
  }
  const endAng = s.a0 + s.sw;
  const asw = Math.abs(s.sw);
  let best = Infinity;
  for (const cv of edges)
    for (const phi of circleHitAngles(s.c, s.r, cv)) {
      const ext = s.sw > 0 ? normAngle(phi - endAng) : normAngle(endAng - phi);
      const eps = 1e-9;
      if (ext > eps && ext < TAU - eps && asw + ext < TAU - 1e-7 && ext < best) best = ext;
    }
  if (!isFinite(best)) return null;
  const r = A(s.c, s.r, s.a0, s.sw + (s.sw > 0 ? best : -best));
  r.a = { ...s.a };
  return r;
}

/** Which end of an open entity is nearer the pick point (along the path). */
export function nearerEnd(path: Path, pick: Vec2): 'start' | 'end' {
  const T = closestParam(path, pick).T;
  return lengthAt(path, T) <= pathLength(path) / 2 ? 'start' : 'end';
}

/** Extend line / arc / open polyline at the end nearest the pick point. */
export function extendEntity(e: Entity, edges: Curve[], pick: Vec2, which?: 'start' | 'end'): ExtendOutcome | null {
  if (!EXTENDABLE.has(e.type)) return null;
  if (e.type === 'polyline' && e.closed) return null;
  let path = entityToPath(e);
  if (!path || !path.segs.length) return null;
  const end = which ?? nearerEnd(path, pick);
  if (end === 'start') path = reversePath(path);
  const seg = extendPathEnd(path, edges);
  if (!seg) return null;
  const segs = [...path.segs.slice(0, -1), seg];
  let added: PSeg;
  const old = path.segs[path.segs.length - 1];
  if (seg.k === 'L') added = L(old.b, seg.b);
  else added = A(seg.c, seg.r, (old as any).a0 + (old as any).sw, seg.sw - (old as any).sw);
  let fin: PSeg[] = segs;
  if (end === 'start') fin = reversePath({ segs, closed: false }).segs;
  return { entity: applySegs(e, fin), added, end };
}

/** Write a segment chain back into an entity of the same type (same id). */
export function applySegs(e: Entity, segs: PSeg[]): Entity {
  if (e.type === 'line') return { ...e, p1: { ...segs[0].a }, p2: { ...segs[segs.length - 1].b } };
  if (e.type === 'arc') {
    const s = segs[0];
    if (s.k !== 'A') return e;
    const a0 = s.sw >= 0 ? s.a0 : s.a0 + s.sw;
    return { ...e, a0: normAngle(a0), a1: normAngle(a0 + Math.abs(s.sw)) };
  }
  if (e.type === 'polyline') {
    const { pts, bulges } = segsToPolyData(segs, e.closed);
    const r: PolylineEnt = { ...e, pts };
    if (bulges.some((b) => Math.abs(b) > 1e-12)) r.bulges = bulges;
    else delete r.bulges;
    return r;
  }
  return e;
}

// ------------------------------------------------------------------ break

/**
 * Remove the portion of e between two points (BREAK). For circles / closed polylines the
 * portion from p1 to p2 in the path direction (CCW for circles) is removed.
 * Returns replacement entities or null when the object can't be broken.
 */
export function breakEntity(e: Entity, p1: Vec2, p2: Vec2): NewEntity[] | null {
  const path = entityToPath(e);
  if (!path || !path.segs.length) return null;
  const n = path.segs.length;
  let T1 = closestParam(path, p1).T;
  let T2 = closestParam(path, p2).T;
  const out: NewEntity[] = [];
  if (!path.closed) {
    if (T1 > T2) [T1, T2] = [T2, T1];
    if (T2 - T1 < 1e-12) return breakAtPoint(e, p1);
    const a = pathSub(path, 0, T1);
    const b = pathSub(path, T2, n);
    for (const [segs, first, last] of [
      [a, true, false],
      [b, false, true],
    ] as const) {
      if (!segs.length || segs.reduce((x, s) => x + segLength(s), 0) < 1e-12) continue;
      const ent = segsToEntity(segs, e, false);
      if (ent) out.push(fixArrows(ent, e, first, last));
    }
    return out;
  }
  if (Math.abs(T1 - T2) < 1e-12) return breakAtPoint(e, p1);
  if (T2 < T1) T2 += n;
  // keep from T2 forward around to T1
  const segs = pathSub(path, T2, T1 + n);
  if (!segs.length) return [];
  const ent = segsToEntity(segs, e, false);
  return ent ? [fixArrows(ent, e, false, false)] : [];
}

/** Geometry removed by breakEntity(e, p1, p2) (for previews). */
export function breakRemoved(e: Entity, p1: Vec2, p2: Vec2): PSeg[] {
  const path = entityToPath(e);
  if (!path || !path.segs.length) return [];
  const n = path.segs.length;
  let T1 = closestParam(path, p1).T;
  let T2 = closestParam(path, p2).T;
  if (!path.closed) {
    if (T1 > T2) [T1, T2] = [T2, T1];
    return pathSub(path, T1, T2);
  }
  if (T2 < T1) T2 += n;
  return pathSub(path, T1, T2);
}

/** Split e into two at a point (BREAKATPOINT). Closed polylines are opened at the point. */
export function breakAtPoint(e: Entity, p: Vec2): NewEntity[] | null {
  const path = entityToPath(e);
  if (!path || !path.segs.length) return null;
  if (e.type === 'circle') return null;
  const n = path.segs.length;
  const T = closestParam(path, p).T;
  if (path.closed) {
    const segs = pathSub(path, T, T + n);
    const ent = segsToEntity(segs, e, false);
    return ent ? [fixArrows(ent, e, false, false)] : null;
  }
  const total = pathLength(path);
  const l = lengthAt(path, T);
  if (l < 1e-9 * Math.max(1, total) || total - l < 1e-9 * Math.max(1, total)) return null;
  const a = segsToEntity(pathSub(path, 0, T), e, false);
  const b = segsToEntity(pathSub(path, T, n), e, false);
  if (!a || !b) return null;
  return [fixArrows(a, e, true, false), fixArrows(b, e, false, true)];
}

function fixArrows(ent: NewEntity, src: Entity, isFirst: boolean, isLast: boolean): NewEntity {
  if (ent.type !== 'polyline' || src.type !== 'polyline' || !src.arrows) return ent;
  const ar = { ...src.arrows };
  if (!isFirst) ar.start = false;
  if (!isLast) ar.end = false;
  const r = { ...ent } as any;
  if (ar.start || ar.end || ar.mid) r.arrows = ar;
  else delete r.arrows;
  return r;
}
