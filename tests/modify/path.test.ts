import { describe, expect, it } from 'vitest';
import { toCurves } from '../../src/core/entity-utils';
import {
  closestParam,
  entityToPath,
  fromBulge,
  lengthAt,
  paramAtLength,
  pathHits,
  pathLength,
  pathPoint,
  pathSub,
  reversePath,
  segsToEntity,
  segsToPolyData,
  sideOf,
} from '../../src/features/modify/geo/path';
import { arc, circle, expectNum, expectPt, line, pline } from './helpers';

describe('path basics', () => {
  it('converts a bulge to an arc segment with the right sweep and midpoint', () => {
    const s = fromBulge({ x: 0, y: 0 }, { x: 10, y: 0 }, 1); // CCW semicircle, centre (5,0)
    expect(s.k).toBe('A');
    if (s.k !== 'A') return;
    expectNum(s.r, 5);
    expectPt(s.c, 5, 0);
    expectNum(s.sw, Math.PI);
    // CCW from (0,0) to (10,0) about (5,0) goes through (5,-5)
    const p = entityToPath(pline([[0, 0], [10, 0]], false, [1, 0]))!;
    expectPt(pathPoint(p, 0.5), 5, -5);
  });

  it('negative bulge runs clockwise', () => {
    const p = entityToPath(pline([[0, 0], [10, 0]], false, [-1, 0]))!;
    expectPt(pathPoint(p, 0.5), 5, 5);
  });

  it('lengths and params round trip on a mixed polyline', () => {
    const p = entityToPath(pline([[0, 0], [10, 0], [20, 0]], false, [0, 1, 0]))!;
    const L = pathLength(p);
    expectNum(L, 10 + 5 * Math.PI);
    for (const s of [0, 3, 10, 12, L]) expectNum(lengthAt(p, paramAtLength(p, s)), s);
  });

  it('closest param and side for polylines (incl. vertex bisector rule)', () => {
    const p = entityToPath(pline([[0, 0], [10, 0], [10, 10]]))!;
    const c = closestParam(p, { x: 5, y: 3 });
    expectNum(c.T, 0.5);
    expectNum(c.d, 3);
    expect(sideOf(p, { x: 5, y: 3 })).toBe(1); // left of travel
    expect(sideOf(p, { x: 5, y: -3 })).toBe(-1);
    // outside the corner (11,-1) is right side; inside (9,1) left side
    expect(sideOf(p, { x: 11, y: -1 })).toBe(-1);
    expect(sideOf(p, { x: 9, y: 1 })).toBe(1);
  });

  it('reverses a path keeping geometry', () => {
    const p = entityToPath(pline([[0, 0], [10, 0], [10, 10]], false, [0.5, 0, 0]))!;
    const r = reversePath(p);
    expectPt(r.segs[0].a, 10, 10);
    expectPt(r.segs[1].b, 0, 0);
    expectPt(pathPoint(r, 1.5), pathPoint(p, 0.5).x, pathPoint(p, 0.5).y);
  });

  it('pathSub wraps on closed paths', () => {
    const p = entityToPath(pline([[0, 0], [10, 0], [10, 10], [0, 10]], true))!;
    const segs = pathSub(p, 3.5, 4.5);
    expect(segs.length).toBe(2);
    expectPt(segs[0].a, 0, 5);
    expectPt(segs[1].b, 5, 0);
  });

  it('polyline data and entity round trip preserves bulges', () => {
    const src = pline([[0, 0], [10, 0], [10, 10]], false, [0.3, -0.7, 0]);
    const p = entityToPath(src)!;
    const d = segsToPolyData(p.segs, false);
    expect(d.pts.length).toBe(3);
    expectNum(d.bulges[0], 0.3);
    expectNum(d.bulges[1], -0.7);
    const e = segsToEntity(p.segs, src) as any;
    expect(e.type).toBe('polyline');
    expectNum(e.bulges[1], -0.7);
  });

  it('segsToEntity turns arc pieces of a circle into an arc (or circle when full)', () => {
    const c = circle(0, 0, 5);
    const p = entityToPath(c)!;
    const e = segsToEntity(pathSub(p, 0.75, 1.25), c) as any; // wraps across angle 0
    expect(e.type).toBe('arc');
    expectNum(((e.a1 - e.a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI), Math.PI);
    expectNum(e.a0, 1.5 * Math.PI);
  });
});

describe('intersections', () => {
  it('finds line hits on lines, arcs and circles', () => {
    const p = entityToPath(line(0, 0, 10, 0))!;
    const hits = pathHits(p, [...toCurves(line(3, -5, 3, 5)), ...toCurves(circle(7, 0, 1))]);
    expect(hits.map((t) => +t.toFixed(6))).toEqual([0.3, 0.6, 0.8]);
  });

  it('respects arc extents', () => {
    const p = entityToPath(line(-10, 0, 10, 0))!;
    // upper half arc only touches y=0 at its ends (-5,0) and (5,0)
    const hits = pathHits(p, toCurves(arc(0, 0, 5, 0, Math.PI)));
    expect(hits.length).toBe(2);
    const p2 = entityToPath(line(-10, 1, 10, 1))!;
    expect(pathHits(p2, toCurves(arc(0, 0, 5, Math.PI, 2 * Math.PI))).length).toBe(0);
  });

  it('finds hits on bulge segments', () => {
    const p = entityToPath(pline([[0, 0], [10, 0]], false, [1, 0]))!; // semicircle below
    const hits = pathHits(p, toCurves(line(5, 0, 5, -10)));
    expect(hits.length).toBe(1);
    expectPt(pathPoint(p, hits[0]), 5, -5);
  });
});
