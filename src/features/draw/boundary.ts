// Hatch boundary detection: find the smallest region enclosing a point, from arbitrary
// line work (closed shapes, or regions formed by separate lines/arcs), plus islands.
// Pure (no DOM) so it can be unit tested.

import RBush from 'rbush';
import { type Vec2, TAU, arcPoints, arcSweep, bulgePoints, cross, dist, ellipsePoints, lerp, lineIntersect, pointInPolygon, polar, polygonArea, projectOnLine, sub } from '../../core/geom';
import type { Entity } from '../../core/types';
import type { Prim } from '../../render/flatten';

/** A polyline path in world coordinates (closed = last point connects to the first). */
export interface PathSrc {
  pts: Vec2[];
  closed: boolean;
  /** Source entity id. */
  id?: string;
}

export interface BoundaryResult {
  /** Outer boundary (CCW). */
  outer: Vec2[];
  /** Island loops inside the outer boundary (CCW). */
  islands: Vec2[][];
  /** Ids of the entities forming the outer boundary. */
  ids: string[];
}

export interface BoundaryOpts {
  /** Gap / merge tolerance in world units. */
  tol: number;
  /** Detect islands (default true). */
  islands?: boolean;
  /** Abort when more segments than this are involved (default 150000). */
  maxSegs?: number;
}

interface Seg {
  a: Vec2;
  b: Vec2;
  id?: string;
  ts: number[];
}

interface BoxItem {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  i: number;
}

/** Number of chords for an arc so chords are not much shorter than tol (and the curve stays smooth). */
function arcSegs(r: number, sweep: number, tol: number): number {
  const byTol = tol > 0 ? Math.floor((r * sweep) / (3 * tol)) : 128;
  return Math.max(Math.ceil(sweep / (Math.PI / 2)) * 2, Math.min(Math.ceil(sweep / (Math.PI / 64)), byTol));
}

function arcPath(c: Vec2, r: number, a0: number, sweep: number, tol: number): Vec2[] {
  const n = arcSegs(r, sweep, tol);
  const pts: Vec2[] = [];
  for (let i = 0; i <= n; i++) pts.push(polar(c, a0 + (sweep * i) / n, r));
  return pts;
}

/** Drop vertices closer than tol to the previously kept one (keeps the last vertex exact). */
export function thinPath(pts: Vec2[], tol: number, closed: boolean): Vec2[] {
  if (pts.length < 3 || !(tol > 0)) return pts;
  const out: Vec2[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i];
    if (dist(out[out.length - 1], p) > tol) out.push(p);
    else if (i === pts.length - 1 && !closed) out[out.length - 1] = p;
  }
  if (closed && out.length > 2 && dist(out[0], out[out.length - 1]) <= tol) out.pop();
  return out;
}

/**
 * Boundary paths of an entity from its *geometry* (no linetype marks or flow arrows, which
 * would otherwise show up as tiny islands). Block references use their render primitives.
 * Returns [] for entities that never act as hatch boundaries (text, hatch, dimensions...).
 */
