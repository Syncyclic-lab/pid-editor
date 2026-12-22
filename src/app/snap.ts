// Object snap, ortho, polar tracking and grid snap.

import {
  type Vec2,
  TAU,
  angleInArc,
  angleOf,
  bboxExpand,
  circleCircleIntersect,
  closestOnSeg,
  deg,
  dist,
  lineCircleIntersect,
  lerp,
  polar,
  projectOnLine,
  rad,
  segIntersect,
} from '../core/geom';
import type { Entity } from '../core/types';
import type { Prim } from '../render/flatten';
import type { App } from './app';

export type SnapKind =
  | 'endpoint'
  | 'midpoint'
  | 'center'
  | 'quadrant'
  | 'intersection'
  | 'perpendicular'
  | 'nearest'
  | 'insertion'
  | 'node'
  | 'port';

export const ALL_SNAPS: SnapKind[] = [
  'endpoint',
  'midpoint',
  'center',
  'quadrant',
  'intersection',
  'perpendicular',
  'nearest',
  'insertion',
  'node',
  'port',
];

const PRIORITY: Record<SnapKind, number> = {
  port: 0,
  endpoint: 1,
  intersection: 1,
  insertion: 2,
  node: 2,
  center: 2,
  midpoint: 3,
  quadrant: 3,
  perpendicular: 4,
  nearest: 6,
};

export interface SnapResult {
  p: Vec2;
  kind?: SnapKind;
  tracking?: { from: Vec2; to: Vec2; label?: string };
}

type Seg = { a: Vec2; b: Vec2 };
type Circ = { c: Vec2; r: number; a0: number; a1: number; full: boolean };

/** Extra snap points contributed by modules (e.g. P&ID ports). */
export type SnapProvider = (e: Entity) => { p: Vec2; kind: SnapKind }[];

export class SnapEngine {
  providers: SnapProvider[] = [];

  constructor(private app: App) {}

  /**
   * Resolve the final input point for a cursor position.
   * @param screen cursor in screen px
   * @param base   base point for ortho/polar/perpendicular
   */
  snap(screen: Vec2, base?: Vec2 | null, opts: { noSnap?: boolean } = {}): SnapResult {
    const app = this.app;
    const st = app.settings;
    const view = app.view;
    const raw = view.toWorld(screen);
    if (!opts.noSnap && st.osnap && st.osnapModes.length) {
      const os = this.objectSnap(raw, view.px(app.input.pointer === 'touch' ? st.aperture * 1.8 : st.aperture), base ?? null);
      if (os) return os;
    }
    let p = raw;
    let tracking: SnapResult['tracking'];
    if (base && st.ortho) {
      const dx = Math.abs(raw.x - base.x);
      const dy = Math.abs(raw.y - base.y);
      p = dx >= dy ? { x: raw.x, y: base.y } : { x: base.x, y: raw.y };
      if (st.snapMode) p = this.gridRound(p, base);
      return { p };
    }
    if (base && st.polar) {
      const ang = angleOf(base, raw);
      const inc = rad(st.polarAngle || 45);
      const k = Math.round(ang / inc);
      const target = k * inc;
      const diff = Math.abs(Math.atan2(Math.sin(ang - target), Math.cos(ang - target)));
      const d = dist(base, raw);
      if (d > 0 && diff * d * view.scale < 10 + d * view.scale * 0.03) {
        let len = d * Math.cos(diff);
        if (st.snapMode) len = Math.round(len / (app.doc.settings.snapSpacing || 1)) * (app.doc.settings.snapSpacing || 1);
        p = polar(base, target, len);
        tracking = { from: base, to: p, label: `Polar: ${fmtLen(len)} < ${Math.round(((deg(target) % 360) + 360) % 360)}°` };
        return { p, tracking };
      }
    }
    if (st.snapMode) p = this.gridRound(p, null);
    return { p };
  }

  private gridRound(p: Vec2, base: Vec2 | null): Vec2 {
    const s = this.app.doc.settings.snapSpacing || 1;
    const o = base && this.app.settings.ortho ? base : { x: 0, y: 0 };
    return { x: o.x + Math.round((p.x - o.x) / s) * s, y: o.y + Math.round((p.y - o.y) / s) * s };
  }

