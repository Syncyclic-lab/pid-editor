// OVERKILL: delete duplicate geometry, zero-length objects, merge collinear overlapping
// lines and optimise polylines. Designed for cleaning PDF / DXF imports (tens of thousands
// of objects): duplicate detection is sort-and-sweep, collinear grouping is clustered by
// direction then by offset, so typical drawings run in O(n log n).

import { type Vec2, TAU, angleOf, bboxOf, cross, dist, dot, norm, normAngle, polar, sub } from '../../../core/geom';
import type { Entity, PolylineEnt } from '../../../core/types';

export interface OverkillOpts {
  /** Numeric tolerance (drawing units). */
  tol: number;
  /** Properties to ignore when comparing objects. */
  ignore?: { layer?: boolean; color?: boolean; linetype?: boolean; lineweight?: boolean; ltscale?: boolean };
  /** Remove duplicate / collinear vertices inside polylines. */
  optimizePolylines?: boolean;
  /** Merge collinear lines that partially overlap (or are contained in each other). */
  combinePartial?: boolean;
  /** Merge collinear lines that touch end to end. */
  combineEndToEnd?: boolean;
}

export interface OverkillResult {
  remove: string[];
  update: Entity[];
  duplicates: number;
  zeroLength: number;
  merged: number;
  plineVertices: number;
}

const near = (a: Vec2, b: Vec2, tol: number) => Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol;
const nearN = (a: number | undefined, b: number | undefined, tol: number) => Math.abs((a ?? 0) - (b ?? 0)) <= tol;

function propKey(e: Entity, ig: OverkillOpts['ignore'] = {}): string {
  return [
    ig.layer ? '' : e.layer,
    ig.color ? '' : e.color ?? '',
    ig.linetype ? '' : (e.linetype ?? '').toUpperCase(),
    ig.lineweight ? '' : e.lineweight ?? '',
    ig.ltscale ? '' : e.ltscale ?? '',
  ].join('|');
}

// ------------------------------------------------------------------ per-type comparison

/** Sort key that differs by at most ~tol for geometrically equal objects. */
function sortKey(e: Entity): number {
  switch (e.type) {
    case 'line':
      return (e.p1.x + e.p2.x) / 2;
    case 'polyline':
    case 'wipeout': {
      const b = bboxOf(e.pts);
      return (b.minX + b.maxX) / 2;
    }
    case 'circle':
    case 'arc':
    case 'ellipse':
      return e.c.x;
    case 'hatch': {
      const b = bboxOf(e.loops.flat());
      return (b.minX + b.maxX) / 2;
    }
    case 'dimension':
      return (e.p1.x + e.p2.x) / 2;
    default:
      return (e as any).p?.x ?? 0;
  }
}

/** Extra grouping key (type-specific discrete data). */
function discreteKey(e: Entity): string {
  switch (e.type) {
    case 'polyline':
      return `${e.closed ? 1 : 0}|${e.pts.length}|${e.width ?? 0}|${JSON.stringify(e.arrows ?? null)}|${e.cloud ? 1 : 0}`;
    case 'text':
      return `${e.text}|${e.align}|${e.valign}|${e.font ?? ''}`;
    case 'mtext':
      return `${e.text}|${e.attach}|${e.font ?? ''}`;
    case 'insert':
      return `${e.block}|${e.attribs.map((a) => a.tag + '=' + a.value).join(';')}`;
    case 'hatch':
      return `${e.pattern}|${e.loops.length}|${e.loops.map((l) => l.length).join(',')}`;
    case 'wipeout':
      return `${e.pts.length}|${e.frame ? 1 : 0}`;
    case 'dimension':
      return `${e.kind}|${e.text ?? ''}`;
    case 'image':
      return e.asset;
    default:
      return '';
  }
}

function sameAngle(a: number, b: number, tol: number): boolean {
  const d = normAngle(a - b);
  return d <= tol || TAU - d <= tol;
}

