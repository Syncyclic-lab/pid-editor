// Shape matching of detected clusters against known symbols (the client's legend first, then the
// built-in library). Invariant to translation, uniform scale, rotation and mirroring.

import type { Curve } from '../core/entity-utils';
import { toCurves } from '../core/entity-utils';
import { type BBox, type Vec2, TAU } from '../core/geom';
import type { BlockDef, PidKind } from '../core/types';
import { curveLength, samplePoints } from './geometry';

export interface MatchTarget {
  name: string;
  description?: string;
  category?: string;
  kind?: PidKind;
  tagPrefix?: string;
  /** Geometry in paper millimetres. */
  curves: Curve[];
  /** Client legend symbols win over library symbols of similar quality. */
  legend?: boolean;
}

export interface MatchResult {
  name: string;
  description?: string;
  category?: string;
  kind?: PidKind;
  tagPrefix?: string;
  score: number;
  legend: boolean;
}

export interface Matcher {
  count: number;
  /** Best symbol for the curves; `accept` limits the candidates (e.g. to valves for a bow-tie). */
  match(curves: Curve[], box: BBox, unit: number, accept?: (t: MatchTarget) => boolean): MatchResult | null;
}

const N = 48;
const ACCEPT = 0.085;
/** Share of a cluster's points that may lie off the symbol (a handwheel, flanges, a fail arrow). */
const EXTRA = 0.12;
/** A symbol may hold this much more linework than the cluster, and the cluster this much more than it. */
const INK_MISSING = 1.35;
const INK_EXTRA = 1.45;

interface Sig {
  /** Normalised points per orientation (8: 4 rotations x mirror). */
  pts: Vec2[][];
  aspect: number;
  size: number;
  circles: number;
  radial: number[];
  /** Drawn length over size: how much linework the shape holds. */
  ink: number;
}

const TRANSFORMS: ((p: Vec2) => Vec2)[] = [
  (p) => p,
  (p) => ({ x: -p.y, y: p.x }),
  (p) => ({ x: -p.x, y: -p.y }),
  (p) => ({ x: p.y, y: -p.x }),
  (p) => ({ x: -p.x, y: p.y }),
  (p) => ({ x: p.y, y: p.x }),
  (p) => ({ x: p.x, y: -p.y }),
  (p) => ({ x: -p.y, y: -p.x }),
];
const SWAPS = [false, true, false, true, false, true, false, true];

const rotate = (pts: Vec2[], a: number): Vec2[] => {
  if (!a) return pts;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return pts.map((p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c }));
};

/**
 * Circles in a set of curves: full circles, and circles drawn as several arcs sharing one centre
 * and radius (PDF Bezier circles import as 4-8 arcs).
 */
export function countCircles(curves: Curve[]): number {
  let n = 0;
  const parts: { c: Vec2; r: number; sweep: number }[] = [];
  for (const cv of curves) {
    if (cv.k !== 'arc') continue;
    if (cv.full) {
      n++;
      continue;
    }
    const sw = (((cv.a1 - cv.a0) % TAU) + TAU) % TAU || TAU;
    const tol = Math.max(cv.r * 0.03, 1e-9);
    const g = parts.find((q) => Math.hypot(q.c.x - cv.c.x, q.c.y - cv.c.y) <= tol && Math.abs(q.r - cv.r) <= tol);
    if (g) g.sweep += sw;
    else parts.push({ c: cv.c, r: cv.r, sweep: sw });
  }
  for (const g of parts) if (g.sweep >= TAU * 0.97 && g.sweep <= TAU * 1.5) n++;
  return n;
}

function curvesBox(curves: Curve[], rot = 0): BBox {
  const pts = rotate(samplePoints(curves, 200), rot);
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const p of pts) {
    b.minX = Math.min(b.minX, p.x);
    b.minY = Math.min(b.minY, p.y);
    b.maxX = Math.max(b.maxX, p.x);
    b.maxY = Math.max(b.maxY, p.y);
  }
  return b;
}

function signature(curves: Curve[], scale = 1, rot = 0): Sig | null {
  const b = curvesBox(curves, rot);
  const w = (b.maxX - b.minX) / scale;
  const h = (b.maxY - b.minY) / scale;
  const size = Math.max(w, h);
  if (!(size > 0)) return null;
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const half = (size * scale) / 2;
  const raw = rotate(samplePoints(curves, N), rot).map((p) => ({ x: (p.x - cx) / half, y: (p.y - cy) / half }));
  if (raw.length < 8) return null;
  const radial = new Array(6).fill(0);
  for (const p of raw) radial[Math.min(5, Math.floor(Math.hypot(p.x, p.y) * 4.2))]++;
  for (let i = 0; i < radial.length; i++) radial[i] /= raw.length;
  return {
    pts: TRANSFORMS.map((t) => raw.map(t)),
    aspect: Math.max(w, 1e-6) / Math.max(h, 1e-6),
    size,
    circles: countCircles(curves),
    radial,
    ink: curves.reduce((n, c) => n + curveLength(c), 0) / (size * scale),
  };
}

/**
 * Symmetric chamfer distance between a cluster (a) and a symbol (b). Every part of the symbol must be
 * in the cluster; a few cluster points may lie off the symbol (drafting extras a standard adds).
 */
