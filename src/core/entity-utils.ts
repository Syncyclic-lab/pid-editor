// Entity-level geometric operations shared by tools: transforms, grips, curves.

import {
  type Mat,
  type Vec2,
  TAU,
  add,
  angleOf,
  bulgeArc,
  dist,
  lerp,
  matApply,
  matDet,
  matRotation,
  matScaleFactor,
  matTranslate,
  mid,
  polar,
  rotate,
  sub,
} from './geom';
import type { Entity, NewEntity } from './types';

const clone = <T>(o: T): T => structuredClone(o);

/** Text rotation that stays readable after a (possibly mirrored) transform. */
function textRot(m: Mat, rot: number): number {
  const xd = { x: m[0] * Math.cos(rot) + m[2] * Math.sin(rot), y: m[1] * Math.cos(rot) + m[3] * Math.sin(rot) };
  if (matDet(m) >= 0) return Math.atan2(xd.y, xd.x);
  const up = { x: -m[0] * Math.sin(rot) + m[2] * Math.cos(rot), y: -m[1] * Math.sin(rot) + m[3] * Math.cos(rot) };
  const a = Math.atan2(xd.y, xd.x);
  const b = Math.atan2(up.y, up.x) - Math.PI / 2;
  return Math.cos(a) >= Math.cos(b) ? a : b;
}

/**
 * Apply an affine transform (move/rotate/uniform scale/mirror) to an entity.
 * Returns a new entity object with the same id.
 */
export function transformEntity<T extends Entity | NewEntity>(e: T, m: Mat): T {
  const r = clone(e) as any;
  const T = (p: Vec2) => matApply(m, p);
  const s = matScaleFactor(m);
  const rot = matRotation(m);
  const mirrored = matDet(m) < 0;
  switch (r.type) {
    case 'line':
      r.p1 = T(r.p1);
      r.p2 = T(r.p2);
      break;
    case 'polyline':
      r.pts = r.pts.map(T);
      if (mirrored && r.bulges) r.bulges = r.bulges.map((b: number) => -b);
      if (r.width) r.width *= s;
      break;
    case 'circle':
      r.c = T(r.c);
      r.r *= s;
      break;
    case 'arc': {
      r.c = T(r.c);
      r.r *= s;
      if (mirrored) {
        const a0 = rot - r.a1;
        const a1 = rot - r.a0;
        r.a0 = a0;
        r.a1 = a1;
      } else {
        r.a0 += rot;
        r.a1 += rot;
      }
      break;
    }
    case 'ellipse':
      r.c = T(r.c);
      r.rx *= s;
      r.ry *= s;
      if (mirrored) {
        r.rot = rot - r.rot;
        const a0 = -r.a1;
        const a1 = -r.a0;
        r.a0 = a0;
        r.a1 = a1;
      } else r.rot += rot;
      break;
    case 'text':
    case 'mtext':
      r.p = T(r.p);
      r.height *= s;
      if (r.type === 'mtext' && r.width) r.width *= s;
      r.rot = textRot(m, r.rot);
      break;
    case 'insert':
      r.p = T(r.p);
      if (mirrored) {
        r.rot = rot - r.rot;
        r.sx *= s;
        r.sy *= -s;
      } else {
        r.rot += rot;
        r.sx *= s;
        r.sy *= s;
      }
      break;
    case 'hatch':
      r.loops = r.loops.map((l: Vec2[]) => l.map(T));
      break;
    case 'wipeout':
      r.pts = r.pts.map(T);
      break;
    case 'point':
      r.p = T(r.p);
      break;
    case 'dimension':
      r.p1 = T(r.p1);
      r.p2 = T(r.p2);
      r.pos = T(r.pos);
      if (r.kind !== 'aligned' && Math.abs(Math.sin(rot * 2)) > 1e-6) r.kind = 'aligned';
      else if (r.kind !== 'aligned' && Math.abs(Math.sin(rot)) > 0.5) r.kind = r.kind === 'horizontal' ? 'vertical' : 'horizontal';
      break;
    case 'image':
      if (mirrored) {
        // the picture itself stays readable: only its place is mirrored
        const half = rotate({ x: r.w / 2, y: r.h / 2 }, r.rot);
        const c = T(add(r.p, half));
        const a = textRot(m, r.rot);
        r.rot = a;
        r.p = sub(c, rotate({ x: (r.w * s) / 2, y: (r.h * s) / 2 }, a));
      } else {
        r.p = T(r.p);
        r.rot += rot;
      }
      r.w *= s;
      r.h *= s;
      break;
  }
  return r;
}

