// JOIN geometry: merge collinear lines and co-circular arcs, then chain end-to-end
// lines / arcs / open polylines into polylines (bulges keep arc segments exact).

import { type Vec2, TAU, cross, dist, dot, norm, normAngle, sub } from '../../../core/geom';
import type { Entity, NewEntity, PolylineEnt } from '../../../core/types';
import { A, type ASeg, L, type PSeg, entityToPath, pickProps, reverseSeg, segLength, segsToEntity, stripId } from './path';

export interface JoinResult {
  /** Ids of entities consumed by the join. */
  remove: string[];
  /** Replacement entities. */
  add: NewEntity[];
  /** Number of source objects that were merged into something else. */
  joined: number;
}

interface Piece {
  /** Source entities (selection order). */
  srcs: Entity[];
  segs: PSeg[];
  /** Arrow flags in the piece's current direction. */
  arrows?: { start?: boolean; end?: boolean; mid?: boolean; size?: number };
  merged: boolean;
}

const first = (p: Piece) => p.segs[0].a;
const last = (p: Piece) => p.segs[p.segs.length - 1].b;

function reversePiece(p: Piece): Piece {
  const ar = p.arrows ? { ...p.arrows, start: p.arrows.end, end: p.arrows.start } : undefined;
  return { ...p, segs: p.segs.map(reverseSeg).reverse(), arrows: ar };
}

/** Are two lines collinear (within tol) and overlapping or touching? */
export function linesMergeable(a: { p1: Vec2; p2: Vec2 }, b: { p1: Vec2; p2: Vec2 }, tol: number): boolean {
  const la = dist(a.p1, a.p2);
  const lb = dist(b.p1, b.p2);
  if (la < 1e-12 || lb < 1e-12) return false;
  const ua = norm(sub(a.p2, a.p1));
  const ub = norm(sub(b.p2, b.p1));
  const off = (p: Vec2, o: Vec2, u: Vec2) => Math.abs(cross(u, sub(p, o)));
  if (off(b.p1, a.p1, ua) > tol || off(b.p2, a.p1, ua) > tol || off(a.p1, b.p1, ub) > tol || off(a.p2, b.p1, ub) > tol) return false;
  const t1 = dot(sub(b.p1, a.p1), ua);
  const t2 = dot(sub(b.p2, a.p1), ua);
  const lo = Math.min(t1, t2);
  const hi = Math.max(t1, t2);
  return lo <= la + tol && hi >= -tol;
}

/** Merge collinear overlapping/touching lines into one line (endpoints at the extremes). */
function mergeLines(lines: Entity[], tol: number): Piece[] {
  const n = lines.length;
  const parent = lines.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const a = lines[i] as any;
      const b = lines[j] as any;
      if (linesMergeable(a, b, tol)) parent[find(j)] = find(i);
    }
  const groups = new Map<number, Entity[]>();
  lines.forEach((l, i) => {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(l);
  });
  const out: Piece[] = [];
  for (const g of groups.values()) {
    const src = g[0] as any;
    if (g.length === 1) {
      out.push({ srcs: g, segs: [L(src.p1, src.p2)], merged: false });
      continue;
    }
    const u = norm(sub(src.p2, src.p1));
    let lo = { t: Infinity, p: src.p1 as Vec2 };
    let hi = { t: -Infinity, p: src.p2 as Vec2 };
    for (const l of g as any[])
      for (const p of [l.p1, l.p2] as Vec2[]) {
        const t = dot(sub(p, src.p1), u);
        if (t < lo.t) lo = { t, p };
        if (t > hi.t) hi = { t, p };
      }
    out.push({ srcs: g, segs: [L(lo.p, hi.p)], merged: true });
  }
  return out;
}

/** Merge arcs lying on the same circle that touch or overlap. */
function mergeArcs(arcs: Entity[], tol: number): Piece[] {
  const groups: Entity[][] = [];
  for (const a of arcs as any[]) {
    const g = groups.find((gr) => dist((gr[0] as any).c, a.c) <= tol && Math.abs((gr[0] as any).r - a.r) <= tol);
    if (g) g.push(a);
    else groups.push([a]);
  }
  const out: Piece[] = [];
  for (const g of groups) {
    const base = g[0] as any;
    const angTol = tol / Math.max(base.r, 1e-12);
    // intervals (start, sweep) CCW
    let ivs = g.map((a: any) => ({ s: normAngle(a.a0), w: normAngle(a.a1 - a.a0) || TAU, srcs: [a] as Entity[] }));
    // repeatedly merge any two intervals that touch / overlap
    let changed = true;
    while (changed && ivs.length > 1) {
      changed = false;
      outer: for (let i = 0; i < ivs.length; i++)
        for (let j = 0; j < ivs.length; j++) {
          if (i === j) continue;
          const A1 = ivs[i];
          const B = ivs[j];
          // does B start inside (or at the end of) A?
          const d = normAngle(B.s - A1.s);
          if (d <= A1.w + angTol || TAU - d <= angTol) {
            const startOff = TAU - d <= angTol ? 0 : d;
            const w = Math.min(TAU, Math.max(A1.w, startOff + B.w));
            ivs[i] = { s: A1.s, w, srcs: [...A1.srcs, ...B.srcs] };
            ivs.splice(j, 1);
            changed = true;
            break outer;
          }
        }
    }
    for (const iv of ivs) {
      const full = iv.w >= TAU - angTol;
      out.push({
        srcs: iv.srcs,
        segs: [A(base.c, base.r, iv.s, full ? TAU : iv.w)],
        merged: iv.srcs.length > 1,
      });
    }
  }
  return out;
}