function chamfer(a: Vec2[], b: Vec2[]): number {
  const dists = (p: Vec2[], q: Vec2[]) =>
    p.map((x) => {
      let m = Infinity;
      for (const y of q) {
        const d = (x.x - y.x) ** 2 + (x.y - y.y) ** 2;
        if (d < m) m = d;
      }
      return Math.sqrt(m);
    });
  const mean = (d: number[]) => d.reduce((s, x) => s + x, 0) / d.length;
  const da = dists(a, b).sort((x, y) => x - y);
  const keep = da.slice(0, Math.max(1, Math.ceil(da.length * (1 - EXTRA))));
  return (mean(keep) + mean(dists(b, a))) / 2;
}

/**
 * Direction of a cluster's long axis when it runs off the sheet axes (a symbol on a sloped line),
 * else null: elongated shapes only, so round or square symbols are never turned.
 */
function slope(curves: Curve[]): number | null {
  const pts = samplePoints(curves, 96);
  if (pts.length < 8) return null;
  let mx = 0;
  let my = 0;
  for (const p of pts) ((mx += p.x), (my += p.y));
  mx /= pts.length;
  my /= pts.length;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of pts) {
    sxx += (p.x - mx) ** 2;
    syy += (p.y - my) ** 2;
    sxy += (p.x - mx) * (p.y - my);
  }
  const tr = sxx + syy;
  const disc = Math.sqrt(((sxx - syy) / 2) ** 2 + sxy * sxy);
  const l1 = tr / 2 + disc;
  const l2 = tr / 2 - disc;
  if (!(l2 > 0) || l1 / l2 < 1.8) return null;
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const off = Math.abs(((th % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2));
  return Math.min(off, Math.PI / 2 - off) > (8 * Math.PI) / 180 ? th : null;
}

export function buildMatcher(targets: MatchTarget[]): Matcher {
  const sigs = targets.map((t) => ({ t, s: signature(t.curves) })).filter((x) => x.s) as { t: MatchTarget; s: Sig }[];
  return {
    count: sigs.length,
    match(curves, box, unit, accept) {
      void box; // sampled boxes keep cluster and target sizes comparable
      const s0 = signature(curves, unit);
      if (!s0) return null;
      let best = null as { t: MatchTarget; d: number } | null;
      const scan = (s: Sig) => {
        for (const { t, s: ts } of sigs) {
          if (accept && !accept(t)) continue;
          const ratio = s.size / ts.size;
          if (ratio < 0.45 || ratio > 2.2) continue;
          const cc = Math.min(s.circles, 3);
          if (cc !== Math.min(ts.circles, 3)) continue;
          // a plain outline is no trayed column
          const ink = ts.ink / s.ink;
          if (ink > INK_MISSING || ink < 1 / INK_EXTRA) continue;
          let rd = 0;
          for (let i = 0; i < 6; i++) rd += Math.abs(s.radial[i] - ts.radial[i]);
          if (rd > 0.7) continue;
          for (let k = 0; k < 8; k++) {
            const ta = SWAPS[k] ? 1 / ts.aspect : ts.aspect;
            if (Math.abs(Math.log(s.aspect / ta)) > 0.4) continue;
            const d = chamfer(s.pts[0], ts.pts[k]) * (t.legend ? 0.85 : 1) + 0.04 * Math.abs(Math.log(ink));
            if (!best || d < best.d) best = { t, d };
          }
        }
      };
      scan(s0);
      // a symbol on a sloped line: compare it turned back onto the axes
      const th = !best || best.d > ACCEPT ? slope(curves) : null;
      if (th !== null) {
        const st = signature(curves, unit, -th);
        if (st) scan(st);
      }
      if (!best || best.d > ACCEPT) return null;
      const t = best.t;
      return { name: t.name, description: t.description, category: t.category, kind: t.kind, tagPrefix: t.tagPrefix, score: best.d, legend: !!t.legend };
    },
  };
}

/** Matching name for a symbol: its description in capitals ("Gate valve" -> "GATE VALVE"). */
export function symbolName(def: Pick<BlockDef, 'name' | 'description'>): string {
  const s = (def.description || def.name.replace(/^PID_/, '')).replace(/[_]+/g, ' ');
  return s.replace(/[<>/\\":;?*|,=`]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
}

/** Targets from block definitions whose geometry is in `unit` drawing units per paper mm. */
export function targetsFromDefs(defs: BlockDef[], unit = 1, legend = false): MatchTarget[] {
  const out: MatchTarget[] = [];
  for (const d of defs) {
    const curves = d.entities.filter((e) => e.type !== 'wipeout' && e.type !== 'text' && e.type !== 'mtext').flatMap((e) => toCurves(e));
    if (!curves.length) continue;
    const scaled =
      unit === 1
        ? curves
        : curves.map((c): Curve => (c.k === 'seg' ? { k: 'seg', a: { x: c.a.x / unit, y: c.a.y / unit }, b: { x: c.b.x / unit, y: c.b.y / unit } } : { ...c, c: { x: c.c.x / unit, y: c.c.y / unit }, r: c.r / unit }));
    out.push({ name: symbolName(d), description: d.description, category: d.category, kind: d.pid?.kind, tagPrefix: d.pid?.tagPrefix, curves: scaled, legend });
  }
  return out;
}
