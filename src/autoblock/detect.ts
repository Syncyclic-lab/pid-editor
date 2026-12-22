// Auto-block detection: finds the sheet frame, revision clouds and symbol-like clusters (instruments,
// valves, equipment, other symbols) in loose geometry. Pure; sizes are judged in paper millimetres
// (`unit` = drawing units per paper mm).

import { type BBox, type Vec2, TAU, bboxUnion, distPointSeg, normAngle, pointInPolygon } from '../core/geom';
import type { Entity, Layer, PidKind, PidMeta } from '../core/types';
import { type FrameResult, type FrameTemplate, detectFrame } from './frame';
import { Grid, type Item, arcEnds, boxCenter, boxInside, distPointCurve, itemsTouch, makeItem, outlineOf } from './geometry';
import { type LinePath, joinLines } from './lines';
import type { MatchTarget, Matcher } from './match';

export type DetKind = 'frame' | 'cloud' | 'delta' | 'instrument' | 'valve' | 'equipment' | 'symbol' | 'line';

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
  /** A dashed line or data link that was drawn in pieces. */
  line?: LinePath;
  /** Matched library / legend symbol name. */
  match?: string;
  /** The match came from the drawing's own legend. */
  legend?: boolean;
  /** Where loose pipes and signal lines end on the object (its connection points). */
  ports?: Vec2[];
}

export interface Categories {
  frame: boolean;
  clouds: boolean;
  /** Dashed and signal lines drawn piece by piece. */
  lines: boolean;
  instruments: boolean;
  valves: boolean;
  equipment: boolean;
  /** Symbols named from the legend or the library. */
  symbols: boolean;
  /** Small shapes no legend or library symbol matches (often arrows, breaks and fragments). */
  unknown: boolean;
}

export const ALL_CATEGORIES: Categories = { frame: true, clouds: true, lines: true, instruments: true, valves: true, equipment: true, symbols: true, unknown: true };
/** What uploads and AUTOBLOCK block unless told otherwise: everything but unrecognised shapes. */
export const DEFAULT_CATEGORIES: Categories = { ...ALL_CATEGORIES, unknown: false };

export interface DetectOpts {
  /** Stop once the dashed and signal lines are found. */
  linesOnly?: boolean;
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
  /** Drawn lines to replace by their parts first: detections name the parts by id. */
  splits: { id: string; parts: Entity[] }[];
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
/**
 * Tags as clients write them: HV-101, P-101A/B, XV 12-101, with an area number in front (100-HV-1001,
 * 10HV101), or X for a number not given out yet (P-X12). Line numbers (6"-CW-101-A1, 6-CW-101) are not tags.
 */
const TAG_RE = /^(?:\d{3,4}\s*-\s*|\d{1,4})?[A-Z]{1,5}\s*(?:-?\s*\d{1,6}|-\s*X{1,3}\d{0,4})(?:-\d{1,6})?(?:-?[A-Z](?:\/[A-Z])*)?$/i;
/** The two halves of a tag written on two lines: function letters above, loop number below. */
const FUNC_RE = /^[A-Z]{1,5}$/i;
const LOOP_RE = /^\d{1,6}[A-Z]?$/i;

/** Words before a number that make a reference, not a tag; and one-letter codes (A2: a pipe class; P1 is a pump). */
const NOT_TAG_RE = /^(?:(?:NOTE|UNIT|SHEET|SHT|DWG|REV|TYPE|LINE|AREA|ZONE|CLASS|CL|SCH|ITEM|NO|PAGE|HWY)\s*-?\s*\d+[A-Z]?|[A-OQ-Z]\d)$/i;
const isTagText = (s: string) => TAG_RE.test(s) && !NOT_TAG_RE.test(s);
/** An equipment tag on its own: 100V01, TK-12A. */
const EQUIP_TAG_RE = /^\d{0,4}-?(?:TK|T|V|D|DR|C|E|HE|HX|EX|R|F|S|H|B|K)(?:-?\d{1,5}|-X{1,3}\d{0,4})[A-Z]?$/;
const PUMP_TAG_RE = /^\d{0,4}\s*-?\s*(?:P|PU|PP|GP)\s*-?\s*[\dX]/;
/** What equipment is called where it has no tag: BURNER, DIAPHRAGM PUMP. */
const EQUIP_NAME_RE = /^(?!(?:TO|FROM|SEE|NOTE|FOR)\b)(?:[A-Z.\d-]+ ){0,2}(?:PUMP|BURNER|BOILER|HEATER|COOLER|CHILLER|CONDENSER|EXCHANGER|BLOWER|COMPRESSOR|SEPARATOR|SCRUBBER|MIXER|AGITATOR|TANK|DRUM|FURNACE|TURBINE)$/i;
/** The letters of an instrument supply: air, electric, nitrogen. */
const AIR_RE = /^(?:IA|AS|A\/S|ES|NS|AIR|INST(?:R|RUMENT)?\.? AIR)$/i;
/** The rods between an actuator and what it moves: a drawing of how they join is no equipment. */
const LINKAGE_RE = /^(?:MECH\.?|MECHANICAL)?\s*(?:LINK|LINKAGE|INTERLOCK)$/i;
/** A nominal size: 6", 3/4", 1 1/2'', 6"x4". */
const SIZE_RE = /^\d+(?:[ -]\d+\/\d+|\/\d+)?\s*(?:"|''|\u201d)(?:\s*x\s*\d+(?:[ -]\d+\/\d+|\/\d+)?\s*(?:"|''|\u201d))?$/i;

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

/** Scallops of about one size: a cramped one in a corner (one in ten) does not count. */
function evenRadii(segs: Piece['segs'], ratio = 4): boolean {
  const rs = segs.map((s) => s.r).sort((a, b) => a - b);
  const cut = Math.floor(rs.length * 0.1);
  return rs[rs.length - 1 - cut] <= rs[cut] * ratio;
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
    if (!evenRadii(segs)) return;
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
  const claimed = new Set(out.flatMap((c) => c.used));
  out.push(...gappyClouds(pieces.filter((pc) => !claimed.has(pc.it) && !closedPiece(pc)), items.filter((it) => (it.e.type === 'line' && it.len <= 1.5 * unit) || (it.e.type === 'hatch' && it.curves.length > 4 && it.size <= 6 * unit)), unit));
  return out;
}

/** Widest break in a cloud (paper mm): where a revision triangle or a line stands in front of it. */
const CLOUD_GAP = 4;
/** The same between two long runs of scallops. */
const CLOUD_GAP_RUNS = 8;
/** How far what is drawn in a break may stand off the line across it (a scallop bulges out). */
const CLOUD_TICK = 1.2;

/**
 * Clouds whose scallops do not all meet: each end is paired with the nearest free one across a short
 * break. What is left must look like a cloud: many scallops of one size, all bulging to the same side,
 * going round and coming back. `ticks` are what some clouds have in the breaks: short strokes, and scallops drawn as a filled shape.
 */
