import { describe, expect, it } from 'vitest';
import { bulgeArc, bulgePoints, polygonArea } from '../../src/core/geom';
import {
  type Path,
  cleanPath,
  cloudPath,
  clusterBoxes,
  cutPath,
  findCrossingSpans,
  hopBulge,
  hopPath,
  joinPaths,
  orderByPosition,
  pathLength,
  pickSegmentAt,
  readableAngle,
  reversePath,
  simplifyCollinear,
  straightSegs,
} from '../../src/pid/smart/geo';

const P = (pts: [number, number][], closed = false, bulges?: number[]): Path => ({
  pts: pts.map(([x, y]) => ({ x, y })),
  bulges: bulges ?? pts.map(() => 0),
  closed,
});
const xy = (p: Path) => p.pts.map((q) => [Math.round(q.x * 1e6) / 1e6, Math.round(q.y * 1e6) / 1e6]);

describe('cutPath (inline symbol gaps)', () => {
  it('cuts a straight line into two pieces', () => {
    const r = cutPath(P([[0, 0], [100, 0]]), [{ seg: 0, t0: 0.4, t1: 0.6 }]);
    expect(r).toHaveLength(2);
    expect(xy(r[0])).toEqual([[0, 0], [40, 0]]);
    expect(xy(r[1])).toEqual([[60, 0], [100, 0]]);
    expect(r.every((p) => !p.closed && p.bulges.length === p.pts.length)).toBe(true);
  });

  it('accepts reversed gap parameters', () => {
    const r = cutPath(P([[0, 0], [100, 0]]), [{ seg: 0, t0: 0.6, t1: 0.4 }]);
    expect(xy(r[0])).toEqual([[0, 0], [40, 0]]);
    expect(xy(r[1])).toEqual([[60, 0], [100, 0]]);
  });

  it('cuts the middle segment of a polyline and keeps arcs on other segments', () => {
    const path = P([[0, 0], [50, 0], [50, 50], [100, 50]], false, [0.3, 0, 0, 0]);
    const r = cutPath(path, [{ seg: 1, t0: 0.4, t1: 0.6 }]);
    expect(r).toHaveLength(2);
    expect(xy(r[0])).toEqual([[0, 0], [50, 0], [50, 20]]);
    expect(r[0].bulges).toEqual([0.3, 0, 0]);
    expect(xy(r[1])).toEqual([[50, 30], [50, 50], [100, 50]]);
    expect(r[1].bulges).toEqual([0, 0, 0]);
  });

  it('ignores gaps on arc segments and returns the original path', () => {
    const path = P([[0, 0], [100, 0]], false, [0.5, 0]);
    const r = cutPath(path, [{ seg: 0, t0: 0.4, t1: 0.6 }]);
    expect(r).toHaveLength(1);
    expect(r[0]).toBe(path);
  });

  it('returns the same path when there are no gaps', () => {
    const path = P([[0, 0], [100, 0]]);
    expect(cutPath(path, [])[0]).toBe(path);
  });

  it('handles several gaps on one segment and merges overlapping gaps', () => {
    const r = cutPath(P([[0, 0], [100, 0]]), [
      { seg: 0, t0: 0.7, t1: 0.8 },
      { seg: 0, t0: 0.2, t1: 0.3 },
      { seg: 0, t0: 0.25, t1: 0.35 },
    ]);
    expect(r.map(xy)).toEqual([
      [[0, 0], [20, 0]],
      [[35, 0], [70, 0]],
      [[80, 0], [100, 0]],
    ]);
  });

  it('drops degenerate pieces when a gap reaches the end of the path', () => {
    const r = cutPath(P([[0, 0], [100, 0]]), [{ seg: 0, t0: 0.9, t1: 1.2 }]);
    expect(r.map(xy)).toEqual([[[0, 0], [90, 0]]]);
  });

  it('opens a closed path at the gap (one piece running around the loop)', () => {
    const sq = P([[0, 0], [100, 0], [100, 100], [0, 100]], true);
    const r = cutPath(sq, [{ seg: 1, t0: 0.4, t1: 0.6 }]);
    expect(r).toHaveLength(1);
    expect(r[0].closed).toBe(false);
    expect(xy(r[0])).toEqual([[100, 60], [100, 100], [0, 100], [0, 0], [100, 0], [100, 40]]);
    expect(pathLength(r[0])).toBeCloseTo(400 - 20, 6);
  });
});

