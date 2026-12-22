// Converts vectorized PDF paths and text fragments into drawing entities:
// lines / polylines (with arc bulges) / circles / arcs / solid hatches / wipeouts / text,
// with layering, lineweight and linetype mapping.

import { type BBox, type Vec2, TAU, bboxEmpty, dist, distPointSeg, normAngle } from '../../core/geom';
import { LINEWEIGHTS } from '../../core/colors';
import type { Entity, Layer, NewEntity } from '../../core/types';
import { cubicIsStraight, cubicToArc, flattenCubic, sweepToBulge } from './curves';
import { mergeCollinear, simplifyCollinear } from './merge';
import { PDF_LAYERS, type PdfImportOptions } from './options';
import { type TextFrag, fragToText } from './text';
import { lightness, sanitizeLayerName } from './util';
import type { VPath, VSubpath } from './vectorize';

export interface OcgInfo {
  name: string;
  visible: boolean;
}

export interface BuildInput {
  paths: VPath[];
  frags: TextFrag[];
  opts: PdfImportOptions;
  /** Page rectangle in world coordinates. */
  page: BBox;
  /** Optional content groups (PDF layers) by id. */
  ocgs: Map<string, OcgInfo>;
}

export interface BuildStats {
  lines: number;
  polylines: number;
  circles: number;
  arcs: number;
  hatches: number;
  wipeouts: number;
  texts: number;
  merged: number;
  skippedFills: number;
  hiddenOcg: number;
}

export interface BuildResult {
  entities: NewEntity[];
  layers: Layer[];
  stats: BuildStats;
}

const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
const rp = (p: Vec2): Vec2 => ({ x: r6(p.x), y: r6(p.y) });

/** Nearest standard lineweight (mm). */
export function nearestLineweight(mm: number): number {
  let best = LINEWEIGHTS[0];
  let bd = Infinity;
  for (const w of LINEWEIGHTS) {
    const d = Math.abs(w - mm);
    if (d < bd) {
      bd = d;
      best = w;
    }
  }
  return best;
}

const LT_PERIOD: Record<string, number> = { DASHED: 9, HIDDEN: 4.5, CENTER: 21, PHANTOM: 30, DOT: 1.5, DASHDOT: 10, BORDER: 18 };

/**
 * Map a PDF dash array (paper mm) to the closest built-in linetype and a per-entity
 * linetype scale (pattern period / linetype period).
 */
export function dashToLinetype(dash: number[] | null): { name: string; ltscale?: number } | null {
  if (!dash || !dash.length) return null;
  let d = dash.map((x) => Math.abs(x));
  if (d.length % 2 === 1) d = [...d, ...d];
  const period = d.reduce((a, b) => a + b, 0);
  if (!(period > 1e-6)) return null;
  const ons = d.filter((_, i) => i % 2 === 0);
  if (ons.every((x) => x <= 1e-6) && d.every((x) => x <= 1e-6)) return null;
  const longest = Math.max(...ons);
  const isDot = (x: number) => x <= Math.max(0.3, longest * 0.15);
  let name: string;
  if (ons.length === 1) {
    if (isDot(ons[0]) && ons[0] < 0.5) name = 'DOT';
    else name = period >= 6.75 ? 'DASHED' : 'HIDDEN';
  } else if (ons.length === 2) {
    name = ons.some(isDot) ? 'DASHDOT' : 'CENTER';
  } else if (ons.length === 3) {
    const dots = ons.filter(isDot).length;
    name = dots === 1 ? 'BORDER' : 'PHANTOM';
  } else name = 'DASHED';
  const k = period / LT_PERIOD[name];
  const ltscale = Math.round(k * 100) / 100;
  return Math.abs(ltscale - 1) < 0.05 || !(ltscale > 0) ? { name } : { name, ltscale };
}

/** Black and near-black (every channel <= 0x1a) map to the foreground color (white on screen, black on paper). */
export function normColor(c: string): string {
  const h = c.toLowerCase();
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/.exec(h);
  if (!m) return h;
  return [m[1], m[2], m[3]].every((x) => parseInt(x, 16) <= 0x1a) ? 'FG' : h;
}

