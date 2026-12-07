import { expect } from 'vitest';
import type { Vec2 } from '../../src/core/geom';
import type { Entity } from '../../src/core/types';

let n = 0;
export const id = () => 'T' + ++n;

export const line = (x1: number, y1: number, x2: number, y2: number, extra: any = {}): Entity => ({ id: id(), type: 'line', layer: '0', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 }, ...extra });
export const circle = (x: number, y: number, r: number, extra: any = {}): Entity => ({ id: id(), type: 'circle', layer: '0', c: { x, y }, r, ...extra });
export const arc = (x: number, y: number, r: number, a0: number, a1: number, extra: any = {}): Entity => ({ id: id(), type: 'arc', layer: '0', c: { x, y }, r, a0, a1, ...extra });
export const pline = (pts: [number, number][], closed = false, bulges?: number[], extra: any = {}): Entity => ({
  id: id(),
  type: 'polyline',
  layer: '0',
  pts: pts.map(([x, y]) => ({ x, y })),
  closed,
  ...(bulges ? { bulges } : {}),
  ...extra,
});

export const deg = (d: number) => (d * Math.PI) / 180;

export function expectPt(p: Vec2, x: number, y: number, eps = 1e-6) {
  expect(Math.abs(p.x - x), `x ${p.x} vs ${x}`).toBeLessThan(eps);
  expect(Math.abs(p.y - y), `y ${p.y} vs ${y}`).toBeLessThan(eps);
}

export function expectNum(a: number, b: number, eps = 1e-6) {
  expect(Math.abs(a - b), `${a} vs ${b}`).toBeLessThan(eps);
}
