import { describe, expect, it } from 'vitest';
import { matApply } from '../../src/core/geom';
import { endNear, lengthenBy, lengthenTo, lengthenToPoint } from '../../src/features/modify/geo/lengthen';
import { matchProps } from '../../src/features/modify/geo/matchprop';
import { divideLengths, measureLengths, stationsAt } from '../../src/features/modify/geo/measure';
import { overkill } from '../../src/features/modify/geo/overkill';
import { entityToPath } from '../../src/features/modify/geo/path';
import { insertVertex, removeVertex, reverseEntity, setClosed, toPolyline, toggleArrow } from '../../src/features/modify/geo/pedit';
import { stretchEntity } from '../../src/features/modify/geo/stretch';
import { alignMatrix, polarArrayMats, rectArrayMats } from '../../src/features/modify/geo/transform';
import { arc, circle, deg, expectNum, expectPt, line, pline } from './helpers';

const OK = { tol: 1e-6, combinePartial: true, combineEndToEnd: false };

describe('overkill', () => {
  it('removes exact and reversed duplicates and zero-length lines', () => {
    const a = line(0, 0, 10, 0);
    const b = line(0, 0, 10, 0);
    const c = line(10, 0, 0, 0);
    const z = line(5, 5, 5, 5);
    const r = overkill([a, b, c, z], OK);
    expect(r.duplicates).toBe(2);
    expect(r.zeroLength).toBe(1);
    expect(r.remove).not.toContain(a.id);
    expect(r.remove.length).toBe(3);
  });

  it('respects property differences unless ignored', () => {
    const a = line(0, 0, 10, 0);
    const b = line(0, 0, 10, 0, { color: '#ff0000' });
    expect(overkill([a, b], OK).remove.length).toBe(0);
    expect(overkill([a, b], { ...OK, ignore: { color: true } }).remove.length).toBe(1);
  });

  it('uses the tolerance', () => {
    const a = line(0, 0, 10, 0);
    const b = line(0.001, 0, 10, 0.001);
    expect(overkill([a, b], OK).remove.length).toBe(0);
    expect(overkill([a, b], { ...OK, tol: 0.01 }).remove.length).toBe(1);
  });

  it('merges partially overlapping collinear lines and removes contained ones', () => {
    const a = line(0, 0, 10, 0);
    const b = line(5, 0, 20, 0);
    const c = line(12, 0, 14, 0);
    const r = overkill([a, b, c], OK);
    expect(r.remove.length).toBe(2);
    expect(r.update.length).toBe(1);
    const u = r.update[0] as any;
    const xs = [u.p1.x, u.p2.x].sort((x, y) => x - y);
    expectNum(xs[0], 0);
    expectNum(xs[1], 20);
  });

  it('merges end-to-end collinear lines only when asked', () => {
    const a = line(0, 0, 10, 0);
    const b = line(10, 0, 20, 0);
    expect(overkill([a, b], OK).remove.length).toBe(0);
    const r = overkill([a, b], { ...OK, combineEndToEnd: true });
    expect(r.remove.length).toBe(1);
  });

  it('does not merge parallel but offset lines', () => {
    expect(overkill([line(0, 0, 10, 0), line(5, 1, 20, 1)], OK).remove.length).toBe(0);
  });

  it('removes duplicate circles and arcs, keeps different ones', () => {
    const r = overkill([circle(0, 0, 5), circle(0, 0, 5), circle(0, 0, 6), arc(0, 0, 5, 0, 1), arc(0, 0, 5, 0, 1)], OK);
    expect(r.duplicates).toBe(2);
  });

  it('optimizes polylines (duplicate and collinear vertices)', () => {
    const p = pline([[0, 0], [5, 0], [5, 0], [10, 0], [10, 10]]);
    const r = overkill([p], OK);
    expect(r.update.length).toBe(1);
    expect((r.update[0] as any).pts.length).toBe(3);
  });

  it('handles many objects quickly', () => {
    const ents = [];
    for (let i = 0; i < 4000; i++) ents.push(line(i, 0, i + 1, i % 7), line(i, 0, i + 1, i % 7));
    const t0 = Date.now();
    const r = overkill(ents, OK);
    expect(r.duplicates).toBe(4000);
    expect(Date.now() - t0).toBeLessThan(3000);
  });
});

describe('lengthen', () => {
  it('lines by delta and total at either end', () => {
    const l = line(0, 0, 10, 0);
    expectPt((lengthenBy(l, 'end', 5) as any).p2, 15, 0);
    expectPt((lengthenBy(l, 'start', 5) as any).p1, -5, 0);
    expectPt((lengthenTo(l, 'end', 4) as any).p2, 4, 0);
    expect(lengthenBy(l, 'end', -10)).toBeNull();
    expect(endNear(l, { x: 1, y: 0 })).toBe('start');
  });

  it('arcs keep their center and radius', () => {
    const a = arc(0, 0, 10, 0, Math.PI / 2);
    const r = lengthenBy(a, 'end', (10 * Math.PI) / 2) as any;
    expectNum(r.r, 10);
    expectNum(r.a1, Math.PI);
    const s = lengthenBy(a, 'start', (10 * Math.PI) / 4) as any;
    expectNum(s.a0, -Math.PI / 4 + 2 * Math.PI);
  });

  it('polylines change only the last (or first) segment, including bulges', () => {
    const p = pline([[0, 0], [10, 0], [10, 10]], false, [0, 0.4142135623730951, 0]);
    const r = lengthenBy(p, 'start', 2) as any;
    expectPt(r.pts[0], -2, 0);
    expect(r.pts.length).toBe(3);
    const dyn = lengthenToPoint(line(0, 0, 10, 0), 'end', { x: 30, y: 5 }) as any;
    expectPt(dyn.p2, 30, 0);
  });
});

