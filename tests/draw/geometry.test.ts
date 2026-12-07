import { describe, expect, it } from 'vitest';
import { TAU, arcSweep, bulgeArc, dist, polar, polygonArea } from '../../src/core/geom';
import {
  arc3P,
  arcStartEndAngle,
  arcStartEndRadius,
  bulge3P,
  catmullRom,
  circle3P,
  cloudFromPath,
  ellipseFromAxis,
  filletPolygon,
  justifyToAlign,
  justifyToAttach,
  attachToJustify,
  alignToJustify,
  leaderGeometry,
  linearDimKind,
  mtextTopLeft,
  polyPoints,
  polygonCircumscribed,
  polygonFromEdge,
  polygonInscribed,
  realignMText,
  realignText,
  rectCorners,
  scaleTextEntity,
  segmentEndTangent,
  solveTTR,
  tangentBulge,
  textStart,
  ttrCenters,
} from '../../src/features/draw/geometry';
import type { MTextEnt, TextEnt } from '../../src/core/types';

const close = (a: { x: number; y: number }, b: { x: number; y: number }, eps = 1e-6) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
  return dist(a, b) < eps;
};

describe('circles and arcs', () => {
  it('circle3P finds the circumcircle', () => {
    const c = circle3P({ x: 10, y: 0 }, { x: 0, y: 10 }, { x: -10, y: 0 })!;
    close(c.c, { x: 0, y: 0 });
    expect(c.r).toBeCloseTo(10);
  });
  it('circle3P returns null for collinear / coincident points', () => {
    expect(circle3P({ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 })).toBeNull();
    expect(circle3P({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 2, y: 2 })).toBeNull();
  });
  it('arc3P is CCW regardless of pick order', () => {
    const ccw = arc3P({ x: 10, y: 0 }, { x: 0, y: 10 }, { x: -10, y: 0 })!;
    expect(ccw.a0).toBeCloseTo(0);
    expect(ccw.a1).toBeCloseTo(Math.PI);
    const cw = arc3P({ x: -10, y: 0 }, { x: 0, y: 10 }, { x: 10, y: 0 })!;
    // same upper half arc, stored CCW from 0 to PI
    expect(cw.a0).toBeCloseTo(0);
    expect(cw.a1).toBeCloseTo(Math.PI);
    // passes through the middle point
    const mid = polar(cw.c, (cw.a0 + cw.a1) / 2, cw.r);
    close(mid, { x: 0, y: 10 });
  });
  it('arcStartEndRadius: minor arc CCW, negative radius = major arc', () => {
    const a = arcStartEndRadius({ x: 10, y: 0 }, { x: 0, y: 10 }, 10)!;
    close(a.c, { x: 0, y: 0 });
    expect(arcSweep(a.a0, a.a1)).toBeCloseTo(Math.PI / 2);
    const b = arcStartEndRadius({ x: 10, y: 0 }, { x: 0, y: 10 }, -10)!;
    expect(arcSweep(b.a0, b.a1)).toBeCloseTo((3 * Math.PI) / 2);
    expect(arcStartEndRadius({ x: 0, y: 0 }, { x: 10, y: 0 }, 2)).toBeNull();
  });
  it('arcStartEndAngle builds the included angle', () => {
    const a = arcStartEndAngle({ x: 10, y: 0 }, { x: -10, y: 0 }, Math.PI)!;
    close(a.c, { x: 0, y: 0 });
    expect(a.r).toBeCloseTo(10);
    expect(arcSweep(a.a0, a.a1)).toBeCloseTo(Math.PI);
    const cw = arcStartEndAngle({ x: 10, y: 0 }, { x: -10, y: 0 }, -Math.PI / 2)!;
    expect(arcSweep(cw.a0, cw.a1)).toBeCloseTo(Math.PI / 2);
  });
});