function samePolyline(a: PolylineEnt, b: PolylineEnt, tol: number): boolean {
  const n = a.pts.length;
  if (n !== b.pts.length || a.closed !== b.closed) return false;
  const ba = (i: number) => a.bulges?.[i] ?? 0;
  const bb = (i: number) => b.bulges?.[i] ?? 0;
  const segs = a.closed ? n : n - 1;
  const btol = Math.max(1e-9, tol);
  const tryMap = (shift: number, rev: boolean): boolean => {
    for (let i = 0; i < n; i++) {
      const j = rev ? (shift - i + n) % n : (i + shift) % n;
      if (!near(a.pts[i], b.pts[j], tol)) return false;
    }
    for (let i = 0; i < segs; i++) {
      if (!rev) {
        if (Math.abs(ba(i) - bb((i + shift) % n)) > btol) return false;
      } else {
        // a's segment i (pts i -> i+1) is b's segment from j-1 -> j reversed
        const j = (shift - i - 1 + n) % n;
        if (Math.abs(ba(i) + bb(j)) > btol) return false;
      }
    }
    return true;
  };
  if (!a.closed) return tryMap(0, false) || tryMap(n - 1, true);
  for (let s = 0; s < n; s++) if (near(a.pts[0], b.pts[s], tol) && (tryMap(s, false) || tryMap(s, true))) return true;
  return false;
}

function arcEnds(e: { c: Vec2; r: number; a0: number; a1: number }): [Vec2, Vec2] {
  return [polar(e.c, e.a0, e.r), polar(e.c, e.a1, e.r)];
}

/** Geometric equality (properties compared separately). */
export function sameGeometry(a: Entity, b: Entity, tol: number): boolean {
  if (a.type !== b.type) return false;
  const angTol = 1e-6;
  switch (a.type) {
    case 'line': {
      const o = b as typeof a;
      return (near(a.p1, o.p1, tol) && near(a.p2, o.p2, tol)) || (near(a.p1, o.p2, tol) && near(a.p2, o.p1, tol));
    }
    case 'circle': {
      const o = b as typeof a;
      return near(a.c, o.c, tol) && nearN(a.r, o.r, tol);
    }
    case 'arc': {
      const o = b as typeof a;
      if (!near(a.c, o.c, tol) || !nearN(a.r, o.r, tol)) return false;
      const [a1, a2] = arcEnds(a);
      const [b1, b2] = arcEnds(o);
      return near(a1, b1, tol) && near(a2, b2, tol);
    }
    case 'ellipse': {
      const o = b as typeof a;
      if (!near(a.c, o.c, tol) || !nearN(a.rx, o.rx, tol) || !nearN(a.ry, o.ry, tol)) return false;
      const circ = Math.abs(a.rx - a.ry) <= tol;
      if (!circ && !sameAngle(a.rot, o.rot, angTol) && !sameAngle(a.rot + Math.PI, o.rot, angTol)) return false;
      return sameAngle(a.a0, o.a0, angTol) && sameAngle(a.a1, o.a1, angTol);
    }
    case 'polyline':
      return samePolyline(a, b as PolylineEnt, tol);
    case 'text': {
      const o = b as typeof a;
      return near(a.p, o.p, tol) && nearN(a.height, o.height, tol) && sameAngle(a.rot, o.rot, angTol) && nearN(a.widthFactor ?? 1, o.widthFactor ?? 1, 1e-6);
    }
    case 'mtext': {
      const o = b as typeof a;
      return near(a.p, o.p, tol) && nearN(a.height, o.height, tol) && sameAngle(a.rot, o.rot, angTol) && nearN(a.width, o.width, tol);
    }
    case 'insert': {
      const o = b as typeof a;
      return near(a.p, o.p, tol) && nearN(a.sx, o.sx, 1e-9) && nearN(a.sy, o.sy, 1e-9) && sameAngle(a.rot, o.rot, angTol);
    }
    case 'point': {
      const o = b as typeof a;
      return near(a.p, o.p, tol);
    }
    case 'hatch': {
      const o = b as typeof a;
      if (!nearN(a.patternScale ?? 1, o.patternScale ?? 1, 1e-9) || !nearN(a.patternAngle ?? 0, o.patternAngle ?? 0, 1e-9)) return false;
      return a.loops.every((l, i) => l.every((p, j) => near(p, o.loops[i][j], tol)));
    }
    case 'wipeout': {
      const o = b as typeof a;
      return a.pts.every((p, i) => near(p, o.pts[i], tol));
    }
    case 'dimension': {
      const o = b as typeof a;
      return near(a.p1, o.p1, tol) && near(a.p2, o.p2, tol) && near(a.pos, o.pos, tol);
    }
    case 'image': {
      const o = b as typeof a;
      return near(a.p, o.p, tol) && nearN(a.w, o.w, tol) && nearN(a.h, o.h, tol) && sameAngle(a.rot, o.rot, angTol);
    }
  }
  return false;
}