function gappyClouds(pieces: Piece[], ticks: Item[], unit: number): { det: Detection; used: Item[] }[] {
  const out: { det: Detection; used: Item[] }[] = [];
  if (pieces.length < 3) return out;
  const reach = CLOUD_GAP * unit;
  const ends = pieces.flatMap((pc) => [pc.segs[0].a, pc.segs[pc.segs.length - 1].b]);
  const look = pieces.map((pc) => `${pc.it.e.layer}|${pc.it.e.color}`);
  const grid = new Grid(reach);
  ends.forEach((p, k) => grid.add(k, { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }));
  const mate = new Map<number, { k: number; d: number }>();
  const pair = (from: number[], reach: number, fits: (a: number, b: number) => boolean = () => true) => {
    const ok = new Set(from);
    const pairs: { a: number; b: number; d: number }[] = [];
    for (const a of from) {
      const p = ends[a];
      for (const b of grid.query({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, reach)) {
        if (b <= a || !ok.has(b) || a >> 1 === b >> 1 || look[a >> 1] !== look[b >> 1]) continue;
        const d = Math.hypot(ends[b].x - p.x, ends[b].y - p.y);
        if (d <= reach && fits(a, b)) pairs.push({ a, b, d });
      }
    }
    for (const { a, b, d } of pairs.sort((p, q) => p.d - q.d)) {
      if (mate.has(a) || mate.has(b)) continue;
      mate.set(a, { k: b, d });
      mate.set(b, { k: a, d });
    }
  };
  pair(ends.map((_, k) => k), reach);
  // runs of many scallops may be further apart, when they carry on as one: scallops of about the same
  // size, bulging to the same side on the way out of one and into the other
  const runs = new Map<number, { n: number; r: number; side: number }>();
  for (let end = 0; end < ends.length; end++) {
    if (mate.has(end)) continue;
    const radii: number[] = [];
    let side = 0;
    let at = end;
    for (let n = 0; n < pieces.length; n++) {
      for (const s of pieces[at >> 1].segs) {
        const c = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
        const t = Math.abs(s.bulge);
        radii.push((c * (1 + t * t)) / (4 * Math.max(t, 1e-6)));
        // (the side as seen going in at this end)
        side += Math.sign(s.bulge) * (at & 1 ? -1 : 1);
      }
      const m = mate.get(at ^ 1);
      if (!m) break;
      at = m.k;
    }
    runs.set(end, { n: radii.length, r: radii.sort((x, y) => x - y)[radii.length >> 1], side });
  }
  pair([...runs].filter(([, u]) => u.n >= 8).map(([k]) => k), CLOUD_GAP_RUNS * unit, (a, b) => {
    const [p, q] = [runs.get(a)!, runs.get(b)!];
    return Math.max(p.r, q.r) <= 2.5 * Math.min(p.r, q.r) && p.side * q.side < 0;
  });
  const tickGrid = new Grid(reach);
  ticks.forEach((t, k) => tickGrid.add(k, t.box));
  /** What is drawn in a break from a to b, in the cloud's own colour. */
  const inBreak = (a: Vec2, b: Vec2, color: Entity['color']) => {
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    const r = d / 2 + 0.3 * unit;
    // along the break, not beside it
    const along = (p: Vec2) => {
      const t = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (d * d);
      return t >= 0 && t <= 1 && Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / d <= CLOUD_TICK * unit;
    };
    return [...tickGrid.query({ minX: m.x, minY: m.y, maxX: m.x, maxY: m.y }, r)]
      .map((k) => ticks[k])
      .filter((t) => t.e.color === color && along(boxCenter(t.box)));
  };
  const done = new Set<number>();
  for (let i = 0; i < pieces.length; i++) {
    if (done.has(i)) continue;
    // to the start of an open run (or once round a closed one), then along it
    let at = 2 * i;
    for (let n = 0; n < pieces.length; n++) {
      const m = mate.get(at);
      if (!m || m.k >> 1 === i) break;
      at = m.k ^ 1;
    }
    const first = at;
    const segs: Piece['segs'] = [];
    const its: Item[] = [];
    let gaps = 0;
    let widest = 0;
    const span = (a: Vec2, b: Vec2, d: number) => {
      if (d <= TOL * unit) return d;
      let left = d;
      for (const t of inBreak(a, b, pieces[i].it.e.color)) {
        if (!its.includes(t)) its.push(t);
        left -= t.size;
      }
      return Math.max(0, left);
    };
    for (;;) {
      const k = at >> 1;
      if (done.has(k)) break;
      done.add(k);
      its.push(pieces[k].it);
      segs.push(...(at & 1 ? reversePiece(pieces[k].segs) : pieces[k].segs));
      const m = mate.get(at ^ 1);
      if (!m) break;
      gaps += span(ends[at ^ 1], ends[m.k], m.d);
      widest = Math.max(widest, m.d);
      at = m.k;
    }
    if (segs.length < 8 || !evenRadii(segs, 8)) continue;
    const s0 = segs[0].a;
    const s1 = segs[segs.length - 1].b;
    const open = at === first ? 0 : Math.hypot(s1.x - s0.x, s1.y - s0.y);
    const length = segs.reduce((n, s) => n + Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y), 0);
    if (gaps + (open ? span(s1, s0, open) : 0) > 0.25 * length) continue;
    const left = segs.filter((s) => s.bulge > 0).length;
    if (Math.max(left, segs.length - left) < 0.85 * segs.length) continue;
    const box = boxOfItems(its);
    if (Math.min(box.maxX - box.minX, box.maxY - box.minY) < 3 * unit) continue;
    const det: Detection = { kind: 'cloud', ids: its.map((u) => u.e.id), box, attrs: [], name: 'REVISION CLOUD' };
    // closed up only over breaks too small to see; wider ones stay as drawn
    if (Math.max(widest, open) <= 0.5 * unit) det.cloud = { pts: segs.map((s) => s.a), bulges: segs.map((s) => s.bulge) };
    out.push({ det, used: its });
  }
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
function markArcCircles(items: Item[], tol: number, unit: number) {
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
    // a bubble may be broken where its lettering crosses the outline
    const broken = g.its.length >= 3 && g.sweep >= TAU * 0.72 && g.r >= INST_R[0] * unit && g.r <= INST_R[1] * unit;
    // or open where a line runs in to its centre (a pump casing)
    const open = g.sweep >= TAU * 0.9 && g.r >= INST_R[0] * unit && g.r <= INST_R[1] * unit;
    if ((g.sweep < TAU * 0.97 && !broken && !open) || g.sweep > TAU * 1.5) continue;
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
  /** Corner points, in the order of n. */
  p: [Vec2, Vec2, Vec2];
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
          const off = Math.abs(ex * dy - ey * dx);
          // (a node sits where the first stroke to reach it ends, so a side may bend a little there)
          if (ex * dx + ey * dy > 0 && (off <= 0.02 * L * M || off <= 0.25 * tol * (L + M))) {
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
        out.push({ n: [u, v, w], e: [ek(u, v), ek(v, w), ek(u, w)], p: [A, B, C] });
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
  // two slim arrowheads tip to tip mark a limit (above / below ground, a spec break), not a valve
  const slim = (t: Tri, tip: number) => {
    const [p, q] = t.n.map((n, i) => ({ n, p: t.p[i] })).filter((x) => x.n !== tip).map((x) => x.p);
    const o = t.p[t.n.indexOf(tip)];
    return Math.hypot((p.x + q.x) / 2 - o.x, (p.y + q.y) / 2 - o.y) > 1.6 * Math.hypot(p.x - q.x, p.y - q.y);
  };
  const alone = tris.map((t) => !tris.some((o) => o !== t && o.e.some((e) => t.e.includes(e))));
  for (let i = 0; i < tris.length; i++) {
    if (!alone[i]) continue;
    for (let j = i + 1; j < tris.length; j++) {
      if (!alone[j]) continue;
      const tip = tris[i].n.filter((x) => tris[j].n.includes(x));
      if (tip.length === 1 && !(slim(tris[i], tip[0]) && slim(tris[j], tip[0]))) return true;
    }
  }
  return false;
}

/** A valve body round a ball: four strokes that end on a small circle, two from each side, spreading outwards. */
function ballBody(its: Item[], tol: number): boolean {
  return its.some((it) => {
    const c = circleOf(it);
    if (!c || c.r < 1.5 * tol || c.r > 6 * tol) return false;
    const out: Vec2[] = [];
    for (const s of its.flatMap((x) => (x === it || x.e.type === 'hatch' ? [] : x.curves))) {
      if (s.k !== 'seg') continue;
      const [near, far] = Math.hypot(s.a.x - c.c.x, s.a.y - c.c.y) < Math.hypot(s.b.x - c.c.x, s.b.y - c.c.y) ? [s.a, s.b] : [s.b, s.a];
      const L = Math.hypot(far.x - c.c.x, far.y - c.c.y);
      if (Math.abs(Math.hypot(near.x - c.c.x, near.y - c.c.y) - c.r) > tol || L < 1.8 * c.r || Math.hypot(far.x - near.x, far.y - near.y) < 0.5 * c.r) continue;
      // it runs towards the ball
      if (Math.abs((far.x - near.x) * (c.c.y - near.y) - (far.y - near.y) * (c.c.x - near.x)) > 0.6 * c.r * Math.hypot(far.x - near.x, far.y - near.y)) continue;
      const u = { x: (far.x - c.c.x) / L, y: (far.y - c.c.y) / L };
      if (!out.some((v) => v.x * u.x + v.y * u.y > 0.98)) out.push(u);
    }
    // each stroke carries on opposite; a stem or a pipe can end on the ball too
    return out.length <= 6 && out.filter((u) => out.some((v) => u.x * v.x + u.y * v.y < -0.97)).length === 4;
  });
}

/**
 * Actuators: a half circle on its chord (diaphragm) or a box with a bar in it (piston), with a stem from
 * the middle of the side. `foot` is where the stem ends: on the valve.
 */
function actuators(items: Item[], tol: number, unit: number): { items: Item[]; foot: Vec2 }[] {
  const grid = new Grid(5 * unit);
  items.forEach((it, k) => {
    if (it.kind !== 'text') grid.add(k, it.box);
  });
  const at = (p: Vec2) => [...grid.query({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, tol)].map((k) => items[k]);
  const close = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y) <= tol;
  const out: { items: Item[]; foot: Vec2 }[] = [];
  const heads: { items: Item[]; m: Vec2; top: Vec2 }[] = [];
  for (const it of items) {
    const c = !it.circle && it.curves.length <= 2 ? it.curves.find((x) => x.k === 'arc') : undefined;
    if (c?.k === 'arc' && !c.full && c.r >= unit && c.r <= 2.4 * unit && Math.abs(normAngle(c.a1 - c.a0) - Math.PI) <= 0.35) {
      const [p, q] = arcEnds(c);
      const m = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      const chord = it.curves.length === 2 ? it : at(m).find((o) => o.straight && endsOf(o)!.every((e) => close(e, p) || close(e, q)) && o.len > c.r);
      const mid = c.a0 + normAngle(c.a1 - c.a0) / 2;
      if (chord) heads.push({ items: [it, chord], m, top: { x: c.c.x + c.r * Math.cos(mid), y: c.c.y + c.r * Math.sin(mid) } });
      continue;
    }
    const b = it.box;
    const [w, h] = [b.maxX - b.minX, b.maxY - b.minY];
    if (it.kind !== 'closed' || it.curves.length !== 4 || Math.min(w, h) < 1.5 * unit || Math.max(w, h) > 4.5 * unit || !it.curves.every((x) => x.k === 'seg' && (Math.abs(x.a.x - x.b.x) <= tol || Math.abs(x.a.y - x.b.y) <= tol))) continue;
    const inside = [...grid.query(b, 0)].map((k) => items[k]).filter((o) => o !== it && boxInside(o.box, b, tol));
    const o = boxCenter(b);
    for (const across of [true, false]) {
      const bar = inside.find((x) => x.straight === (across ? 'h' : 'v') && Math.abs(x.len - (across ? w : h)) <= 2 * tol);
      if (!bar || inside.length > 3) continue;
      for (const s of [1, -1]) {
        const d = across ? { x: 0, y: (s * h) / 2 } : { x: (s * w) / 2, y: 0 };
        heads.push({ items: [it, ...inside], m: { x: o.x + d.x, y: o.y + d.y }, top: { x: o.x - d.x, y: o.y - d.y } });
      }
    }
  }
  for (const { items: head, m, top } of heads) {
    for (const stem of at(m)) {
      if (head.includes(stem) || !stem.straight || stem.len < 0.8 * unit || stem.len > 10 * unit) continue;
      const [a, b] = endsOf(stem)!;
      const foot = close(a, m) ? b : close(b, m) ? a : null;
      // straight down from the side
      if (!foot || (foot.x - m.x) * (top.x - m.x) + (foot.y - m.y) * (top.y - m.y) > -0.95 * Math.hypot(foot.x - m.x, foot.y - m.y) * Math.hypot(top.x - m.x, top.y - m.y)) continue;
      // (a cap at the end of a pipe looks the same: it has to stand on a valve)
      const r = 2.5 * unit;
      const body = [...grid.query({ minX: foot.x, minY: foot.y, maxX: foot.x, maxY: foot.y }, r)].map((k) => items[k]).filter((it) => it !== stem && !head.includes(it) && it.size <= 6 * unit && boxInside(it.box, { minX: foot.x - r, minY: foot.y - r, maxX: foot.x + r, maxY: foot.y + r }, tol));
      if (!valveBody(triangles(body, tol)) && !ballBody(body, tol)) continue;
      out.push({ items: [...new Set([...head, stem])], foot });
      break;
    }
  }
  return out;
}

/**
 * Relief valves: an angle body with a spring on it, drawn as a stem with slanted strokes across. The whole
 * valve is taken out, so that the arrow or pipe at its outlet stays on its own.
 */
function reliefValves(items: Item[], tol: number, unit: number): Item[][] {
  const grid = new Grid(5 * unit);
  items.forEach((it, k) => {
    if (it.kind !== 'text') grid.add(k, it.box);
  });
  const out: Item[][] = [];
  const done = new Set<Item>();
  for (const stem of items) {
    if (done.has(stem) || (stem.straight !== 'h' && stem.straight !== 'v') || stem.len < 1.2 * unit || stem.len > 5 * unit) continue;
    const [a, b] = endsOf(stem)!;
    const turns = [...grid.query(stem.box, tol)].map((k) => items[k]).filter((it) => {
      if (it.straight !== 'd' || it.len > 0.8 * stem.len) return false;
      const [p, q] = endsOf(it)!;
      return distPointSeg({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, a, b) <= 2 * tol;
    });
    const slope = (it: Item) => {
      const [p, q] = endsOf(it)!;
      return Math.sign((q.x - p.x) * (q.y - p.y));
    };
    if (turns.length < 2 || turns.some((t) => slope(t) !== slope(turns[0]))) continue;
    for (const foot of [a, b]) {
      const r = 3 * unit;
      const near = { minX: foot.x - r, minY: foot.y - r, maxX: foot.x + r, maxY: foot.y + r };
      const around = [...grid.query(near, 0)].map((k) => items[k]).filter((it) => it !== stem && !turns.includes(it) && it.e.type !== 'hatch' && !it.circle && it.curves.length && it.curves.every((c) => c.k === 'seg') && it.size <= 4 * unit && boxInside(it.box, near, tol));
      // the two halves of the body meet where the spring stands
      const at = triangles(around, tol).filter((t) => t.p.some((p) => Math.hypot(p.x - foot.x, p.y - foot.y) <= 2 * tol));
      if (at.length !== 2 || !valveBody(at)) continue;
      const edge = (p: Vec2) => at.some((t) => t.p.some((q, i) => distPointSeg(p, q, t.p[(i + 1) % 3]) <= tol));
      const body = around.filter((it) => it.curves.every((c) => c.k === 'seg' && edge(c.a) && edge(c.b) && edge({ x: (c.a.x + c.b.x) / 2, y: (c.a.y + c.b.y) / 2 })));
      if (!valveBody(triangles(body, tol))) continue;
      const own = [...new Set([...body, stem, ...turns])];
      own.forEach((it) => done.add(it));
      out.push(own);
      break;
    }
  }
  return out;
}

/** A square instrument symbol: what it holds decides what it is. */
interface Cell {
  kind: 'bubble' | 'diamond' | 'tag' | 'letter';
  items: Item[];
}

/**
 * Square symbols: a bubble in a square (shared display), a diamond in a square (logic, PLC) and a
 * square cut by a diagonal (specialty item tag). They are drawn side by side and stacked, sharing
 * edges, with signal lines running into them, so each claims exactly the strokes inside its square.
 * Small squares round one letter (traps, meters) likewise: a row of them looks like lettering.
 */
function squareCells(items: Item[], tol: number, unit: number): Cell[] {
  const grid = new Grid(5 * unit);
  items.forEach((it, i) => {
    if (it.kind !== 'text' && it.curves.length) grid.add(i, it.box);
  });
  const claimed = new Set<Item>();
  const out: Cell[] = [];
  const near = (b: BBox) => [...grid.query(b, tol)].map((i) => items[i]);
  const claim = (kind: Cell['kind'], b: BBox) => {
    const its = near(b).filter((it) => !claimed.has(it) && boxInside(it.box, b, tol));
    if (!its.length) return;
    for (const it of its) claimed.add(it);
    out.push({ kind, items: its });
  };
  /** Are all four (or `least`) sides of the box drawn? `part`: the share of each side that must be there. */
  const sides = (b: BBox, part = 1, least = 4) => {
    const segs = near(b).flatMap((it) => it.curves).filter((c) => c.k === 'seg') as Extract<Item['curves'][0], { k: 'seg' }>[];
    const covered = (at: number, lo: number, hi: number, u: 'x' | 'y', v: 'x' | 'y') => {
      const runs = segs.filter((s) => Math.abs(s.a[v] - at) <= tol && Math.abs(s.b[v] - at) <= tol).map((s) => [Math.min(s.a[u], s.b[u]), Math.max(s.a[u], s.b[u])]).sort((p, q) => p[0] - q[0]);
      let end = lo;
      let gaps = 0;
      for (const [a, z] of [...runs, [hi, hi]]) {
        if (Math.min(a, hi) > end + tol) gaps += Math.min(a, hi) - end;
        end = Math.max(end, z);
      }
      return gaps <= (1 - part) * (hi - lo);
    };
    return [covered(b.minY, b.minX, b.maxX, 'x', 'y'), covered(b.maxY, b.minX, b.maxX, 'x', 'y'), covered(b.minX, b.minY, b.maxY, 'y', 'x'), covered(b.maxX, b.minY, b.maxY, 'y', 'x')].filter(Boolean).length >= least;
  };
  for (const it of items) {
    const c = it.circle && !it.circleRep ? null : bubbleCircle(it, unit);
    // (a stroke of a side can be missing: round a bubble the rest is proof enough)
    if (c && sides(circleBox(c), 0.7)) claim('bubble', circleBox(c));
  }
  for (const t of items) {
    // (a solenoid's S stays with the valve it sits on)
    if (t.kind !== 'text' || t.e.type !== 'text' || !/^[TM]$/.test(t.e.text.trim())) continue;
    const c = boxCenter(t.box);
    const around = near({ minX: c.x - 8 * unit, minY: c.y - 8 * unit, maxX: c.x + 8 * unit, maxY: c.y + 8 * unit });
    const b = letterBox(around.flatMap((it) => it.curves), c, unit, true).find((q) => sides(q, 0.9, 3));
    if (b) claim('letter', b);
  }
  // any horizontal stroke may be the top or the bottom of a square
  const squares = items.flatMap((it) =>
    it.kind === 'text' || claimed.has(it)
      ? []
      : it.curves.flatMap((s): BBox[] => {
          if (s.k !== 'seg' || Math.abs(s.a.y - s.b.y) > 0.1 * tol) return [];
          const w = Math.abs(s.b.x - s.a.x);
          if (w < 3.8 * unit || w > 2 * INST_R[1] * unit) return [];
          const x = Math.min(s.a.x, s.b.x);
          return [s.a.y, s.a.y - w].map((y) => ({ minX: x, maxX: x + w, minY: y, maxY: y + w }));
        }),
  );
  for (const b of squares) {
    if (!sides(b)) continue;
    const w = b.maxX - b.minX;
    const segs = near(b).flatMap((x) => x.curves).filter((s) => s.k === 'seg') as Extract<Item['curves'][0], { k: 'seg' }>[];
    const on = (p: Vec2, dir: number) => segs.some((s) => (s.b.x - s.a.x) * (s.b.y - s.a.y) * dir > 0 && Math.abs(Math.abs(s.b.x - s.a.x) - Math.abs(s.b.y - s.a.y)) <= 2 * tol && distPointSeg(p, s.a, s.b) <= tol);
    const c = boxCenter(b);
    const q = w / 4;
    const at = (x: number, y: number) => ({ x: c.x + x * q, y: c.y + y * q });
    const up = [on(at(-1, -1), 1), on(at(1, 1), 1)];
    const down = [on(at(-1, 1), -1), on(at(1, -1), -1)];
    const sidesOf = [on(at(-1, 1), 1), on(at(1, 1), -1), on(at(1, -1), 1), on(at(-1, -1), -1)];
    // (two sides that meet are enough: lettering across the others can cost them their strokes)
    if (sidesOf.some((x, i) => x && sidesOf[(i + 1) % 4])) claim('diamond', b);
    else if (up.every(Boolean) !== down.every(Boolean)) claim('tag', b);
  }
  return out;
}

/** A pump's casing: a circle, or most of one (it opens into the discharge). */
const casing = (it: Item, unit: number): boolean => {
  const c = circleOf(it);
  return c ? c.r >= 1.3 * unit : it.curves.some((v) => v.k === 'arc' && v.r >= 1.3 * unit && v.r <= INST_R[1] * unit && (v.full || normAngle(v.a1 - v.a0) >= 2));
};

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
    if (off < 0.85 * c.r || distPointSeg(c.c, cv.a, cv.b) > c.r + 2 * tol) return false;
    // touching the middle of a stroke as long as the bubble is wide: the side of a square beside it
    const t = ((c.c.x - cv.a.x) * (cv.b.x - cv.a.x) + (c.c.y - cv.a.y) * (cv.b.y - cv.a.y)) / (L * L);
    return Math.abs(L - 2 * c.r) > 2 * tol || Math.abs(t - 0.5) > 0.1;
  });
  return !tangent;
}