function pieceOf(e: Entity): Piece | null {
  if (e.type === 'polyline') {
    if (e.closed || e.pts.length < 2) return null;
    const path = entityToPath(e);
    if (!path) return null;
    const segs = path.segs.filter((s) => segLength(s) > 1e-12);
    if (!segs.length) return null;
    return { srcs: [e], segs, arrows: e.arrows ? { ...e.arrows } : undefined, merged: false };
  }
  return null;
}

/**
 * Join entities end to end. Lines that are collinear and overlap/touch become one line;
 * arcs on the same circle that touch become one arc (or a circle); everything that then
 * connects end to end (within tol) becomes one polyline per chain.
 */
export function joinEntities(ents: Entity[], tol = 1e-6): JoinResult {
  const order = new Map(ents.map((e, i) => [e.id, i]));
  const lines = ents.filter((e) => e.type === 'line' && dist(e.p1, e.p2) > 1e-12);
  const arcs = ents.filter((e) => e.type === 'arc' && e.r > 1e-12);
  let pieces: Piece[] = [...mergeLines(lines, tol), ...mergeArcs(arcs, tol)];
  for (const e of ents) {
    const p = pieceOf(e);
    if (p) pieces.push(p);
  }
  const rank = (p: Piece) => Math.min(...p.srcs.map((s) => order.get(s.id) ?? 0));
  pieces = pieces.sort((a, b) => rank(a) - rank(b));
  const used = new Array(pieces.length).fill(false);
  const remove: string[] = [];
  const add: NewEntity[] = [];
  let joined = 0;
  const closedPiece = (p: Piece) => p.segs.length === 1 && p.segs[0].k === 'A' && Math.abs(Math.abs((p.segs[0] as ASeg).sw) - TAU) < 1e-9;
  for (let s = 0; s < pieces.length; s++) {
    if (used[s]) continue;
    used[s] = true;
    let chain: Piece[] = [pieces[s]];
    if (!closedPiece(pieces[s])) {
      // grow at the end, then at the start
      for (const atEnd of [true, false]) {
        for (;;) {
          const tip = atEnd ? last(chain[chain.length - 1]) : first(chain[0]);
          let found = -1;
          let rev = false;
          let bestD = tol;
          for (let k = 0; k < pieces.length; k++) {
            if (used[k] || closedPiece(pieces[k])) continue;
            const ds = dist(first(pieces[k]), tip);
            const de = dist(last(pieces[k]), tip);
            if (atEnd) {
              if (ds <= bestD) [found, rev, bestD] = [k, false, ds];
              if (de <= bestD) [found, rev, bestD] = [k, true, de];
            } else {
              if (de <= bestD) [found, rev, bestD] = [k, false, de];
              if (ds <= bestD) [found, rev, bestD] = [k, true, ds];
            }
          }
          if (found < 0) break;
          used[found] = true;
          const pc = rev ? reversePiece(pieces[found]) : pieces[found];
          if (atEnd) chain.push(pc);
          else chain.unshift(pc);
          // stop when the chain closes on itself
          if (dist(first(chain[0]), last(chain[chain.length - 1])) <= tol && chain.length > 1) break;
        }
        if (chain.length > 1 && dist(first(chain[0]), last(chain[chain.length - 1])) <= tol) break;
      }
    }
    const srcs = chain.flatMap((p) => p.srcs);
    if (chain.length === 1) {
      const p = chain[0];
      if (!p.merged) continue;
      // merged lines / arcs on their own
      const base = [...p.srcs].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))[0];
      const ent = segsToEntity(p.segs, base);
      if (!ent) continue;
      remove.push(...p.srcs.map((x) => x.id));
      add.push(ent);
      joined += p.srcs.length;
      continue;
    }
    // polyline from the chain; snap tiny gaps by sharing vertices
    const segs: PSeg[] = [];
    for (const p of chain) for (const sg of p.segs) segs.push(sg);
    const closed = dist(segs[0].a, segs[segs.length - 1].b) <= tol;
    const pts: Vec2[] = [{ ...segs[0].a }];
    const bulges: number[] = [];
    for (let i = 0; i < segs.length; i++) {
      const sg = segs[i];
      bulges.push(sg.k === 'A' ? Math.tan(sg.sw / 4) : 0);
      pts.push({ ...sg.b });
    }
    if (closed) pts.pop();
    else bulges.push(0);
    const base = [...srcs].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))[0];
    const pl: any = base.type === 'polyline' ? stripId(base) : pickProps(base);
    pl.type = 'polyline';
    pl.pts = pts;
    pl.closed = closed;
    if (bulges.some((b) => Math.abs(b) > 1e-12)) pl.bulges = bulges;
    else delete pl.bulges;
    // flow arrows: start of the first piece, end of the last piece, mid if any piece had them
    const ar = {
      start: !closed && !!chain[0].arrows?.start,
      end: !closed && !!chain[chain.length - 1].arrows?.end,
      mid: chain.some((p) => p.arrows?.mid),
      size: (base as PolylineEnt).arrows?.size ?? chain.find((p) => p.arrows?.size)?.arrows?.size,
    };
    if (ar.start || ar.end || ar.mid) {
      pl.arrows = { ...(ar.start ? { start: true } : {}), ...(ar.end ? { end: true } : {}), ...(ar.mid ? { mid: true } : {}), ...(ar.size ? { size: ar.size } : {}) };
    } else delete pl.arrows;
    remove.push(...srcs.map((x) => x.id));
    add.push(pl as NewEntity);
    joined += srcs.length;
  }
  return { remove, add, joined };
}