export function entityPaths(e: Entity, tol: number, prims?: () => Prim[]): PathSrc[] {
  const id = e.id;
  const P = (pts: Vec2[], closed: boolean): PathSrc[] => {
    const t = thinPath(pts, tol * 0.5, closed);
    return t.length >= 2 ? [{ pts: t, closed: closed && t.length >= 3, id }] : [];
  };
  switch (e.type) {
    case 'line':
      return P([e.p1, e.p2], false);
    case 'polyline': {
      const n = e.pts.length;
      if (n < 2) return [];
      const out: Vec2[] = [e.pts[0]];
      const segs = e.closed ? n : n - 1;
      for (let i = 0; i < segs; i++) {
        const a = e.pts[i];
        const b = e.pts[(i + 1) % n];
        const bu = e.bulges?.[i] ?? 0;
        if (Math.abs(bu) > 1e-9) {
          const sweep = Math.abs(4 * Math.atan(bu));
          const r = dist(a, b) / (2 * Math.sin(sweep / 2));
          const k = arcSegs(r, sweep, tol);
          out.push(...bulgePoints(a, b, bu, sweep / k + 1e-12).slice(1));
        } else out.push(b);
      }
      if (e.closed) out.pop();
      return P(out, e.closed);
    }
    case 'circle': {
      const pts = arcPath(e.c, e.r, 0, TAU, tol);
      pts.pop();
      return P(pts, true);
    }
    case 'arc':
      return P(arcPath(e.c, e.r, e.a0, arcSweep(e.a0, e.a1), tol), false);
    case 'ellipse': {
      const full = Math.abs(arcSweep(e.a0, e.a1) - TAU) < 1e-9;
      const pts = ellipsePoints(e.c, e.rx, e.ry, e.rot, e.a0, full ? e.a0 + TAU : e.a1, Math.min(128, Math.max(16, arcSegs(e.rx, TAU, tol))));
      if (full) pts.pop();
      return P(pts, full);
    }
    case 'insert':
      return prims ? primsToPaths(prims(), id, Math.PI / 48).flatMap((p) => P(p.pts, p.closed)) : [];
    default:
      return [];
  }
}

/** Convert render primitives of one entity into boundary paths. */
export function primsToPaths(prims: Prim[], id?: string, arcStep = Math.PI / 32, skipFilled = false): PathSrc[] {
  const out: PathSrc[] = [];
  for (const pr of prims) {
    if (skipFilled && 'fill' in pr && pr.fill) continue;
    if (pr.k === 'poly') {
      let cur: Vec2[] = [];
      const flush = (closed: boolean) => {
        if (cur.length >= 2) out.push({ pts: cur, closed: closed && cur.length >= 3, id });
        cur = [];
      };
      const hasBreaks = pr.pts.some((q) => Number.isNaN(q.x));
      for (const q of pr.pts) {
        if (Number.isNaN(q.x)) flush(pr.closed);
        else cur.push(q);
      }
      flush(pr.closed || hasBreaks);
    } else if (pr.k === 'arc') {
      if (pr.full) {
        const pts = arcPoints(pr.c, pr.r, 0, TAU, arcStep);
        pts.pop();
        out.push({ pts, closed: true, id });
      } else out.push({ pts: arcPoints(pr.c, pr.r, pr.a0, pr.a1, arcStep), closed: false, id });
    } else if (pr.k === 'wipe') {
      out.push({ pts: pr.pts, closed: true, id });
    }
  }
  return out;
}

/** Closed loops of a set of paths (for "select objects" hatching). */
export function closedLoops(paths: PathSrc[]): Vec2[][] {
  return paths.filter((p) => p.closed && p.pts.length >= 3).map((p) => p.pts);
}

class VertexIndex {
  pts: Vec2[] = [];
  private grid = new Map<string, number[]>();
  constructor(private tol: number) {}

  private key(ix: number, iy: number) {
    return ix + ',' + iy;
  }

  get(p: Vec2): number {
    const cs = this.tol;
    const ix = Math.floor(p.x / cs);
    const iy = Math.floor(p.y / cs);
    let best = -1;
    let bestD = this.tol;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        const cell = this.grid.get(this.key(ix + dx, iy + dy));
        if (!cell) continue;
        for (const vi of cell) {
          const d = dist(this.pts[vi], p);
          if (d <= bestD) {
            bestD = d;
            best = vi;
          }
        }
      }
    if (best >= 0) return best;
    const id = this.pts.length;
    this.pts.push({ x: p.x, y: p.y });
    const k = this.key(ix, iy);
    const cell = this.grid.get(k);
    if (cell) cell.push(id);
    else this.grid.set(k, [id]);
    return id;
  }
}

