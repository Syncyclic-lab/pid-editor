// EXPLODE: break compound objects into their parts.
//   insert    -> block entities in world coordinates (one level; nested inserts stay
//                inserts). BYBLOCK properties and layer-0 inheritance are resolved into
//                explicit values so the result looks exactly like the block did.
//                Visible attributes become text.
//   polyline  -> lines and arcs (also revision clouds); width / arrows are dropped
//   dimension -> lines, solid hatches (arrowheads) and text
//   mtext     -> one text per line
//   hatch     -> closed boundary polylines

import type { Drawing } from '../../../core/document';
import { asNew, transformEntity } from '../../../core/entity-utils';
import {
  type Mat,
  type Vec2,
  TAU,
  arcSweep,
  bulgePoints,
  matApply,
  matApplyVec,
  matDet,
  matInsert,
  matIsUniform,
  matMul,
  matRotate,
  matScale,
  matScaleFactor,
  normAngle,
} from '../../../core/geom';
import type { AttribVal, Entity, InsertEnt, NewEntity } from '../../../core/types';
import { flattenRoot, layoutMText, readableRotation } from '../../../render/flatten';
import { entityToPath, pickProps, segLength, segsToEntity } from './path';

export const EXPLODABLE = new Set(['insert', 'polyline', 'dimension', 'mtext', 'hatch']);

// ------------------------------------------------------------------ general affine transform

/** 2x2 SVD (Blinn): M = R(phi) * diag(sx, sy) * R(theta). sy < 0 for reflections. */
export function svd2(a: number, b: number, c: number, d: number): { phi: number; theta: number; sx: number; sy: number } {
  // matrix [[a, c], [b, d]] (x' = a x + c y, y' = b x + d y)
  const E = (a + d) / 2;
  const F = (a - d) / 2;
  const G = (b + c) / 2;
  const H = (b - c) / 2;
  const Q = Math.hypot(E, H);
  const R = Math.hypot(F, G);
  const a1 = Math.atan2(G, F);
  const a2 = Math.atan2(H, E);
  return { sx: Q + R, sy: Q - R, theta: (a2 - a1) / 2, phi: (a2 + a1) / 2 };
}

/** Elliptical image of the unit-parameter curve c + K * (cos t, sin t) under linear part K. */
function ellipseFromLinear(c: Vec2, K: [number, number, number, number], a0: number, a1: number, full: boolean) {
  const s = svd2(K[0], K[1], K[2], K[3]);
  let rx = s.sx;
  let ry = s.sy;
  let e0 = a0 + s.theta;
  let e1 = a1 + s.theta;
  if (ry < 0) {
    ry = -ry;
    [e0, e1] = [-(a1 + s.theta), -(a0 + s.theta)];
  }
  if (full) [e0, e1] = [0, TAU];
  else [e0, e1] = [normAngle(e0), normAngle(e1)];
  return { c, rx, ry, rot: s.phi, a0: e0, a1: e1 };
}

/**
 * Transform an entity by any affine matrix. Similarity transforms (incl. mirror) use the
 * exact core transform; non-uniform scales turn circles / arcs into ellipses and
 * tessellate polyline bulges.
 */