  /** Object snap around world point w within world tolerance tol. */
  objectSnap(w: Vec2, tol: number, base: Vec2 | null): SnapResult | null {
    const app = this.app;
    const modes = new Set(app.settings.osnapModes);
    const ents = app.scene.near(w, tol);
    if (!ents.length) return null;
    const cands: { p: Vec2; kind: SnapKind }[] = [];
    const segs: Seg[] = [];
    const circs: Circ[] = [];
    const box = bboxExpand({ minX: w.x, minY: w.y, maxX: w.x, maxY: w.y }, tol);
    const near = (p: Vec2) => p.x >= box.minX && p.x <= box.maxX && p.y >= box.minY && p.y <= box.maxY;
    let primBudget = 4000;
    const segBudget = 600;

    for (const e of ents) {
      if (app.input.excludeFromSnap.has(e.id)) continue;
      // entity-defined points
      if (modes.has('center') && (e.type === 'circle' || e.type === 'arc' || e.type === 'ellipse')) cands.push({ p: e.c, kind: 'center' });
      if (modes.has('insertion') && (e.type === 'insert' || e.type === 'text' || e.type === 'mtext')) cands.push({ p: e.p, kind: 'insertion' });
      if (modes.has('node') && e.type === 'point') cands.push({ p: e.p, kind: 'node' });
      if (modes.has('node') && e.type === 'dimension') cands.push({ p: e.p1, kind: 'node' }, { p: e.p2, kind: 'node' });
      for (const prov of this.providers) {
        try {
          for (const c of prov(e)) if (modes.has(c.kind)) cands.push(c);
        } catch {
          /* ignore provider errors */
        }
      }
      const prims: Prim[] = app.scene.prims(e);
      for (const pr of prims) {
        if (--primBudget < 0) break;
        if (pr.k === 'poly') {
          const pts = pr.pts;
          const n = pts.length;
          const isCurve = !pr.fill && n > 8 && e.type !== 'polyline' && e.type !== 'line';
          for (let i = 0; i < n; i++) {
            const a = pts[i];
            if (Number.isNaN(a.x)) continue;
            const bIdx = i + 1 < n ? i + 1 : pr.closed ? 0 : -1;
            if (!isCurve && modes.has('endpoint') && near(a)) cands.push({ p: a, kind: 'endpoint' });
            if (bIdx < 0) continue;
            const b = pts[bIdx];
            if (Number.isNaN(b.x)) continue;
            // skip segments far from the cursor
            const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x), minY = Math.min(a.y, b.y), maxY = Math.max(a.y, b.y);
            if (maxX < box.minX || minX > box.maxX || maxY < box.minY || minY > box.maxY) continue;
            if (segs.length < segBudget) segs.push({ a, b });
            if (!isCurve && modes.has('midpoint')) {
              const m = lerp(a, b, 0.5);
              if (near(m)) cands.push({ p: m, kind: 'midpoint' });
            }
          }
          if (isCurve && modes.has('endpoint') && !pr.closed && n) {
            if (near(pts[0])) cands.push({ p: pts[0], kind: 'endpoint' });
            if (near(pts[n - 1])) cands.push({ p: pts[n - 1], kind: 'endpoint' });
          }
        } else if (pr.k === 'arc') {
          const c: Circ = { c: pr.c, r: pr.r, a0: pr.a0, a1: pr.a1, full: pr.full };
          circs.push(c);
          if (modes.has('center') && e.type === 'insert') cands.push({ p: pr.c, kind: 'center' });
          if (modes.has('quadrant'))
            for (let k = 0; k < 4; k++) {
              const a = (k * Math.PI) / 2;
              if (pr.full || angleInArc(a, pr.a0, pr.a1)) cands.push({ p: polar(pr.c, a, pr.r), kind: 'quadrant' });
            }
          if (!pr.full && modes.has('endpoint')) {
            cands.push({ p: polar(pr.c, pr.a0, pr.r), kind: 'endpoint' });
            cands.push({ p: polar(pr.c, pr.a1, pr.r), kind: 'endpoint' });
          }
          if (!pr.full && modes.has('midpoint')) {
            const sw = ((pr.a1 - pr.a0) % TAU + TAU) % TAU || TAU;
            cands.push({ p: polar(pr.c, pr.a0 + sw / 2, pr.r), kind: 'midpoint' });
          }
        }
      }
    }