describe('path helpers', () => {
  it('cleanPath removes duplicate points', () => {
    const r = cleanPath(P([[0, 0], [0, 0], [10, 0], [10, 0], [10, 10]]));
    expect(xy(r)).toEqual([[0, 0], [10, 0], [10, 10]]);
    expect(r.bulges).toHaveLength(3);
  });

  it('reversePath negates bulges', () => {
    const r = reversePath(P([[0, 0], [10, 0], [20, 10]], false, [0.5, -0.2, 0]));
    expect(xy(r)).toEqual([[20, 10], [10, 0], [0, 0]]);
    expect(r.bulges).toEqual([0.2, -0.5, 0]);
  });

  it('joinPaths connects two runs with a straight segment and simplifyCollinear removes the seam', () => {
    const j = joinPaths(P([[0, 0], [40, 0]]), P([[60, 0], [100, 0], [100, 20]]));
    expect(xy(j)).toEqual([[0, 0], [40, 0], [60, 0], [100, 0], [100, 20]]);
    const s = simplifyCollinear(j);
    expect(xy(s)).toEqual([[0, 0], [100, 0], [100, 20]]);
    expect(s.bulges).toEqual([0, 0, 0]);
  });

  it('simplifyCollinear keeps vertices next to arcs', () => {
    const s = simplifyCollinear(P([[0, 0], [10, 0], [20, 0], [30, 0]], false, [0, 0.4, 0, 0]));
    expect(xy(s)).toEqual([[0, 0], [10, 0], [20, 0], [30, 0]]);
  });
});

describe('line jumps (hops)', () => {
  it('hop on a horizontal run bulges up', () => {
    expect(hopBulge({ x: 1, y: 0 })).toBe(-1);
    expect(hopBulge({ x: -1, y: 0 })).toBe(1);
    const h = hopPath(P([[0, 0], [100, 0]]), [{ seg: 0, t0: 0.45, t1: 0.55 }]);
    expect(xy(h)).toEqual([[0, 0], [45, 0], [55, 0], [100, 0]]);
    expect(h.bulges.length).toBe(h.pts.length);
    const arc = bulgePoints(h.pts[1], h.pts[2], h.bulges[1]);
    const apex = arc[Math.floor(arc.length / 2)];
    expect(apex.y).toBeCloseTo(5, 3);
    expect(bulgeArc(h.pts[1], h.pts[2], h.bulges[1]).r).toBeCloseTo(5, 6);
  });

  it('hop on a right-to-left run still bulges up, on a vertical run bulges right', () => {
    const h = hopPath(P([[100, 0], [0, 0]]), [{ seg: 0, t0: 0.45, t1: 0.55 }]);
    const arc = bulgePoints(h.pts[1], h.pts[2], h.bulges[1]);
    expect(arc[Math.floor(arc.length / 2)].y).toBeGreaterThan(4.9);
    const v = hopPath(P([[0, 0], [0, 100]]), [{ seg: 0, t0: 0.45, t1: 0.55 }]);
    const varc = bulgePoints(v.pts[1], v.pts[2], v.bulges[1]);
    expect(varc[Math.floor(varc.length / 2)].x).toBeGreaterThan(4.9);
    const vd = hopPath(P([[0, 100], [0, 0]]), [{ seg: 0, t0: 0.45, t1: 0.55 }]);
    const vdarc = bulgePoints(vd.pts[1], vd.pts[2], vd.bulges[1]);
    expect(vdarc[Math.floor(vdarc.length / 2)].x).toBeGreaterThan(4.9);
  });

  it('finds crossings, ignores tees and own ends, and is idempotent after hopping', () => {
    const pipe = P([[0, 0], [100, 0]]);
    const others = [
      ...straightSegs(P([[50, -20], [50, 20]])), // crossing
      ...straightSegs(P([[20, 0], [20, 30]])), // tee (other line ends on the pipe)
      ...straightSegs(P([[0, -10], [0, 10]])), // at the pipe's own end
    ];
    const r1 = findCrossingSpans(pipe, others, 1.5, 0.3);
    expect(r1.spans).toHaveLength(1);
    expect(r1.spans[0].t0).toBeCloseTo(0.485, 9);
    expect(r1.spans[0].t1).toBeCloseTo(0.515, 9);
    expect(r1.points).toEqual([{ x: 50, y: 0 }]);
    const hopped = hopPath(pipe, r1.spans);
    const r2 = findCrossingSpans(hopped, others, 1.5, 0.3);
    expect(r2.spans).toHaveLength(0);
    // hopping again changes nothing
    expect(hopPath(hopped, r2.spans)).toEqual(hopped);
  });

  it('merges close crossings and skips crossings too near a vertex', () => {
    const pipe = P([[0, 0], [100, 0], [100, 50]]);
    const others = [...straightSegs(P([[40, -5], [40, 5]])), ...straightSegs(P([[41, -5], [41, 5]])), ...straightSegs(P([[99.5, -5], [99.5, 5]]))];
    const r = findCrossingSpans(pipe, others, 1.5, 0.3);
    expect(r.spans).toHaveLength(1);
    expect(r.spans[0].t0 * 100).toBeCloseTo(38.5, 6);
    expect(r.spans[0].t1 * 100).toBeCloseTo(42.5, 6);
    expect(r.skipped).toBe(1);
  });
});

