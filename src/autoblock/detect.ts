// Auto-block detection: finds the sheet frame, revision clouds and symbol-like clusters (instruments,
// valves, equipment, other symbols) in loose geometry. Pure; sizes are judged in paper millimetres
// (`unit` = drawing units per paper mm).

import { type BBox, type Vec2, TAU, bboxUnion, distPointSeg, normAngle, pointInPolygon } from '../core/geom';
import type { Entity, Layer, PidKind, PidMeta } from '../core/types';
import { type FrameResult, type FrameTemplate, detectFrame } from './frame';
import { Grid, type Item, arcEnds, boxCenter, boxInside, distPointCurve, itemsTouch, makeItem, outlineOf } from './geometry';
import type { MatchTarget, Matcher } from './match';

export type DetKind = 'frame' | 'cloud' | 'delta' | 'instrument' | 'valve' | 'equipment' | 'symbol';

export interface EmptyAttr {
  tag: string;
  p: Vec2;
  height: number;
  align: 'left' | 'center';
}

/** A cloud traced as one closed polyline: vertices with the bulge to the next vertex. */
export interface CloudPath {
  pts: Vec2[];
  bulges: number[];
}

/** A text that becomes an attribute; `line` picks one line of a multi-line text. */
export interface DetAttr {
  id: string;
  tag: string;
  line?: number;
}

export interface Detection {
  kind: DetKind;
  /** Source entity ids (geometry and text) that become the object. */
  ids: string[];
  box: BBox;
  /** Box of the geometry alone (without texts): the block's base point is its centre. */
  gbox?: BBox;
  /** Text entities that become attributes. */
  attrs: DetAttr[];
  /** Attributes without a text yet (empty revision-table cells, template fields). */
  empty?: EmptyAttr[];
  /** Block name stem, e.g. 'GATE VALVE' (a number is appended). */
  name: string;
  description?: string;
  category?: string;
  pid?: PidMeta;
  cloud?: CloudPath;
  /** Matched library / legend symbol name. */
  match?: string;
}

export interface Categories {
  frame: boolean;
  clouds: boolean;
  instruments: boolean;
  valves: boolean;
  equipment: boolean;
  /** Symbols named from the legend or the library. */
  symbols: boolean;
  /** Small shapes no legend or library symbol matches (often arrows, breaks and fragments). */
  unknown: boolean;
}

export const ALL_CATEGORIES: Categories = { frame: true, clouds: true, instruments: true, valves: true, equipment: true, symbols: true, unknown: true };
/** What uploads and AUTOBLOCK block unless told otherwise: everything but unrecognised shapes. */
export const DEFAULT_CATEGORIES: Categories = { ...ALL_CATEGORIES, unknown: false };

export interface DetectOpts {
  /** Drawing units per paper millimetre. */
  unit: number;
  categories?: Partial<Categories>;
  layers?: Map<string, Layer> | Layer[];
  template?: FrameTemplate | null;
  matcher?: Matcher | null;
}

export interface DetectResult {
  detections: Detection[];
  frame: FrameResult | null;
}

// thresholds in paper mm
const TOL = 0.2;
const LONG = 20;
const SYMBOL_MAX = 20;
const EQUIP_MAX = 200;
const CLOUD_R_MAX = 15;
/** Largest stroke-text glyph cluster (letters drawn as lines in PDFs). */
const GLYPH_MAX = 5;
/** Tallest lettering a dash / dot may sit beside and still count as text. */
const PUNCT_MAX = 3.5;
const INST_R = [2.4, 9] as const;
const TAG_RE = /^[A-Z]{1,5}\s*-?\s*\d{1,6}[A-Z]?$/i;

/** Union-find over item indices. */
class DSU {
  p: Int32Array;
  constructor(n: number) {
    this.p = new Int32Array(n);
    for (let i = 0; i < n; i++) this.p[i] = i;
  }
  find(i: number): number {
    while (this.p[i] !== i) {
      this.p[i] = this.p[this.p[i]];
      i = this.p[i];
    }
    return i;
  }
  union(a: number, b: number) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.p[ra] = rb;
  }
}

function dashedFn(layers: DetectOpts['layers']) {
  const map = layers instanceof Map ? layers : new Map((layers ?? []).map((l) => [l.name, l]));
  return (e: Entity) => {
    const lt = (e.linetype && e.linetype !== 'BYLAYER' ? e.linetype : map.get(e.layer)?.linetype) ?? 'CONTINUOUS';
    return !/^(CONTINUOUS|BYBLOCK|)$/i.test(lt);
  };
}

const boxOfItems = (its: Item[]): BBox => its.slice(1).reduce((b, it) => bboxUnion(b, it.box), { ...its[0].box });

// ------------------------------------------------------------------ clouds

interface Piece {
  it: Item;
  segs: { a: Vec2; b: Vec2; bulge: number; r: number }[];
}

function arcPieces(items: Item[], unit: number): Piece[] {
  const out: Piece[] = [];
  const rMax = CLOUD_R_MAX * unit;
  for (const it of items) {
    const e = it.e;
    // pieces of a circle (bubbles drawn as arcs) are never cloud scallops
    if (it.circle) continue;
    if (e.type === 'arc') {
      if (e.r > rMax) continue;
      const sweep = normAngle(e.a1 - e.a0) || TAU;
      const a = { x: e.c.x + e.r * Math.cos(e.a0), y: e.c.y + e.r * Math.sin(e.a0) };
      const b = { x: e.c.x + e.r * Math.cos(e.a1), y: e.c.y + e.r * Math.sin(e.a1) };
      out.push({ it, segs: [{ a, b, bulge: Math.tan(sweep / 4), r: e.r }] });
    } else if (e.type === 'polyline' && e.pts.length >= 2) {
      const n = e.pts.length;
      const nseg = e.closed ? n : n - 1;
      const segs: Piece['segs'] = [];
      let ok = nseg > 0;
      for (let i = 0; i < nseg && ok; i++) {
        const bu = e.bulges?.[i] ?? 0;
        const a = e.pts[i];
        const b = e.pts[(i + 1) % n];
        const chord = Math.hypot(b.x - a.x, b.y - a.y);
        if (Math.abs(bu) < 0.05 || chord < 1e-9) ok = false;
        else {
          const r = (chord * (1 + bu * bu)) / (4 * Math.abs(bu));
          if (r > rMax) ok = false;
          segs.push({ a, b, bulge: bu, r });
        }
      }
      if (ok) out.push({ it, segs });
    }
  }
  return out;
}

const reversePiece = (segs: Piece['segs']) => segs.map((s) => ({ a: s.b, b: s.a, bulge: -s.bulge, r: s.r })).reverse();