function colorLayerName(c: string): string {
  if (c === 'FG') return 'PDF_BLACK';
  const named: Record<string, string> = { '#ff0000': 'RED', '#00ff00': 'GREEN', '#0000ff': 'BLUE', '#ffff00': 'YELLOW', '#00ffff': 'CYAN', '#ff00ff': 'MAGENTA', '#ffffff': 'WHITE', '#808080': 'GRAY' };
  return 'PDF_' + (named[c] ?? c.slice(1).toUpperCase());
}

interface Vert {
  p: Vec2;
  /** Bulge of the segment starting at this vertex. */
  b: number;
  /** Arc info for the segment starting here (for merging / circle detection). */
  arc?: { c: Vec2; r: number; sweep: number };
}

type Shape =
  | { k: 'line'; p1: Vec2; p2: Vec2 }
  | { k: 'circle'; c: Vec2; r: number }
  | { k: 'arc'; c: Vec2; r: number; a0: number; a1: number }
  | { k: 'poly'; pts: Vec2[]; bulges?: number[]; closed: boolean };

/** Subpath -> vertices with bulges (arcs recognised) or flattened points. */
function subpathVerts(sub: VSubpath, tol: number, arcs: boolean): Vert[] {
  const v: Vert[] = [{ p: sub.start, b: 0 }];
  for (const s of sub.segs) {
    const last = v[v.length - 1];
    if (s.k === 0) {
      if (dist(s.p, last.p) > 1e-9) v.push({ p: s.p, b: 0 });
      continue;
    }
    const from = last.p;
    if (dist(from, s.p) < 1e-9 && dist(from, s.c1) < 1e-9 && dist(from, s.c2) < 1e-9) continue;
    if (cubicIsStraight(from, s.c1, s.c2, s.p, tol * 0.25)) {
      if (dist(s.p, from) > 1e-9) v.push({ p: s.p, b: 0 });
      continue;
    }
    if (arcs) {
      const a = cubicToArc(from, s.c1, s.c2, s.p, tol);
      if (a) {
        last.b = sweepToBulge(a.sweep);
        last.arc = a;
        v.push({ p: s.p, b: 0 });
        continue;
      }
    }
    const pts: Vec2[] = [];
    flattenCubic(from, s.c1, s.c2, s.p, tol, pts);
    for (const q of pts) if (dist(q, v[v.length - 1].p) > 1e-9) v.push({ p: q, b: 0 });
  }
  return v;
}

function sameCircle(a: { c: Vec2; r: number }, b: { c: Vec2; r: number }, tol: number) {
  return Math.abs(a.r - b.r) <= Math.max(tol, a.r * 0.003) && dist(a.c, b.c) <= Math.max(tol, a.r * 0.003);
}