export function transformAny<T extends Entity | NewEntity>(e: T, m: Mat): NewEntity {
  if (matIsUniform(m)) return transformEntity(e, m) as NewEntity;
  const T = (p: Vec2) => matApply(m, p);
  const r = structuredClone(e) as any;
  switch (r.type) {
    case 'polyline': {
      if (r.bulges?.some((b: number) => Math.abs(b) > 1e-9)) {
        const n = r.pts.length;
        const segs = r.closed ? n : n - 1;
        const pts: Vec2[] = [r.pts[0]];
        for (let i = 0; i < segs; i++) {
          const q = bulgePoints(r.pts[i], r.pts[(i + 1) % n], r.bulges[i] ?? 0, Math.PI / 36);
          pts.push(...q.slice(1));
        }
        if (r.closed) pts.pop();
        r.pts = pts;
        delete r.bulges;
      }
      r.pts = r.pts.map(T);
      if (r.width) r.width *= matScaleFactor(m);
      return r;
    }
    case 'circle':
    case 'arc': {
      const K: [number, number, number, number] = [m[0] * r.r, m[1] * r.r, m[2] * r.r, m[3] * r.r];
      const full = r.type === 'circle' || arcSweep(r.a0, r.a1) >= TAU - 1e-12;
      const el = ellipseFromLinear(T(r.c), K, r.type === 'circle' ? 0 : r.a0, r.type === 'circle' ? TAU : r.a1, full);
      const out = { ...pickProps(r), type: 'ellipse', ...el };
      return out;
    }
    case 'ellipse': {
      const E = matMul(m, matMul(matRotate(r.rot), matScale(r.rx, r.ry)));
      const full = arcSweep(r.a0, r.a1) >= TAU - 1e-12 || Math.abs(r.a1 - r.a0 - TAU) < 1e-9;
      const el = ellipseFromLinear(T(r.c), [E[0], E[1], E[2], E[3]], r.a0, r.a1, full);
      return { ...r, ...el };
    }
    case 'text':
    case 'mtext': {
      const xd = matApplyVec(m, { x: Math.cos(r.rot), y: Math.sin(r.rot) });
      const yd = matApplyVec(m, { x: -Math.sin(r.rot), y: Math.cos(r.rot) });
      const sx = Math.hypot(xd.x, xd.y);
      const sy = Math.hypot(yd.x, yd.y);
      r.p = T(r.p);
      r.rot = readableRotation(m, r.rot);
      r.height *= sy;
      if (r.type === 'text') r.widthFactor = (r.widthFactor ?? 1) * (sx / Math.max(sy, 1e-12));
      else if (r.width) r.width *= sx;
      return r;
    }
    case 'insert': {
      const xd = matApplyVec(m, { x: Math.cos(r.rot), y: Math.sin(r.rot) });
      const yd = matApplyVec(m, { x: -Math.sin(r.rot), y: Math.cos(r.rot) });
      r.p = T(r.p);
      r.rot = Math.atan2(xd.y, xd.x);
      r.sx *= Math.hypot(xd.x, xd.y);
      r.sy *= Math.hypot(yd.x, yd.y) * (matDet(m) < 0 ? -1 : 1);
      return r;
    }
    default:
      // line, hatch, wipeout, point, dimension, image: point mapping is exact (image approx.)
      return transformEntity(e, m) as NewEntity;
  }
}

// ------------------------------------------------------------------ insert

function resolveInherited(doc: Drawing, ne: any, be: Entity, ins: InsertEnt) {
  const insLayer = doc.layers.get(ins.layer);
  const newLayer = be.layer === '0' ? ins.layer : be.layer;
  ne.layer = newLayer;
  const sameLayer = newLayer === ins.layer;
  // color
  if (be.color === 'BYBLOCK') {
    const ic = ins.color;
    if (ic === undefined || ic === 'BYLAYER') {
      if (sameLayer) delete ne.color;
      else ne.color = insLayer?.color ?? 'FG';
    } else if (ic === 'BYBLOCK') ne.color = 'FG';
    else ne.color = ic;
  }
  // linetype
  if ((be.linetype ?? '').toUpperCase() === 'BYBLOCK') {
    const il = ins.linetype;
    if (!il || il.toUpperCase() === 'BYLAYER') {
      if (sameLayer) delete ne.linetype;
      else ne.linetype = insLayer?.linetype ?? 'CONTINUOUS';
    } else if (il.toUpperCase() === 'BYBLOCK') ne.linetype = 'CONTINUOUS';
    else ne.linetype = il;
  }
  // lineweight (-2 = BYBLOCK, -1/undefined = BYLAYER)
  if (be.lineweight === -2) {
    const iw = ins.lineweight;
    if (iw === undefined || iw === -1) {
      if (sameLayer) delete ne.lineweight;
      else ne.lineweight = insLayer?.lineweight ?? 0.25;
    } else if (iw === -2) ne.lineweight = 0.25;
    else ne.lineweight = iw;
  }
}