/** Duplicate detection: returns ids of duplicates (the first object in z order is kept). */
export function findDuplicates(ents: Entity[], opts: OverkillOpts): string[] {
  const tol = opts.tol;
  const groups = new Map<string, Entity[]>();
  for (const e of ents) {
    const k = e.type + '#' + propKey(e, opts.ignore) + '#' + discreteKey(e);
    let g = groups.get(k);
    if (!g) groups.set(k, (g = []));
    g.push(e);
  }
  const dup = new Set<string>();
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const items = g.map((e) => ({ e, k: sortKey(e) })).sort((a, b) => a.k - b.k || (a.e.z ?? 0) - (b.e.z ?? 0));
    for (let i = 0; i < items.length; i++) {
      if (dup.has(items[i].e.id)) continue;
      for (let j = i + 1; j < items.length && items[j].k - items[i].k <= tol * 2; j++) {
        if (dup.has(items[j].e.id)) continue;
        if (sameGeometry(items[i].e, items[j].e, tol)) {
          // keep the lower one in draw order
          const dropFirst = (items[i].e.z ?? 0) > (items[j].e.z ?? 0);
          dup.add(dropFirst ? items[i].e.id : items[j].e.id);
          if (dropFirst) break;
        }
      }
    }
  }
  return [...dup];
}

// ------------------------------------------------------------------ zero length / polylines

export function isZeroLength(e: Entity, tol: number): boolean {
  switch (e.type) {
    case 'line':
      return dist(e.p1, e.p2) <= tol;
    case 'circle':
    case 'arc':
      return e.r <= tol;
    case 'polyline':
      return e.pts.length < 2 || e.pts.every((p) => near(p, e.pts[0], tol));
    default:
      return false;
  }
}

/**
 * Remove consecutive duplicate vertices and collinear straight-through vertices.
 * Returns the optimised polyline (same id) or null when nothing changed.
 */
export function optimizePolyline(pl: PolylineEnt, tol: number): { ent: PolylineEnt; removed: number } | null {
  if (pl.pts.length < 3) return null;
  let pts = pl.pts.map((p) => ({ ...p }));
  let bul = pl.pts.map((_, i) => pl.bulges?.[i] ?? 0);
  const closed = pl.closed;
  let removed = 0;
  // 1. duplicate consecutive vertices (the zero-length segment's bulge is dropped)
  for (let i = 0; i < pts.length && pts.length > 2; ) {
    const j = i + 1;
    if (j >= pts.length) {
      if (closed && near(pts[i], pts[0], tol) && pts.length > 2) {
        pts.pop();
        bul.pop();
        removed++;
      }
      break;
    }
    if (near(pts[i], pts[j], tol)) {
      pts.splice(j, 1);
      bul.splice(i, 1);
      removed++;
    } else i++;
  }
  // 2. collinear vertices between two straight segments going the same way
  //    (keep them when mid-segment flow arrows depend on the vertex layout)
  if (!pl.arrows?.mid) {
    let changed = true;
    while (changed && pts.length > 2) {
      changed = false;
      const n = pts.length;
      const first = closed ? 0 : 1;
      const lastV = closed ? n - 1 : n - 2;
      for (let i = first; i <= lastV; i++) {
        const ip = (i - 1 + n) % n;
        const inx = (i + 1) % n;
        if (Math.abs(bul[ip]) > 1e-12 || Math.abs(bul[i]) > 1e-12) continue;
        const a = pts[ip];
        const b = pts[i];
        const c = pts[inx];
        const u = sub(c, a);
        const l = Math.hypot(u.x, u.y);
        if (l < 1e-12) continue;
        if (Math.abs(cross(norm(u), sub(b, a))) > tol) continue;
        if (dot(sub(b, a), u) <= 0 || dot(sub(c, b), u) <= 0) continue; // reversal, not a pass-through
        pts.splice(i, 1);
        bul.splice(i, 1);
        removed++;
        changed = true;
        break;
      }
      if (closed && pts.length <= 2) break;
    }
  }
  if (!removed) return null;
  const ent: PolylineEnt = { ...pl, pts };
  if (bul.some((b) => Math.abs(b) > 1e-12)) ent.bulges = bul;
  else delete ent.bulges;
  return { ent, removed };
}

