import { describe, expect, it } from 'vitest';
import { dist } from '../../src/core/geom';
import { cornerChamfer, cornerFillet, cornersAll, isCornerError } from '../../src/features/modify/geo/fillet';
import { A, L, entityToPath, pathLength } from '../../src/features/modify/geo/path';
import { expectNum, expectPt, pline } from './helpers';

const P = (x: number, y: number) => ({ x, y });

describe('fillet lines', () => {
  it('radius 0 extends both lines to the corner', () => {
    const r = cornerFillet(L(P(0, 0), P(8, 0)), P(2, 0), L(P(10, 2), P(10, 10)), P(10, 8), 0);
    if (isCornerError(r)) throw new Error(r.error);
    expectPt(r.s1!.a, 0, 0);
    expectPt(r.s1!.b, 10, 0);
    expectPt(r.s2!.a, 10, 0);
    expectPt(r.s2!.b, 10, 10);
    expect(r.conn).toBeNull();
  });

  it('radius 0 trims crossing lines keeping the picked sides', () => {
    const r = cornerFillet(L(P(0, 5), P(20, 5)), P(2, 5), L(P(10, 0), P(10, 20)), P(10, 18), 0);
    if (isCornerError(r)) throw new Error(r.error);
    expectPt(r.s1!.a, 0, 5);
    expectPt(r.s1!.b, 10, 5);
    expectPt(r.s2!.a, 10, 5);
    expectPt(r.s2!.b, 10, 20);
  });

  it('radius > 0 adds a tangent arc in the picked quadrant', () => {
    const r = cornerFillet(L(P(0, 0), P(20, 0)), P(2, 0), L(P(10, -10), P(10, 10)), P(10, 8), 3);
    if (isCornerError(r)) throw new Error(r.error);
    expectPt(r.T1, 7, 0);
    expectPt(r.T2, 10, 3);
    const arc = r.conn as any;
    expect(arc.k).toBe('A');
    expectPt(arc.c, 7, 3);
    expectNum(arc.r, 3);
    expectNum(Math.abs(arc.sw), Math.PI / 2);
    expectPt(r.s1!.b, 7, 0);
    expectPt(r.s2!.a, 10, 3);
    expectPt(r.s2!.b, 10, 10);
  });

  it('works for non-perpendicular lines (tangent distance R/tan(theta/2))', () => {
    const r = cornerFillet(L(P(0, 0), P(10, 0)), P(1, 0), L(P(10, 0), P(20, 10)), P(19, 9), 2);
    if (isCornerError(r)) throw new Error(r.error);
    // interior angle 135deg -> tangent distance = R / tan(67.5deg)
    const td = 2 / Math.tan((135 / 2) * (Math.PI / 180));
    expectNum(dist(r.T1, P(10, 0)), td);
    expectNum(dist(r.T2, P(10, 0)), td);
    const c = (r.conn as any).c;
    expectNum(dist(c, r.T1), 2);
    expectNum(dist(c, r.T2), 2);
  });

  it('reports radius too large', () => {
    const r = cornerFillet(L(P(0, 0), P(10, 0)), P(1, 0), L(P(10, 0), P(10, 1)), P(10, 1), 5);
    expect(isCornerError(r)).toBe(true);
  });

  it('parallel lines get a semicircle at the picked end', () => {
    const r = cornerFillet(L(P(0, 0), P(10, 0)), P(9, 0), L(P(-5, 4), P(20, 4)), P(15, 4), 1);
    if (isCornerError(r)) throw new Error(r.error);
    const a = r.conn as any;
    expectNum(a.r, 2);
    expectPt(a.c, 10, 2);
    expectNum(Math.abs(a.sw), Math.PI);
    // bulges outwards (+x side)
    expect(a.c.x + a.r * Math.cos(a.a0 + a.sw / 2)).toBeGreaterThan(11.9);
    expectPt(r.s2!.a, -5, 4);
    expectPt(r.s2!.b, 10, 4);
  });

  it('fillets a line and an arc', () => {
    // horizontal line y=0, arc centred (0,10) r=5 (lower half)
    const arc = A(P(0, 10), 5, Math.PI, Math.PI); // CCW from 180 to 360
    // gap between line and arc is 5: radius 2 cannot bridge it
    expect(isCornerError(cornerFillet(L(P(-20, 0), P(20, 0)), P(-15, 0), arc, P(-4, 7), 2))).toBe(true);
    const r = cornerFillet(L(P(-20, 0), P(20, 0)), P(-15, 0), arc, P(-4, 7), 3);
    if (isCornerError(r)) throw new Error(r.error);
    const c = (r.conn as any).c;
    // centre is R above the line and R + 5 from the arc centre (external tangency)
    expectNum(c.y, 3);
    expectNum(dist(c, P(0, 10)), 8);
    expectNum(c.x, -Math.sqrt(15));
    expectNum(dist(r.T2, P(0, 10)), 5);
    expectPt(r.T1, -Math.sqrt(15), 0);
    // line keeps its left (picked) part; the arc keeps the picked part, 180deg up to the tangent point
    expectPt(r.s1!.a, -20, 0);
    expectPt(r.s1!.b, -Math.sqrt(15), 0);
    expectPt(r.s2!.a, -5, 10);
    expectPt(r.s2!.b, r.T2.x, r.T2.y);
    // picking the other side of the arc keeps 241deg..360deg instead
    const r2 = cornerFillet(L(P(-20, 0), P(20, 0)), P(-15, 0), arc, P(4, 7), 3);
    if (isCornerError(r2)) throw new Error(r2.error);
    expectPt(r2.s2!.b, 5, 10);
  });

  it('fillet keeps the direction of the segments', () => {
    const r = cornerFillet(L(P(20, 0), P(0, 0)), P(18, 0), L(P(0, 0), P(0, 20)), P(0, 18), 2);
    if (isCornerError(r)) throw new Error(r.error);
    expectPt(r.s1!.a, 20, 0);
    expectPt(r.s1!.b, 2, 0);
    expect(r.keep1).toBe('a');
    expect(r.keep2).toBe('b');
  });
});