/**
 * Two equal outlines side by side or stacked (off-page connectors at the end of parallel lines, table
 * cells): they share an edge but are two objects.
 */
function twinOutlines(a: Item, b: Item, tol: number, unit: number): boolean {
  if (a.kind !== 'closed' || b.kind !== 'closed' || a.e.type !== 'polyline' || b.e.type !== 'polyline') return false;
  if (a.curves.length < 4 || a.curves.length !== b.curves.length || Math.min(a.size, b.size) < 8 * unit) return false;
  const w = (it: Item) => it.box.maxX - it.box.minX;
  const h = (it: Item) => it.box.maxY - it.box.minY;
  if (Math.abs(w(a) - w(b)) > 2 * tol || Math.abs(h(a) - h(b)) > 2 * tol) return false;
  const ox = Math.min(a.box.maxX, b.box.maxX) - Math.max(a.box.minX, b.box.minX);
  const oy = Math.min(a.box.maxY, b.box.maxY) - Math.max(a.box.minY, b.box.minY);
  return Math.min(ox, oy) <= tol;
}

/** The circle a straight stroke leaves tangentially (a pump casing), or null. */
function tangentCircle(it: Item, near: Iterable<Item>, tol: number, unit: number): { c: Vec2; r: number } | null {
  if (it.curves.length !== 1 || it.curves[0].k !== 'seg') return null;
  for (const q of near) {
    const c = q === it ? null : circleOf(q);
    if (c && c.r >= INST_R[0] * unit && tangentLine([it], c) && [it.curves[0].a, it.curves[0].b].some((p) => Math.hypot(p.x - c.c.x, p.y - c.c.y) <= c.r + 2 * tol)) return c;
  }
  return null;
}