// ------------------------------------------------------------------ collinear merge

interface LineLike {
  e: Entity;
  a: Vec2;
  b: Vec2;
  len: number;
  theta: number; // [0, PI)
}

function lineLike(e: Entity): LineLike | null {
  let a: Vec2, b: Vec2;
  if (e.type === 'line') [a, b] = [e.p1, e.p2];
  else if (e.type === 'polyline' && !e.closed && e.pts.length === 2 && !(e.bulges?.[0]) && !e.width && !e.arrows && !e.cloud) [a, b] = [e.pts[0], e.pts[1]];
  else return null;
  const l = dist(a, b);
  if (l < 1e-12) return null;
  let th = angleOf(a, b);
  if (th < 0) th += Math.PI;
  if (th >= Math.PI) th -= Math.PI;
  return { e, a, b, len: l, theta: th };
}

function collinear(p: LineLike, q: LineLike, tol: number): boolean {
  const up = norm(sub(p.b, p.a));
  const uq = norm(sub(q.b, q.a));
  return (
    Math.abs(cross(up, sub(q.a, p.a))) <= tol &&
    Math.abs(cross(up, sub(q.b, p.a))) <= tol &&
    Math.abs(cross(uq, sub(p.a, q.a))) <= tol &&
    Math.abs(cross(uq, sub(p.b, q.a))) <= tol
  );
}

/**
 * Merge collinear lines (and straight 2-point polylines) with the same properties.
 * Returns updated survivors and the ids that were absorbed.
 */
export function mergeCollinear(ents: Entity[], opts: OverkillOpts): { update: Entity[]; remove: string[] } {
  const tol = opts.tol;
  const partial = opts.combinePartial !== false;
  const endToEnd = !!opts.combineEndToEnd;
  const update: Entity[] = [];
  const remove: string[] = [];
  if (!partial && !endToEnd) return { update, remove };
  const byProps = new Map<string, LineLike[]>();
  for (const e of ents) {
    const l = lineLike(e);
    if (!l) continue;
    const k = propKey(e, opts.ignore);
    let g = byProps.get(k);
    if (!g) byProps.set(k, (g = []));
    g.push(l);
  }
  for (const items of byProps.values()) {
    if (items.length < 2) continue;
    // cluster by direction (with wrap-around at PI)
    items.sort((a, b) => a.theta - b.theta);
    const angEps = 1e-7;
    const clusters: LineLike[][] = [];
    let cur: LineLike[] = [];
    for (const it of items) {
      if (cur.length && it.theta - cur[cur.length - 1].theta > angEps) {
        clusters.push(cur);
        cur = [];
      }
      cur.push(it);
    }
    if (cur.length) clusters.push(cur);
    if (clusters.length > 1 && clusters[0][0].theta + Math.PI - clusters[clusters.length - 1][clusters[clusters.length - 1].length - 1].theta <= angEps) {
      clusters[0].push(...clusters.pop()!);
    }
    let ext = 0;
    for (const it of items) ext = Math.max(ext, Math.abs(it.a.x), Math.abs(it.a.y), Math.abs(it.b.x), Math.abs(it.b.y));
    for (const cl of clusters) {
      if (cl.length < 2) continue;
      const ref = cl[0];
      const u = norm(sub(ref.b, ref.a));
      const nrm = { x: -u.y, y: u.x };
      let spread = 0;
      for (const it of cl) spread = Math.max(spread, Math.abs(Math.sin(it.theta - ref.theta)));
      const win = tol * 2 + spread * ext * 2;
      const withD = cl.map((it) => ({ it, d: dot(nrm, it.a) })).sort((a, b) => a.d - b.d);
      // union-find over collinear pairs
      const parent = withD.map((_, i) => i);
      const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
      for (let i = 0; i < withD.length; i++)
        for (let j = i + 1; j < withD.length && withD[j].d - withD[i].d <= win; j++)
          if (find(i) !== find(j) && collinear(withD[i].it, withD[j].it, tol)) parent[find(j)] = find(i);
      const comps = new Map<number, LineLike[]>();
      withD.forEach((w, i) => {
        const r = find(i);
        if (!comps.has(r)) comps.set(r, []);
        comps.get(r)!.push(w.it);
      });
      for (const comp of comps.values()) {
        if (comp.length < 2) continue;
        mergeComponent(comp, u, tol, partial, endToEnd, update, remove);
      }
    }
  }
  return { update, remove };
}