interface Graph {
  V: Vec2[];
  /** Sorted (by angle) neighbor lists. */
  adj: number[][];
  /** Undirected edges (u < v) with source ids. */
  edges: { u: number; v: number; ids: Set<string> }[];
  edgeIndex: Map<string, number>;
  comp: number[];
}

const ekey = (u: number, v: number) => (u < v ? u + '_' + v : v + '_' + u);

/** Build the planar graph: split all segments at their mutual intersections. */
export function buildGraph(paths: PathSrc[], tol: number, maxSegs = 150000): Graph {
  const segs: Seg[] = [];
  const tiny = tol * 1e-3;
  for (const path of paths) {
    const n = path.pts.length;
    if (n < 2) continue;
    const m = path.closed ? n : n - 1;
    for (let i = 0; i < m; i++) {
      const a = path.pts[i];
      const b = path.pts[(i + 1) % n];
      if (!Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
      if (dist(a, b) <= tiny) continue;
      segs.push({ a, b, id: path.id, ts: [0, 1] });
    }
  }
  if (segs.length > maxSegs) throw new Error(`Too many objects for boundary detection (${segs.length} segments). Zoom in closer.`);

  const tree = new RBush<BoxItem>();
  tree.load(
    segs.map((s, i) => ({
      minX: Math.min(s.a.x, s.b.x) - tol,
      minY: Math.min(s.a.y, s.b.y) - tol,
      maxX: Math.max(s.a.x, s.b.x) + tol,
      maxY: Math.max(s.a.y, s.b.y) + tol,
      i,
    })),
  );
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const li = dist(s.a, s.b);
    const found = tree.search({
      minX: Math.min(s.a.x, s.b.x) - tol,
      minY: Math.min(s.a.y, s.b.y) - tol,
      maxX: Math.max(s.a.x, s.b.x) + tol,
      maxY: Math.max(s.a.y, s.b.y) + tol,
    });
    for (const it of found) {
      const j = it.i;
      if (j <= i) continue;
      const o = segs[j];
      const lj = dist(o.a, o.b);
      const r = lineIntersect(s.a, s.b, o.a, o.b);
      const et = tol / li;
      const eu = tol / lj;
      if (r) {
        if (r.t >= -et && r.t <= 1 + et && r.u >= -eu && r.u <= 1 + eu) {
          s.ts.push(Math.max(0, Math.min(1, r.t)));
          o.ts.push(Math.max(0, Math.min(1, r.u)));
        }
        continue;
      }
      // parallel: collinear overlap -> split each at the other's endpoints
      if (dist(projectOnLine(o.a, s.a, s.b).pt, o.a) > tol) continue;
      for (const q of [o.a, o.b]) {
        const pr = projectOnLine(q, s.a, s.b);
        if (pr.t > -et && pr.t < 1 + et && dist(pr.pt, q) <= tol) s.ts.push(Math.max(0, Math.min(1, pr.t)));
      }
      for (const q of [s.a, s.b]) {
        const pr = projectOnLine(q, o.a, o.b);
        if (pr.t > -eu && pr.t < 1 + eu && dist(pr.pt, q) <= tol) o.ts.push(Math.max(0, Math.min(1, pr.t)));
      }
    }
  }

  const vi = new VertexIndex(Math.max(tol, 1e-12));
  const edges: Graph['edges'] = [];
  const edgeIndex = new Map<string, number>();
  for (const s of segs) {
    const ts = [...new Set(s.ts)].sort((x, y) => x - y);
    let prev = -1;
    for (const t of ts) {
      const v = vi.get(lerp(s.a, s.b, t));
      if (prev >= 0 && v !== prev) {
        const k = ekey(prev, v);
        const ex = edgeIndex.get(k);
        if (ex === undefined) {
          edgeIndex.set(k, edges.length);
          edges.push({ u: Math.min(prev, v), v: Math.max(prev, v), ids: new Set(s.id ? [s.id] : []) });
        } else if (s.id) edges[ex].ids.add(s.id);
      }
      prev = v;
    }
  }
  const V = vi.pts;

  // prune dangling edges (degree-1 vertices) iteratively
  const nb: Set<number>[] = V.map(() => new Set<number>());
  for (const e of edges) {
    nb[e.u].add(e.v);
    nb[e.v].add(e.u);
  }
  const stack: number[] = [];
  for (let i = 0; i < V.length; i++) if (nb[i].size === 1) stack.push(i);
  while (stack.length) {
    const x = stack.pop()!;
    if (nb[x].size !== 1) continue;
    const y = [...nb[x]][0];
    nb[x].delete(y);
    nb[y].delete(x);
    if (nb[y].size === 1) stack.push(y);
  }
  const keptEdges: Graph['edges'] = [];
  const keptIndex = new Map<string, number>();
  for (const e of edges) {
    if (!nb[e.u].has(e.v)) continue;
    keptIndex.set(ekey(e.u, e.v), keptEdges.length);
    keptEdges.push(e);
  }
  const adj = nb.map((s, i) => [...s].sort((p, q) => Math.atan2(V[p].y - V[i].y, V[p].x - V[i].x) - Math.atan2(V[q].y - V[i].y, V[q].x - V[i].x)));

  // connected components
  const comp = new Array<number>(V.length).fill(-1);
  let c = 0;
  for (let i = 0; i < V.length; i++) {
    if (comp[i] >= 0 || !adj[i].length) continue;
    const st = [i];
    comp[i] = c;
    while (st.length) {
      const x = st.pop()!;
      for (const y of adj[x])
        if (comp[y] < 0) {
          comp[y] = c;
          st.push(y);
        }
    }
    c++;
  }
  return { V, adj, edges: keptEdges, edgeIndex: keptIndex, comp };
}

