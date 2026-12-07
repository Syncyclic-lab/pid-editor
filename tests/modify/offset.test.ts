import { describe, expect, it } from 'vitest';
import { entityToPath, pathLength, pathPoint } from '../../src/features/modify/geo/path';
import { distanceTo, offsetEntity } from '../../src/features/modify/geo/offset';
import { arc, circle, expectNum, expectPt, line, pline } from './helpers';

describe('offset', () => {
  it('offsets a line to the picked side', () => {
    const r = offsetEntity(line(0, 0, 10, 0, { layer: 'P' }), 2, { x: 5, y: -7 })!;
    const l = r[0] as any;
    expectPt(l.p1, 0, -2);
    expectPt(l.p2, 10, -2);
    expect(l.layer).toBe('P');
    expect(l.id).toBeUndefined();
  });

  it('offsets circles and arcs inwards / outwards and refuses collapse', () => {
    expectNum((offsetEntity(circle(0, 0, 10), 3, { x: 1, y: 0 })![0] as any).r, 7);
    expectNum((offsetEntity(circle(0, 0, 10), 3, { x: 20, y: 0 })![0] as any).r, 13);
    expect(offsetEntity(circle(0, 0, 10), 10, { x: 1, y: 0 })).toBeNull();
    const a = offsetEntity(arc(0, 0, 10, 0, Math.PI / 2), 2, { x: 30, y: 30 })![0] as any;
    expectNum(a.r, 12);
    expectNum(a.a1, Math.PI / 2);
  });

  it('mitres straight polyline corners (open)', () => {
    const pl = pline([[0, 0], [10, 0], [10, 10]]);
    const r = offsetEntity(pl, 1, { x: 5, y: -5 })![0] as any; // right side = outside of the left turn
    expect(r.pts.length).toBe(3);
    expectPt(r.pts[0], 0, -1);
    expectPt(r.pts[1], 11, -1);
    expectPt(r.pts[2], 11, 10);
    const inner = offsetEntity(pl, 1, { x: 5, y: 3 })![0] as any;
    expectPt(inner.pts[1], 9, 1);
  });

  it('offsets a closed rectangle inwards and outwards', () => {
    const sq = pline([[0, 0], [10, 0], [10, 10], [0, 10]], true);
    const out = offsetEntity(sq, 2, { x: 20, y: 5 })![0] as any;
    expect(out.closed).toBe(true);
    expect(out.pts.length).toBe(4);
    expectNum(pathLength(entityToPath(out)!), 56);
    const inn = offsetEntity(sq, 2, { x: 5, y: 5 })![0] as any;
    expectNum(pathLength(entityToPath(inn)!), 24);
    expectPt(inn.pts[0], 2, 2);
    // collapsing offset
    expect(offsetEntity(sq, 6, { x: 5, y: 5 })).toBeNull();
  });

  it('offsets bulge segments concentrically', () => {
    // straight, then CCW semicircle (centre (15,0), r 5), then straight
    const pl = pline([[0, 0], [10, 0], [20, 0], [30, 0]], false, [0, -1, 0, 0]); // -1: CW semicircle above
    const path = entityToPath(pl)!;
    expectPt(pathPoint(path, 1.5), 15, 5);
    const r = offsetEntity(pl, 1, { x: 15, y: 10 })![0] as any;
    const p = entityToPath(r)!;
    // the arc grows to r = 6; the line/arc corners are 90deg so the offset line meets it at x = 15 - sqrt(35)
    expect(r.pts.length).toBe(4);
    expectPt(r.pts[1], 15 - Math.sqrt(35), 1);
    expectPt(r.pts[2], 15 + Math.sqrt(35), 1);
    expect(r.bulges[1]).toBeLessThan(0); // still clockwise
    expectPt(pathPoint(p, 1.5), 15, 6);
    for (let t = 0; t <= 3; t += 0.125) expectNum(distanceTo(pl, pathPoint(p, t)), 1, 1e-6);
  });

  it('offset of a line+arc polyline joins the arc and the line', () => {
    // line then a CCW quarter arc turning left
    const pl = pline([[0, 0], [10, 0], [20, 10]], false, [0, Math.tan(Math.PI / 8), 0]);
    const r = offsetEntity(pl, 2, { x: 5, y: -5 })![0] as any;
    const p = entityToPath(r)!;
    for (let t = 0; t <= 2; t += 0.1) expectNum(distanceTo(pl, pathPoint(p, t)), 2, 1e-6);
  });

  it('removes segments that collapse on the inside', () => {
    // a short notch that disappears when offset inwards by more than its depth
    const pl = pline(
      [
        [0, 0],
        [40, 0],
        [40, 40],
        [22, 40],
        [22, 39],
        [18, 39],
        [18, 40],
        [0, 40],
      ],
      true,
    );
    const r = offsetEntity(pl, 3, { x: 20, y: 20 })![0] as any;
    // every resulting vertex is at least ~3 from the original outline
    for (const q of r.pts) expect(distanceTo(pl, q)).toBeGreaterThan(2.99);
  });

  it('ellipse offset changes both radii', () => {
    const e: any = { id: 'E', type: 'ellipse', layer: '0', c: { x: 0, y: 0 }, rx: 10, ry: 5, rot: 0, a0: 0, a1: 2 * Math.PI };
    const r = offsetEntity(e, 1, { x: 0, y: 0 })![0] as any;
    expectNum(r.rx, 9);
    expectNum(r.ry, 4);
  });
});