function toShape(sub: VSubpath, tol: number, opts: PdfImportOptions): Shape | null {
  const v = subpathVerts(sub, tol, opts.arcs);
  let closed = sub.closed;
  if (v.length >= 3 && dist(v[0].p, v[v.length - 1].p) <= tol * 0.1) {
    closed = true;
    v.pop();
  } else if (closed && v.length >= 2 && dist(v[0].p, v[v.length - 1].p) <= 1e-9) v.pop();
  if (v.length < 2 && !(v.length === 1 && closed)) return null;
  // full circle?
  if (closed && v.every((x) => x.arc)) {
    const a0 = v[0].arc!;
    const total = v.reduce((s, x) => s + x.arc!.sweep, 0);
    if (v.every((x) => sameCircle(x.arc!, a0, tol)) && Math.abs(Math.abs(total) - TAU) < 0.02) return { k: 'circle', c: a0.c, r: a0.r };
  }
  // Merge consecutive arcs on the same circle (sweep stays < 360°). The last vertex of an
  // open path has no outgoing segment (no arc), so merging never drops an open path's end.
  for (let i = 0; i + 1 < v.length; i++) {
    const a = v[i].arc;
    const b = v[i + 1].arc;
    if (!a || !b) continue;
    if (!sameCircle(a, b, tol) || Math.sign(a.sweep) !== Math.sign(b.sweep)) continue;
    const sw = a.sweep + b.sweep;
    if (Math.abs(sw) >= TAU - 0.05) continue;
    v[i].arc = { c: a.c, r: a.r, sweep: sw };
    v[i].b = sweepToBulge(sw);
    v.splice(i + 1, 1);
    i--;
  }
  if (!closed && v.length === 2) {
    const a = v[0].arc;
    if (a) {
      const s = Math.atan2(v[0].p.y - a.c.y, v[0].p.x - a.c.x);
      const e = Math.atan2(v[1].p.y - a.c.y, v[1].p.x - a.c.x);
      return a.sweep > 0 ? { k: 'arc', c: a.c, r: a.r, a0: s, a1: e } : { k: 'arc', c: a.c, r: a.r, a0: e, a1: s };
    }
    return { k: 'line', p1: v[0].p, p2: v[1].p };
  }
  let pts = v.map((x) => x.p);
  let bulges: number[] | undefined = v.some((x) => Math.abs(x.b) > 1e-12) ? v.map((x) => x.b) : undefined;
  if (opts.mergeLines) {
    const s = simplifyCollinear(pts, bulges, closed, tol * 0.05);
    pts = s.pts;
    bulges = s.bulges;
  }
  if (!closed && pts.length === 2 && !bulges) return { k: 'line', p1: pts[0], p2: pts[1] };
  if (pts.length < 2) return null;
  if (closed && pts.length < 3 && !bulges) return { k: 'line', p1: pts[0], p2: pts[1] };
  if (bulges) bulges = bulges.slice(0, pts.length);
  return { k: 'poly', pts, bulges, closed };
}

/** Flatten a subpath into a polygon loop for fills. */
function subpathLoop(sub: VSubpath, tol: number): Vec2[] {
  const pts: Vec2[] = [sub.start];
  for (const s of sub.segs) {
    if (s.k === 0) pts.push(s.p);
    else flattenCubic(pts[pts.length - 1], s.c1, s.c2, s.p, tol, pts);
  }
  const out: Vec2[] = [];
  for (const p of pts) if (!out.length || dist(out[out.length - 1], p) > 1e-9) out.push(rp(p));
  if (out.length > 2 && dist(out[0], out[out.length - 1]) <= 1e-9) out.pop();
  return out;
}

function loopsBBox(loops: Vec2[][]): BBox {
  const b = bboxEmpty();
  for (const l of loops)
    for (const p of l) {
      if (p.x < b.minX) b.minX = p.x;
      if (p.y < b.minY) b.minY = p.y;
      if (p.x > b.maxX) b.maxX = p.x;
      if (p.y > b.maxY) b.maxY = p.y;
    }
  return b;
}

/** Test for points where a line, polyline or arc running another way passes or ends. */
function crossings(ents: (NewEntity | null)[], tol: number, cell: number): (p: Vec2, dir: Vec2) => boolean {
  const segs: [Vec2, Vec2][] = [];
  const arcs: { c: Vec2; r: number; a0: number; sweep: number }[] = [];
  const grid = new Map<string, number[]>();
  const put = (id: number, x0: number, y0: number, x1: number, y1: number) => {
    for (let x = Math.floor((x0 - tol) / cell); x <= Math.floor((x1 + tol) / cell); x++)
      for (let y = Math.floor((y0 - tol) / cell); y <= Math.floor((y1 + tol) / cell); y++) {
        const k = x + ',' + y;
        const l = grid.get(k);
        if (l) l.push(id);
        else grid.set(k, [id]);
      }
  };
  const seg = (a: Vec2, b: Vec2) => put(segs.push([a, b]) - 1, Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y));
  for (const e of ents) {
    if (!e) continue;
    if (e.type === 'line') seg(e.p1, e.p2);
    else if (e.type === 'polyline') for (let i = 0; i + (e.closed ? 0 : 1) < e.pts.length; i++) seg(e.pts[i], e.pts[(i + 1) % e.pts.length]);
    else if (e.type === 'arc' || e.type === 'circle') {
      const id = arcs.push({ c: e.c, r: e.r, a0: e.type === 'arc' ? e.a0 : 0, sweep: e.type === 'arc' ? normAngle(e.a1 - e.a0) || TAU : TAU });
      put(-id, e.c.x - e.r, e.c.y - e.r, e.c.x + e.r, e.c.y + e.r);
    }
  }
  return (p, dir) => {
    for (const id of grid.get(Math.floor(p.x / cell) + ',' + Math.floor(p.y / cell)) ?? []) {
      if (id >= 0) {
        const [a, b] = segs[id];
        const L = dist(a, b);
        if (L < tol || Math.abs((b.x - a.x) * dir.y - (b.y - a.y) * dir.x) < 0.1 * L) continue;
        if (distPointSeg(p, a, b) <= tol) return true;
      } else {
        const c = arcs[-id - 1];
        if (Math.abs(dist(p, c.c) - c.r) <= tol && normAngle(Math.atan2(p.y - c.c.y, p.x - c.c.x) - c.a0) <= c.sweep + tol / c.r) return true;
      }
    }
    return false;
  };
}

