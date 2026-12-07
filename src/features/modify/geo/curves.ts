// World-space cutting / boundary edges of entities for TRIM, EXTEND and friends.
// Unlike core toCurves(), block references contribute their (transformed) geometry and
// ellipses are tessellated. Text, hatches, points and dimensions are not edges.

import type { Drawing } from '../../../core/document';
import { type Curve, toCurves } from '../../../core/entity-utils';
import { type Mat, TAU, arcPoints, ellipsePoints, matApply, matDet, matInsert, matIsUniform, matMul, matRotation, matScaleFactor } from '../../../core/geom';
import type { Entity, Layer } from '../../../core/types';
import { entityVisible } from '../../../render/flatten';

export function transformCurve(cv: Curve, m: Mat, out: Curve[]) {
  if (cv.k === 'seg') {
    out.push({ k: 'seg', a: matApply(m, cv.a), b: matApply(m, cv.b) });
    return;
  }
  if (matIsUniform(m)) {
    const s = matScaleFactor(m);
    const rot = matRotation(m);
    const c = matApply(m, cv.c);
    if (cv.full) out.push({ k: 'arc', c, r: cv.r * s, a0: 0, a1: TAU, full: true });
    else if (matDet(m) >= 0) out.push({ k: 'arc', c, r: cv.r * s, a0: cv.a0 + rot, a1: cv.a1 + rot, full: false });
    else out.push({ k: 'arc', c, r: cv.r * s, a0: rot - cv.a1, a1: rot - cv.a0, full: false });
    return;
  }
  const pts = (cv.full ? arcPoints(cv.c, cv.r, 0, TAU, TAU / 96) : arcPoints(cv.c, cv.r, cv.a0, cv.a1, Math.PI / 48)).map((p) => matApply(m, p));
  for (let i = 1; i < pts.length; i++) out.push({ k: 'seg', a: pts[i - 1], b: pts[i] });
}

const MAX_DEPTH = 8;

function curvesInto(doc: Drawing, e: Entity, m: Mat | null, out: Curve[], depth: number, parentLayer?: Layer) {
  switch (e.type) {
    case 'line':
    case 'polyline':
    case 'circle':
    case 'arc': {
      const cs = toCurves(e);
      if (!m) out.push(...cs);
      else for (const c of cs) transformCurve(c, m, out);
      return;
    }
    case 'wipeout': {
      if (!e.frame) return;
      const cs = toCurves(e);
      if (!m) out.push(...cs);
      else for (const c of cs) transformCurve(c, m, out);
      return;
    }
    case 'ellipse': {
      const full = Math.abs(((e.a1 - e.a0) % TAU + TAU) % TAU) < 1e-9 || Math.abs(e.a1 - e.a0 - TAU) < 1e-9;
      let pts = ellipsePoints(e.c, e.rx, e.ry, e.rot, e.a0, full ? e.a0 + TAU : e.a1, 144);
      if (m) pts = pts.map((p) => matApply(m, p));
      for (let i = 1; i < pts.length; i++) out.push({ k: 'seg', a: pts[i - 1], b: pts[i] });
      return;
    }
    case 'insert': {
      if (depth >= MAX_DEPTH) return;
      const def = doc.blocks.get(e.block);
      if (!def) return;
      const local = matInsert(e.p, e.sx, e.sy, e.rot, def.base);
      const M = m ? matMul(m, local) : local;
      const layer = parentLayer && e.layer === '0' ? parentLayer : doc.layers.get(e.layer);
      for (const be of def.entities) {
        if (!entityVisible(doc, be, layer)) continue;
        curvesInto(doc, be, M, out, depth + 1, layer);
      }
      return;
    }
    default:
      return;
  }
}

let cache = new WeakMap<Entity, Curve[]>();

/** Reset the curve cache (call when block definitions change). */
export function clearCurveCache() {
  cache = new WeakMap();
}

/** Cutting / boundary curves of an entity in world coordinates (cached per entity object). */
export function entityCurves(doc: Drawing, e: Entity): Curve[] {
  let c = cache.get(e);
  if (!c) {
    c = [];
    curvesInto(doc, e, null, c, 0);
    cache.set(e, c);
  }
  return c;
}
