// Moving things by dragging them: the pipes that end on a moved symbol stay connected to it.

import type { Drawing } from '../core/document';
import { translateEntity } from '../core/entity-utils';
import { type Vec2, add, dist } from '../core/geom';
import type { Entity } from '../core/types';

const EPS = 1e-6;
const flat = (a: Vec2, b: Vec2, tol: number) => Math.abs(a.y - b.y) <= tol && Math.abs(a.x - b.x) > tol;
const steep = (a: Vec2, b: Vec2, tol: number) => Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) > tol;

/**
 * A pipe whose first point goes along by d. Straight pipes stay square to the sheet: the next
 * corner slides, or the pipe gets a step half way when there is no corner to slide.
 */
export function stretchEnd(pts: Vec2[], d: Vec2, tol = EPS): Vec2[] {
  const [e, n, nn] = pts;
  const to = add(e, d);
  const h = flat(e, n, tol);
  const v = steep(e, n, tol);
  if ((!h && !v) || Math.abs(h ? d.y : d.x) <= EPS) return [to, ...pts.slice(1)];
  if (nn && (h ? steep(n, nn, tol) : flat(n, nn, tol))) return [to, h ? { x: n.x, y: to.y } : { x: to.x, y: n.y }, ...pts.slice(2)];
  const m = h ? (to.x + n.x) / 2 : (to.y + n.y) / 2;
  const step = h ? [{ x: m, y: to.y }, { x: m, y: n.y }] : [{ x: to.x, y: m }, { x: n.x, y: m }];
  return [to, ...step, ...pts.slice(1)];
}

/** The pipe e after the ends that lie on an anchor moved by d (undefined: none of them does). */
export function followPipe(e: Entity, anchors: Vec2[], d: Vec2, tol: number): Entity | undefined {
  if (e.type !== 'line' && (e.type !== 'polyline' || e.closed || e.pts.length < 2)) return;
  const pts = e.type === 'line' ? [e.p1, e.p2] : e.pts;
  const on = (p: Vec2) => anchors.some((a) => dist(a, p) <= tol);
  const first = on(pts[0]);
  const last = on(pts[pts.length - 1]);
  if (!first && !last) return;
  if (first && last) return translateEntity(e, d);
  const curved = e.type === 'polyline' && !!e.bulges?.some((b) => Math.abs(b) > EPS);
  const from = first ? pts : [...pts].reverse();
  const moved = curved ? [add(from[0], d), ...from.slice(1)] : stretchEnd(from, d, tol * 0.1);
  const next = first ? moved : moved.reverse();
  if (e.type === 'polyline') {
    const out = { ...e, pts: next };
    if (!curved) delete out.bulges;
    return out;
  }
  if (next.length === 2) return { ...e, p1: next[0], p2: next[1] };
  const { p1: _1, p2: _2, type: _t, ...rest } = e;
  return { ...rest, type: 'polyline', pts: next, closed: false } as Entity;
}

/** Everything that changes when `moving` is dragged by d. `anchors`: where pipes connect to them. */
export function movedBy(doc: Drawing, moving: Entity[], d: Vec2, anchors: Vec2[], tol: number): Entity[] {
  const ids = new Set(moving.map((e) => e.id));
  const out = moving.map((e) => translateEntity(e, d));
  if (!anchors.length) return out;
  for (const e of doc.entities.values()) {
    if (ids.has(e.id)) continue;
    const next = followPipe(e, anchors, d, tol);
    if (next) out.push(next);
  }
  return out;
}

/** Hold a drag to one direction while it goes nearly straight, or always with Shift. */
export function steady(d: Vec2, slackWorld: number, force: boolean): Vec2 {
  const ax = Math.abs(d.x);
  const ay = Math.abs(d.y);
  if (force) return ax >= ay ? { x: d.x, y: 0 } : { x: 0, y: d.y };
  if (ay <= slackWorld && ax > ay * 3) return { x: d.x, y: 0 };
  if (ax <= slackWorld && ay > ax * 3) return { x: 0, y: d.y };
  return d;
}