describe('pedit / reverse', () => {
  it('converts lines and arcs to polylines', () => {
    const p = toPolyline(arc(0, 0, 1, 0, Math.PI)) as any;
    expect(p.pts.length).toBe(2);
    expectNum(p.bulges[0], 1);
  });

  it('reverse keeps geometry and flips bulges', () => {
    const p = pline([[0, 0], [10, 0], [10, 10]], false, [0.5, -0.2, 0], { arrows: { end: true } });
    const r = reverseEntity(p) as any;
    expectPt(r.pts[0], 10, 10);
    expectNum(r.bulges[0], 0.2);
    expectNum(r.bulges[1], -0.5);
    expect(r.arrows.end).toBe(true);
    const a = entityToPath(p)!;
    const b = entityToPath(r)!;
    expectPt(a.segs[0].a, b.segs[1].b.x, b.segs[1].b.y);
  });

  it('close / open, vertex insert / remove, arrows', () => {
    const p = pline([[0, 0], [10, 0], [10, 10]]) as any;
    expect(setClosed(p, true).closed).toBe(true);
    const ins = insertVertex(p, 0, { x: 5, y: -1 }) as any;
    expect(ins.pts.length).toBe(4);
    expectPt(ins.pts[1], 5, -1);
    expect((removeVertex(p, 1) as any).pts.length).toBe(2);
    expect(removeVertex(pline([[0, 0], [1, 0]]) as any, 0)).toBeNull();
    const t = toggleArrow(p, 'end');
    expect(t.arrows?.end).toBe(true);
    expect(toggleArrow(t, 'end').arrows).toBeUndefined();
  });
});

describe('divide / measure / stretch / transforms / matchprop', () => {
  it('divide and measure lengths', () => {
    expect(divideLengths(100, 4, false)).toEqual([25, 50, 75]);
    expect(divideLengths(100, 4, true)).toEqual([0, 25, 50, 75]);
    expect(measureLengths(100, 30)).toEqual([30, 60, 90]);
    expect(measureLengths(90, 30)).toEqual([30, 60, 90]);
    const st = stationsAt(entityToPath(arc(0, 0, 10, 0, Math.PI))!, [(10 * Math.PI) / 2]);
    expectPt(st[0].p, 0, 10);
    expectNum(Math.cos(st[0].ang), -1);
  });

  it('stretch moves inside vertices only', () => {
    const inside = (p: { x: number; y: number }) => p.x > 5;
    const r = stretchEntity(pline([[0, 0], [10, 0], [10, 10]]), inside, { x: 3, y: 0 }, false) as any;
    expectPt(r.pts[0], 0, 0);
    expectPt(r.pts[1], 13, 0);
    expect(stretchEntity(line(0, 0, 1, 0), inside, { x: 3, y: 0 }, false)).toBeNull();
    const a = stretchEntity(arc(10, 0, 5, 0, Math.PI), (p) => p.x > 12, { x: 2, y: 0 }, false) as any;
    expectPt({ x: a.c.x + a.r * Math.cos(a.a1), y: a.c.y + a.r * Math.sin(a.a1) }, 5, 0);
  });

  it('align / arrays', () => {
    const m = alignMatrix({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 1, y: 0 }, { x: 10, y: 12 }, true);
    expectPt(matApply(m, { x: 1, y: 0 }), 10, 12);
    const m2 = alignMatrix({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 1, y: 0 }, { x: 10, y: 12 }, false);
    expectPt(matApply(m2, { x: 1, y: 0 }), 10, 11);
    expect(rectArrayMats(2, 3, 10, 20).length).toBe(5); // excludes the original
    const pm = polarArrayMats({ x: 0, y: 0 }, 4, deg(360), true, { x: 10, y: 0 });
    expect(pm.length).toBe(3);
    expectPt(matApply(pm[0], { x: 10, y: 0 }), 0, 10);
  });

  it('matchprop copies layer, color and polyline arrows', () => {
    const src = pline([[0, 0], [1, 0]], false, undefined, { layer: 'P', color: '#ff0000', width: 0.5, arrows: { end: true } });
    const dst = pline([[0, 5], [1, 5]]);
    const r = matchProps(src, dst) as any;
    expect(r.layer).toBe('P');
    expect(r.color).toBe('#ff0000');
    expect(r.arrows?.end).toBe(true);
    expect(r.id).toBe(dst.id);
  });
});