describe('bulges', () => {
  it('bulge3P: semicircle through the top point is a CW (negative) bulge', () => {
    // left -> top -> right goes clockwise
    expect(bulge3P({ x: -10, y: 0 }, { x: 0, y: 10 }, { x: 10, y: 0 })).toBeCloseTo(-1);
    expect(bulge3P({ x: 10, y: 0 }, { x: 0, y: 10 }, { x: -10, y: 0 })).toBeCloseTo(1);
    expect(bulge3P({ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 })).toBe(0);
  });
  it('bulge3P arc passes through the middle point', () => {
    const p1 = { x: 0, y: 0 };
    const p2 = { x: 3, y: 4 };
    const p3 = { x: 10, y: 0 };
    const b = bulge3P(p1, p2, p3);
    const arc = bulgeArc(p1, p3, b);
    expect(dist(arc.c, p2)).toBeCloseTo(arc.r);
  });
  it('tangentBulge continues tangentially', () => {
    // heading +x from origin, ending at (10,10): quarter circle CCW, bulge tan(PI/8)
    const b = tangentBulge({ x: 0, y: 0 }, 0, { x: 10, y: 10 });
    expect(b).toBeCloseTo(Math.tan(Math.PI / 8));
    // end tangent points +y
    expect(segmentEndTangent({ x: 0, y: 0 }, { x: 10, y: 10 }, b)).toBeCloseTo(Math.PI / 2);
    // straight ahead: no bulge
    expect(tangentBulge({ x: 0, y: 0 }, 0, { x: 10, y: 0 })).toBeCloseTo(0);
  });
  it('polyPoints tessellates bulged segments', () => {
    const pts = polyPoints([{ x: 0, y: 0 }, { x: 10, y: 0 }], [1], false);
    expect(pts.length).toBeGreaterThan(4);
    // a + bulge goes CCW: the semicircle lies below the chord (right side of travel? no: left of -> is +y)
    const ys = pts.map((p) => p.y);
    expect(Math.min(...ys)).toBeCloseTo(-5, 1);
  });
});

describe('TTR', () => {
  it('circle tangent to two perpendicular lines', () => {
    const l1 = { k: 'line' as const, a: { x: 0, y: 0 }, b: { x: 100, y: 0 } };
    const l2 = { k: 'line' as const, a: { x: 0, y: 0 }, b: { x: 0, y: 100 } };
    const s = solveTTR(l1, { x: 20, y: 0 }, l2, { x: 0, y: 20 }, 5)!;
    close(s.c, { x: 5, y: 5 });
    expect(ttrCenters(l1, l2, 5)).toHaveLength(4);
  });
  it('circle tangent to a line and a circle', () => {
    const l = { k: 'line' as const, a: { x: -100, y: 0 }, b: { x: 100, y: 0 } };
    const c = { k: 'circle' as const, c: { x: 0, y: 20 }, r: 10 };
    // gap is 10: a radius-4 circle cannot touch both
    expect(solveTTR(l, { x: 0, y: 0 }, c, { x: 0, y: 10 }, 4)).toBeNull();
    const s = solveTTR(l, { x: 8, y: 0 }, c, { x: 5, y: 12 }, 6)!;
    expect(s.c.y).toBeCloseTo(6);
    expect(s.c.x).toBeCloseTo(Math.sqrt(60));
    // externally tangent to the circle
    expect(dist(s.c, c.c)).toBeCloseTo(16);
  });
  it('two circles', () => {
    const c1 = { k: 'circle' as const, c: { x: 0, y: 0 }, r: 10 };
    const c2 = { k: 'circle' as const, c: { x: 30, y: 0 }, r: 10 };
    const s = solveTTR(c1, { x: 10, y: 0 }, c2, { x: 20, y: 0 }, 10)!;
    expect(dist(s.c, c1.c)).toBeCloseTo(20);
    expect(dist(s.c, c2.c)).toBeCloseTo(20);
  });
  it('no solution for parallel lines too far apart', () => {
    const l1 = { k: 'line' as const, a: { x: 0, y: 0 }, b: { x: 10, y: 0 } };
    const l2 = { k: 'line' as const, a: { x: 0, y: 100 }, b: { x: 10, y: 100 } };
    expect(solveTTR(l1, { x: 0, y: 0 }, l2, { x: 0, y: 100 }, 5)).toBeNull();
  });
});