/** Build entities (in paint order) and the layers they need. */
export function buildEntities(inp: BuildInput): BuildResult {
  const { opts } = inp;
  const f = opts.scale > 0 ? opts.scale : 1;
  const tol = 0.02 * f; // 0.02 paper-mm geometric tolerance
  const stats: BuildStats = { lines: 0, polylines: 0, circles: 0, arcs: 0, hatches: 0, wipeouts: 0, texts: 0, merged: 0, skippedFills: 0, hiddenOcg: 0 };
  const pageArea = Math.max(1e-12, (inp.page.maxX - inp.page.minX) * (inp.page.maxY - inp.page.minY));
  const hasOcg = opts.layering === 'ocg' && inp.ocgs.size > 0;
  const layerOn = new Map<string, boolean>();

  const layerFor = (kind: 'geom' | 'fill' | 'text', color: string, ocg: string | null): string | null => {
    if (ocg && inp.ocgs.size) {
      const g = inp.ocgs.get(ocg);
      if (g && !g.visible && !hasOcg) {
        stats.hiddenOcg++;
        return null; // hidden in the PDF viewer: skip unless layers are kept
      }
      if (g && hasOcg) {
        const name = sanitizeLayerName(g.name);
        if (!layerOn.has(name)) layerOn.set(name, g.visible);
        return name;
      }
    }
    if (opts.layering === 'color' && kind !== 'text') return colorLayerName(color);
    return kind === 'text' ? PDF_LAYERS.text : kind === 'fill' ? PDF_LAYERS.fill : PDF_LAYERS.geometry;
  };

  const ents: (NewEntity | null)[] = [];
  const add = (e: NewEntity) => ents.push(e);

  for (const path of inp.paths) {
    // ---------------------------------------------------------------- fill
    if (path.fill && opts.fills) {
      const color = normColor(path.fill.color);
      const loops = path.subs.map((s) => subpathLoop(s, tol)).filter((l) => l.length >= 3);
      if (loops.length) {
        const white = color !== 'FG' && lightness(color) >= 0.96;
        const bb = loopsBBox(loops);
        const big = ((bb.maxX - bb.minX) * (bb.maxY - bb.minY)) / pageArea > 0.8;
        if (white && (big || opts.whiteFills === 'skip')) stats.skippedFills++;
        else {
          const layer = layerFor('fill', color, path.ocg);
          if (layer) {
            if (white && opts.whiteFills === 'wipeout') {
              for (const l of loops) {
                add({ type: 'wipeout', layer, pts: l, frame: false });
                stats.wipeouts++;
              }
            } else {
              add({ type: 'hatch', layer, color, loops, pattern: 'SOLID' });
              stats.hatches++;
            }
          }
        }
      }
    } else if (path.fill && !opts.fills) stats.skippedFills++;
    // -------------------------------------------------------------- stroke
    if (path.stroke) {
      const color = normColor(path.stroke.color);
      const layer = layerFor('geom', color, path.ocg);
      if (!layer) continue;
      const lw = opts.lineweights ? nearestLineweight(path.stroke.width) : undefined;
      const lt = opts.linetypes ? dashToLinetype(path.stroke.dash) : null;
      const style: Partial<Entity> = { layer, color };
      if (lw !== undefined) style.lineweight = lw;
      if (lt) {
        style.linetype = lt.name;
        if (lt.ltscale) style.ltscale = lt.ltscale;
      }
      for (const sub of path.subs) {
        const sh = toShape(sub, tol, opts);
        if (!sh) continue;
        switch (sh.k) {
          case 'line':
            add({ ...style, type: 'line', p1: rp(sh.p1), p2: rp(sh.p2) } as NewEntity);
            break;
          case 'circle':
            add({ ...style, type: 'circle', c: rp(sh.c), r: r6(sh.r) } as NewEntity);
            break;
          case 'arc':
            add({ ...style, type: 'arc', c: rp(sh.c), r: r6(sh.r), a0: r6(sh.a0), a1: r6(sh.a1) } as NewEntity);
            break;
          case 'poly': {
            const e: any = { ...style, type: 'polyline', pts: sh.pts.map(rp), closed: sh.closed };
            if (sh.bulges) e.bulges = sh.bulges.map(r6);
            add(e);
            break;
          }
        }
      }
    }
  }

  // ------------------------------------------------------- collinear merge
  if (opts.mergeLines) {
    const idx: number[] = [];
    const segs: { p1: Vec2; p2: Vec2; key: string }[] = [];
    ents.forEach((e, i) => {
      if (e && e.type === 'line') {
        idx.push(i);
        segs.push({ p1: e.p1, p2: e.p2, key: `${e.layer}|${e.color}|${e.lineweight}|${e.linetype ?? ''}|${e.ltscale ?? ''}` });
      }
    });
    for (const g of mergeCollinear(segs, tol, undefined, opts.cadCleanup ? crossings(ents, tol * 2, 5 * f) : undefined)) {
      const first = Math.min(...g.members.map((m) => idx[m]));
      for (const m of g.members) {
        const i = idx[m];
        if (i !== first) {
          ents[i] = null;
          stats.merged++;
        }
      }
      const e = ents[first] as Extract<NewEntity, { type: 'line' }>;
      ents[first] = { ...e, p1: rp(g.p1), p2: rp(g.p2) };
    }
  }

  // ------------------------------------------------------------------ text
  if (opts.text) {
    for (const fr of inp.frags) {
      const color = normColor(fr.color);
      const layer = layerFor('text', color, fr.ocg);
      if (!layer) continue;
      const t = fragToText(fr);
      const e: any = { type: 'text', layer, color, p: t.p, text: t.text, height: t.height, rot: t.rot, align: 'left', valign: 'baseline' };
      if (t.widthFactor) e.widthFactor = t.widthFactor;
      add(e);
    }
  }

  const out = ents.filter(Boolean) as NewEntity[];
  // ------------------------------------------- layer colors: dominant color -> ByLayer
  const counts = new Map<string, Map<string, number>>();
  for (const e of out) {
    let m = counts.get(e.layer);
    if (!m) counts.set(e.layer, (m = new Map()));
    const c = e.color ?? 'FG';
    m.set(c, (m.get(c) ?? 0) + 1);
  }
  const layerColor = new Map<string, string>();
  for (const [name, m] of counts) {
    let best = 'FG';
    let bn = -1;
    for (const [c, k] of m)
      if (k > bn) {
        bn = k;
        best = c;
      }
    layerColor.set(name, best);
  }
  for (const e of out) {
    if ((e.color ?? 'FG') === layerColor.get(e.layer)) delete (e as any).color;
    switch (e.type) {
      case 'line':
        stats.lines++;
        break;
      case 'polyline':
        stats.polylines++;
        break;
      case 'circle':
        stats.circles++;
        break;
      case 'arc':
        stats.arcs++;
        break;
      case 'text':
        stats.texts++;
        break;
    }
  }
  const layers: Layer[] = [...layerColor.entries()].map(([name, color]) => ({
    name,
    color,
    linetype: 'CONTINUOUS',
    lineweight: 0.25,
    on: layerOn.get(name) ?? true,
    frozen: false,
    locked: false,
    plot: true,
    description: 'Imported from PDF',
  }));
  return { entities: out, layers, stats };
}
