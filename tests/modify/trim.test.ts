import { describe, expect, it } from 'vitest';
import { toCurves } from '../../src/core/entity-utils';
import { entityToPath, pathLength, pathPoint } from '../../src/features/modify/geo/path';
import { breakAtPoint, breakEntity, extendEntity, trimAtPoint, trimByFence, trimByWindow } from '../../src/features/modify/geo/trim';
import { arc, circle, expectNum, expectPt, line, pline } from './helpers';

const edgesOf = (...es: any[]) => es.flatMap((e) => toCurves(e));

describe('trim', () => {
  it('trims the picked middle piece of a line between two edges', () => {
    const l = line(0, 0, 100, 0);
    const r = trimAtPoint(l, edgesOf(line(30, -10, 30, 10), line(60, -10, 60, 10)), { x: 45, y: 1 })!;
    expect(r.result.length).toBe(2);
    const [a, b] = r.result as any[];
    expectPt(a.p1, 0, 0);
    expectPt(a.p2, 30, 0);
    expectPt(b.p1, 60, 0);
    expectPt(b.p2, 100, 0);
    expect(r.removed.length).toBe(1);
  });

  it('trims an end piece', () => {
    const l = line(0, 0, 100, 0, { color: '#ff0000' });
    const r = trimAtPoint(l, edgesOf(line(30, -10, 30, 10)), { x: 10, y: 0 })!;
    expect(r.result.length).toBe(1);
    const a = r.result[0] as any;
    expectPt(a.p1, 30, 0);
    expectPt(a.p2, 100, 0);
    expect(a.color).toBe('#ff0000');
    expect(a.id).toBeUndefined();
  });

  it('returns null without cuts, deletes in quick mode', () => {
    const l = line(0, 0, 100, 0);
    expect(trimAtPoint(l, edgesOf(line(200, -10, 200, 10)), { x: 10, y: 0 })).toBeNull();
    const r = trimAtPoint(l, [], { x: 10, y: 0 }, { deleteIfNoCuts: true })!;
    expect(r.result).toEqual([]);
  });

  it('ignores edges touching only at the endpoints', () => {
    const l = line(0, 0, 100, 0);
    expect(trimAtPoint(l, edgesOf(line(100, 0, 100, 50), line(0, 0, 0, 50)), { x: 50, y: 0 })).toBeNull();
  });

  it('cuts at T-junctions (edge endpoint on the object)', () => {
    const l = line(0, 0, 100, 0);
    const r = trimAtPoint(l, edgesOf(line(40, 0, 40, 50)), { x: 80, y: 0 })!;
    expect(r.result.length).toBe(1);
    expectPt((r.result[0] as any).p2, 40, 0);
  });

  it('turns a trimmed circle into an arc (the picked side is removed)', () => {
    const c = circle(0, 0, 10);
    const r = trimAtPoint(c, edgesOf(line(-20, 0, 20, 0)), { x: 0, y: 10 })!;
    expect(r.result.length).toBe(1);
    const a = r.result[0] as any;
    expect(a.type).toBe('arc');
    // the lower half remains: CCW from 180deg to 360deg
    expectNum(Math.cos(a.a0), -1);
    expectNum(Math.cos(a.a1), 1);
    const mid = (a.a0 + ((a.a1 - a.a0 + 2 * Math.PI) % (2 * Math.PI)) / 2) % (2 * Math.PI);
    expectNum(Math.sin(mid), -1);
  });

  it('trims an arc', () => {
    const a = arc(0, 0, 10, 0, Math.PI); // upper half
    const r = trimAtPoint(a, edgesOf(line(0, 0, 0, 20)), { x: 7, y: 7 })!;
    const res = r.result[0] as any;
    expect(res.type).toBe('arc');
    expectNum(res.a0, Math.PI / 2);
    expectNum(res.a1, Math.PI);
  });

  it('splits an open polyline into pieces including bulge segments', () => {
    const pl = pline([[0, 0], [10, 0], [20, 0]], false, [0, 1, 0], { arrows: { end: true, start: true } }); // semicircle below between 10 and 20
    const r = trimAtPoint(pl, edgesOf(line(15, 0, 15, -20)), { x: 18, y: -4 })!;
    expect(r.result.length).toBe(1);
    const p = r.result[0] as any;
    expect(p.type).toBe('polyline');
    expect(p.pts.length).toBe(3);
    expectPt(p.pts[2], 15, -5);
    expectNum(p.bulges[1], Math.tan(Math.PI / 8)); // quarter arc
    expect(p.arrows).toEqual({ start: true, end: false });
  });

  it('removes a middle piece of a polyline and keeps both sides', () => {
    const pl = pline([[0, 0], [100, 0], [100, 100]]);
    const r = trimAtPoint(pl, edgesOf(line(50, -10, 50, 10), line(90, 50, 110, 50)), { x: 99, y: 1 })!;
    expect(r.result.length).toBe(2);
    const [a, b] = r.result as any[];
    expect(a.pts.length).toBe(2);
    expectPt(a.pts[1], 50, 0);
    expectPt(b.pts[0], 100, 50);
  });

  it('trims a closed polyline into one open polyline', () => {
    const pl = pline([[0, 0], [10, 0], [10, 10], [0, 10]], true);
    const r = trimAtPoint(pl, edgesOf(line(5, -5, 5, 5)), { x: 7, y: 0 }) as any;
    // only one cut on a closed path -> nothing
    expect(r).toBeNull();
    const r2 = trimAtPoint(pl, edgesOf(line(5, -5, 5, 15)), { x: 10, y: 5 })!;
    expect(r2.result.length).toBe(1);
    const p = r2.result[0] as any;
    expect(p.closed).toBe(false);
    expectNum(pathLength(entityToPath(p)!), 20);
  });

  it('fence trims every crossed piece', () => {
    const l = line(0, 0, 100, 0);
    const edges = edgesOf(line(20, -10, 20, 10), line(40, -10, 40, 10), line(60, -10, 60, 10));
    const r = trimByFence(l, edges, [
      { x: 30, y: 5 },
      { x: 30, y: -5 },
      { x: 50, y: -5 },
      { x: 50, y: 5 },
    ])!;
    expect(r.result.length).toBe(2);
    expectPt((r.result[0] as any).p2, 20, 0);
    expectPt((r.result[1] as any).p1, 60, 0);
  });

  it('crossing window trims pieces inside the box', () => {
    const l = line(0, 0, 100, 0);
    const r = trimByWindow(l, edgesOf(line(20, -10, 20, 10), line(40, -10, 40, 10)), { minX: 25, minY: -2, maxX: 35, maxY: 2 })!;
    expect(r.result.length).toBe(2);
  });
});

