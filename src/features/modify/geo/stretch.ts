// STRETCH: move the vertices / definition points inside a crossing window or polygon.

import { translateEntity } from '../../../core/entity-utils';
import { type Vec2, add, angleOf, arcSweep, bulgeArc, dist, polar } from '../../../core/geom';
import type { Entity } from '../../../core/types';

/**
 * Stretch one entity.
 * @param inside   point-in-window test
 * @param d        displacement
 * @param enclosed the whole entity lies inside the window (it is simply moved)
 * Returns the edited entity (same id) or null when it is not affected.
 */
export function stretchEntity(e: Entity, inside: (p: Vec2) => boolean, d: Vec2, enclosed: boolean): Entity | null {
  if (enclosed) return translateEntity(e, d);
  const mv = (p: Vec2) => (inside(p) ? add(p, d) : p);
  switch (e.type) {
    case 'line': {
      const a = inside(e.p1);
      const b = inside(e.p2);
      if (!a && !b) return null;
      return { ...e, p1: mv(e.p1), p2: mv(e.p2) };
    }
    case 'polyline': {
      if (!e.pts.some(inside)) return null;
      return { ...e, pts: e.pts.map(mv) };
    }
    case 'wipeout': {
      if (!e.pts.some(inside)) return null;
      return { ...e, pts: e.pts.map(mv) };
    }
    case 'hatch': {
      if (!e.loops.some((l) => l.some(inside))) return null;
      return { ...e, loops: e.loops.map((l) => l.map(mv)) };
    }
    case 'arc': {
      const s = polar(e.c, e.a0, e.r);
      const t = polar(e.c, e.a1, e.r);
      const a = inside(s);
      const b = inside(t);
      if (!a && !b) return null;
      if (a && b) return translateEntity(e, d);
      // keep the arc's height (sagitta) while one end moves
      const sweep = arcSweep(e.a0, e.a1);
      const chord = dist(s, t);
      if (chord < 1e-12) return null;
      const sag = (chord / 2) * Math.tan(sweep / 4);
      const s2 = mv(s);
      const t2 = mv(t);
      const c2 = dist(s2, t2);
      if (c2 < 1e-12) return null;
      const bulge = (2 * sag) / c2;
      const arc = bulgeArc(s2, t2, bulge);
      return { ...e, c: arc.c, r: arc.r, a0: angleOf(arc.c, s2), a1: angleOf(arc.c, t2) };
    }
    case 'circle':
    case 'ellipse':
      return inside(e.c) ? translateEntity(e, d) : null;
    case 'text':
    case 'mtext':
    case 'insert':
    case 'point':
      return inside(e.p) ? translateEntity(e, d) : null;
    case 'dimension': {
      if (!inside(e.p1) && !inside(e.p2) && !inside(e.pos)) return null;
      return { ...e, p1: mv(e.p1), p2: mv(e.p2), pos: mv(e.pos) };
    }
    case 'image':
      return null;
  }
  return null;
}