function mergeComponent(comp: LineLike[], u: Vec2, tol: number, partial: boolean, endToEnd: boolean, update: Entity[], remove: string[]) {
  const o = comp[0].a;
  const iv = comp
    .map((it) => {
      const ta = dot(sub(it.a, o), u);
      const tb = dot(sub(it.b, o), u);
      return ta <= tb ? { it, lo: ta, hi: tb, plo: it.a, phi: it.b } : { it, lo: tb, hi: ta, plo: it.b, phi: it.a };
    })
    .sort((a, b) => a.lo - b.lo);
  let group = [iv[0]];
  let hi = iv[0].hi;
  let phi = iv[0].phi;
  const flush = () => {
    if (group.length > 1) {
      const keep = group.reduce((a, b) => (b.it.len > a.it.len ? b : a));
      const lo = group.reduce((a, b) => (b.lo < a.lo ? b : a));
      const ent = structuredClone(keep.it.e) as any;
      const start = { ...lo.plo };
      const end = { ...phi };
      // keep the survivor's direction
      const fwd = dot(sub(keep.it.b, keep.it.a), u) >= 0;
      const [p, q] = fwd ? [start, end] : [end, start];
      if (ent.type === 'line') {
        ent.p1 = p;
        ent.p2 = q;
      } else ent.pts = [p, q];
      update.push(ent);
      for (const g of group) if (g !== keep) remove.push(g.it.e.id);
    }
  };
  for (let i = 1; i < iv.length; i++) {
    const x = iv[i];
    const overlaps = x.lo < hi - tol;
    const touches = Math.abs(x.lo - hi) <= tol;
    if ((overlaps && partial) || (touches && (endToEnd || (partial && x.hi <= hi + tol)))) {
      group.push(x);
      if (x.hi > hi) {
        hi = x.hi;
        phi = x.phi;
      }
    } else {
      flush();
      group = [x];
      hi = x.hi;
      phi = x.phi;
    }
  }
  flush();
}

// ------------------------------------------------------------------ driver

export function overkill(ents: Entity[], opts: OverkillOpts): OverkillResult {
  const tol = Math.max(0, opts.tol);
  const remove = new Set<string>();
  const updated = new Map<string, Entity>();
  let zeroLength = 0;
  let plineVertices = 0;
  for (const e of ents)
    if (isZeroLength(e, tol)) {
      remove.add(e.id);
      zeroLength++;
    }
  let live = ents.filter((e) => !remove.has(e.id));
  if (opts.optimizePolylines !== false) {
    live = live.map((e) => {
      if (e.type !== 'polyline') return e;
      const r = optimizePolyline(e, tol);
      if (!r) return e;
      plineVertices += r.removed;
      updated.set(e.id, r.ent);
      return r.ent;
    });
  }
  const dups = findDuplicates(live, opts);
  for (const id of dups) {
    remove.add(id);
    updated.delete(id);
  }
  live = live.filter((e) => !remove.has(e.id));
  const m = mergeCollinear(live, opts);
  for (const id of m.remove) {
    remove.add(id);
    updated.delete(id);
  }
  for (const e of m.update) updated.set(e.id, e);
  return { remove: [...remove], update: [...updated.values()], duplicates: dups.length, zeroLength, merged: m.remove.length, plineVertices };
}
