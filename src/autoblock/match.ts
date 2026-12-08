// Shape matching of detected clusters against known symbols (the client's legend first, then the
// built-in library). Invariant to translation, uniform scale, 90° rotations and mirroring.

import type { Curve } from '../core/entity-utils';
import { toCurves } from '../core/entity-utils';
import type { BBox, Vec2 } from '../core/geom';
import type { BlockDef, PidKind } from '../core/types';
import { samplePoints } from './geometry';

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

interface Sig {
  /** Normalised points per orientation (8: 4 rotations x mirror). */
  pts: Vec2[][];
  aspect: number;
  size: number;
  circles: number;
  radial: number[];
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

function curvesBox(curves: Curve[]): BBox {
  const pts = samplePoints(curves, 200);
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const p of pts) {
    b.minX = Math.min(b.minX, p.x);
    b.minY = Math.min(b.minY, p.y);
    b.maxX = Math.max(b.maxX, p.x);
    b.maxY = Math.max(b.maxY, p.y);
  }
  return b;
}

function signature(curves: Curve[], scale = 1): Sig | null {
  const b = curvesBox(curves);
  const w = (b.maxX - b.minX) / scale;
  const h = (b.maxY - b.minY) / scale;
  const size = Math.max(w, h);
  if (!(size > 0)) return null;
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const half = (size * scale) / 2;
  const raw = samplePoints(curves, N).map((p) => ({ x: (p.x - cx) / half, y: (p.y - cy) / half }));
  if (raw.length < 8) return null;
  const radial = new Array(6).fill(0);
  for (const p of raw) radial[Math.min(5, Math.floor(Math.hypot(p.x, p.y) * 4.2))]++;
  for (let i = 0; i < radial.length; i++) radial[i] /= raw.length;
  return {
    pts: TRANSFORMS.map((t) => raw.map(t)),
    aspect: Math.max(w, 1e-6) / Math.max(h, 1e-6),
    size,
    circles: curves.filter((c) => c.k === 'arc' && c.full).length,
    radial,
  };
}

function chamfer(a: Vec2[], b: Vec2[]): number {
  const one = (p: Vec2[], q: Vec2[]) => {
    let s = 0;
    for (const x of p) {
      let m = Infinity;
      for (const y of q) {
        const d = (x.x - y.x) ** 2 + (x.y - y.y) ** 2;
        if (d < m) m = d;
      }
      s += Math.sqrt(m);
    }
    return s / p.length;
  };
  return (one(a, b) + one(b, a)) / 2;
}

export function buildMatcher(targets: MatchTarget[]): Matcher {
  const sigs = targets.map((t) => ({ t, s: signature(t.curves) })).filter((x) => x.s) as { t: MatchTarget; s: Sig }[];
  return {
    count: sigs.length,
    match(curves, box, unit, accept) {
      void box; // sampled boxes keep cluster and target sizes comparable
      const s = signature(curves, unit);
      if (!s) return null;
      let best: { t: MatchTarget; d: number } | null = null;
      for (const { t, s: ts } of sigs) {
        if (accept && !accept(t)) continue;
        const ratio = s.size / ts.size;
        if (ratio < 0.45 || ratio > 2.2) continue;
        const cc = Math.min(s.circles, 3);
        if (cc !== Math.min(ts.circles, 3)) continue;
        let rd = 0;
        for (let i = 0; i < 6; i++) rd += Math.abs(s.radial[i] - ts.radial[i]);
        if (rd > 0.7) continue;
        for (let k = 0; k < 8; k++) {
          const ta = SWAPS[k] ? 1 / ts.aspect : ts.aspect;
          if (Math.abs(Math.log(s.aspect / ta)) > 0.4) continue;
          const d = chamfer(s.pts[0], ts.pts[k]) * (t.legend ? 0.85 : 1);
          if (!best || d < best.d) best = { t, d };
        }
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