function attribText(at: AttribVal, M: Mat, ins: InsertEnt): NewEntity {
  const t: any = {
    type: 'text',
    layer: ins.layer,
    p: matApply(M, at.p),
    text: at.value,
    height: at.height * matScaleFactor(M),
    rot: readableRotation(M, at.rot),
    align: at.align,
    valign: at.valign,
  };
  if (at.widthFactor !== undefined && at.widthFactor !== 1) t.widthFactor = at.widthFactor;
  if (ins.color !== undefined) t.color = ins.color === 'BYBLOCK' ? 'FG' : ins.color;
  return t;
}

export function explodeInsert(doc: Drawing, ins: InsertEnt): NewEntity[] | null {
  const def = doc.blocks.get(ins.block);
  if (!def) return null;
  const M = matInsert(ins.p, ins.sx, ins.sy, ins.rot, def.base);
  const out: NewEntity[] = [];
  for (const be of def.entities) {
    const ne = transformAny(asNew(be), M) as any;
    resolveInherited(doc, ne, be, ins);
    out.push(ne);
  }
  for (const at of ins.attribs) if (!at.invisible && at.value) out.push(attribText(at, M, ins));
  return out;
}

// ------------------------------------------------------------------ others

export function explodePolyline(e: Extract<Entity, { type: 'polyline' }>): NewEntity[] | null {
  const path = entityToPath(e);
  if (!path) return null;
  const base = pickProps(e);
  const out: NewEntity[] = [];
  for (const s of path.segs) {
    if (segLength(s) < 1e-12) continue;
    const tmpl = { ...base, type: s.k === 'L' ? 'line' : 'arc' } as any;
    const ent = segsToEntity([s], tmpl);
    if (ent) out.push(ent);
  }
  return out;
}

export function explodeDimension(doc: Drawing, e: Extract<Entity, { type: 'dimension' }>): NewEntity[] {
  const props = pickProps(e);
  const out: NewEntity[] = [];
  for (const pr of flattenRoot(doc, e)) {
    if (pr.k === 'poly') {
      if (pr.fill) out.push({ ...props, type: 'hatch', loops: [pr.pts.map((p) => ({ ...p }))], pattern: 'SOLID' });
      else if (pr.pts.length === 2 && !pr.closed) out.push({ ...props, type: 'line', p1: { ...pr.pts[0] }, p2: { ...pr.pts[1] } });
      else out.push({ ...props, type: 'polyline', pts: pr.pts.map((p) => ({ ...p })), closed: pr.closed });
    } else if (pr.k === 'text') {
      out.push({ ...props, type: 'text', p: { ...pr.p }, text: pr.text, height: pr.h, rot: pr.rot, align: pr.align, valign: pr.valign } as NewEntity);
    }
  }
  return out;
}

export function explodeMText(e: Extract<Entity, { type: 'mtext' }>): NewEntity[] {
  const props = pickProps(e);
  const out: NewEntity[] = [];
  for (const line of layoutMText(e)) {
    if (!line.text.trim()) continue;
    const t: any = { ...props, type: 'text', p: line.p, text: line.text, height: e.height, rot: e.rot, align: line.align, valign: 'baseline' };
    if (e.font) t.font = e.font;
    out.push(t);
  }
  return out;
}

export function explodeHatch(e: Extract<Entity, { type: 'hatch' }>): NewEntity[] {
  const props = pickProps(e);
  return e.loops.filter((l) => l.length >= 2).map((l) => ({ ...props, type: 'polyline', pts: l.map((p) => ({ ...p })), closed: true }) as NewEntity);
}

/** Explode one entity. Returns null when the object cannot be exploded. */
export function explodeEntity(doc: Drawing, e: Entity): NewEntity[] | null {
  switch (e.type) {
    case 'insert':
      return explodeInsert(doc, e);
    case 'polyline':
      return explodePolyline(e);
    case 'dimension':
      return explodeDimension(doc, e);
    case 'mtext':
      return explodeMText(e);
    case 'hatch':
      return explodeHatch(e);
    default:
      return null;
  }
}