describe('polygons and rectangles', () => {
  it('inscribed polygon has its vertices on the circle', () => {
    const pts = polygonInscribed({ x: 0, y: 0 }, { x: 10, y: 0 }, 6);
    expect(pts).toHaveLength(6);
    for (const p of pts) expect(dist(p, { x: 0, y: 0 })).toBeCloseTo(10);
    expect(dist(pts[0], pts[1])).toBeCloseTo(10);
  });
  it('circumscribed polygon has its edge midpoints on the circle', () => {
    const pts = polygonCircumscribed({ x: 0, y: 0 }, { x: 0, y: -10 }, 4);
    const m = { x: (pts[0].x + pts[3].x) / 2, y: (pts[0].y + pts[3].y) / 2 };
    // square circumscribed about r=10 has side 20
    expect(dist(pts[0], pts[1])).toBeCloseTo(20);
    expect(Math.abs(polygonArea(pts))).toBeCloseTo(400);
    expect(dist(m, { x: 0, y: 0 })).toBeCloseTo(10);
  });
  it('polygon from edge is CCW on the left of the edge', () => {
    const pts = polygonFromEdge({ x: 0, y: 0 }, { x: 10, y: 0 }, 4);
    expect(polygonArea(pts)).toBeCloseTo(100);
    close(pts[2], { x: 10, y: 10 });
  });
  it('rectCorners with rotation', () => {
    const c = rectCorners({ x: 0, y: 0 }, { x: 0, y: 10 }, Math.PI / 2);
    // 10 along the rotated x axis, 0 height -> degenerate
    expect(dist(c[0], c[1])).toBeCloseTo(10);
    expect(dist(c[1], c[2])).toBeCloseTo(0);
    const r = rectCorners({ x: 0, y: 0 }, { x: 20, y: 10 });
    close(r[2], { x: 20, y: 10 });
  });
  it('filletPolygon rounds all corners', () => {
    const f = filletPolygon([{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 0, y: 10 }], 2);
    expect(f.pts).toHaveLength(8);
    expect(f.bulges.filter((b) => Math.abs(b) > 1e-9)).toHaveLength(4);
    expect(f.bulges[0]).toBeCloseTo(Math.tan(Math.PI / 8));
  });
});

describe('ellipse', () => {
  it('normalizes so rx >= ry', () => {
    const e = ellipseFromAxis({ x: 0, y: 0 }, { x: 5, y: 0 }, 10);
    expect(e.rx).toBeCloseTo(10);
    expect(e.ry).toBeCloseTo(5);
    expect(e.rot).toBeCloseTo(Math.PI / 2);
  });
});

describe('spline', () => {
  it('passes through every fit point', () => {
    const fit = [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 0 }, { x: 30, y: 10 }];
    const pts = catmullRom(fit, false, 8);
    expect(pts.length).toBe(3 * 8 + 1);
    for (const f of fit) expect(Math.min(...pts.map((p) => dist(p, f)))).toBeLessThan(1e-9);
    close(pts[0], fit[0]);
    close(pts[pts.length - 1], fit[3]);
  });
  it('closed spline wraps around', () => {
    const fit = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
    const pts = catmullRom(fit, true, 8);
    expect(pts.length).toBe(4 * 8);
    expect(polygonArea(pts)).toBeGreaterThan(100);
  });
  it('handles duplicate points', () => {
    const pts = catmullRom([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 }], false, 4);
    expect(pts.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
  });
});

