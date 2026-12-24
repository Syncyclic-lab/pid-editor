// Handles around a single symbol or text: a corner makes it bigger or smaller (the opposite corner
// stays, or the middle of centered text), the round one above turns it.

import { transformEntity } from '../core/entity-utils';
import { type BBox, type Vec2, angleOf, dist, matMul, matRotate, matScale, matTranslate } from '../core/geom';
import type { Entity } from '../core/types';
import type { Grip } from '../render/renderer';

const SQUARE = Math.PI / 2;

/** Turned by a within 5 degrees of a quarter turn becomes that quarter turn. */
export function squareTurn(a: number): number {
  const q = Math.round(a / SQUARE) * SQUARE;
  return Math.abs(a - q) < Math.PI / 36 ? q : a;
}

const about = (c: Vec2, m: ReturnType<typeof matRotate>) => matMul(matTranslate(c.x, c.y), matMul(m, matTranslate(-c.x, -c.y)));

export function scaleAbout(e: Entity, fixed: Vec2, k: number): Entity {
  return transformEntity(e, about(fixed, matScale(k, k)));
}

export function turnAbout(e: Entity, c: Vec2, a: number): Entity {
  return transformEntity(e, about(c, matRotate(a)));
}

/** What a symbol turns about: its own base point; anything else turns about its middle. */
export function pivotOf(e: Entity, b: BBox): Vec2 {
  return e.type === 'insert' ? e.p : { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
}

/** Text that is held by its middle is sized about it, so that it stays centered. */
const centered = (e: Entity) => (e.type === 'text' && e.align === 'center' && e.valign === 'middle') || (e.type === 'mtext' && e.attach === 5);

/** `gap`: px between the object and its handles. */
export function boxGrips(e: Entity, b: BBox, gap = 9): Grip[] {
  const corners: Vec2[] = [
    { x: b.minX, y: b.minY },
    { x: b.maxX, y: b.minY },
    { x: b.maxX, y: b.maxY },
    { x: b.minX, y: b.maxY },
  ];
  const size = dist(corners[0], corners[2]);
  if (!(size > 0)) return [];
  const out: Grip[] = corners.map((p, i) => {
    const fixed = centered(e) && 'p' in e ? (e.p as Vec2) : corners[(i + 2) % 4];
    const diag = { x: p.x - fixed.x, y: p.y - fixed.y };
    const len2 = diag.x * diag.x + diag.y * diag.y;
    return {
      id: e.id,
      index: i,
      p,
      dx: p.x === b.minX ? -gap : gap,
      dy: p.y === b.minY ? gap : -gap,
      cursor: i % 2 ? 'nwse-resize' : 'nesw-resize',
      hint: 'Drag to change the size',
      edit: (q: Vec2) => scaleAbout(e, fixed, Math.max(0.05, ((q.x - fixed.x) * diag.x + (q.y - fixed.y) * diag.y) / len2)),
    };
  });
  const top = { x: (b.minX + b.maxX) / 2, y: b.maxY };
  const c = pivotOf(e, b);
  out.push({ id: e.id, index: 4, p: top, dy: -25 - gap, turns: true, cursor: 'grab', hint: 'Drag around to turn it', edit: (q) => turnAbout(e, c, dist(q, c) > 0 ? squareTurn(angleOf(c, q) - SQUARE) : 0) });
  return out;
}