function detectClouds(items: Item[], unit: number): { det: Detection; used: Item[] }[] {
  const pieces = arcPieces(items, unit);
  const tol = TOL * unit;
  const key = (p: Vec2) => `${Math.round(p.x / tol)},${Math.round(p.y / tol)}`;
  // endpoints may round into neighbouring buckets: index both ends with a small neighbourhood search
  const at = new Map<string, number[]>();
  const put = (p: Vec2, i: number) => {
    const k = key(p);
    let a = at.get(k);
    if (!a) at.set(k, (a = []));
    a.push(i);
  };
  const near = (p: Vec2): number[] => {
    const gx = Math.round(p.x / tol);
    const gy = Math.round(p.y / tol);
    const out: number[] = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const i of at.get(`${gx + dx},${gy + dy}`) ?? []) out.push(i);
    return out;
  };
  const startOf = (pc: Piece) => pc.segs[0].a;
  const endOf = (pc: Piece) => pc.segs[pc.segs.length - 1].b;
  const closedPiece = (pc: Piece) => Math.hypot(startOf(pc).x - endOf(pc).x, startOf(pc).y - endOf(pc).y) <= tol;
  pieces.forEach((pc, i) => {
    if (closedPiece(pc)) return;
    put(startOf(pc), i);
    put(endOf(pc), i);
  });
  const done = new Set<number>();
  const out: { det: Detection; used: Item[] }[] = [];
  const accept = (segs: Piece['segs'], used: Item[]) => {
    if (segs.length < 5) return;
    const rs = segs.map((s) => s.r);
    if (Math.max(...rs) > Math.min(...rs) * 4) return;
    const pts = segs.map((s) => s.a);
    const box = boxOfItems(used);
    out.push({
      det: { kind: 'cloud', ids: used.map((u) => u.e.id), box, attrs: [], name: 'REVISION CLOUD', cloud: { pts, bulges: segs.map((s) => s.bulge) } },
      used,
    });
  };
  pieces.forEach((pc, i) => {
    if (done.has(i)) return;
    if (closedPiece(pc)) {
      done.add(i);
      accept(pc.segs, [pc.it]);
      return;
    }
    // walk forward from this piece until we come back to its start
    const chain: Piece['segs'] = [...pc.segs];
    const used = [pc.it];
    const seen = new Set([i]);
    let tail = endOf(pc);
    for (let guard = 0; guard < 2000; guard++) {
      if (Math.hypot(tail.x - startOf(pc).x, tail.y - startOf(pc).y) <= tol && chain.length > 1) {
        for (const s of seen) done.add(s);
        accept(chain, used);
        return;
      }
      const next = near(tail).find((j) => !seen.has(j));
      if (next === undefined) return;
      const q = pieces[next];
      const fwd = Math.hypot(startOf(q).x - tail.x, startOf(q).y - tail.y) <= tol;
      const segs = fwd ? q.segs : reversePiece(q.segs);
      if (!fwd && Math.hypot(endOf(q).x - tail.x, endOf(q).y - tail.y) > tol) return;
      chain.push(...segs);
      used.push(q.it);
      seen.add(next);
      tail = segs[segs.length - 1].b;
    }
  });
  return out;
}

// ------------------------------------------------------------------ clusters

function circleOf(it: Item): { c: Vec2; r: number } | null {
  if (it.circle) return it.circle;
  return it.e.type === 'circle' ? { c: it.e.c, r: it.e.r } : null;
}

/**
 * Circles drawn as several arcs sharing one centre and radius (PDF bubbles are 4–8 Bezier arcs):
 * marks every piece with the circle and one piece as its representative.
 */
function markArcCircles(items: Item[], tol: number) {
  const groups: { c: Vec2; r: number; sweep: number; its: Item[] }[] = [];
  const cell = Math.max(tol, 1e-9) * 2;
  const grid = new Map<string, number[]>();
  for (const it of items) {
    if (it.kind === 'text' || it.e.type === 'circle' || !it.curves.length) continue;
    let c: Vec2 | null = null;
    let r = 0;
    let sweep = 0;
    let ok = true;
    for (const cv of it.curves) {
      if (cv.k !== 'arc') {
        ok = false;
        break;
      }
      if (!c) {
        c = cv.c;
        r = cv.r;
      } else if (Math.hypot(cv.c.x - c.x, cv.c.y - c.y) > tol || Math.abs(cv.r - r) > tol) {
        ok = false;
        break;
      }
      sweep += cv.full ? TAU : normAngle(cv.a1 - cv.a0) || TAU;
    }
    if (!ok || !c) continue;
    const gx = Math.round(c.x / cell);
    const gy = Math.round(c.y / cell);
    let g = -1;
    for (let dx = -1; dx <= 1 && g < 0; dx++)
      for (let dy = -1; dy <= 1 && g < 0; dy++)
        for (const k of grid.get(`${gx + dx},${gy + dy}`) ?? []) {
          const q = groups[k];
          if (Math.hypot(q.c.x - c.x, q.c.y - c.y) <= tol && Math.abs(q.r - r) <= tol) {
            g = k;
            break;
          }
        }
    if (g < 0) {
      g = groups.length;
      groups.push({ c, r, sweep: 0, its: [] });
      const key = `${gx},${gy}`;
      let a = grid.get(key);
      if (!a) grid.set(key, (a = []));
      a.push(g);
    }
    groups[g].sweep += sweep;
    groups[g].its.push(it);
  }
  for (const g of groups) {
    if (g.sweep < TAU * 0.97 || g.sweep > TAU * 1.5) continue;
    for (const it of g.its) it.circle = { c: g.c, r: g.r };
    g.its[0].circleRep = true;
  }
}

const circleBox = (c: { c: Vec2; r: number }): BBox => ({ minX: c.c.x - c.r, minY: c.c.y - c.r, maxX: c.c.x + c.r, maxY: c.c.y + c.r });