export function translateEntity<T extends Entity | NewEntity>(e: T, d: Vec2): T {
  return transformEntity(e, matTranslate(d.x, d.y));
}

/** Insertion / reference point of an entity. */
export function basePoint(e: Entity): Vec2 {
  switch (e.type) {
    case 'line':
      return e.p1;
    case 'polyline':
      return e.pts[0] ?? { x: 0, y: 0 };
    case 'circle':
    case 'arc':
    case 'ellipse':
      return e.c;
    case 'hatch':
      return e.loops[0]?.[0] ?? { x: 0, y: 0 };
    case 'wipeout':
      return e.pts[0] ?? { x: 0, y: 0 };
    case 'dimension':
      return e.p1;
    default:
      return (e as any).p;
  }
}

/** Grip points for editing. */
export function entityGrips(e: Entity): Vec2[] {
  switch (e.type) {
    case 'line':
      return [e.p1, mid(e.p1, e.p2), e.p2];
    case 'polyline': {
      const g = [...e.pts];
      const n = e.pts.length;
      const segs = e.closed ? n : n - 1;
      for (let i = 0; i < segs; i++) {
        const a = e.pts[i];
        const b = e.pts[(i + 1) % n];
        const bu = e.bulges?.[i] ?? 0;
        if (Math.abs(bu) > 1e-9) {
          const arc = bulgeArc(a, b, bu);
          const sweep = 4 * Math.atan(bu);
          g.push(polar(arc.c, arc.a0 + sweep / 2, arc.r));
        } else g.push(mid(a, b));
      }
      return g;
    }
    case 'circle':
      return [e.c, polar(e.c, 0, e.r), polar(e.c, Math.PI / 2, e.r), polar(e.c, Math.PI, e.r), polar(e.c, -Math.PI / 2, e.r)];
    case 'arc': {
      const sw = ((e.a1 - e.a0) % TAU + TAU) % TAU || TAU;
      return [e.c, polar(e.c, e.a0, e.r), polar(e.c, e.a0 + sw / 2, e.r), polar(e.c, e.a1, e.r)];
    }
    case 'ellipse':
      return [e.c, add(e.c, rotate({ x: e.rx, y: 0 }, e.rot)), add(e.c, rotate({ x: 0, y: e.ry }, e.rot))];
    case 'text':
    case 'mtext':
    case 'insert':
    case 'point':
      return [e.p];
    case 'hatch':
      return e.loops.length === 1 ? [...e.loops[0]] : [e.loops[0]?.[0] ?? { x: 0, y: 0 }];
    case 'wipeout':
      return [...e.pts];
    case 'dimension':
      return [e.p1, e.p2, e.pos];
    case 'image':
      return [e.p, add(e.p, rotate({ x: e.w, y: e.h }, e.rot))];
  }
  return [];
}

/** Move grip `index` of entity to point p. Returns the edited copy. */
export function moveGrip(e: Entity, index: number, p: Vec2): Entity {
  const r = clone(e) as any;
  const g = entityGrips(e);
  const d = sub(p, g[index] ?? p);
  switch (r.type) {
    case 'line':
      if (index === 0) r.p1 = p;
      else if (index === 2) r.p2 = p;
      else {
        r.p1 = add(r.p1, d);
        r.p2 = add(r.p2, d);
      }
      break;
    case 'polyline': {
      const n = r.pts.length;
      if (index < n) r.pts[index] = p;
      else {
        // segment midpoint: move both ends (straight) or adjust bulge (arc)
        const i = index - n;
        const j = (i + 1) % n;
        const bu = r.bulges?.[i] ?? 0;
        if (Math.abs(bu) > 1e-9) {
          // new bulge through p: sagitta / half-chord
          const a = r.pts[i];
          const b = r.pts[j];
          const half = dist(a, b) / 2;
          const m = lerp(a, b, 0.5);
          const chordDir = sub(b, a);
          const crossv = chordDir.x * (p.y - m.y) - chordDir.y * (p.x - m.x);
          const sag = dist(p, m);
          // positive bulge (CCW) puts the arc on the right of a->b
          r.bulges[i] = half > 1e-12 ? (crossv < 0 ? 1 : -1) * (sag / half) : 0;
        } else {
          r.pts[i] = add(r.pts[i], d);
          r.pts[j] = add(r.pts[j], d);
        }
      }
      break;
    }
    case 'circle':
      if (index === 0) r.c = p;
      else r.r = dist(r.c, p);
      break;
    case 'arc': {
      if (index === 0) r.c = p;
      else if (index === 1) r.a0 = angleOf(r.c, p);
      else if (index === 3) r.a1 = angleOf(r.c, p);
      else r.r = dist(r.c, p);
      break;
    }
    case 'ellipse':
      if (index === 0) r.c = p;
      else if (index === 1) {
        r.rx = dist(r.c, p);
        r.rot = angleOf(r.c, p);
      } else r.ry = dist(r.c, p);
      break;
    case 'text':
    case 'mtext':
    case 'insert':
    case 'point':
      r.p = p;
      break;
    case 'hatch':
      if (r.loops.length === 1 && index < r.loops[0].length) r.loops[0][index] = p;
      else r.loops = r.loops.map((l: Vec2[]) => l.map((q) => add(q, d)));
      break;
    case 'wipeout':
      r.pts[index] = p;
      break;
    case 'dimension':
      if (index === 0) r.p1 = p;
      else if (index === 1) r.p2 = p;
      else r.pos = p;
      break;
    case 'image':
      if (index === 0) r.p = p;
      else {
        const local = rotate(sub(p, r.p), -r.rot);
        if (local.x > 1e-9 && local.y > 1e-9) {
          // keep aspect ratio
          const k = Math.max(local.x / r.w, local.y / r.h);
          r.w *= k;
          r.h *= k;
        }
      }
      break;
  }
  return r;
}

