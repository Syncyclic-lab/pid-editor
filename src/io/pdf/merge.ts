// Merging of collinear, touching / overlapping line segments (CAD PDFs often
// split one line into many pieces or draw duplicates on top of each other).

import type { Vec2 } from '../../core/geom';

export interface SegLike {
  p1: Vec2;
  p2: Vec2;
  /** Style key: only segments with equal keys merge. */
  key: string;
}

/**
 * Returns groups of input indices to merge, and the merged endpoints for each group.
 * Segments merge when collinear (angle within angTol, offset within tol) and their
 * extents overlap or touch (gap <= tol). `stop` keeps two pieces apart that only touch at a point
 * where something else meets them (a bubble's divider and the line leaving the bubble).
 */
export function mergeCollinear(segs: SegLike[], tol: number, angTol = 1e-4, stop?: (p: Vec2, dir: Vec2) => boolean): { members: number[]; p1: Vec2; p2: Vec2 }[] {
  interface Row {
    i: number;
    s0: number;
    s1: number;
    a: Vec2;
    b: Vec2;
  }
  const buckets = new Map<string, Row[]>();
  segs.forEach((sg, i) => {
    const dx = sg.p2.x - sg.p1.x;
    const dy = sg.p2.y - sg.p1.y;
    const l = Math.hypot(dx, dy);
    if (l < 1e-12) return;
    let ang = Math.atan2(dy, dx);
    // canonical direction in [0, PI)
    if (ang < 0) ang += Math.PI;
    if (ang >= Math.PI - angTol / 2) ang -= Math.PI;
    const d = { x: Math.cos(ang), y: Math.sin(ang) };
    const off = d.x * sg.p1.y - d.y * sg.p1.x;
    const sa = sg.p1.x * d.x + sg.p1.y * d.y;
    const sb = sg.p2.x * d.x + sg.p2.y * d.y;
    const k = sg.key + '|' + Math.round(ang / angTol) + '|' + Math.round(off / Math.max(tol, 1e-12));
    let a = buckets.get(k);
    if (!a) buckets.set(k, (a = []));
    a.push(sa <= sb ? { i, s0: sa, s1: sb, a: sg.p1, b: sg.p2 } : { i, s0: sb, s1: sa, a: sg.p2, b: sg.p1 });
  });
  const res: { members: number[]; p1: Vec2; p2: Vec2 }[] = [];
  for (const rows of buckets.values()) {
    if (rows.length < 2) continue;
    rows.sort((x, y) => x.s0 - y.s0);
    let cur = { members: [rows[0].i], s1: rows[0].s1, p1: rows[0].a, p2: rows[0].b };
    for (let k = 1; k < rows.length; k++) {
      const r = rows[k];
      const L = Math.hypot(r.b.x - r.a.x, r.b.y - r.a.y);
      if (r.s0 <= cur.s1 + tol && !(stop && r.s0 >= cur.s1 - tol && r.s1 > cur.s1 + tol && stop(r.a, { x: (r.b.x - r.a.x) / L, y: (r.b.y - r.a.y) / L }))) {
        cur.members.push(r.i);
        if (r.s1 > cur.s1) {
          cur.s1 = r.s1;
          cur.p2 = r.b;
        }
      } else {
        if (cur.members.length > 1) res.push({ members: cur.members, p1: cur.p1, p2: cur.p2 });
        cur = { members: [r.i], s1: r.s1, p1: r.a, p2: r.b };
      }
    }
    if (cur.members.length > 1) res.push({ members: cur.members, p1: cur.p1, p2: cur.p2 });
  }
  return res;
}

/** Remove interior vertices of straight runs (collinear, same direction). Bulged segments are kept. */
export function simplifyCollinear(pts: Vec2[], bulges: number[] | undefined, closed: boolean, tol: number): { pts: Vec2[]; bulges?: number[] } {
  if (pts.length < 3) return { pts, bulges };
  const B0 = bulges ?? [];
  const straightRedundant = (a: Vec2, b: Vec2, c: Vec2) => {
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const bcx = c.x - b.x;
    const bcy = c.y - b.y;
    const lab = Math.hypot(abx, aby);
    const lbc = Math.hypot(bcx, bcy);
    if (lab < 1e-12 || lbc < 1e-12) return true;
    return Math.abs(abx * bcy - aby * bcx) / (lab + lbc) <= tol && abx * bcx + aby * bcy > 0;
  };
  const P: Vec2[] = [pts[0]];
  const B: number[] = [B0[0] ?? 0];
  const n = pts.length;
  for (let i = 1; i < n; i++) {
    const last = n - 1;
    const b = pts[i];
    const bb = B0[i] ?? 0;
    if (i < last || closed) {
      const a = P[P.length - 1];
      const c = pts[(i + 1) % n];
      if (Math.abs(B[B.length - 1]) <= 1e-12 && Math.abs(bb) <= 1e-12 && straightRedundant(a, b, c)) continue;
    }
    P.push(b);
    B.push(bb);
  }
  // closed: the first vertex may be redundant too
  if (closed && P.length > 3 && Math.abs(B[B.length - 1]) <= 1e-12 && Math.abs(B[0]) <= 1e-12 && straightRedundant(P[P.length - 1], P[0], P[1])) {
    P.shift();
    B.shift();
  }
  const any = B.some((x) => Math.abs(x) > 1e-12);
  return { pts: P, bulges: any ? B : undefined };
}