/** Next directed edge keeping the face on the left: first neighbor clockwise from the reverse edge. */
function nextVertex(g: Graph, u: number, v: number): number {
  const nbs = g.adj[v];
  const idx = nbs.indexOf(u);
  if (idx < 0 || nbs.length === 1) return u;
  return nbs[(idx - 1 + nbs.length) % nbs.length];
}

function traceFace(g: Graph, u0: number, v0: number): number[] | null {
  const loop = [u0];
  let u = u0;
  let v = v0;
  const limit = g.edges.length * 2 + 8;
  for (let steps = 0; steps < limit; steps++) {
    const w = nextVertex(g, u, v);
    loop.push(v);
    u = v;
    v = w;
    if (u === u0 && v === v0) {
      loop.pop();
      return loop;
    }
  }
  return null;
}

/** Remove collinear / duplicate vertices from a loop. */
export function simplifyLoop(pts: Vec2[], eps = 1e-9): Vec2[] {
  let out = pts.filter((p, i) => dist(p, pts[(i + 1) % pts.length]) > eps);
  let changed = true;
  while (changed && out.length > 3) {
    changed = false;
    const res: Vec2[] = [];
    for (let i = 0; i < out.length; i++) {
      const a = out[(i - 1 + out.length) % out.length];
      const b = out[i];
      const c = out[(i + 1) % out.length];
      const ab = sub(b, a);
      const bc = sub(c, b);
      const l = Math.hypot(ab.x, ab.y) * Math.hypot(bc.x, bc.y);
      if (l > 0 && Math.abs(cross(ab, bc)) <= 1e-10 * l && ab.x * bc.x + ab.y * bc.y > 0) {
        changed = true;
        continue;
      }
      res.push(b);
    }
    out = res;
  }
  return out;
}

/**
 * Find the boundary of the region containing p.
 * Returns null when p is not enclosed by any boundary.
 */