// ------------------------------------------------------------------ curves

export type Curve = { k: 'seg'; a: Vec2; b: Vec2 } | { k: 'arc'; c: Vec2; r: number; a0: number; a1: number; full: boolean };

/** Simple geometric curves of an entity in world space (for trim/extend/intersections). */
export function toCurves(e: Entity): Curve[] {
  switch (e.type) {
    case 'line':
      return [{ k: 'seg', a: e.p1, b: e.p2 }];
    case 'polyline': {
      const res: Curve[] = [];
      const n = e.pts.length;
      const segs = e.closed ? n : n - 1;
      for (let i = 0; i < segs; i++) {
        const a = e.pts[i];
        const b = e.pts[(i + 1) % n];
        const bu = e.bulges?.[i] ?? 0;
        if (Math.abs(bu) > 1e-9) {
          const arc = bulgeArc(a, b, bu);
          res.push(arc.ccw ? { k: 'arc', c: arc.c, r: arc.r, a0: arc.a0, a1: arc.a1, full: false } : { k: 'arc', c: arc.c, r: arc.r, a0: arc.a1, a1: arc.a0, full: false });
        } else res.push({ k: 'seg', a, b });
      }
      return res;
    }
    case 'circle':
      return [{ k: 'arc', c: e.c, r: e.r, a0: 0, a1: TAU, full: true }];
    case 'arc':
      return [{ k: 'arc', c: e.c, r: e.r, a0: e.a0, a1: e.a1, full: false }];
    case 'wipeout': {
      const n = e.pts.length;
      return e.pts.map((a, i) => ({ k: 'seg' as const, a, b: e.pts[(i + 1) % n] }));
    }
    case 'hatch':
      return e.loops.flatMap((l) => l.map((a, i) => ({ k: 'seg' as const, a, b: l[(i + 1) % l.length] })));
    case 'dimension':
      return [];
    default:
      return [];
  }
}

const TYPE_LABELS: Record<string, string> = {
  line: 'Line',
  polyline: 'Polyline',
  circle: 'Circle',
  arc: 'Arc',
  ellipse: 'Ellipse',
  text: 'Text',
  mtext: 'MText',
  insert: 'Group',
  hatch: 'Hatch',
  wipeout: 'Wipeout',
  point: 'Point',
  dimension: 'Dimension',
  image: 'Image',
};

export function entityLabel(e: Entity): string {
  if (e.type === 'polyline' && e.cloud) return 'Revision Cloud';
  if (e.type === 'insert') return `Group: ${e.block}`;
  return TYPE_LABELS[e.type] ?? e.type;
}

/** Strip id/z so the entity can be re-added as new. */
export function asNew(e: Entity): NewEntity {
  const c = clone(e) as any;
  delete c.id;
  delete c.z;
  return c;
}

/** Copies of one set of objects: grouped objects form a group of their own instead of joining the original's. */
export function regroup(): <T extends NewEntity>(e: T) => T {
  const ids = new Map<string, string>();
  return (e) => {
    const id = e.data?.['rl.id'];
    if (!id) return e;
    if (!ids.has(id)) ids.set(id, `${id}-${Date.now().toString(36)}${(++groupSeq).toString(36)}`);
    return { ...e, data: { ...e.data, 'rl.id': ids.get(id)! } };
  };
}
let groupSeq = 0;

/** Get text content for text-like entities. */
export function entityText(e: Entity): string | null {
  if (e.type === 'text' || e.type === 'mtext') return e.text;
  return null;
}