function components(idx: number[], items: Item[], tol: number, unit: number): number[][] {
  // a pump's discharge line belongs to the pump, not to the valve at its far end
  const discharge = new Map<number, { c: Vec2; r: number } | null>();
  const dischargeOf = (i: number) => {
    let c = discharge.get(i);
    if (c === undefined) discharge.set(i, (c = tangentCircle(items[i], [...grid.query(items[i].box, tol)].map((j) => items[j]), tol, unit)));
    return c;
  };
  const beyond = (a: number, b: number) => {
    const c = dischargeOf(a);
    if (!c) return false;
    const x = items[b].box;
    return Math.hypot(Math.max(x.minX - c.c.x, 0, c.c.x - x.maxX), Math.max(x.minY - c.c.y, 0, c.c.y - x.maxY)) > c.r * 1.05;
  };
  const pos = new Map(idx.map((v, k) => [v, k]));
  const dsu = new DSU(idx.length);
  const grid = new Grid(5 * unit);
  for (const i of idx) grid.add(i, items[i].box);
  // what lies inside a bubble (its divider) belongs to the bubble alone, also where it reaches the
  // outline and touches the neighbour there
  const bubble = new Map<number, { c: Vec2; r: number }>();
  for (const i of idx) {
    const c = items[i].circle && !items[i].circleRep ? null : bubbleCircle(items[i], unit);
    if (c) for (const j of grid.query(circleBox(c), tol)) if (!circleOf(items[j]) && items[j].curves.every((v) => v.k === 'seg' && [v.a, v.b].every((p) => Math.hypot(p.x - c.c.x, p.y - c.c.y) <= c.r + tol))) bubble.set(j, c);
  }
  const apart = (i: number, j: number) => {
    const c = bubble.get(i);
    if (!c) return false;
    const d = bubble.get(j) ?? circleOf(items[j]);
    return !d || Math.hypot(d.c.x - c.c.x, d.c.y - c.c.y) > tol;
  };
  for (const i of idx) {
    for (const j of grid.query(items[i].box, tol)) {
      if (j <= i || !pos.has(j)) continue;
      if (apart(i, j) || apart(j, i)) continue;
      if (itemsTouch(items[i], items[j], tol) && !bubbleLink(items[i], items[j], tol, unit) && !twinOutlines(items[i], items[j], tol, unit) && !beyond(i, j) && !beyond(j, i)) {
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
    // (a line put together earlier is done)
    if (e.type === 'polyline' && e.data?.['ab.kind'] === 'line') return;
    const it = makeItem(e, i);
    if (it) items.push(it);
  });
  markArcCircles(items, tol, unit);
  const used = new Set<Item>();
  const detections: Detection[] = [];
  const splits: DetectResult['splits'] = [];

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

  // ---------------------------------------------------- dashed lines, data links
  const cells = cat.instruments || cat.lines ? squareCells(items.filter((it) => !used.has(it)), tol, unit) : [];
  const cellItems = new Set(cells.flatMap((c) => c.items));
  if (cat.lines) {
    const joined = joinLines(
      items.filter((it) => !used.has(it)),
      unit,
      cellItems,
      cells.map((c) => boxOfItems(c.items)),
    );
    // a signal drawn in one stroke with the divider of its bubble: the divider stays with the bubble
    for (const s of joined.splits) {
      items.splice(items.indexOf(s.whole), 1, ...s.parts);
      splits.push({ id: s.whole.e.id, parts: s.parts.map((p) => p.e) });
    }
    for (const l of joined.lines) {
      for (const u of l.used) used.add(u);
      detections.push({ kind: 'line', ids: l.used.map((u) => u.e.id), box: boxOfItems(l.used), attrs: [], name: 'LINE', line: l.path });
    }
  }

  // ---------------------------------------------------- symbol clusters
  if (o.linesOnly) return { detections, frame, splits };
  // the actuator of a control valve joins the valve its stem leads to, not the lines that meet it
  const acts = cat.valves ? actuators(items.filter((it) => !used.has(it) && !cellItems.has(it)), tol, unit) : [];
  for (const a of acts) for (const it of a.items) cellItems.add(it);
  const domes = new Set(acts.map((a) => a.items[0]));
  const reliefs = cat.valves ? reliefValves(items.filter((it) => !used.has(it) && !cellItems.has(it)), tol, unit) : [];
  for (const r of reliefs) for (const it of r) cellItems.add(it);
  const geo: number[] = [];
  const texts: Item[] = [];
  items.forEach((it, k) => {
    if (used.has(it)) return;
    if (it.kind === 'text') texts.push(it);
    else if (!cellItems.has(it)) geo.push(k);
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
  // a vessel whose wall is interrupted where a nozzle or its lettering sits on it
  const walls = brokenVessels(geo.filter((k) => items[k].kind === 'open' && !items[k].circle && !dashed(items[k].e)), items, tol, unit, isLong);
  walls.push(
    ...namedShells(
      geo.filter((k) => (items[k].straight === 'h' || items[k].straight === 'v') && !dashed(items[k].e) && !walls.some((w) => w.includes(k)) && !loops.some((l) => l.includes(k))),
      items,
      texts,
      tol,
      unit,
    ),
  );
  // (a head and its seam close on their own: they are part of the vessel)
  for (const w of walls) {
    for (const lp of loops.filter((l) => l.some((k) => w.includes(k)))) loops.splice(loops.indexOf(lp), 1);
    loops.push(w);
  }
  loops.push(...headedShells(geo.filter((k) => !dashed(items[k].e) && !items[k].circle && !loops.some((l) => l.includes(k))), items, tol, unit));
  // skid limits, battery limits and area boxes hold piping: their border is not equipment
  const areas = areaOutlines(
    geo.filter((k) => items[k].kind === 'closed' && items[k].e.type === 'polyline' && items[k].size > SYMBOL_MAX * unit && !loops.some((l) => l.includes(k))),
    loops,
    shortAll,
    items,
    tol,
    unit,
    (it) => dashed(it.e),
  );
  // instruments and valves drawn inside a vessel stay themselves
  const hollow = new Set<number>(areas.hollow.map((lp) => lp[0]));
  for (const lp of areas.loops) loops.splice(loops.indexOf(lp), 1);
  if (areas.items.size) {
    for (const k of areas.items) geo.splice(geo.indexOf(k), 1);
    shortAll = shortAll.filter((k) => !areas.items.has(k));
    shortGroups = components(shortAll, items, tol, unit);
  }
  const inLoop = new Set(loops.flat());
  // short pipe pieces would weld neighbouring symbols together: leave them loose like long pipes
  const stubs = pipeStubs(geo, items, isLong, (it) => dashed(it.e), inLoop, tol, unit);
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
    if (hollow.has(lp[0])) continue;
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
  // a dome or neck standing on a vessel, with the packing drawn in it, is part of the vessel
  for (const lp of loops) {
    const own = groups.find((g) => g.includes(lp[0]));
    if (!own) continue;
    for (const neck of vesselNecks(lp, geo.filter((k) => !inLoop.has(k) && !dashed(items[k].e)), items, tol, unit)) {
      const b = boxOfItems(neck.map((k) => items[k]));
      const packing = groups.filter((g) => g !== own && g.some((k) => isContainer(items[k]) && items[k].size >= 0.5 * (b.maxX - b.minX) && boxInside(items[k].box, b, tol) && !circleOf(items[k])) && !g.some((k) => inLoop.has(k)));
      const add = new Set([...neck, ...packing.flat().filter((k) => boxInside(items[k].box, b, tol))]);
      groups = groups.map((g) => (g === own ? g : g.filter((k) => !add.has(k)))).filter((g) => g.length);
      own.push(...add);
    }
  }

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
    // lines that only hang on it by one end (a signal to its switch, a tap) go first: that may be enough
    const hangs = (k: number) =>
      !!items[k].straight && items[k].len >= 3 * unit && (endsOf(items[k]) ?? []).some((p) => !g.some((j) => j !== k && items[j].curves.some((c) => distPointCurve(p, c) <= tol)));
    const bare = g.filter((k) => !hangs(k));
    if (bare.length >= 6 && bare.length < g.length) {
      const bb = boxOfItems(bare.map((k) => items[k]));
      if (Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY) <= SYMBOL_MAX * unit && components(bare, items, tol, unit).length === 1) {
        refined.push(bare);
        continue;
      }
    }
    const keep = g.filter((k) => !(items[k].straight === 'h' || items[k].straight === 'v') || items[k].len < 4 * unit);
    if (keep.length === g.length) refined.push(g);
    else refined.push(...components(keep, items, tol, unit));
  }

  for (const a of acts) {
    const own = a.items.map((it) => items.indexOf(it));
    const body = refined.find((g) => {
      const its = g.map((k) => items[k]);
      const b = boxOfItems(its);
      return Math.max(b.maxX - b.minX, b.maxY - b.minY) <= SYMBOL_MAX * unit && a.foot.x >= b.minX - tol && a.foot.x <= b.maxX + tol && a.foot.y >= b.minY - tol && a.foot.y <= b.maxY + tol && (valveBody(triangles(its, tol)) || ballBody(its, tol));
    });
    if (body) body.push(...own);
    else refined.push(own);
  }

  const reliefOf = new Set<number>();
  if (reliefs.length) {
    const at = new Map(items.map((it, k) => [it, k]));
    for (const r of reliefs) reliefOf.add(refined.push(r.map((it) => at.get(it)!)) - 1);
  }

  const cellOf = new Map<number, Cell['kind']>();
  if (cells.length) {
    const at = new Map(items.map((it, k) => [it, k]));
    for (const c of cells) cellOf.set(refined.push(c.items.map((it) => at.get(it)!)) - 1, c.kind);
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
    if (best < 0) continue;
    // of the lettering inside a vessel that holds piping only the vessel's tag is its own
    if (refined[best].some((k) => hollow.has(k)) && !(t.e.type === 'text' && EQUIP_TAG_RE.test(t.e.text.trim()))) continue;
    textsOf[best].push(t);
  }

  // stroke text (PDF lettering drawn as lines): rows of small look-alike clusters are not symbols
  const glyph = glyphGroups(refined.map((g) => g.map((k) => items[k])), unit);

  const glyphBoxes = [...glyph.values()];
  const maybe: Detection[] = [];
  const casings: Detection[] = [];
  refined.forEach((g, gi) => {
    const its = g.map((k) => items[k]);
    if (glyph.has(gi) && !cellOf.has(gi) && !reliefOf.has(gi) && !LETTERED[boxLetters(its, textsOf[gi], unit) ?? '']) return;
    const det = classify(its, textsOf[gi], unit, o.matcher ?? null, g.some((k) => inLoop.has(k)), cellOf.get(gi), its.some((it) => domes.has(it)) ? 'CONTROL VALVE' : reliefOf.has(gi) ? 'PRESSURE RELIEF VALVE' : undefined);
    if (!det) return;
    // the supply symbol is a bare arrowhead: without its letters it is any line with a mark at its end
    if (det.match === 'INSTRUMENT AIR SUPPLY' && !det.legend && !texts.some((t) => AIR_RE.test(textLines(t)[0]?.trim() ?? '') && distBox(t.box, det.gbox!) <= 5 * unit)) return;
    // a rectangle around a note is lettering, not equipment
    if (det.kind === 'equipment' && !det.match && noteBox(its, textsOf[gi], glyphBoxes, boxOfItems(its), unit)) return;
    const on =
      det.kind === 'instrument' ? cat.instruments : det.kind === 'valve' ? cat.valves : det.kind === 'equipment' ? cat.equipment : det.kind === 'delta' ? cat.clouds : det.match ? cat.symbols : cat.unknown;
    if (on) detections.push(det);
    else if (det.kind === 'symbol' && !det.match && its.length >= 6 && Math.max(det.box.maxX - det.box.minX, det.box.maxY - det.box.minY) >= 6 * unit && its.some((it) => it.kind === 'closed' || it.curves.some((c) => c.k === 'arc')) && Math.min(det.gbox!.maxX - det.gbox!.minX, det.gbox!.maxY - det.gbox!.minY) >= 3 * unit)
      maybe.push({ ...det, kind: 'equipment', name: 'EQUIPMENT', pid: { kind: 'equipment' } });
    // a casing small as a bubble: a pump, if a pump's tag stands by it
    else if (det.kind === 'symbol' && !det.match && its.length >= 3 && Math.max(det.gbox!.maxX - det.gbox!.minX, det.gbox!.maxY - det.gbox!.minY) <= 15 * unit && its.some((it) => casing(it, unit)))
      casings.push({ ...det, kind: 'equipment', name: 'PUMP', pid: { kind: 'pump', tagPrefix: 'P' } });
  });
  // a bare circle whose long discharge line stayed loose is a pump, not a bubble
  if (cat.equipment) {
    const lines = geo.map((k) => items[k]).filter((it) => it.straight && isLong(it));
    for (const d of detections) {
      if (d.kind !== 'instrument' || d.attrs.length || d.ids.length > 12) continue;
      const own = new Set(d.ids);
      const rep = items.filter((it) => own.has(it.e.id) && circleOf(it));
      if (!rep.length || !lines.some((it) => tangentCircle(it, rep, tol, unit))) continue;
      Object.assign(d, { kind: 'equipment', name: 'PUMP', pid: { kind: 'pump' }, match: undefined, description: undefined, category: undefined });
    }
  }
  // unnamed larger shapes (pump sets, skids drawn in outline) count once an equipment tag stands by them
  const all = cat.equipment ? [...detections, ...maybe, ...casings] : detections;
  bindTags(all, texts, unit);
  // (a drawing number, 100-M-201, is written like a tag: it proves nothing)
  const sheetRef = (id: string) => texts.some((t) => t.e.id === id && t.e.type === 'text' && /^\d+-M-\d+$/.test(t.e.text.trim()));
  const large = (d: Detection) => Math.max(d.gbox!.maxX - d.gbox!.minX, d.gbox!.maxY - d.gbox!.minY) >= 10 * unit;
  if (cat.equipment) for (const d of maybe) if ((large(d) && d.attrs.some((a) => a.tag === 'TAG' && !sheetRef(a.id))) || bindName(d, detections, texts, unit)) detections.push(d);
  const pumpTag = (id: string) => texts.some((t) => t.e.id === id && PUMP_TAG_RE.test(textLines(t)[0]?.trim() ?? ''));
  if (cat.equipment) detections.push(...casings.filter((d) => d.attrs.some((a) => a.tag === 'TAG' && pumpTag(a.id))));
  for (const d of detections) nameByTag(d, texts);
  bindSizes(detections, texts, unit);
  bindPorts(detections, items, tol, unit);
  return { detections, frame, splits };
}

/**
 * Outlines that surround piping instead of being an object: a dashed limit, or a box (closed, or drawn
 * with lines) holding a valve, a pump, several bubbles or several outlines of their own. Returns the
 * items of their borders, which stay loose, and the vessels that hold piping (`hollow`).
 */
function areaOutlines(closed: number[], loops: number[][], short: number[], items: Item[], tol: number, unit: number, dashed: (it: Item) => boolean): { items: Set<number>; loops: number[][]; hollow: number[][] } {
  const out = { items: new Set<number>(), loops: [] as number[][], hollow: [] as number[][] };
  if (!closed.length && !loops.length) return out;
  const grid = new Grid(10 * unit);
  for (const k of short) grid.add(k, items[k].box);
  const holdsPiping = (own: Set<number>, box: BBox, inShape: (p: Vec2) => boolean) => {
    const inside = [...grid.query(box, tol)].filter((k) => !own.has(k) && boxInside(items[k].box, box, tol) && inShape(boxCenter(items[k].box)));
    if (!inside.length) return false;
    let bubbles = 0;
    let outlines = 0;
    for (const g of components(inside, items, tol, unit)) {
      const its = g.map((k) => items[k]);
      const b = boxOfItems(its);
      const size = Math.max(b.maxX - b.minX, b.maxY - b.minY);
      const big = its.map(circleOf).filter(Boolean).sort((p, q) => q!.r - p!.r)[0] ?? undefined;
      // valves and pumps may still be joined by short spools here
      if (g.length <= 60 && valveBody(triangles(its, tol))) return true;
      if (size <= SYMBOL_MAX * unit && tangentLine(its, big ?? undefined)) return true;
      if (its.some((it) => bubbleCircle(it, unit))) bubbles++;
      else if (size >= 8 * unit && its.some((it) => it.kind === 'closed' && it.size >= 0.5 * size)) outlines++;
    }
    return bubbles >= 2 || outlines >= 3;
  };
  for (const k of closed) if (dashed(items[k]) || holdsPiping(new Set([k]), items[k].box, (p) => insideShape(items[k], p))) out.items.add(k);
  for (const lp of loops) {
    const own = new Set(lp);
    if (!holdsPiping(own, boxOfItems(lp.map((k) => items[k])), () => true)) continue;
    // a vessel by its curved heads: gauges and valves may be drawn inside it
    if (headed(lp, items, tol)) {
      out.hollow.push(lp);
      continue;
    }
    out.loops.push(lp);
    for (const k of lp) out.items.add(k);
  }
  return out;
}

/** Connection points: where a line that is not part of any object ends on an object's outline. */
function bindPorts(dets: Detection[], items: Item[], tol: number, unit: number) {
  const byId = new Map(items.map((it) => [it.e.id, it]));
  const owned = new Set(dets.flatMap((d) => d.ids));
  const grid = new Grid(10 * unit);
  const targets: { d: Detection; it: Item }[] = [];
  for (const d of dets) {
    if (d.kind === 'frame' || d.kind === 'cloud' || d.kind === 'delta') continue;
    for (const id of d.ids) {
      const it = byId.get(id);
      if (it?.curves.length) grid.add(targets.push({ d, it }) - 1, it.box);
    }
  }
  if (!targets.length) return;
  for (const it of items) {
    if (it.kind !== 'open' || owned.has(it.e.id)) continue;
    for (const p of endsOf(it) ?? []) {
      for (const k of grid.query({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, tol)) {
        const { d, it: t } = targets[k];
        if (!t.curves.some((c) => distPointCurve(p, c) <= tol)) continue;
        const ports = (d.ports ??= []);
        if (!ports.some((q) => Math.hypot(q.x - p.x, q.y - p.y) <= 2 * tol)) ports.push({ x: p.x, y: p.y });
      }
    }
  }
}

/**
 * Tags beside symbols: valve, pump and equipment tags (HV-101, P-101A) usually sit above, below or
 * beside the symbol, not inside it. Each untagged object takes the nearest free tag-like text within
 * reach (about its own size); closest pairs are settled first so a tag goes to one object only.
 */
function bindTags(dets: Detection[], texts: Item[], unit: number) {
  const taken = new Set(dets.flatMap((d) => d.ids));
  const str = (t: Item) => (t.e.type === 'text' || t.e.type === 'mtext' ? t.e.text.trim() : '');
  const rest = texts.filter((t) => !taken.has(t.e.id));
  // (a pump, tank or exchanger tag never names the valve or fitting that stands nearer)
  const free: { box: BBox; attrs: DetAttr[]; equip?: boolean }[] = rest
    .filter((t) => isTagText(str(t)) && !sheetNo(t, texts, unit))
    .map((t) => ({ box: t.box, attrs: [{ id: t.e.id, tag: 'TAG' }], equip: /^\d*\s*-?\s*(?:P|PU|PP|TK|E|HX|EX)\s*-?\s*\d/i.test(str(t)) }));
  // tags on two lines: letters centred right above a number of the same height
  const loopsN = rest.filter((t) => LOOP_RE.test(str(t)));
  for (const f of rest) {
    if (!loopsN.length || !FUNC_RE.test(str(f))) continue;
    const h = f.box.maxY - f.box.minY;
    const num = loopsN.find((t) => {
      const th = t.box.maxY - t.box.minY;
      const gap = f.box.minY - t.box.maxY;
      return Math.abs(th - h) <= 0.25 * h && gap >= -0.2 * h && gap <= 1.2 * h && (Math.abs(boxCenter(t.box).x - boxCenter(f.box).x) <= 0.6 * h || Math.abs(t.box.minX - f.box.minX) <= 0.3 * h);
    });
    if (!num) continue;
    loopsN.splice(loopsN.indexOf(num), 1);
    free.push({ box: bboxUnion(f.box, num.box), attrs: [{ id: f.e.id, tag: 'FUNC' }, { id: num.e.id, tag: 'LOOP' }] });
  }
  if (!free.length) return;
  const grid = new Grid(10 * unit);
  free.forEach((t, k) => grid.add(k, t.box));
  const pairs: { d: Detection; k: number; gap: number; dist: number }[] = [];
  for (const d of dets) {
    const tagged = d.kind === 'valve' || d.kind === 'equipment' || (d.kind === 'symbol' && !!d.match);
    if (!tagged || d.attrs.some((a) => a.tag === 'TAG' || a.tag === 'LOOP')) continue;
    const size = Math.max(d.box.maxX - d.box.minX, d.box.maxY - d.box.minY);
    const reach = d.kind === 'equipment' ? Math.min(Math.max(0.5 * size, 5 * unit), 25 * unit) : Math.min(Math.max(1.5 * size, 5 * unit), 15 * unit);
    const c = boxCenter(d.box);
    // a tag written right under (or over) equipment may stand further off, below a note
    const far = d.kind === 'equipment' ? Math.max(reach, 15 * unit) : reach;
    for (const k of grid.query(d.box, far)) {
      if (d.kind !== 'equipment' && free[k].equip) continue;
      const gap = distBox(free[k].box, d.box);
      const tc = boxCenter(free[k].box);
      if (gap > (Math.abs(tc.x - c.x) <= 5 * unit ? far : reach)) continue;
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
    p.d.ids.push(...t.attrs.map((a) => a.id));
    p.d.attrs.push(...t.attrs);
    p.d.box = bboxUnion(p.d.box, t.box);
    if (p.d.kind === 'equipment') bindService(p.d, t.box, rest, unit);
  }
}

/** Equipment without a tag, by the name written right under or over it, on one line or two. */
function bindName(d: Detection, dets: Detection[], texts: Item[], unit: number): boolean {
  const taken = new Set([...dets.flatMap((x) => x.ids), ...d.ids]);
  const g = d.gbox!;
  const centred = (t: Item) => Math.abs(boxCenter(t.box).x - boxCenter(g).x) <= 0.25 * (g.maxX - g.minX);
  const lines = texts.filter((t) => t.e.type === 'text' && !taken.has(t.e.id) && centred(t) && /^[A-Z][A-Z. -]+$/i.test(t.e.text.trim()));
  const gap = (a: BBox, b: BBox) => Math.max(a.minY - b.maxY, b.minY - a.maxY);
  const first = lines.filter((t) => gap(t.box, g) >= 0 && gap(t.box, g) <= 3 * unit).sort((a, b) => gap(a.box, g) - gap(b.box, g))[0];
  if (!first) return false;
  const high = first.box.maxY - first.box.minY;
  const below = first.box.maxY <= g.minY;
  const next = lines.find((t) => t !== first && t.box.maxY <= first.box.minY + 0.2 * high && gap(t.box, first.box) <= 1.2 * high && Math.abs(t.box.maxY - t.box.minY - high) <= 0.25 * high && (below || gap(t.box, g) >= 0));
  const named = [[first], next ? [first, next] : []].find((ts) => ts.length && EQUIP_NAME_RE.test(ts.map((t) => textLines(t)[0].trim()).join(' ')));
  if (!named) return false;
  let k = d.attrs.filter((a) => a.tag.startsWith('TEXT')).length;
  for (const t of named) {
    d.ids.push(t.e.id);
    d.attrs.push({ id: t.e.id, tag: `TEXT${++k}` });
    d.box = bboxUnion(d.box, t.box);
  }
  if (/PUMP$/i.test(textLines(named[named.length - 1])[0].trim())) Object.assign(d, { name: 'PUMP', pid: { kind: 'pump' } });
  return true;
}

/** What the letters of an equipment tag stand for, and which library symbols (by tag prefix) can be that. */
const EQUIP_TAGS: [RegExp, string][] = [
  [/^(P|PU|PP|GP)$/, 'P'],
  [/^(E|HE|HX|EX|EA|AC|CT)$/, 'E AC CT'],
  [/^(H|F|B|BF)$/, 'H F B'],
  [/^(V|D|DR|T|TK|C|R|S|SEP|KO|F|HP|TW)$/, 'V D TK T S F HP'],
  [/^(C|K|B|BL|KT|CP|EF|FN)$/, 'C B KT'],
  [/^(M|PM|KT|EM)$/, 'PM KT'],
  [/^(A|AG|MX)$/, 'AG'],
  [/^(EJ|J)$/, 'EJ'],
  [/^(SL|SIL)$/, 'SL'],
  [/^(CNV|CV|BC)$/, 'CNV'],
];

/**
 * Equipment looks alike in outline: a library name that the object's own tag speaks against (a well
 * drawn as a tall column, a pump as an exchanger) is dropped, and a P tag makes it a pump.
 */
function nameByTag(d: Detection, texts: Item[]) {
  if (d.kind !== 'equipment') return;
  const a = d.attrs.find((x) => x.tag === 'TAG');
  const t = a && texts.find((x) => x.e.id === a.id);
  const s = t ? (textLines(t)[a!.line ?? 0] ?? '').trim().toUpperCase() : '';
  const letters = /^(?:\d+\s*-?\s*)?([A-Z]+)/.exec(s)?.[1];
  if (!letters) return;
  const may = EQUIP_TAGS.filter(([re]) => re.test(letters)).flatMap(([, p]) => p.split(' '));
  const pump = may.includes('P');
  if (d.match && !d.legend && !may.includes(d.pid?.tagPrefix ?? '')) Object.assign(d, { name: 'EQUIPMENT', match: undefined, description: undefined, category: undefined, pid: { kind: 'equipment' } });
  if (pump && !d.match) Object.assign(d, { name: 'PUMP', pid: { kind: 'pump', tagPrefix: 'P' } });
}

/** The size written beside a valve moves with it: the nearest free one within about a valve's length. */
function bindSizes(dets: Detection[], texts: Item[], unit: number) {
  const taken = new Set(dets.flatMap((d) => d.ids));
  const free = texts.filter((t) => t.e.type === 'text' && !taken.has(t.e.id) && SIZE_RE.test(t.e.text.trim()));
  const grid = new Grid(10 * unit);
  free.forEach((t, k) => grid.add(k, t.box));
  const pairs: { d: Detection; t: Item; gap: number; off: number }[] = [];
  for (const d of dets) {
    if (d.kind !== 'valve' || d.attrs.some((a) => a.tag === 'SIZE')) continue;
    const b = d.gbox ?? d.box;
    const reach = 2.5 * unit;
    const c = boxCenter(b);
    for (const k of grid.query(b, reach)) {
      const t = free[k];
      const gap = Math.hypot(Math.max(0, t.box.minX - b.maxX, b.minX - t.box.maxX), Math.max(0, t.box.minY - b.maxY, b.minY - t.box.maxY));
      const q = boxCenter(t.box);
      if (gap <= reach) pairs.push({ d, t, gap, off: Math.hypot(q.x - c.x, q.y - c.y) });
    }
  }
  const done = new Set<Detection | Item>();
  for (const { d, t } of pairs.sort((a, b) => a.off - b.off || a.gap - b.gap)) {
    if (done.has(d) || done.has(t)) continue;
    done.add(d).add(t);
    d.ids.push(t.e.id);
    d.attrs.push({ id: t.e.id, tag: 'SIZE' });
    d.box = bboxUnion(d.box, t.box);
  }
}

/** The lines written straight under an equipment tag (FEED PUMP, 50 M3/H) belong to it too. */
function bindService(d: Detection, tag: BBox, texts: Item[], unit: number) {
  let above = tag;
  let k = d.attrs.filter((a) => a.tag.startsWith('TEXT')).length;
  for (let n = 0; n < 4; n++) {
    const h = Math.min(above.maxY - above.minY, 5 * unit);
    const next = texts.find((t) => {
      if (d.ids.includes(t.e.id) || t.e.type !== 'text' || TAG_RE.test(t.e.text.trim()) || /["\u201d]/.test(t.e.text)) return false;
      const gap = above.minY - t.box.maxY;
      const c = Math.abs(boxCenter(t.box).x - boxCenter(tag).x) <= 0.6 * h || Math.abs(t.box.minX - tag.minX) <= 0.4 * h;
      return c && gap >= -0.2 * h && gap <= 1.1 * h && t.box.maxY - t.box.minY <= 1.3 * h;
    });
    if (!next) return;
    d.ids.push(next.e.id);
    d.attrs.push({ id: next.e.id, tag: `TEXT${++k}` });
    d.box = bboxUnion(d.box, next.box);
    above = next.box;
  }
}

/**
 * Short pipe pieces (spools between valves, drains, vents, taps, elbows): horizontal or vertical
 * strokes, or a polyline of them, that continue a pipe. Grown from the long pipes and from short runs
 * that carry on past a symbol: a piece joins when one of its ends lies on a pipe's line within a
 * symbol's length of it (the run carries on past a valve), runs on in line with a pipe, or meets one
 * (a branch or an elbow) where no symbol stroke meets too. Symbol parts stay: a valve's end bar is met
 * at its middle, a stem ends where the body strokes cross, a pump's discharge runs along its casing.
 */
function pipeStubs(geo: number[], items: Item[], isLong: (it: Item) => boolean, isDashed: (it: Item) => boolean, skip: Set<number>, tol: number, unit: number): Set<number> {
  const pipe = new Set<number>();
  const cand = new Set<number>();
  const queue: number[] = [];
  /** An end of a run: where it is, and the direction ('h' / 'v') and length of its last piece. */
  interface End {
    p: Vec2;
    q: Vec2;
    dir: 'h' | 'v' | 'd';
    len: number;
  }
  const endsMemo = new Map<number, End[]>();
  const runEnds = (k: number): End[] => {
    let r = endsMemo.get(k);
    if (r) return r;
    const cs = items[k].curves as Extract<Item['curves'][0], { k: 'seg' }>[];
    const end = (p: Vec2, q: Vec2): End => {
      const dx = Math.abs(p.x - q.x);
      const dy = Math.abs(p.y - q.y);
      return { p, q, dir: dy <= dx * 0.01 ? 'h' : dx <= dy * 0.01 ? 'v' : 'd', len: Math.hypot(dx, dy) };
    };
    r = [end(cs[0].a, cs[0].b), end(cs[cs.length - 1].b, cs[cs.length - 1].a)];
    endsMemo.set(k, r);
    return r;
  };
  const square = (it: Item) =>
    it.kind === 'open' && it.curves.length <= 8 && it.curves.every((c) => c.k === 'seg' && (Math.abs(c.a.x - c.b.x) <= 0.01 * Math.abs(c.a.y - c.b.y) || Math.abs(c.a.y - c.b.y) <= 0.01 * Math.abs(c.a.x - c.b.x)));
  for (const k of geo) {
    if (skip.has(k)) continue;
    const it = items[k];
    if (isLong(it)) {
      if (it.curves.every((c) => c.k === 'seg')) (pipe.add(k), queue.push(k));
    } else if (it.len >= 1 * unit && !it.circle && square(it)) cand.add(k);
  }
  if (!cand.size) return new Set();
  const grid = new Grid(5 * unit);
  for (const k of geo) grid.add(k, items[k].box);
  const at = (p: Vec2): BBox => ({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y });
  // flow arrows sit on the pipe: they are neither symbols nor a reason to keep it
  const arrow = (it: Item) => it.e.type === 'hatch' && it.curves.length === 3 && it.size <= 4 * unit;
  const touching = (p: Vec2, j: number) => !arrow(items[j]) && items[j].curves.some((c) => distPointCurve(p, c) <= tol);
  // a stroke running along a circle (a pump discharge) is part of that symbol
  const tangentToCircle = (k: number) => {
    for (const j of grid.query(items[k].box, tol)) {
      const c = circleOf(items[j]);
      if (!c) continue;
      for (const cv of items[k].curves) {
        if (cv.k !== 'seg') continue;
        const { a, b } = cv;
        const L = Math.hypot(b.x - a.x, b.y - a.y);
        if (L < 1e-9) continue;
        const off = Math.abs((b.y - a.y) * (c.c.x - a.x) - (b.x - a.x) * (c.c.y - a.y)) / L;
        if (off >= 0.85 * c.r && distPointSeg(c.c, a, b) <= c.r + 2 * tol) return true;
      }
    }
    return false;
  };
  // the line an end runs on (y of a horizontal one, x of a vertical one) and its place along it
  const axis = (e: End) => (e.dir === 'h' ? e.p.y : e.p.x);
  const along = (e: End, p: Vec2) => (e.dir === 'h' ? p.x : p.y);
  const outward = (e: End) => Math.sign(along(e, e.p) - along(e, e.q));
  /** Does the run leaving end e carry on at end f, facing it across a gap of at most `reach`? */
  const facing = (e: End, f: End, reach: number) => {
    if (e.dir === 'd' || e.dir !== f.dir || Math.abs(axis(e) - axis(f)) > tol) return false;
    const gap = (along(f, f.p) - along(e, e.p)) * outward(e);
    return gap >= -tol && gap <= reach && outward(f) === -outward(e);
  };
  const ahead = (e: End, reach: number): BBox => {
    const s = outward(e) * reach;
    const o = e.dir === 'h' ? { x: e.p.x + s, y: e.p.y } : { x: e.p.x, y: e.p.y + s };
    return { minX: Math.min(e.p.x, o.x), minY: Math.min(e.p.y, o.y), maxX: Math.max(e.p.x, o.x), maxY: Math.max(e.p.y, o.y) };
  };
  // an end landing on the middle of a symbol's stroke or on a circle (a valve's end bar, a bubble)
  const landsOnSymbol = (e: End, self: number) => {
    for (const j of grid.query(at(e.p), tol)) {
      if (j === self || !touching(e.p, j)) continue;
      const it = items[j];
      if (it.curves.some((c) => (c.k === 'seg' ? [c.a, c.b] : c.full ? [] : arcEnds(c)).some((q) => Math.hypot(q.x - e.p.x, q.y - e.p.y) <= 2 * tol))) return false;
      return true;
    }
    return false;
  };
  const take = (k: number) => {
    if (pipe.has(k) || tangentToCircle(k)) return;
    pipe.add(k);
    queue.push(k);
  };
  // runs without any long pipe: two pieces in line facing each other across a symbol
  for (const k of cand) {
    if (pipe.has(k)) continue;
    for (const e of runEnds(k)) {
      if (e.dir === 'd' || e.len < 2 * unit || !landsOnSymbol(e, k)) continue;
      for (const j of grid.query(ahead(e, 10 * unit), tol)) {
        if (j === k || !cand.has(j)) continue;
        if (runEnds(j).some((f) => f.len >= 2 * unit && facing(e, f, 10 * unit) && Math.abs(along(f, f.p) - along(e, e.p)) > 2 * tol && landsOnSymbol(f, j))) {
          take(k);
          take(j);
        }
      }
    }
  }
  const reach = SYMBOL_MAX * unit;
  while (queue.length) {
    const P = queue.pop()!;
    const pit = items[P];
    // a signal line ending on a valve's actuator does not run on into the stem
    const same = isDashed(pit);
    // the run carries on past a symbol: a piece on the same line within a symbol's length
    for (const e of runEnds(P)) {
      if (e.dir === 'd') continue;
      for (const k of grid.query(ahead(e, reach), tol)) {
        if (!cand.has(k) || pipe.has(k) || isDashed(items[k]) !== same) continue;
        if (runEnds(k).some((f) => f.len >= 2 * unit && facing(e, f, reach))) take(k);
      }
    }
    for (const k of grid.query(pit.box, tol)) {
      if (!cand.has(k) || pipe.has(k) || isDashed(items[k]) !== same) continue;
      let join = false;
      for (const f of runEnds(k)) {
        if (!touching(f.p, P)) continue;
        // in line with the end of a pipe: a spool or the run continuing
        if (runEnds(P).some((e) => e.dir === f.dir && e.dir !== 'd' && Math.abs(axis(e) - axis(f)) <= tol)) {
          join = true;
          break;
        }
        // a branch or an elbow: only pipes meet there
        let clear = true;
        for (const j of grid.query(at(f.p), tol)) {
          if (j === k || j === P || pipe.has(j) || cand.has(j)) continue;
          if (items[j].kind !== 'text' && touching(f.p, j)) {
            clear = false;
            break;
          }
        }
        if (clear) {
          join = true;
          break;
        }
      }
      if (join) take(k);
    }
  }
  for (const k of [...pipe]) if (!cand.has(k)) pipe.delete(k);
  return pipe;
}

/** Does an outline end in curved heads: two arcs (or arcs drawn as many short strokes), one at each end? */
function headed(lp: number[], items: Item[], tol: number): boolean {
  const curved = lp.filter((k) => {
    const it = items[k];
    const ends = endsOf(it);
    if (!ends) return false;
    const chord = Math.hypot(ends[0].x - ends[1].x, ends[0].y - ends[1].y);
    return it.len > 1.03 * chord && chord > 10 * tol && (it.curves.some((c) => c.k === 'arc') || it.curves.length >= 6);
  });
  const box = boxOfItems(lp.map((k) => items[k]));
  const at = (side: 'minX' | 'maxX' | 'minY' | 'maxY') => curved.some((k) => Math.abs(items[k].box[side] - box[side]) <= tol);
  return curved.length >= 2 && ((at('minX') && at('maxX')) || (at('minY') && at('maxY')));
}

/** Vessels whose shell is one closed rectangle, with the two curved heads drawn on its ends. */
function headedShells(idx: number[], items: Item[], tol: number, unit: number): number[][] {
  const bowed = idx.filter((k) => {
    const ends = items[k].kind === 'open' ? endsOf(items[k]) : null;
    const chord = ends ? Math.hypot(ends[0].x - ends[1].x, ends[0].y - ends[1].y) : 0;
    return chord >= 4 * unit && items[k].len > 1.03 * chord && items[k].len < 2 * chord;
  });
  if (bowed.length < 2) return [];
  const out: number[][] = [];
  for (const k of idx) {
    const it = items[k];
    if (it.kind !== 'closed' || it.e.type !== 'polyline' || it.curves.length !== 4 || it.size < 8 * unit || it.size > EQUIP_MAX * unit) continue;
    if (!it.curves.every((c) => c.k === 'seg' && (Math.abs(c.a.x - c.b.x) <= tol || Math.abs(c.a.y - c.b.y) <= tol))) continue;
    const b = it.box;
    const heads = [0, 1, 2, 3].map((side) => {
      const [p, q] = [
        [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }],
        [{ x: b.minX, y: b.maxY }, { x: b.maxX, y: b.maxY }],
        [{ x: b.minX, y: b.minY }, { x: b.minX, y: b.maxY }],
        [{ x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }],
      ][side];
      const near = (u: Vec2, v: Vec2) => Math.hypot(u.x - v.x, u.y - v.y) <= 2 * tol;
      return bowed.find((j) => {
        const [u, v] = endsOf(items[j])!;
        if (!((near(u, p) && near(v, q)) || (near(u, q) && near(v, p)))) return false;
        const o = items[j].box;
        return [b.minY - o.minY, o.maxY - b.maxY, b.minX - o.minX, o.maxX - b.maxX][side] > tol;
      });
    });
    for (const [m, n] of [[0, 1], [2, 3]]) if (heads[m] !== undefined && heads[n] !== undefined) out.push([k, heads[m]!, heads[n]!]);
  }
  return out;
}

/**
 * Vessels with curved heads whose straight wall is interrupted: two pieces in line, facing each other
 * across a short gap where both end free, count as one wall. (Pipes are broken like that too where they
 * cross, so only outlines with heads are taken.)
 */
function brokenVessels(idx: number[], items: Item[], tol: number, unit: number, isLong: (it: Item) => boolean): number[][] {
  const grid = new Grid(5 * unit);
  for (const k of idx) grid.add(k, items[k].box);
  const free = (k: number, p: Vec2) => ![...grid.query({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, tol)].some((j) => j !== k && items[j].curves.some((c) => distPointCurve(p, c) <= tol));
  const lines = idx.filter((k) => (items[k].straight === 'h' || items[k].straight === 'v') && items[k].len >= 5 * unit);
  const joined: Item[] = [...items];
  const parts = new Map<number, number[]>();
  const used = new Set<number>();
  for (const a of lines) {
    if (used.has(a)) continue;
    const h = items[a].straight === 'h';
    const A = items[a].box;
    for (const b of lines) {
      if (b === a || used.has(b) || items[b].straight !== items[a].straight || !(isLong(items[a]) || isLong(items[b]))) continue;
      const B = items[b].box;
      if (Math.abs(h ? A.minY - B.minY : A.minX - B.minX) > tol) continue;
      const gap = h ? B.minX - A.maxX : B.minY - A.maxY;
      if (gap <= tol || gap > 8 * unit) continue;
      if (!free(a, { x: A.maxX, y: A.maxY }) || !free(b, { x: B.minX, y: B.minY })) continue;
      const e = { ...items[a].e, type: 'line', p1: { x: A.minX, y: A.minY }, p2: h ? { x: B.maxX, y: A.minY } : { x: A.minX, y: B.maxY } } as Entity;
      const it = makeItem(e, joined.length);
      if (!it) continue;
      parts.set(joined.push(it) - 1, [a, b]);
      used.add(a).add(b);
      break;
    }
  }
  if (!parts.size) return [];
  const all = [...idx.filter((k) => !used.has(k)), ...parts.keys()];
  return closedLoops(all, joined, tol, unit, isLong)
    .filter((lp) => lp.some((k) => parts.has(k)) && headed(lp, joined, tol))
    .map((lp) => lp.flatMap((k) => parts.get(k) ?? [k]));
}

/**
 * Domes and necks on a vessel: two walls standing on one of its straight walls, closed by a line across
 * their far ends. One of the two may be broken by a nozzle.
 */
function vesselNecks(lp: number[], idx: number[], items: Item[], tol: number, unit: number): number[][] {
  const out: number[][] = [];
  const box = boxOfItems(lp.map((k) => items[k]));
  const span = (k: number, h: boolean) => (h ? [items[k].box.minX, items[k].box.maxX, items[k].box.minY] : [items[k].box.minY, items[k].box.maxY, items[k].box.minX]);
  const lines = idx.filter((k) => (items[k].straight === 'h' || items[k].straight === 'v') && items[k].len >= 2 * unit);
  for (const w of lp) {
    if (items[w].straight !== 'h' && items[w].straight !== 'v') continue;
    const h = items[w].straight === 'h';
    const [lo, hi, at] = span(w, h);
    const dir = Math.abs(at - (h ? box.maxY : box.maxX)) <= tol ? 1 : Math.abs(at - (h ? box.minY : box.minX)) <= tol ? -1 : 0;
    if (!dir) continue;
    const across = lines.filter((k) => (items[k].straight === 'h') !== h);
    // how far a line, broken or not, goes up from the wall
    const feet = across.filter((k) => {
      const [a, b, x] = span(k, !h);
      return x > lo + tol && x < hi - tol && Math.abs((dir > 0 ? a : b) - at) <= tol;
    });
    for (const p of feet) {
      const [a, b, x] = span(p, !h);
      const top = dir > 0 ? b : a;
      if (Math.abs(top - at) < 8 * unit) continue;
      for (const q of feet) {
        const y = span(q, !h)[2];
        const [x0, x1] = [Math.min(x, y), Math.max(x, y)];
        if (x1 - x0 < 8 * unit || x1 - x0 > 0.6 * (hi - lo) || out.some((n) => n.includes(p) || n.includes(q))) continue;
        const within = (k: number) => span(k, !h)[0] >= Math.min(at, top) - tol && span(k, !h)[1] <= Math.max(at, top) + tol;
        const wall = across.filter((k) => Math.abs(span(k, !h)[2] - y) <= tol && within(k));
        if (wall.reduce((n, k) => n + items[k].len, 0) < 0.75 * Math.abs(top - at)) continue;
        const cap = lines.filter((k) => (items[k].straight === 'h') === h && span(k, h)[0] <= x0 + tol && span(k, h)[1] >= x1 - tol && span(k, h)[1] - span(k, h)[0] <= 1.5 * (x1 - x0) && Math.abs(span(k, h)[2] - top) <= 1 * unit);
        if (!cap.some((k) => Math.abs(span(k, h)[2] - top) <= tol)) continue;
        out.push([...new Set([p, ...wall, ...cap])]);
      }
    }
  }
  return out;
}

/**
 * Outlines that only their name tells apart from pipes: a box with its tag beside it or its name in it.
 * One wall and the two sides from its ends must be whole; the wall opposite may be broken by nozzles or
 * be part of a longer line. Equipment that carries on on another sheet is drawn open towards its tag.
 */
function namedShells(idx: number[], items: Item[], texts: Item[], tol: number, unit: number): number[][] {
  const out: number[][] = [];
  const grid = new Grid(5 * unit);
  for (const k of idx) grid.add(k, items[k].box);
  const span = (k: number, h: boolean) => (h ? [items[k].box.minX, items[k].box.maxX, items[k].box.minY] : [items[k].box.minY, items[k].box.maxY, items[k].box.minX]);
  const used = new Set<number>();
  for (const t of texts) {
    const s = t.e.type === 'text' ? t.e.text.trim() : '';
    const tag = EQUIP_TAG_RE.test(s);
    if (!tag && !EQUIP_NAME_RE.test(s)) continue;
    const c = boxCenter(t.box);
    let best: { own: number[]; gap: number } | null = null;
    for (const w of grid.query(t.box, (tag ? 15 : 5) * unit)) {
      const h = items[w].straight === 'h';
      const [lo, hi, at] = span(w, h);
      if (hi - lo < 4 * unit || hi - lo > EQUIP_MAX * unit) continue;
      // the sides from its ends
      const sides = (end: number) =>
        [...grid.query(h ? { minX: end, maxX: end, minY: at, maxY: at } : { minX: at, maxX: at, minY: end, maxY: end }, tol)].filter((k) => {
          const [a, b, x] = span(k, !h);
          return (items[k].straight === 'h') !== h && Math.abs(x - end) <= tol && b - a >= 4 * unit && Math.min(Math.abs(a - at), Math.abs(b - at)) <= tol;
        });
      for (const p of sides(lo))
        for (const q of sides(hi)) {
          const [a, b] = span(p, !h);
          const [a2, b2] = span(q, !h);
          if (Math.abs(a - a2) > tol || Math.abs(b - b2) > tol) continue;
          const far = Math.abs(a - at) <= tol ? b : a;
          const box = h ? { minX: lo, maxX: hi, minY: a, maxY: b } : { minX: a, maxX: b, minY: lo, maxY: hi };
          const inside = c.x > box.minX && c.x < box.maxX && c.y > box.minY && c.y < box.maxY;
          const across = [...grid.query(h ? { ...box, minY: far, maxY: far } : { ...box, minX: far, maxX: far }, tol)].filter((k) => (items[k].straight === 'h') === h && Math.abs(span(k, h)[2] - far) <= tol);
          let drawn = 0;
          let end = lo;
          for (const [x, y] of across.map((k) => span(k, h)).sort((m, n) => m[0] - n[0])) {
            drawn += Math.max(0, Math.min(hi, y) - Math.max(end, x));
            end = Math.max(end, y);
          }
          const gap = distBox(t.box, box);
          const [cu, cv] = h ? [c.x, c.y] : [c.y, c.x];
          const open = tag && drawn === 0 && hi - lo >= SYMBOL_MAX * unit && (inside || (gap <= 15 * unit && (cv - far) * (far - at) > 0)) && Math.abs(cu - (lo + hi) / 2) <= 0.25 * (hi - lo);
          if (!open && !(drawn >= 0.75 * (hi - lo) && (inside || (tag && gap <= 5 * unit)))) continue;
          const own = [w, p, q, ...across.filter((k) => boxInside(items[k].box, box, tol))];
          if (own.some((k) => used.has(k)) || (best && best.gap <= gap)) continue;
          best = { own: [...new Set(own)], gap };
        }
    }
    if (!best) continue;
    for (const k of best.own) used.add(k);
    out.push(best.own);
  }
  return out;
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
  // an outline goes round corner by corner: each end meets another end. A line landing on the middle of
  // a long line is a pipe on a vessel wall or a branch on a header, never part of the outline.
  const attached = (k: number, p: Vec2, other: Vec2) => {
    if (Math.hypot(p.x - other.x, p.y - other.y) <= tol) return true;
    const pb = { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y };
    for (const j of grid.query(pb, tol)) {
      if (j === k || !alive.has(j)) continue;
      if (!items[j].curves.some((c) => distPointCurve(p, c) <= tol)) continue;
      if (!isLong(items[k]) || !isLong(items[j]) || (endsOf(items[j]) ?? []).some((q) => Math.hypot(p.x - q.x, p.y - q.y) <= 2 * tol)) return true;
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
    const ring = dropBridges(g, items, tol, isLong);
    if (ring.some((k) => isLong(items[k]))) out.push(ring);
  }
  return out;
}

/**
 * Without the pipes that only join two small shapes: a long line whose two ends are not connected some
 * other way is not part of an outline. Returns the largest piece left that still has a long line.
 */
function dropBridges(g: number[], items: Item[], tol: number, isLong: (it: Item) => boolean): number[] {
  const near = new Map(g.map((k) => [k, g.filter((j) => j !== k && itemsTouch(items[k], items[j], tol))]));
  let left = new Set(g);
  const reach = (from: number[], not: number) => {
    const seen = new Set(from);
    const queue = [...from];
    while (queue.length) for (const j of near.get(queue.pop()!)!) if (j !== not && left.has(j) && !seen.has(j)) (seen.add(j), queue.push(j));
    return seen;
  };
  for (const k of g) {
    const ends = isLong(items[k]) ? endsOf(items[k]) : null;
    if (!ends || Math.hypot(ends[0].x - ends[1].x, ends[0].y - ends[1].y) <= tol) continue;
    const at = ends.map((p) => near.get(k)!.filter((j) => left.has(j) && items[j].curves.some((c) => distPointCurve(p, c) <= tol)));
    const seen = reach(at[0], k);
    if (!at[1].some((j) => seen.has(j))) left.delete(k);
  }
  if (left.size === g.length) return g;
  let best: number[] = [];
  while (left.size) {
    const part = reach([left.values().next().value!], -1);
    if (part.size > best.length && [...part].some((k) => isLong(items[k]))) best = [...part];
    left = new Set([...left].filter((k) => !part.has(k)));
  }
  return best;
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

/** The number of another drawing (SEE DWG 100-M-201) is written like a tag. */
function sheetNo(t: Item, texts: Item[], unit: number): boolean {
  if (t.e.type !== 'text' || !/^\d+-[A-Z]{1,2}-\d+$/.test(t.e.text.trim())) return false;
  return texts.some((q) => q !== t && q.e.type === 'text' && /\b(?:DWG|DRAWING)\.?$/i.test(q.e.text.trim()) && distBox(t.box, q.box) <= 2 * unit);
}

/** How far two boxes are apart (0 when they overlap). */
const distBox = (a: BBox, b: BBox) => Math.hypot(Math.max(0, a.minX - b.maxX, b.minX - a.maxX), Math.max(0, a.minY - b.maxY, b.minY - a.maxY));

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

/** An off-page / on-page connector: a long box with one pointed end (or two). */
function connectorShape(it: Item | undefined): boolean {
  if (!it || it.e.type !== 'polyline' || it.curves.some((c) => c.k !== 'seg') || it.curves.length < 5 || it.curves.length > 6) return false;
  const b = it.box;
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  if (Math.max(w, h) < 1.8 * Math.min(w, h)) return false;
  const segs = it.curves as Extract<Item['curves'][0], { k: 'seg' }>[];
  const long = w > h ? 'x' : 'y';
  const cross = w > h ? 'y' : 'x';
  const mid = (cross === 'y' ? b.minY + b.maxY : b.minX + b.maxX) / 2;
  const [lo, hi] = long === 'x' ? [b.minX, b.maxX] : [b.minY, b.maxY];
  const near = (v: number, t: number) => Math.abs(v - t) <= 0.03 * Math.max(w, h);
  const sides = segs.filter((s) => near(s.a[cross], s.b[cross]) && Math.abs(s.a[long] - s.b[long]) >= 0.5 * Math.max(w, h)).length;
  const tips = segs.filter((s) => near(s.a[cross], mid) && (near(s.a[long], lo) || near(s.a[long], hi))).length;
  return sides === 2 && tips === segs.length - 4;
}

/**
 * The small square drawn round a point: the nearest stroke on each side that runs past it. With `open`
 * also the squares that three of those sides make (an import can lose the stroke next to the lettering).
 */
function letterBox(curves: Item['curves'], c: Vec2, unit: number, open = false): BBox[] {
  const tol = TOL * unit;
  const segs = curves.filter((g) => g.k === 'seg') as Extract<Item['curves'][0], { k: 'seg' }>[];
  const side = (u: 'x' | 'y', v: 'x' | 'y', dir: 1 | -1) =>
    Math.min(...segs.filter((g) => Math.abs(g.a[u] - g.b[u]) <= tol && Math.min(g.a[v], g.b[v]) <= c[v] && Math.max(g.a[v], g.b[v]) >= c[v]).map((g) => (g.a[u] - c[u]) * dir).filter((d) => d > 0));
  const b = { minX: c.x - side('x', 'y', -1), maxX: c.x + side('x', 'y', 1), minY: c.y - side('y', 'x', -1), maxY: c.y + side('y', 'x', 1) };
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  const three = open ? [{ ...b, minX: b.maxX - h }, { ...b, maxX: b.minX + h }, { ...b, minY: b.maxY - w }, { ...b, maxY: b.minY + w }] : [];
  return [b, ...three].filter((q) => {
    const [lo, hi] = [q.maxX - q.minX, q.maxY - q.minY].sort((x, y) => x - y);
    return lo >= 2 * unit && hi <= 8 * unit && hi <= 1.3 * lo && q.minX < c.x && q.maxX > c.x && q.minY < c.y && q.maxY > c.y;
  });
}

/**
 * The letters written in a small square, on its own or with fittings at its sides (a steam trap's T, a
 * meter's M): the square alone says nothing, the letters say what it is.
 */
function boxLetters(its: Item[], texts: Item[], unit: number): string | null {
  const curves = its.flatMap((it) => it.curves);
  for (const t of texts) {
    const s = t.e.type === 'text' ? t.e.text.trim() : '';
    if (!/^[A-Z]{1,4}$/.test(s)) continue;
    if (letterBox(curves, boxCenter(t.box), unit).length) return s;
  }
  return null;
}

/** What a lettered square stands for; other letters keep it a plain shape. */
const LETTERED: Record<string, Pick<Detection, 'kind' | 'name' | 'description' | 'category' | 'pid'>> = {
  T: { kind: 'symbol', name: 'STEAM TRAP', description: 'Steam trap', category: 'Piping', pid: { kind: 'fitting', tagPrefix: 'ST' } },
  M: { kind: 'instrument', name: 'METER', description: 'Meter', category: 'Instruments', pid: { kind: 'instrument' } },
  S: { kind: 'symbol', name: 'SOLENOID', description: 'Solenoid actuator', category: 'Instruments', pid: { kind: 'instrument' } },
};

/** Valves told by what stands on their body. */
const NAMED_VALVES = {
  'CONTROL VALVE': { description: 'Control valve with actuator', category: 'Valves', pid: { kind: 'valve', tagPrefix: 'CV' } },
  'PRESSURE RELIEF VALVE': { description: 'Pressure relief / safety valve', category: 'Valves', pid: { kind: 'valve', tagPrefix: 'PSV' } },
} satisfies Record<string, Partial<Detection>>;

function classify(its: Item[], texts: Item[], unit: number, matcher: Matcher | null, loop = false, cell?: Cell['kind'], named?: keyof typeof NAMED_VALVES): Detection | null {
  const box = boxOfItems([...its, ...texts]);
  const gbox = boxOfItems(its);
  const size = Math.max(gbox.maxX - gbox.minX, gbox.maxY - gbox.minY) / unit;
  if (size < 1.5 || size > EQUIP_MAX || its.length > 400) return null;
  // no symbol is flat: a mark at a line's end, two strokes in line
  if (Math.min(gbox.maxX - gbox.minX, gbox.maxY - gbox.minY) < 0.5 * unit) return null;
  const ids = [...its, ...texts].map((it) => it.e.id);
  const tris = size <= SYMBOL_MAX ? triangles(its, TOL * unit) : [];
  const tri = tris.length;
  const valve = valveBody(tris) || (size <= SYMBOL_MAX && ballBody(its, TOL * unit));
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
  if (size > INST_R[1] && texts.some((t) => LINKAGE_RE.test(textLines(t)[0]?.trim() ?? '')) && !texts.some((t) => isTagText(textLines(t)[0]?.trim() ?? ''))) return null;
  // a leader: a line or two with an arrowhead
  if (!valve && its.length > strokes.length && strokes.length <= 2 && strokes.every((it) => it.kind === 'open' && it.curves.length <= 2 && it.curves.every((c) => c.k === 'seg'))) return null;

  // or with a small ring where it meets the pipe it names
  if (!valve && big && big.r <= unit && strokes.length <= 3 && strokes.filter((it) => !circleOf(it)).every((it) => it.kind === 'open' && it.curves.length <= 2 && it.curves.every((c) => c.k === 'seg'))) return null;

  // a double circle round an arrow, without lettering: the round form of an off-page connector
  if (!texts.length && big && big.r >= INST_R[0] * unit && big.r <= INST_R[1] * unit && size <= ((big.r * 2) / unit) * 1.2 && circles.some((c) => c.r < 0.95 * big.r && c.r > 0.6 * big.r && Math.hypot(c.c.x - big.c.x, c.c.y - big.c.y) < 0.1 * big.r)) {
    const inner = its.filter((it) => !circleOf(it));
    if (inner.length && inner.some((it) => it.curves.some((c) => c.k === 'seg' && Math.abs(c.a.x - c.b.x) > 0.1 * big.r && Math.abs(c.a.y - c.b.y) > 0.1 * big.r)))
      return { kind: 'symbol', ids, box, gbox, attrs: [], name: 'OFF-PAGE CONNECTOR', match: 'OFF-PAGE CONNECTOR', description: 'Off-page connector', category: 'Lines & Connectors', pid: { kind: 'line' } };
  }

  // function letters in the circle (FI, PDIT) make it an instrument, whatever is drawn round it: a sight
  // flow indicator has a cone on one side, whose lines leave the circle like a pump's discharge
  const lettered = (b: { c: Vec2; r: number }) => texts.some((t) => Math.hypot(boxCenter(t.box).x - b.c.x, boxCenter(t.box).y - b.c.y) <= b.r && /^[A-Z]{2,4}$/.test(textLines(t)[0]?.trim() ?? ''));
  let kind: DetKind = 'symbol';
  const attrs: DetAttr[] = [];
  if (cell === 'diamond' || cell === 'tag') {
    const inner = sortTop(texts);
    inner.slice(0, 2).forEach((t, i) => attrs.push({ id: t.e.id, tag: inner.length === 1 ? 'TAG' : i ? 'LOOP' : 'FUNC' }));
    if (cell === 'tag') {
      if (!inner.length) return null;
      return { kind: 'symbol', ids: [...its, ...inner.slice(0, 2)].map((it) => it.e.id), box, gbox, attrs, name: 'SPECIALTY ITEM', match: 'SPECIALTY ITEM', description: 'Specialty item tag', category: 'Annotation' };
    }
    kind = 'instrument';
  } else if (loop) kind = 'equipment';
  else if (big && big.r / unit >= INST_R[0] && big.r / unit <= INST_R[1] && (lettered(big) ? size <= ((big.r * 2) / unit) * 1.7 : size <= ((big.r * 2) / unit) * 1.45 && !tangentLine(its, big))) {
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
  } else if (connectorShape(outline)) {
    const attr = sortTop(texts).flatMap((t) => textLines(t).map((l, i, a): DetAttr & { s: string } => ({ id: t.e.id, tag: '', s: l.trim(), ...(a.length > 1 ? { line: i } : {}) }))).filter((a) => a.s);
    // the sheet it refers to, and where the line goes
    const ref = attr.find((a) => /\d/.test(a.s) && !/\b(TO|FROM)\b/i.test(a.s));
    let k = 0;
    return {
      kind: 'symbol', ids, box, gbox, name: 'OFF-PAGE CONNECTOR', match: 'OFF-PAGE CONNECTOR', description: 'Off-page connector', category: 'Lines & Connectors', pid: { kind: 'line' },
      attrs: attr.map(({ s: _s, ...a }) => (void _s, { ...a, tag: ref?.id === a.id && ref.line === a.line ? 'REF' : `TEXT${++k}` })),
    };
  } else if (big && big.r > INST_R[1] * unit && big.r * 2 >= 0.6 * size * unit && !valve) {
    // larger than any bubble: an exchanger, a pump or a vessel seen from above
    kind = 'equipment';
  } else if (size <= SYMBOL_MAX) {
    kind = valve ? 'valve' : 'symbol';
  } else if (outline) kind = 'equipment';
  else return null;

  if (kind !== 'delta') {
    // every text of the object is an attribute, line by line, so it can be edited without opening the block
    const had = new Set(attrs.map((a) => a.id));
    let k = 0;
    let tagged = kind === 'instrument';
    for (const t of sortTop(texts)) {
      if (had.has(t.e.id)) continue;
      const lines = textLines(t);
      const many = lines.filter((l) => l.trim()).length > 1;
      lines.forEach((l, i) => {
        if (!l.trim()) return;
        const isTag = !tagged && isTagText(l.trim()) && !sheetNo(t, texts, unit);
        if (isTag) tagged = true;
        attrs.push({ id: t.e.id, tag: isTag ? 'TAG' : `TEXT${++k}`, ...(many ? { line: i } : {}) });
      });
    }
  }

  const det: Detection = { kind, ids, box, gbox, attrs, name: kind === 'delta' ? 'REV DELTA' : kind.toUpperCase() };
  if (kind === 'instrument') det.pid = { kind: 'instrument' };
  if (kind === 'valve') det.pid = { kind: 'valve' };
  if (kind === 'equipment') det.pid = { kind: 'equipment' };
  if (kind === 'delta') det.category = 'Annotation';

  const letters = cell === 'letter' ? texts.map((t) => textLines(t)[0]?.trim() ?? '').find((s) => LETTERED[s]) : kind === 'symbol' ? boxLetters(its, texts, unit) : null;
  if (letters) return LETTERED[letters] ? { ...det, ...LETTERED[letters], match: LETTERED[letters].name } : det;

  if (kind === 'valve' && named) Object.assign(det, { name: named, ...NAMED_VALVES[named] });
  if (matcher && kind !== 'delta') {
    // a bow-tie is a valve and a bubble an instrument: only legend symbols may say otherwise
    // and a circle with a tangent discharge line is a pump, not a bubble
    const want: PidKind | null = kind === 'valve' ? 'valve' : kind === 'instrument' ? 'instrument' : null;
    const pumpLike = !want && !!big && big.r >= INST_R[0] * unit && tangentLine(its, big);
    // a bare bow-tie is a gate valve; variants (pinch, plug, normally closed) add strokes of their own
    const bare = valve && tris.length === 2 && strokes.every((it) => it.curves.every((c) => c.k === 'seg')) && strokes.reduce((n, it) => n + it.curves.length, 0) <= 6;
    // nothing smaller than a bubble is a pump or a vessel
    const sized = (t: MatchTarget) => !!t.legend || size >= 2 * INST_R[0] || (t.kind !== 'equipment' && t.kind !== 'pump');
    // (a valve told by its actuator or spring keeps that name)
    const fits = kind === 'valve' && named ? (t: MatchTarget) => !!t.legend : want ? (t: MatchTarget) => !!t.legend || (t.kind === want && (!bare || t.name === 'GATE VALVE')) : pumpLike || kind === 'equipment' ? (t: MatchTarget) => !!t.legend || t.kind === 'equipment' || t.kind === 'pump' || (kind !== 'equipment' && t.kind !== 'instrument') : () => true;
    const accept = (t: MatchTarget) => sized(t) && fits(t);
    // a bubble is matched on its outline and divider line, never on its lettering; a large mass of
    // strokes (thick lines drawn as fills, hatching) is no library symbol
    const shape = kind === 'instrument' && big ? bubbleShape(strokes, big) : strokes;
    // a plain box with lettering in it is a panel or a note, whatever the arrows at its sides make it look like
    const upright = (c: Item['curves'][number]) => c.k === 'seg' && (Math.abs(c.a.x - c.b.x) <= TOL * unit || Math.abs(c.a.y - c.b.y) <= TOL * unit);
    const sides = strokes.flatMap((it) => (it.size > 0.6 * size * unit || it.kind === 'closed' ? it.curves : [])).filter((c) => c.k !== 'seg' || Math.hypot(c.a.x - c.b.x, c.a.y - c.b.y) > 0.5 * size * unit);
    const plainBox = kind === 'equipment' && texts.length > 0 && sides.length === 4 && sides.every(upright) && strokes.every((it) => it.size <= 4 * unit || it.curves.every((c) => sides.includes(c)));
    const m = plainBox || (!want && strokes.length > 40) ? null : matcher.match(shape.flatMap((it) => it.curves), gbox, unit, accept);
    if (!m && pumpLike && kind === 'symbol') {
      det.kind = 'equipment';
      det.name = 'PUMP';
      det.pid = { kind: 'pump' };
    }
    if (m) {
      det.name = m.name;
      det.match = m.name;
      if (m.legend) det.legend = true;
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