describe('extend', () => {
  it('extends the end of a line nearest the pick to the nearest boundary', () => {
    const l = line(0, 0, 10, 0);
    const r = extendEntity(l, edgesOf(line(30, -5, 30, 5), line(20, -5, 20, 5)), { x: 9, y: 0 })!;
    expectPt((r.entity as any).p2, 20, 0);
    expectPt((r.entity as any).p1, 0, 0);
    expect(r.end).toBe('end');
  });

  it('extends the start when picked near the start', () => {
    const l = line(10, 0, 20, 0);
    const r = extendEntity(l, edgesOf(line(0, -5, 0, 5)), { x: 11, y: 0 })!;
    expectPt((r.entity as any).p1, 0, 0);
    expectPt((r.entity as any).p2, 20, 0);
  });

  it('extends to circles and returns null without boundary', () => {
    const l = line(0, 0, 10, 0);
    const r = extendEntity(l, edgesOf(circle(30, 0, 5)), { x: 9, y: 0 })!;
    expectPt((r.entity as any).p2, 25, 0);
    expect(extendEntity(l, edgesOf(line(0, 10, 10, 10)), { x: 9, y: 0 })).toBeNull();
  });

  it('extends an arc along its circle', () => {
    const a = arc(0, 0, 10, 0, Math.PI / 4);
    const r = extendEntity(a, edgesOf(line(0, 0, 0, 20)), { x: 7.07, y: 7.07 })!;
    expectNum((r.entity as any).a1, Math.PI / 2);
    expectNum((r.entity as any).a0, 0);
  });

  it('extends the end segment of a polyline (straight and bulge)', () => {
    const pl = pline([[0, 0], [10, 0], [10, 10]]);
    const r = extendEntity(pl, edgesOf(line(-5, 30, 20, 30)), { x: 10, y: 9 })!;
    expectPt((r.entity as any).pts[2], 10, 30);
    // bulge end segment: CCW quarter arc (0,0)->(10,10) about (0,10); extending it meets y=15 at 30deg
    const pa = pline([[0, 0], [10, 10]], false, [Math.tan(Math.PI / 8), 0]);
    const r2 = extendEntity(pa, edgesOf(line(-50, 15, 50, 15)), { x: 10, y: 10 })!;
    const p2 = entityToPath(r2.entity)!;
    expectPt(pathPoint(p2, 1), 10 * Math.cos(Math.PI / 6), 15);
    expectNum((r2.entity as any).bulges[0], Math.tan((Math.PI / 2 + Math.PI / 6) / 4));
  });
});

describe('break', () => {
  it('breaks a line between two points', () => {
    const r = breakEntity(line(0, 0, 100, 0), { x: 30, y: 1 }, { x: 70, y: -1 })!;
    expect(r.length).toBe(2);
    expectPt((r[0] as any).p2, 30, 0);
    expectPt((r[1] as any).p1, 70, 0);
  });

  it('breaks a circle CCW from first to second point into an arc', () => {
    const r = breakEntity(circle(0, 0, 10), { x: 10, y: 0 }, { x: 0, y: 10 })!;
    expect(r.length).toBe(1);
    const a = r[0] as any;
    expect(a.type).toBe('arc');
    expectNum(a.a0, Math.PI / 2);
    expectNum(((a.a1 % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI), 0, 1e-6);
  });

  it('break at point splits a polyline keeping arrows on the right pieces', () => {
    const pl = pline([[0, 0], [10, 0], [20, 0]], false, undefined, { arrows: { start: true, end: true, mid: true } });
    const r = breakAtPoint(pl, { x: 5, y: 0 })!;
    expect(r.length).toBe(2);
    expect((r[0] as any).arrows).toEqual({ start: true, end: false, mid: true });
    expect((r[1] as any).arrows).toEqual({ start: false, end: true, mid: true });
    expectPt((r[1] as any).pts[0], 5, 0);
  });

  it('break at an endpoint does nothing; circles cannot break at one point', () => {
    expect(breakAtPoint(line(0, 0, 10, 0), { x: 0, y: 0 })).toBeNull();
    expect(breakAtPoint(circle(0, 0, 5), { x: 5, y: 0 })).toBeNull();
  });

  it('opens a closed polyline at a point', () => {
    const pl = pline([[0, 0], [10, 0], [10, 10], [0, 10]], true);
    const r = breakAtPoint(pl, { x: 10, y: 5 })!;
    expect(r.length).toBe(1);
    const p = r[0] as any;
    expect(p.closed).toBe(false);
    expectPt(p.pts[0], 10, 5);
    expectPt(p.pts[p.pts.length - 1], 10, 5);
    expectNum(pathLength(entityToPath(p)!), 40);
  });
});