    // intersections
    if (modes.has('intersection')) {
      const S = segs.slice(0, 300);
      const sMinX = new Float64Array(S.length);
      const sMaxX = new Float64Array(S.length);
      const sMinY = new Float64Array(S.length);
      const sMaxY = new Float64Array(S.length);
      for (let i = 0; i < S.length; i++) {
        const a = S[i].a, b = S[i].b;
        sMinX[i] = a.x < b.x ? a.x : b.x;
        sMaxX[i] = a.x > b.x ? a.x : b.x;
        sMinY[i] = a.y < b.y ? a.y : b.y;
        sMaxY[i] = a.y > b.y ? a.y : b.y;
      }
      for (let i = 0; i < S.length; i++) {
        const ax0 = sMinX[i], ax1 = sMaxX[i], ay0 = sMinY[i], ay1 = sMaxY[i];
        for (let j = i + 1; j < S.length; j++) {
          if (sMaxX[j] < ax0 || sMinX[j] > ax1 || sMaxY[j] < ay0 || sMinY[j] > ay1) continue;
          const p = segIntersect(S[i].a, S[i].b, S[j].a, S[j].b);
          if (p && near(p)) cands.push({ p, kind: 'intersection' });
        }
        for (const c of circs) {
          for (const r of lineCircleIntersect(S[i].a, S[i].b, c.c, c.r)) {
            if (r.t < -1e-9 || r.t > 1 + 1e-9) continue;
            if (!c.full && !angleInArc(angleOf(c.c, r.pt), c.a0, c.a1)) continue;
            if (near(r.pt)) cands.push({ p: r.pt, kind: 'intersection' });
          }
        }
      }
      for (let i = 0; i < circs.length; i++)
        for (let j = i + 1; j < circs.length; j++)
          for (const p of circleCircleIntersect(circs[i].c, circs[i].r, circs[j].c, circs[j].r)) {
            const a = circs[i];
            const b = circs[j];
            if (!a.full && !angleInArc(angleOf(a.c, p), a.a0, a.a1)) continue;
            if (!b.full && !angleInArc(angleOf(b.c, p), b.a0, b.a1)) continue;
            if (near(p)) cands.push({ p, kind: 'intersection' });
          }
    }

    // perpendicular from base
    if (base && modes.has('perpendicular')) {
      for (const s of segs) {
        const r = projectOnLine(base, s.a, s.b);
        if (r.t >= -1e-9 && r.t <= 1 + 1e-9 && near(r.pt) && dist(r.pt, base) > 1e-9) cands.push({ p: r.pt, kind: 'perpendicular' });
      }
      for (const c of circs) {
        const d = dist(base, c.c);
        if (d < 1e-9) continue;
        const p = polar(c.c, angleOf(c.c, base), c.r);
        if (near(p)) cands.push({ p, kind: 'perpendicular' });
      }
    }

    // pick best by (priority band, distance)
    let best: { p: Vec2; kind: SnapKind } | null = null;
    let bestScore = Infinity;
    for (const c of cands) {
      if (!modes.has(c.kind)) continue;
      const d = dist(c.p, w);
      if (d > tol) continue;
      const score = PRIORITY[c.kind] * tol * 0.25 + d;
      if (score < bestScore) {
        bestScore = score;
        best = c;
      }
    }
    if (best) return { p: { ...best.p }, kind: best.kind };

    if (modes.has('nearest')) {
      let np: Vec2 | null = null;
      let nd = Infinity;
      for (const s of segs) {
        const r = closestOnSeg(w, s.a, s.b);
        const d = dist(r.pt, w);
        if (d < nd) {
          nd = d;
          np = r.pt;
        }
      }
      for (const c of circs) {
        const a = angleOf(c.c, w);
        if (!c.full && !angleInArc(a, c.a0, c.a1)) continue;
        const p = polar(c.c, a, c.r);
        const d = dist(p, w);
        if (d < nd) {
          nd = d;
          np = p;
        }
      }
      if (np && nd <= tol) return { p: np, kind: 'nearest' };
    }
    return null;
  }
}

function fmtLen(n: number) {
  return Number(n.toFixed(3)).toString();
}