describe('pickSegmentAt', () => {
  const a = { item: 'signal', path: P([[0, 0], [100, 0]]), rank: 3 };
  const b = { item: 'process', path: P([[0, 0.2], [100, 0.2]]), rank: 0 };
  const c = { item: 'vertical', path: P([[50, -50], [50, 50]]), rank: 0 };
  it('prefers lower rank, then distance', () => {
    expect(pickSegmentAt([a, b], { x: 50, y: 0 }, null, 1)?.item).toBe('process');
  });
  it('requires the segment to be parallel to the symbol axis', () => {
    expect(pickSegmentAt([c, a], { x: 50, y: 0 }, { x: 1, y: 0 }, 1)?.item).toBe('signal');
    expect(pickSegmentAt([c, a], { x: 50, y: 0 }, { x: 0, y: 1 }, 1)?.item).toBe('vertical');
  });
  it('returns null outside the tolerance', () => {
    expect(pickSegmentAt([a], { x: 50, y: 5 }, null, 1)).toBeNull();
  });
});

describe('revision clouds', () => {
  it('is a closed CCW path with outward scallops along the box', () => {
    const box = { minX: 0, minY: 0, maxX: 100, maxY: 50 };
    const c = cloudPath(box, 10);
    expect(c.closed).toBe(true);
    expect(c.pts).toHaveLength(30);
    expect(c.bulges.every((b) => b === 0.5)).toBe(true);
    expect(polygonArea(c.pts)).toBeGreaterThan(0);
    for (const p of c.pts) {
      const onEdge = Math.abs(p.x) < 1e-9 || Math.abs(p.x - 100) < 1e-9 || Math.abs(p.y) < 1e-9 || Math.abs(p.y - 50) < 1e-9;
      expect(onEdge).toBe(true);
    }
    // first scallop on the bottom edge bulges outward (below the box)
    const arc = bulgePoints(c.pts[0], c.pts[1], c.bulges[0]);
    expect(Math.min(...arc.map((p) => p.y))).toBeLessThan(-1);
  });

  it('grows tiny boxes to a minimum size', () => {
    const c = cloudPath({ minX: 10, minY: 10, maxX: 10, maxY: 10 }, 6);
    const xs = c.pts.map((p) => p.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(9, 9);
  });

  it('clusters nearby boxes (transitively) and keeps far ones separate', () => {
    const b = (x: number, y: number, w = 5) => ({ minX: x, minY: y, maxX: x + w, maxY: y + w });
    const res = clusterBoxes([b(0, 0), b(200, 200), b(8, 0), b(16, 0)], 4);
    expect(res).toHaveLength(2);
    const big = res.find((r) => r.members.length === 3)!;
    expect(big.members).toEqual([0, 2, 3]);
    expect(big.box).toEqual({ minX: 0, minY: 0, maxX: 21, maxY: 5 });
    expect(res.find((r) => r.members.length === 1)!.members).toEqual([1]);
    expect(clusterBoxes([], 4)).toEqual([]);
  });
});

describe('renumber ordering', () => {
  const items = [
    { id: 'c', p: { x: 100, y: 50 } },
    { id: 'a', p: { x: 0, y: 100 } },
    { id: 'b', p: { x: 3, y: 20 } },
    { id: 'd', p: { x: 102, y: 90 } },
  ];
  it('columns: left to right, top to bottom within a column band', () => {
    expect(orderByPosition(items, 'columns', 10)).toEqual(['a', 'b', 'd', 'c']);
  });
  it('rows: top to bottom, left to right within a row band', () => {
    expect(orderByPosition(items, 'rows', 15)).toEqual(['a', 'd', 'c', 'b']);
  });
});

describe('readableAngle', () => {
  it('keeps text upright', () => {
    expect(readableAngle(0)).toBeCloseTo(0);
    expect(readableAngle(Math.PI)).toBeCloseTo(0);
    expect(readableAngle(Math.PI / 2)).toBeCloseTo(Math.PI / 2);
    expect(readableAngle(-Math.PI / 2)).toBeCloseTo(Math.PI / 2);
    expect(readableAngle((3 * Math.PI) / 4)).toBeCloseTo(-Math.PI / 4);
    expect(readableAngle(-Math.PI / 4)).toBeCloseTo(-Math.PI / 4);
  });
});