function insideShape(container: Item, p: Vec2): boolean {
  const c = circleOf(container);
  if (c) return Math.hypot(p.x - c.c.x, p.y - c.c.y) <= c.r;
  const poly = outlineOf(container);
  return poly ? pointInPolygon(p, poly) : boxInside({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, container.box);
}

/** A triangle of a stroke graph: its node ids and edge keys. */
interface Tri {
  n: [number, number, number];
  e: [string, string, string];
}

/**
 * Triangles in a cluster's straight strokes, however they are drawn: closed 3-point outlines,
 * separate lines (PDF exports, exploded DXF), a crossed 4-point outline or a filled hatch. Strokes
 * are split where they cross or meet; every 3-cycle of the resulting graph that is not a sliver is
 * a triangle.
 */
function triangles(its: Item[], tol: number): Tri[] {
  const segs: [Vec2, Vec2][] = [];
  for (const it of its) {
    if (it.kind === 'text' || it.e.type === 'wipeout') continue;
    for (const c of it.curves) if (c.k === 'seg' && Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y) > tol) segs.push([c.a, c.b]);
  }
  if (segs.length < 3 || segs.length > 120) return [];
  // split points along each stroke: its ends, crossings and touch points
  const ts = segs.map(() => [0, 1]);
  for (let i = 0; i < segs.length; i++) {
    const [a, b] = segs[i];
    const rx = b.x - a.x;
    const ry = b.y - a.y;
    const li = Math.hypot(rx, ry);
    for (let j = i + 1; j < segs.length; j++) {
      const [c, d] = segs[j];
      const sx = d.x - c.x;
      const sy = d.y - c.y;
      const lj = Math.hypot(sx, sy);
      const den = rx * sy - ry * sx;
      // parallel strokes only meet at their ends, which are nodes already
      if (Math.abs(den) < 1e-9 * li * lj) continue;
      const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den;
      const u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / den;
      if (t < -tol / li || t > 1 + tol / li || u < -tol / lj || u > 1 + tol / lj) continue;
      ts[i].push(Math.min(1, Math.max(0, t)));
      ts[j].push(Math.min(1, Math.max(0, u)));
    }
  }
  // nodes: points closer than tol are one
  const nodes: Vec2[] = [];
  const cells = new Map<string, number[]>();
  const node = (p: Vec2): number => {
    const gx = Math.round(p.x / tol);
    const gy = Math.round(p.y / tol);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const k of cells.get(`${gx + dx},${gy + dy}`) ?? []) if (Math.hypot(nodes[k].x - p.x, nodes[k].y - p.y) <= tol) return k;
    nodes.push(p);
    const key = `${gx},${gy}`;
    let a = cells.get(key);
    if (!a) cells.set(key, (a = []));
    a.push(nodes.length - 1);
    return nodes.length - 1;
  };
  const adj = new Map<number, Set<number>>();
  const link = (u: number, v: number) => {
    if (u === v) return;
    for (const [x, y] of [[u, v], [v, u]]) {
      let s = adj.get(x);
      if (!s) adj.set(x, (s = new Set()));
      s.add(y);
    }
  };
  segs.forEach(([a, b], i) => {
    let prev = -1;
    for (const t of [...new Set(ts[i])].sort((x, y) => x - y)) {
      const k = node({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      if (prev >= 0) link(prev, k);
      prev = k;
    }
  });
  // a side may pass through nodes where another stroke ends on it (a pipe meeting a valve's end
  // bar): nodes are joined along straight runs of edges
  const vis = new Map<number, Set<number>>();
  for (const [u, nu] of adj) {
    const s = new Set<number>();
    for (const v0 of nu) {
      let prev = u;
      let v = v0;
      const dx = nodes[v0].x - nodes[u].x;
      const dy = nodes[v0].y - nodes[u].y;
      const L = Math.hypot(dx, dy);
      for (let guard = 0; guard < 50; guard++) {
        s.add(v);
        let next = -1;
        for (const w of adj.get(v)!) {
          if (w === prev) continue;
          const ex = nodes[w].x - nodes[v].x;
          const ey = nodes[w].y - nodes[v].y;
          const M = Math.hypot(ex, ey);
          if (ex * dx + ey * dy > 0 && Math.abs(ex * dy - ey * dx) <= 0.02 * L * M) {
            next = w;
            break;
          }
        }
        if (next < 0 || s.has(next)) break;
        prev = v;
        v = next;
      }
    }
    vis.set(u, s);
  }
  const ek = (u: number, v: number) => (u < v ? `${u}:${v}` : `${v}:${u}`);
  const out: Tri[] = [];
  for (const [u, nu] of vis)
    for (const v of nu) {
      if (v <= u) continue;
      for (const w of vis.get(v)!) {
        if (w <= v || !nu.has(w)) continue;
        const A = nodes[u];
        const B = nodes[v];
        const C = nodes[w];
        const longest = Math.max(Math.hypot(B.x - A.x, B.y - A.y), Math.hypot(C.x - B.x, C.y - B.y), Math.hypot(A.x - C.x, A.y - C.y));
        // twice the area = longest side x height: slivers of touching strokes are not triangles
        if (Math.abs((B.x - A.x) * (C.y - A.y) - (B.y - A.y) * (C.x - A.x)) < 0.15 * longest * longest) continue;
        out.push({ n: [u, v, w], e: [ek(u, v), ek(v, w), ek(u, w)] });
      }
    }
  return out;
}

/**
 * A valve body: triangles meeting tip to tip (a bow-tie; an angle or 3-way valve), each standing
 * alone. A box with an X is four triangles too, but they share sides.
 */
function valveBody(tris: Tri[]): boolean {
  if (tris.length < 2) return false;
  const alone = tris.map((t) => !tris.some((o) => o !== t && o.e.some((e) => t.e.includes(e))));
  for (let i = 0; i < tris.length; i++) {
    if (!alone[i]) continue;
    for (let j = i + 1; j < tris.length; j++) if (alone[j] && tris[i].n.filter((x) => tris[j].n.includes(x)).length === 1) return true;
  }
  return false;
}

/** An instrument-bubble-sized circle (entity or arcs) of an item. */
function bubbleCircle(it: Item, unit: number): { c: Vec2; r: number } | null {
  const c = circleOf(it);
  return c && c.r / unit >= INST_R[0] && c.r / unit <= INST_R[1] ? c : null;
}

/**
 * Touches that do not join a bubble to its neighbour: a line leaving the bubble radially (the
 * connection to the process or another instrument) and another bubble touching it. A tangent line
 * (pump discharge) and strokes inside the bubble still join.
 */
function bubbleLink(a: Item, b: Item, tol: number, unit: number): boolean {
  const ca = bubbleCircle(a, unit);
  const cb = bubbleCircle(b, unit);
  if (!ca && !cb) return false;
  if (ca && cb) return Math.hypot(ca.c.x - cb.c.x, ca.c.y - cb.c.y) > tol || Math.abs(ca.r - cb.r) > tol;
  const c = (ca ?? cb)!;
  const q = ca ? b : a;
  if (q.kind === 'text' || !q.curves.length) return false;
  const dist = (p: Vec2) => Math.hypot(p.x - c.c.x, p.y - c.c.y);
  const inner = c.r - 2 * tol;
  // anything reaching inside the bubble (lettering, a divider line, an inner shape) belongs to it
  const inside = q.curves.some((cv) => {
    if (cv.k === 'seg') return distPointSeg(c.c, cv.a, cv.b) < inner;
    const sw = cv.full ? TAU : normAngle(cv.a1 - cv.a0) || TAU;
    for (let k = 0; k <= 16; k++) {
      const t = cv.a0 + (sw * k) / 16;
      if (dist({ x: cv.c.x + cv.r * Math.cos(t), y: cv.c.y + cv.r * Math.sin(t) }) < inner) return true;
    }
    return false;
  });
  if (inside) return false;
  // hung from the circle at both ends (a pump base, a bracket): part of the symbol
  const first = q.curves[0];
  const last = q.curves[q.curves.length - 1];
  const p0 = first.k === 'seg' ? first.a : first.full ? null : arcEnds(first)[0];
  const p1 = last.k === 'seg' ? last.b : last.full ? null : arcEnds(last)[1];
  const onC = (p: Vec2 | null) => !!p && Math.abs(dist(p) - c.r) <= 2 * tol;
  if (onC(p0) && onC(p1) && Math.hypot(p0!.x - p1!.x, p0!.y - p1!.y) > 2 * tol) return false;
  // outside it only touches: a connection line / leader or a neighbouring symbol. A straight piece
  // running along the circle (pump discharge, the square of a shared display) still joins.
  const tangent = q.curves.some((cv) => {
    if (cv.k !== 'seg') return false;
    const L = Math.hypot(cv.b.x - cv.a.x, cv.b.y - cv.a.y);
    if (L < 1e-9) return false;
    const off = Math.abs((cv.b.y - cv.a.y) * (c.c.x - cv.a.x) - (cv.b.x - cv.a.x) * (c.c.y - cv.a.y)) / L;
    return off >= 0.85 * c.r && distPointSeg(c.c, cv.a, cv.b) <= c.r + 2 * tol;
  });
  return !tangent;
}

function components(idx: number[], items: Item[], tol: number, unit: number): number[][] {
  const pos = new Map(idx.map((v, k) => [v, k]));
  const dsu = new DSU(idx.length);
  const grid = new Grid(5 * unit);
  for (const i of idx) grid.add(i, items[i].box);
  for (const i of idx) {
    for (const j of grid.query(items[i].box, tol)) {
      if (j <= i || !pos.has(j)) continue;
      if (itemsTouch(items[i], items[j], tol) && !bubbleLink(items[i], items[j], tol, unit)) {
        dsu.union(pos.get(i)!, pos.get(j)!);
      }
    }
  }
  const groups = new Map<number, number[]>();
  idx.forEach((v, k) => {
    const r = dsu.find(k);
    let g = groups.get(r);
    if (!g) groups.set(r, (g = []));
    g.push(v);
  });
  return [...groups.values()];
}

export function detect(ents: Entity[], o: DetectOpts): DetectResult {
  const unit = o.unit > 0 ? o.unit : 1;
  const cat = { ...ALL_CATEGORIES, ...(o.categories ?? {}) };
  const tol = TOL * unit;
  const dashed = dashedFn(o.layers);
  const items: Item[] = [];
  ents.forEach((e, i) => {
    const it = makeItem(e, i);
    if (it) items.push(it);
  });
  markArcCircles(items, tol);
  const used = new Set<Item>();
  const detections: Detection[] = [];

  // ---------------------------------------------------- frame
  let frame: FrameResult | null = null;
  if (cat.frame) {
    frame = detectFrame(items, unit, o.template ?? null);
    if (frame) {
      const ids = new Set(frame.ids);
      for (const it of items) if (ids.has(it.e.id)) used.add(it);
      detections.push({
        kind: 'frame',
        ids: frame.ids,
        box: frame.box,
        attrs: frame.fields,
        empty: frame.empty,
        name: 'TITLE BLOCK',
        description: 'Sheet border, title block and revision block',
        category: 'Sheets',
      });
    }
  }

  // ---------------------------------------------------- revision clouds
  if (cat.clouds) {
    for (const c of detectClouds(
      items.filter((it) => !used.has(it)),
      unit,
    )) {
      for (const u of c.used) used.add(u);
      detections.push(c.det);
    }
  }

  // ---------------------------------------------------- symbol clusters
  const geo: number[] = [];
  const texts: Item[] = [];
  items.forEach((it, k) => {
    if (used.has(it)) return;
    if (it.kind === 'text') texts.push(it);
    else geo.push(k);
  });
  const isLong = (it: Item) => it.kind === 'open' && it.len > LONG * unit;
  const isContainer = (it: Item) => it.kind === 'closed' && it.size >= 3 * unit && it.size <= EQUIP_MAX * unit && it.e.type !== 'hatch' && !dashed(it.e);
  // equipment drawn with long lines (vessels, tanks, columns): open curves that close on themselves
  // once the pipes hanging off them are pruned
  // (short pieces only from small clusters: hatching and dense strokes are never outlines)
  let shortAll = geo.filter((k) => !isLong(items[k]));
  let shortGroups = components(shortAll, items, tol, unit);
  const small = new Set(shortGroups.filter((g) => g.length <= 60).flat());
  const loops = closedLoops(
    geo.filter((k) => items[k].kind === 'open' && !items[k].circle && !dashed(items[k].e) && (isLong(items[k]) || small.has(k))),
    items,
    tol,
    unit,
    isLong,
  );
  const inLoop = new Set(loops.flat());
  // short pipe pieces would weld neighbouring symbols together: leave them loose like long pipes
  const stubs = pipeStubs(geo, items, isLong, inLoop, tol, unit);
  if (stubs.size) {
    shortAll = shortAll.filter((k) => !stubs.has(k));
    shortGroups = components(shortAll, items, tol, unit);
  }
  let groups = [...(inLoop.size ? shortGroups.map((g) => g.filter((k) => !inLoop.has(k))).filter((g) => g.length) : shortGroups), ...loops];
  // instrument bubbles stay themselves inside larger outlines (markup boxes, equipment)
  const bubbleOf = groups.map((g) => {
    const its = g.map((k) => items[k]);
    const c = its.map(circleOf).filter(Boolean).sort((a, b) => b!.r - a!.r)[0];
    if (!c || c.r / unit < INST_R[0] || c.r / unit > INST_R[1]) return 0;
    const b = boxOfItems(its);
    return Math.max(b.maxX - b.minX, b.maxY - b.minY) <= c.r * 2 * 1.45 ? c.r * 2 : 0;
  });

  // containment: everything inside a closed outline (vessel, bubble) belongs to it, long lines included
  const owner = new Map<number, number>(); // item -> group index
  groups.forEach((g, gi) => g.forEach((k) => owner.set(k, gi)));
  // a circle drawn as arcs contains like a circle entity (its representative piece stands for it)
  const csize = (k: number) => (items[k].circle ? items[k].circle!.r * 2 : items[k].size);
  const cbox = (k: number) => (items[k].circle ? circleBox(items[k].circle!) : items[k].box);
  const arcContainer = (it: Item) => !!it.circleRep && it.circle!.r * 2 >= 3 * unit && it.circle!.r * 2 <= EQUIP_MAX * unit;
  const containers = shortAll
    .filter((k) => !inLoop.has(k))
    .filter((k) => isContainer(items[k]) || arcContainer(items[k]))
    .sort((a, b) => csize(a) - csize(b));
  const grid = new Grid(10 * unit);
  for (const k of geo) grid.add(k, items[k].box);
  const merged = groups.map((_, gi) => gi);
  const root = (gi: number): number => (merged[gi] === gi ? gi : (merged[gi] = root(merged[gi])));
  const absorb = (gc: number, size: number, inside: number[]) => {
    for (const k of inside) {
      const g = owner.get(k);
      if (g === undefined) {
        // a long line inside an outline joins the outline's group
        owner.set(k, gc);
        groups[gc].push(k);
      } else {
        const gk = root(g);
        if (gk === gc) continue;
        if (bubbleOf[g] && size > bubbleOf[g] * 1.6) continue;
        merged[gk] = gc;
      }
    }
  };
  for (const c of containers) {
    const cb = cbox(c);
    const inside = [...grid.query(cb, tol)].filter((k) => k !== c && boxInside(items[k].box, cb, tol) && insideShape(items[c], boxCenter(items[k].box)));
    if (inside.length > 300) continue;
    absorb(root(owner.get(c)!), csize(c), inside);
  }
  for (const lp of loops) {
    const cb = boxOfItems(lp.map((k) => items[k]));
    const inside = [...grid.query(cb, -tol)].filter((k) => !inLoop.has(k) && boxInside(items[k].box, cb, -tol));
    if (inside.length > 300) continue;
    absorb(root(owner.get(lp[0])!), Math.max(cb.maxX - cb.minX, cb.maxY - cb.minY), inside);
  }
  const finalGroups = new Map<number, number[]>();
  groups.forEach((g, gi) => {
    const r = root(gi);
    let a = finalGroups.get(r);
    if (!a) finalGroups.set(r, (a = []));
    for (const k of g) if (!a.includes(k)) a.push(k);
  });
  groups = [...finalGroups.values()];

  // big clusters without an outline are often symbols joined by short pipe stubs: drop the stubs
  const refined: number[][] = [];
  for (const g of groups) {
    const b = boxOfItems(g.map((k) => items[k]));
    const size = Math.max(b.maxX - b.minX, b.maxY - b.minY) / unit;
    const hasOutline = g.some((k) => (isContainer(items[k]) && items[k].size >= 0.5 * size * unit) || inLoop.has(k));
    if (size <= SYMBOL_MAX || hasOutline) {
      refined.push(g);
      continue;
    }
    const keep = g.filter((k) => !(items[k].straight === 'h' || items[k].straight === 'v') || items[k].len < 4 * unit);
    if (keep.length === g.length) refined.push(g);
    else refined.push(...components(keep, items, tol, unit));
  }

  // texts go to the smallest cluster that contains them
  const groupBoxes = refined.map((g) => boxOfItems(g.map((k) => items[k])));
  const textsOf = refined.map(() => [] as Item[]);
  const tgrid = new Grid(10 * unit);
  groupBoxes.forEach((b, gi) => tgrid.add(gi, b));
  for (const t of texts) {
    const c = boxCenter(t.box);
    let best = -1;
    let bestSize = Infinity;
    for (const gi of tgrid.query(t.box, tol)) {
      const b = groupBoxes[gi];
      const sz = Math.max(b.maxX - b.minX, b.maxY - b.minY);
      if (c.x < b.minX - tol || c.x > b.maxX + tol || c.y < b.minY - tol || c.y > b.maxY + tol) continue;
      if (t.box.maxY - t.box.minY > (b.maxY - b.minY) * 1.05) continue;
      if (sz < bestSize) {
        bestSize = sz;
        best = gi;
      }
    }
    if (best >= 0) textsOf[best].push(t);
  }

  // stroke text (PDF lettering drawn as lines): rows of small look-alike clusters are not symbols
  const glyph = glyphGroups(refined.map((g) => g.map((k) => items[k])), unit);

  const glyphBoxes = [...glyph.values()];
  refined.forEach((g, gi) => {
    if (glyph.has(gi)) return;
    const its = g.map((k) => items[k]);
    const det = classify(its, textsOf[gi], unit, o.matcher ?? null, g.some((k) => inLoop.has(k)));
    if (!det) return;
    // a rectangle around a note is lettering, not equipment
    if (det.kind === 'equipment' && !det.match && noteBox(its, textsOf[gi], glyphBoxes, boxOfItems(its), unit)) return;
    const on =
      det.kind === 'instrument' ? cat.instruments : det.kind === 'valve' ? cat.valves : det.kind === 'equipment' ? cat.equipment : det.kind === 'delta' ? cat.clouds : det.match ? cat.symbols : cat.unknown;
    if (on) detections.push(det);
  });
  bindTags(detections, texts, unit);
  return { detections, frame };
}

/**
 * Tags beside symbols: valve, pump and equipment tags (HV-101, P-101A) usually sit above, below or
 * beside the symbol, not inside it. Each untagged object takes the nearest free tag-like text within
 * reach (about its own size); closest pairs are settled first so a tag goes to one object only.
 */
function bindTags(dets: Detection[], texts: Item[], unit: number) {
  const taken = new Set(dets.flatMap((d) => d.ids));
  const free = texts.filter((t) => !taken.has(t.e.id) && (t.e.type === 'text' || t.e.type === 'mtext') && TAG_RE.test(t.e.text.trim()));
  if (!free.length) return;
  const grid = new Grid(10 * unit);
  free.forEach((t, k) => grid.add(k, t.box));
  const gapOf = (a: BBox, b: BBox) => Math.hypot(Math.max(0, a.minX - b.maxX, b.minX - a.maxX), Math.max(0, a.minY - b.maxY, b.minY - a.maxY));
  const pairs: { d: Detection; k: number; gap: number; dist: number }[] = [];
  for (const d of dets) {
    const tagged = d.kind === 'valve' || d.kind === 'equipment' || (d.kind === 'symbol' && !!d.match);
    if (!tagged || d.attrs.some((a) => a.tag === 'TAG')) continue;
    const size = Math.max(d.box.maxX - d.box.minX, d.box.maxY - d.box.minY);
    const reach = d.kind === 'equipment' ? Math.min(Math.max(0.5 * size, 5 * unit), 25 * unit) : Math.min(Math.max(1.5 * size, 5 * unit), 15 * unit);
    const c = boxCenter(d.box);
    for (const k of grid.query(d.box, reach)) {
      const gap = gapOf(free[k].box, d.box);
      if (gap > reach) continue;
      const tc = boxCenter(free[k].box);
      pairs.push({ d, k, gap, dist: Math.hypot(tc.x - c.x, tc.y - c.y) });
    }
  }
  pairs.sort((a, b) => a.gap - b.gap || a.dist - b.dist);
  const usedText = new Set<number>();
  const done = new Set<Detection>();
  for (const p of pairs) {
    if (usedText.has(p.k) || done.has(p.d)) continue;
    usedText.add(p.k);
    done.add(p.d);
    const t = free[p.k];
    p.d.ids.push(t.e.id);
    p.d.attrs.push({ id: t.e.id, tag: 'TAG' });
    p.d.box = bboxUnion(p.d.box, t.box);
  }
}

/**
 * Short pipe pieces (spools between valves, drains, vents, taps, elbows): straight horizontal or
 * vertical strokes that continue a pipe. Grown from the long pipes: a stroke joins when it lies on
 * a pipe's line within a symbol's length of it (the run carries on past a valve), when one of its
 * ends runs on in line with a pipe, or meets one (a branch or an elbow) where no symbol stroke
 * meets too. Symbol parts stay: a valve's end bar is met at its middle, a stem ends where the body
 * strokes cross, a pump's discharge runs along its casing.
 */
function pipeStubs(geo: number[], items: Item[], isLong: (it: Item) => boolean, skip: Set<number>, tol: number, unit: number): Set<number> {
  const pipe = new Set<number>();
  const cand = new Set<number>();
  const queue: number[] = [];
  for (const k of geo) {
    if (skip.has(k)) continue;
    const it = items[k];
    if (isLong(it)) {
      if (it.curves.every((c) => c.k === 'seg')) (pipe.add(k), queue.push(k));
    } else if ((it.straight === 'h' || it.straight === 'v') && it.len >= 1 * unit && !it.circle) cand.add(k);
  }
  if (!cand.size || !queue.length) return new Set();
  const grid = new Grid(5 * unit);
  for (const k of geo) grid.add(k, items[k].box);
  const touching = (p: Vec2, j: number) => items[j].curves.some((c) => distPointCurve(p, c) <= tol);
  const ends = (it: Item): [Vec2, Vec2] => {
    const c = it.curves[0] as Extract<Item['curves'][0], { k: 'seg' }>;
    return [c.a, c.b];
  };
  // a stroke running along a circle (a pump discharge) is part of that symbol
  const tangentToCircle = (k: number) => {
    const [a, b] = ends(items[k]);
    for (const j of grid.query(items[k].box, tol)) {
      const c = circleOf(items[j]);
      if (!c) continue;
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      const off = Math.abs((b.y - a.y) * (c.c.x - a.x) - (b.x - a.x) * (c.c.y - a.y)) / L;
      if (off >= 0.85 * c.r && distPointSeg(c.c, a, b) <= c.r + 2 * tol) return true;
    }
    return false;
  };
  // the line a straight piece runs on (y of a horizontal one, x of a vertical one)
  const axis = (it: Item) => {
    const [a, b] = ends(it);
    return it.straight === 'h' ? (a.y + b.y) / 2 : (a.x + b.x) / 2;
  };
  const reach = SYMBOL_MAX * unit;
  while (queue.length) {
    const P = queue.pop()!;
    const pit = items[P];
    // the run carries on past a symbol: a straight piece on the same line within a symbol's length
    if (pit.straight === 'h' || pit.straight === 'v') {
      const c = axis(pit);
      const band = pit.straight === 'h' ? { minX: pit.box.minX - reach, maxX: pit.box.maxX + reach, minY: c, maxY: c } : { minX: c, maxX: c, minY: pit.box.minY - reach, maxY: pit.box.maxY + reach };
      for (const k of grid.query(band, tol)) {
        if (!cand.has(k) || pipe.has(k) || items[k].straight !== pit.straight || Math.abs(axis(items[k]) - c) > tol || items[k].len < 2 * unit) continue;
        if (tangentToCircle(k)) continue;
        pipe.add(k);
        queue.push(k);
      }
    }
    for (const k of grid.query(pit.box, tol)) {
      if (!cand.has(k) || pipe.has(k)) continue;
      const it = items[k];
      let join = false;
      for (const p of ends(it)) {
        if (!touching(p, P)) continue;
        // in line with a straight pipe of the same direction: a spool or the run continuing
        if (pit.straight === it.straight) {
          join = true;
          break;
        }
        // a branch or an elbow: only pipes meet there
        let clear = true;
        for (const j of grid.query({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, tol)) {
          if (j === k || j === P || pipe.has(j) || cand.has(j)) continue;
          if (items[j].kind !== 'text' && touching(p, j)) {
            clear = false;
            break;
          }
        }
        if (clear) {
          join = true;
          break;
        }
      }
      if (!join || tangentToCircle(k)) continue;
      pipe.add(k);
      queue.push(k);
    }
  }
  for (const k of [...pipe]) if (!cand.has(k)) pipe.delete(k);
  return pipe;
}

/** End points of an open item (null when it has none we can test). */
function endsOf(it: Item): Vec2[] | null {
  const e = it.e;
  if (e.type === 'line') return [e.p1, e.p2];
  if (e.type === 'polyline' && !e.closed && e.pts.length >= 2) return [e.pts[0], e.pts[e.pts.length - 1]];
  if (e.type === 'arc' && it.curves[0]?.k === 'arc') return arcEnds(it.curves[0] as Extract<Item['curves'][0], { k: 'arc' }>);
  return null;
}

/**
 * Groups of open curves that form closed outlines with at least one long line: every end point
 * touches another curve of the group. Pipes are pruned because their far end hangs free (or ends
 * on a symbol, which is not part of this set).
 */
function closedLoops(idx: number[], items: Item[], tol: number, unit: number, isLong: (it: Item) => boolean): number[][] {
  if (!idx.some((k) => isLong(items[k]))) return [];
  const alive = new Set(idx);
  // fine cells: dense hatching / text strokes must not make every end-point test scan hundreds of items
  const grid = new Grid(2 * unit, 6000);
  for (const k of idx) grid.add(k, items[k].box);
  const attached = (k: number, p: Vec2, other: Vec2) => {
    if (Math.hypot(p.x - other.x, p.y - other.y) <= tol) return true;
    const pb = { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y };
    for (const j of grid.query(pb, tol)) {
      if (j === k || !alive.has(j)) continue;
      if (items[j].curves.some((c) => distPointCurve(p, c) <= tol)) return true;
    }
    return false;
  };
  const queue = [...idx];
  const queued = new Set(idx);
  while (queue.length) {
    const k = queue.pop()!;
    queued.delete(k);
    if (!alive.has(k)) continue;
    const ends = endsOf(items[k]);
    if (ends && attached(k, ends[0], ends[1]) && attached(k, ends[1], ends[0])) continue;
    alive.delete(k);
    for (const j of grid.query(items[k].box, tol)) if (alive.has(j) && !queued.has(j)) {
      queue.push(j);
      queued.add(j);
    }
  }
  if (!alive.size) return [];
  // grow each outline from its long lines; masses (hatching, dense text strokes) are abandoned early
  const out: number[][] = [];
  const seen = new Set<number>();
  for (const seed of alive) {
    if (seen.has(seed) || !isLong(items[seed])) continue;
    const g = [seed];
    seen.add(seed);
    let b = items[seed].box;
    let ok = true;
    for (let qi = 0; qi < g.length; qi++) {
      const it = items[g[qi]];
      for (const j of grid.query(it.box, tol)) {
        if (seen.has(j) || !alive.has(j) || !itemsTouch(it, items[j], tol)) continue;
        seen.add(j);
        g.push(j);
        b = bboxUnion(b, items[j].box);
        if (g.length > 200 || Math.max(b.maxX - b.minX, b.maxY - b.minY) > EQUIP_MAX * unit) ok = false;
      }
      if (!ok) break;
    }
    if (!ok) continue;
    const w = (b.maxX - b.minX) / unit;
    const hgt = (b.maxY - b.minY) / unit;
    if (Math.max(w, hgt) < 8 || Math.max(w, hgt) > EQUIP_MAX || Math.min(w, hgt) < 4) continue;
    // an outline, not a pipe grid: about as long as its box's perimeter
    const len = g.reduce((s, k) => s + items[k].len, 0) / unit;
    if (len > 3 * 2 * (w + hgt)) continue;
    out.push(g);
  }
  return out;
}

/**
 * Clusters that are letters of stroke text: small, no bubble, no valve body, and with a neighbour of
 * similar height on the same text line (or, for vertical text, column) close by.
 */
function glyphGroups(groups: Item[][], unit: number): Map<number, BBox> {
  const max = GLYPH_MAX * unit;
  const cand: { gi: number; b: BBox; w: number; h: number }[] = [];
  groups.forEach((its, gi) => {
    const b = boxOfItems(its);
    const w = b.maxX - b.minX;
    const h = b.maxY - b.minY;
    if (Math.max(w, h) > max) return;
    if (its.some((it) => circleOf(it)) || valveBody(triangles(its, TOL * unit))) return;
    cand.push({ gi, b, w, h });
  });
  const out = new Map<number, BBox>();
  if (cand.length < 2) return out;
  const grid = new Grid(max * 2);
  cand.forEach((c, k) => grid.add(k, c.b));
  const similar = (a: number, b: number) => Math.max(a, b) <= Math.max(Math.min(a, b) * 2, 0.4 * unit);
  const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0);
  cand.forEach((a, ka) => {
    for (const kb of grid.query(a.b, max)) {
      if (kb === ka) continue;
      const b = cand[kb];
      // same text line: heights alike (or punctuation within a letter's band), small gap along it
      const line = (ha: number, hb: number, a0: number, a1: number, b0: number, b1: number, gap: number) => {
        const H = Math.max(ha, hb);
        if (gap > 1.2 * H) return false;
        if (similar(ha, hb) && overlap(a0, a1, b0, b1) >= 0.5 * Math.min(ha, hb)) return true;
        // a dash or dot beside a letter: inside the letter's band, lettering-sized
        const [s0, s1, l0, l1] = ha < hb ? [a0, a1, b0, b1] : [b0, b1, a0, a1];
        return H <= PUNCT_MAX * unit && s0 >= l0 - 0.15 * H && s1 <= l1 + 0.15 * H;
      };
      const gapX = Math.max(0, Math.max(a.b.minX, b.b.minX) - Math.min(a.b.maxX, b.b.maxX));
      const gapY = Math.max(0, Math.max(a.b.minY, b.b.minY) - Math.min(a.b.maxY, b.b.maxY));
      const row = line(a.h, b.h, a.b.minY, a.b.maxY, b.b.minY, b.b.maxY, gapX);
      const col = line(a.w, b.w, a.b.minX, a.b.maxX, b.b.minX, b.b.maxX, gapY);
      if (row || col) {
        out.set(a.gi, a.b);
        out.set(b.gi, b.b);
      }
    }
  });
  return out;
}

/**
 * A note box: a plain rectangle (outline or straight lines) wrapped tightly around lettering only.
 * Equipment with a tag inside leaves most of its outline empty.
 */
function noteBox(its: Item[], texts: Item[], glyphs: BBox[], gbox: BBox, unit: number): boolean {
  const letter = PUNCT_MAX * unit;
  const edge = 1 * unit;
  const near = (v: number, w: number) => Math.abs(v - w) <= edge;
  // the border: every larger piece runs along one side of the box (or fills it: hatch, wipeout)
  const border = (it: Item) => {
    const b = it.box;
    if (it.e.type === 'hatch' || it.e.type === 'wipeout') return near(b.minX, gbox.minX) && near(b.maxX, gbox.maxX) && near(b.minY, gbox.minY) && near(b.maxY, gbox.maxY);
    if (b.maxX - b.minX <= edge && (near(b.minX, gbox.minX) || near(b.maxX, gbox.maxX))) return true;
    if (b.maxY - b.minY <= edge && (near(b.minY, gbox.minY) || near(b.maxY, gbox.maxY))) return true;
    // one closed rectangle as the whole border
    const e = it.e;
    return (
      e.type === 'polyline' && it.kind === 'closed' && !e.bulges?.some((x) => Math.abs(x) > 1e-9) &&
      it.curves.every((c) => c.k === 'seg' && (Math.abs(c.a.x - c.b.x) < 1e-6 || Math.abs(c.a.y - c.b.y) < 1e-6)) &&
      near(b.minX, gbox.minX) && near(b.maxX, gbox.maxX) && near(b.minY, gbox.minY) && near(b.maxY, gbox.maxY)
    );
  };
  const frame = its.filter((it) => it.size > letter);
  const inner = its.filter((it) => it.size <= letter);
  if (!frame.length || !frame.every(border) || inner.some((it) => circleOf(it))) return false;
  // what it holds is lettering only (stroke glyphs or texts)
  const content = [...inner, ...texts].map((it) => it.box);
  for (const g of glyphs) if (boxInside(g, gbox, 0.5 * unit)) content.push(g);
  if (!content.length) return false;
  const cb = content.slice(1).reduce((x, y) => bboxUnion(x, y), { ...content[0] });
  const area = (x: BBox) => Math.max(0, x.maxX - x.minX) * Math.max(0, x.maxY - x.minY);
  return area(cb) >= 0.3 * area(gbox) && cb.maxX - cb.minX >= 0.6 * (gbox.maxX - gbox.minX);
}

/** Lines of a text entity (mtext paragraphs, or a text with line breaks). */
const textLines = (t: Item): string[] => (t.e.type === 'text' || t.e.type === 'mtext' ? t.e.text.split(/\r?\n/) : []);

function sortTop(ts: Item[]): Item[] {
  return ts.slice().sort((a, b) => boxCenter(b.box).y - boxCenter(a.box).y || a.box.minX - b.box.minX);
}

/**
 * The strokes that make a bubble's symbol: the circle and everything outside it, plus a divider
 * across the middle (solid or dashed) when its pieces span most of the bubble. Lettering drawn as
 * strokes (PDF text) is left out.
 */
function bubbleShape(strokes: Item[], c: { c: Vec2; r: number }): Item[] {
  const inner = (it: Item) => !circleOf(it) && Math.hypot(boxCenter(it.box).x - c.c.x, boxCenter(it.box).y - c.c.y) < c.r * 0.9 && it.size < c.r * 1.9;
  const keep = strokes.filter((it) => !inner(it));
  const mid = strokes.filter((it) => inner(it) && it.straight === 'h' && Math.abs(boxCenter(it.box).y - c.c.y) <= 0.2 * c.r);
  // pieces of a divider: together they span most of the bubble's width
  const xs = mid.map((it) => [it.box.minX, it.box.maxX]).sort((a, b) => a[0] - b[0]);
  let span = 0;
  let end = -Infinity;
  for (const [a, b] of xs) {
    span += Math.max(0, b - Math.max(a, end));
    end = Math.max(end, b);
  }
  return span >= 1.2 * c.r ? [...keep, ...mid] : keep;
}

/** A straight line leaving a circle tangentially (pump discharge): not an instrument bubble. */
function tangentLine(its: Item[], c: { c: Vec2; r: number } | undefined): boolean {
  if (!c) return false;
  for (const it of its) {
    for (const cv of it.curves) {
      if (cv.k !== 'seg') continue;
      const p1 = cv.a;
      const p2 = cv.b;
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const L = Math.hypot(dx, dy);
      if (L < c.r * 0.3) continue;
      const dist = Math.abs(dy * (c.c.x - p1.x) - dx * (c.c.y - p1.y)) / L;
      // tangent, and touching the circle (not a separate line nearby)
      const t = ((c.c.x - p1.x) * dx + (c.c.y - p1.y) * dy) / (L * L);
      // a discharge leaves the circle's box; the side of a square drawn round a bubble does not
      const out = (p: Vec2) => Math.max(Math.abs(p.x - c.c.x), Math.abs(p.y - c.c.y)) > c.r * 1.05;
      if (Math.abs(dist - c.r) < c.r * 0.08 && t > -0.2 && t < 1.2 && (out(p1) || out(p2))) return true;
    }
  }
  return false;
}

function classify(its: Item[], texts: Item[], unit: number, matcher: Matcher | null, loop = false): Detection | null {
  const box = boxOfItems([...its, ...texts]);
  const gbox = boxOfItems(its);
  const size = Math.max(gbox.maxX - gbox.minX, gbox.maxY - gbox.minY) / unit;
  if (size < 1.5 || size > EQUIP_MAX || its.length > 400) return null;
  const ids = [...its, ...texts].map((it) => it.e.id);
  const tris = size <= SYMBOL_MAX ? triangles(its, TOL * unit) : [];
  const tri = tris.length;
  const valve = valveBody(tris);
  const circles = its.map(circleOf).filter(Boolean) as { c: Vec2; r: number }[];
  const big = circles.sort((a, b) => b.r - a.r)[0];
  const outline = its.find((it) => it.kind === 'closed' && it.e.type !== 'hatch' && it.size >= 0.5 * size * unit);
  const strokes = its.filter((it) => it.e.type !== 'hatch' && it.e.type !== 'wipeout');

  if (its.length === 1) {
    // a lone item is only an object when it is a bubble / outline with text, a bubble, or a bow-tie
    const it = its[0];
    const bubble = big && big.r / unit >= INST_R[0] && big.r / unit <= INST_R[1];
    if (!bubble && !(it.kind === 'closed' && texts.length) && !valve) return null;
  }
  if (!strokes.length) return null;

  let kind: DetKind = 'symbol';
  const attrs: DetAttr[] = [];
  if (loop) kind = 'equipment';
  else if (big && big.r / unit >= INST_R[0] && big.r / unit <= INST_R[1] && size <= ((big.r * 2) / unit) * 1.45 && !tangentLine(its, big)) {
    kind = 'instrument';
    const inner = sortTop(texts.filter((t) => Math.hypot(boxCenter(t.box).x - big.c.x, boxCenter(t.box).y - big.c.y) <= big.r));
    const lines = inner.length === 1 ? textLines(inner[0]) : [];
    const filled = lines.map((l, i) => (l.trim() ? i : -1)).filter((i) => i >= 0);
    if (filled.length >= 2) {
      // one text holding function letters and loop number on separate lines: split into FUNC / LOOP
      const id = inner[0].e.id;
      attrs.push({ id, tag: 'FUNC', line: filled[0] }, { id, tag: 'LOOP', line: filled[1] });
      filled.slice(2).forEach((ln, k) => attrs.push({ id, tag: `LINE${k + 3}`, line: ln }));
    } else if (inner.length === 1) attrs.push({ id: inner[0].e.id, tag: 'TAG' });
    else if (inner.length >= 2) attrs.push({ id: inner[0].e.id, tag: 'FUNC' }, { id: inner[1].e.id, tag: 'LOOP' });
  } else if (tri === 1 && size <= 15 && its.length <= 3 && texts.length === 1 && texts[0].e.type === 'text' && texts[0].e.text.trim().length <= 3) {
    kind = 'delta';
    attrs.push({ id: texts[0].e.id, tag: 'REV' });
  } else if (size <= SYMBOL_MAX) {
    kind = valve ? 'valve' : 'symbol';
  } else if (outline) kind = 'equipment';
  else return null;

  if (kind !== 'instrument' && kind !== 'delta') {
    const tag = sortTop(texts).find((t) => (t.e.type === 'text' || t.e.type === 'mtext') && TAG_RE.test(t.e.text.trim()));
    if (tag) attrs.push({ id: tag.e.id, tag: 'TAG' });
  }

  const det: Detection = { kind, ids, box, gbox, attrs, name: kind === 'delta' ? 'REV DELTA' : kind.toUpperCase() };
  if (kind === 'instrument') det.pid = { kind: 'instrument' };
  if (kind === 'valve') det.pid = { kind: 'valve' };
  if (kind === 'equipment') det.pid = { kind: 'equipment' };
  if (kind === 'delta') det.category = 'Annotation';

  if (matcher && kind !== 'delta') {
    // a bow-tie is a valve and a bubble an instrument: only legend symbols may say otherwise
    // and a circle with a tangent discharge line is a pump, not a bubble
    const want: PidKind | null = kind === 'valve' ? 'valve' : kind === 'instrument' ? 'instrument' : null;
    const pumpLike = !want && tangentLine(its, big);
    const accept = want ? (t: MatchTarget) => !!t.legend || t.kind === want : pumpLike ? (t: MatchTarget) => !!t.legend || t.kind !== 'instrument' : undefined;
    // a bubble is matched on its outline and divider line, never on its lettering; a large mass of
    // strokes (thick lines drawn as fills, hatching) is no library symbol
    const shape = kind === 'instrument' && big ? bubbleShape(strokes, big) : strokes;
    const m = !want && strokes.length > 40 ? null : matcher.match(shape.flatMap((it) => it.curves), gbox, unit, accept);
    if (!m && pumpLike && kind === 'symbol') {
      det.kind = 'equipment';
      det.name = 'PUMP';
      det.pid = { kind: 'pump' };
    }
    if (m) {
      det.name = m.name;
      det.match = m.name;
      det.description = m.description;
      if (m.category) det.category = m.category;
      if (m.kind) {
        det.pid = { kind: m.kind, ...(m.tagPrefix ? { tagPrefix: m.tagPrefix } : {}) };
        if (m.kind === 'instrument') det.kind = 'instrument';
        else if (m.kind === 'valve') det.kind = 'valve';
        else if (m.kind === 'equipment' || m.kind === 'pump') det.kind = 'equipment';
      }
    }
  }
  return det;
}