describe('revision cloud', () => {
  it('rectangle cloud: CCW, outward bulges, evenly spaced', () => {
    const c = cloudFromPath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }], true, 10);
    expect(c.pts.length).toBe(30);
    expect(c.bulges.every((b) => b > 0)).toBe(true);
    expect(polygonArea(c.pts)).toBeGreaterThan(0);
    for (let i = 0; i < c.pts.length; i++) expect(dist(c.pts[i], c.pts[(i + 1) % c.pts.length])).toBeCloseTo(10, 6);
  });
  it('clockwise input is normalized', () => {
    const c = cloudFromPath([{ x: 0, y: 0 }, { x: 0, y: 50 }, { x: 100, y: 50 }, { x: 100, y: 0 }], true, 10);
    expect(polygonArea(c.pts)).toBeGreaterThan(0);
  });
  it('open path keeps both ends, last bulge 0', () => {
    const c = cloudFromPath([{ x: 0, y: 0 }, { x: 40, y: 0 }], false, 10);
    expect(c.pts).toHaveLength(5);
    expect(c.bulges[4]).toBe(0);
  });
});

describe('text justification', () => {
  it('justify keywords', () => {
    expect(justifyToAlign('MC')).toEqual({ align: 'center', valign: 'middle' });
    expect(justifyToAlign('Right')).toEqual({ align: 'right', valign: 'baseline' });
    expect(justifyToAttach('BR')).toBe(9);
    expect(justifyToAttach('TL')).toBe(1);
    expect(attachToJustify(5)).toBe('MC');
    expect(alignToJustify('center', 'top')).toBe('TC');
  });
  it('realignText keeps the text in place', () => {
    const t: TextEnt = { id: 'a', type: 'text', layer: '0', p: { x: 10, y: 5 }, text: 'HELLO', height: 2.5, rot: 0.3, align: 'left', valign: 'baseline' };
    const r = realignText(t, 'center', 'middle');
    expect(r.p.x).not.toBeCloseTo(10);
    close(textStart(r), textStart(t));
  });
  it('realignMText keeps the box in place', () => {
    const m: MTextEnt = { id: 'm', type: 'mtext', layer: '0', p: { x: 0, y: 0 }, text: 'ONE\nTWO', height: 2.5, rot: 0, width: 40, attach: 1 };
    const r = realignMText(m, 9);
    close(mtextTopLeft(r), mtextTopLeft(m));
    expect(r.p.x).toBeCloseTo(40);
  });
  it('scaleTextEntity keeps the base point fixed', () => {
    const t: TextEnt = { id: 'a', type: 'text', layer: '0', p: { x: 10, y: 5 }, text: 'X', height: 2, rot: 0, align: 'left', valign: 'baseline' };
    const s = scaleTextEntity(t, 4, null);
    expect(s.height).toBe(4);
    close(s.p, t.p);
  });
});

describe('dimensions and leaders', () => {
  it('linearDimKind follows the cursor', () => {
    const a = { x: 0, y: 0 };
    const b = { x: 100, y: 50 };
    expect(linearDimKind(a, b, { x: 50, y: 80 })).toBe('horizontal');
    expect(linearDimKind(a, b, { x: 130, y: 25 })).toBe('vertical');
    expect(linearDimKind(a, b, { x: 50, y: -20 })).toBe('horizontal');
  });
  it('leader path ends at the arrowhead and adds a dogleg', () => {
    const g = leaderGeometry([{ x: 0, y: 0 }, { x: 10, y: 10 }], 4, 1);
    close(g.path[g.path.length - 1], { x: 0, y: 0 });
    close(g.path[0], { x: 14, y: 10 });
    close(g.textPt, { x: 15, y: 10 });
    expect(g.attach).toBe(4);
    const left = leaderGeometry([{ x: 0, y: 0 }, { x: -10, y: 10 }], 4, 1);
    expect(left.attach).toBe(6);
    expect(left.textPt.x).toBeCloseTo(-15);
  });
});

describe('sanity', () => {
  it('TAU constant', () => expect(TAU).toBeCloseTo(2 * Math.PI));
});