describe('chamfer', () => {
  it('chamfers by two distances', () => {
    const r = cornerChamfer(L(P(0, 0), P(10, 0)), P(1, 0), L(P(10, 0), P(10, 10)), P(10, 9), { method: 'distance', d1: 2, d2: 3 });
    if (isCornerError(r)) throw new Error(r.error);
    expectPt(r.T1, 8, 0);
    expectPt(r.T2, 10, 3);
    expectPt(r.conn!.a, 8, 0);
    expectPt(r.conn!.b, 10, 3);
  });

  it('chamfers by distance and angle', () => {
    const r = cornerChamfer(L(P(0, 0), P(10, 0)), P(1, 0), L(P(10, 0), P(10, 10)), P(10, 9), { method: 'angle', d1: 2, angle: Math.PI / 4 });
    if (isCornerError(r)) throw new Error(r.error);
    expectPt(r.T2, 10, 2);
  });

  it('refuses parallel lines and arcs', () => {
    expect(isCornerError(cornerChamfer(L(P(0, 0), P(10, 0)), P(1, 0), L(P(0, 2), P(10, 2)), P(1, 2), { method: 'distance', d1: 1, d2: 1 }))).toBe(true);
    expect(isCornerError(cornerChamfer(L(P(0, 0), P(10, 0)), P(1, 0), A(P(0, 0), 5, 0, 1), P(1, 2), { method: 'distance', d1: 1, d2: 1 }))).toBe(true);
  });
});

describe('polyline vertices', () => {
  it('fillets all corners of a closed rectangle', () => {
    const path = entityToPath(pline([[0, 0], [20, 0], [20, 10], [0, 10]], true))!;
    const r = cornersAll(path, { kind: 'fillet', R: 2 });
    expect(r.done).toBe(4);
    expect(r.segs.length).toBe(8);
    // perimeter: straight parts shortened by 4*2 each pair, plus a full circle of r=2
    const len = r.segs.reduce((a, s) => a + (s.k === 'L' ? dist(s.a, s.b) : s.r * Math.abs(s.sw)), 0);
    expectNum(len, 60 - 16 + 2 * Math.PI * 2);
    // connected chain
    for (let i = 0; i < r.segs.length; i++) expectPt(r.segs[i].b, r.segs[(i + 1) % r.segs.length].a.x, r.segs[(i + 1) % r.segs.length].a.y);
  });

  it('skips corners whose segments are too short', () => {
    const path = entityToPath(pline([[0, 0], [20, 0], [20, 1], [40, 1]]))!;
    const r = cornersAll(path, { kind: 'fillet', R: 5 });
    expect(r.done).toBe(0);
    expect(r.tooShort).toBeGreaterThan(0);
    const r2 = cornersAll(path, { kind: 'fillet', R: 0.4 });
    expect(r2.done).toBe(2);
  });

  it('chamfers all corners of an open polyline', () => {
    const path = entityToPath(pline([[0, 0], [10, 0], [10, 10], [20, 10]]))!;
    const r = cornersAll(path, { kind: 'chamfer', spec: { method: 'distance', d1: 1, d2: 1 } });
    expect(r.done).toBe(2);
    expect(r.segs.length).toBe(5);
    expectNum(
      r.segs.reduce((a, s) => a + dist(s.a, s.b), 0),
      pathLength(path) - 4 + 2 * Math.SQRT2,
    );
  });
});