export function findBoundary(paths: PathSrc[], p: Vec2, opts: BoundaryOpts): BoundaryResult | null {
  const g = buildGraph(paths, opts.tol, opts.maxSegs);
  const { V } = g;
  // cast a ray to +x and collect crossings
  const hits: { x: number; u: number; v: number }[] = [];
  for (const e of g.edges) {
    const a = V[e.u];
    const b = V[e.v];
    if (a.y > p.y !== b.y > p.y) {
      const x = a.x + ((p.y - a.y) * (b.x - a.x)) / (b.y - a.y);
      if (x > p.x) hits.push(b.y > a.y ? { x, u: e.u, v: e.v } : { x, u: e.v, v: e.u });
    }
  }
  hits.sort((h1, h2) => h1.x - h2.x);
  const skipped = new Set<number>();
  let outer: number[] | null = null;
  for (const h of hits) {
    const c = g.comp[h.u];
    if (skipped.has(c)) continue;
    const loop = traceFace(g, h.u, h.v);
    if (loop) {
      const pts = loop.map((i) => V[i]);
      if (polygonArea(pts) > 0 && pointInPolygon(p, pts)) {
        outer = loop;
        break;
      }
    }
    skipped.add(c);
  }
  if (!outer) return null;

  const outerPts = outer.map((i) => V[i]);
  const ids = new Set<string>();
  for (let i = 0; i < outer.length; i++) {
    const ei = g.edgeIndex.get(ekey(outer[i], outer[(i + 1) % outer.length]));
    if (ei !== undefined) for (const id of g.edges[ei].ids) ids.add(id);
  }

  const islands: Vec2[][] = [];
  if (opts.islands !== false) {
    const outerComp = g.comp[outer[0]];
    for (const { comp, loop } of componentOutlines(g, opts.tol)) {
      if (comp === outerComp) continue;
      if (!pointInPolygon(loop[0], outerPts)) continue;
      islands.push(loop);
    }
  }
  return { outer: simplifyLoop(outerPts), islands, ids: [...ids] };
}

/** Outer outline (CCW) of every connected component of the graph. */
function componentOutlines(g: Graph, tol: number): { comp: number; loop: Vec2[] }[] {
  const { V } = g;
  const compVerts = new Map<number, number[]>();
  for (let i = 0; i < V.length; i++) {
    const c = g.comp[i];
    if (c < 0) continue;
    let l = compVerts.get(c);
    if (!l) compVerts.set(c, (l = []));
    l.push(i);
  }
  const res: { comp: number; loop: Vec2[] }[] = [];
  for (const [comp, verts] of compVerts) {
    // leftmost (then lowest) vertex; its outer boundary starts on the max-angle neighbor
    let vmin = verts[0];
    for (const i of verts) if (V[i].x < V[vmin].x || (V[i].x === V[vmin].x && V[i].y < V[vmin].y)) vmin = i;
    const nbs = g.adj[vmin];
    if (!nbs.length) continue;
    const loop = traceFace(g, vmin, nbs[nbs.length - 1]);
    if (!loop || loop.length < 3) continue;
    const pts = loop.map((i) => V[i]).reverse();
    if (Math.abs(polygonArea(pts)) <= tol * tol) continue;
    res.push({ comp, loop: simplifyLoop(pts) });
  }
  return res;
}

/**
 * Hatch loops for explicitly selected objects: every closed path is a loop, and open paths
 * (lines, arcs, open polylines) that together enclose areas contribute the outlines of the
 * regions they form.
 */
export function loopsFromPaths(paths: PathSrc[], tol: number): Vec2[][] {
  const loops: Vec2[][] = [];
  const open: PathSrc[] = [];
  for (const p of paths) {
    if (p.closed && p.pts.length >= 3) {
      if (Math.abs(polygonArea(p.pts)) > tol * tol) loops.push(simplifyLoop(polygonArea(p.pts) < 0 ? [...p.pts].reverse() : p.pts));
    } else open.push(p);
  }
  if (open.length) {
    const g = buildGraph(open, tol);
    for (const { loop } of componentOutlines(g, tol)) loops.push(loop);
  }
  return loops;
}
