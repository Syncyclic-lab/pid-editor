// Clean-up of AutoCAD plots before entities are built. AutoCAD's PDF driver writes
//  - SHX (stroke font) text as loose strokes, with the real string in a comment-like
//    "AutoCAD SHX Text" annotation over it;
//  - lines and polylines with a plotted width as filled strips of triangles;
//  - small solid fills as dozens of hairlines side by side;
//  - viewport / xref content twice, exactly on top of itself.
// Left alone, text is not text, pipes are little closed shapes and every symbol is drawn double.
// These passes give back one text per string, one centre line per pipe and one copy of everything.
// Pure and deterministic: the overlay exporter re-runs the import and matches entities by index.

import { type BBox, type Mat, type Vec2, TAU, dist, normAngle } from '../../core/geom';
import { circle3P } from '../../features/draw/geometry';
import { arcToCubics } from './curves';
import { bezier, readStrokeText } from './stroke-text';
import { CAP_FROM_EM, type TextFrag } from './text';
import { lightness } from './util';
import type { Seg, VPath, VSubpath } from './vectorize';

/** The string of one SHX text and the box around it (PDF user space). */
export interface ShxText {
  str: string;
  /** x1, y1, x2, y2. */
  rect: number[];
}

const SHX_TITLE = /^AutoCAD SHX Text$/i;

/** AutoCAD control codes (%%u underline, %%d degree, …) -> plain text. */
export function plainShx(s: string): string {
  return s
    .replace(/%%(\d{3})/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/%%([uokdpc%])/gi, (_, c: string) => ({ d: '°', p: '±', c: 'Ø', '%': '%' })[c.toLowerCase()] ?? '')
    .replace(/\s/g, ' ')
    .trim();
}

/** SHX strings among a page's annotations (pdf.js getAnnotations()). */
export function shxTexts(annotations: any[]): ShxText[] {
  const out: ShxText[] = [];
  const seen = new Set<string>();
  for (const a of annotations ?? []) {
    if (!SHX_TITLE.test(String(a?.titleObj?.str ?? a?.title ?? '')) || !Array.isArray(a.rect)) continue;
    const str = plainShx(String(a.contentsObj?.str ?? a.contents ?? ''));
    const key = str + '|' + a.rect.join(',');
    if (!str || seen.has(key)) continue; // drawn twice
    seen.add(key);
    out.push({ str, rect: a.rect.slice(0, 4) });
  }
  return out;
}

const map = (m: Mat | number[], x: number, y: number): Vec2 => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });

function rectBox(r: number[], m: Mat | number[]): BBox {
  const a = map(m, r[0], r[1]);
  const b = map(m, r[2], r[3]);
  return { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) };
}

/** Does a string of n characters filling a w x h box run up the page (rather than across it)? */
function runsUp(n: number, w: number, h: number): boolean {
  if (n < 2) return false;
  const want = Math.log(n * 0.85);
  const r = Math.log(Math.max(w, 1e-9) / Math.max(h, 1e-9));
  return Math.abs(r + want) < Math.abs(r - want);
}

/** SHX strings as page text (x right, y up from the bottom edge) for the sheet index. */
export function shxPageText(list: ShxText[], vpTransform: number[], vpHeight: number): { str: string; x: number; y: number; h: number; w: number }[] {
  return list.map((t) => {
    const b = rectBox(t.rect, vpTransform);
    const w = b.maxX - b.minX;
    const h = b.maxY - b.minY;
    const up = runsUp(t.str.length, w, h);
    return { str: t.str.replace(/ +/g, ' '), x: b.minX, y: vpHeight - b.maxY, h: up ? w : h, w: up ? h : w };
  });
}

const subPoints = (s: VSubpath): Vec2[] => [s.start, ...s.segs.map((g) => g.p)];

function pathBox(p: VPath): BBox {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const s of p.subs)
    for (const q of subPoints(s)) {
      b.minX = Math.min(b.minX, q.x);
      b.minY = Math.min(b.minY, q.y);
      b.maxX = Math.max(b.maxX, q.x);
      b.maxY = Math.max(b.maxY, q.y);
    }
  return b;
}

/** Drop paths that repeat an earlier one exactly (same geometry, same paint). */
export function dropDoubles(paths: VPath[], unit: number): VPath[] {
  const seen = new Set<string>();
  const q = (p: Vec2) => Math.round((p.x / unit) * 1e3) + ',' + Math.round((p.y / unit) * 1e3);
  return paths.filter((p) => {
    // a repeat may be meant to show above something white painted in between: only plain dark ink is dropped
    if (p.fill && lightness(p.fill.color) >= 0.9) {
      seen.clear();
      return true;
    }
    const key = JSON.stringify([p.stroke, p.fill, p.ocg, p.subs.map((s) => [q(s.start), s.closed, s.segs.map((g) => (g.k === 0 ? q(g.p) : q(g.c1) + ' ' + q(g.c2) + ' ' + q(g.p)))])]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Vertices of a strip of triangles (v0 v1 v2, v1 v2 v3, …), or null when the path is something else. */
function stripVertices(p: VPath, eps: number): Vec2[] | null {
  const out: Vec2[] = [];
  for (let i = 0; i < p.subs.length; i++) {
    const s = p.subs[i];
    if (!s.closed || s.segs.some((g) => g.k !== 0)) return null;
    const v = subPoints(s);
    if (v.length === 4 && dist(v[0], v[3]) <= eps) v.pop();
    if (v.length !== 3) return null;
    if (!i) out.push(...v);
    else {
      if (dist(v[0], out[out.length - 2]) > eps || dist(v[1], out[out.length - 1]) > eps) return null;
      out.push(v[2]);
    }
  }
  return out;
}

/** A solid triangle is plotted as a strip that folds back on itself; under even-odd fill the two halves would cancel out. */
function distinctTriangles(subs: VSubpath[], unit: number): VSubpath[] {
  const seen = new Set<string>();
  const out = subs.filter((s) => {
    const v = subPoints(s).slice(0, 3);
    if (Math.abs((v[1].x - v[0].x) * (v[2].y - v[0].y) - (v[1].y - v[0].y) * (v[2].x - v[0].x)) < 1e-6 * unit * unit) return false;
    const key = v
      .map((p) => Math.round((p.x / unit) * 1e3) + ',' + Math.round((p.y / unit) * 1e3))
      .sort()
      .join(' ');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return out.length ? out : subs;
}

/** Widest line (mm) taken for a plotted lineweight; wider strips stay fills. */
const MAX_WIDTH = 2.2;

/** The centre line and width of a strip of triangles (pairs of vertices across it), or null when it is no thick line. */
function middleLine(v: Vec2[], unit: number): { mids: Vec2[]; width: number } | null {
  if (v.length < 4 || v.length % 2) return null;
  const mids: Vec2[] = [];
  for (let i = 0; i < v.length; i += 2) mids.push({ x: (v[i].x + v[i + 1].x) / 2, y: (v[i].y + v[i + 1].y) / 2 });
  // width square to each piece, the same all along
  let width = 0;
  let length = 0;
  for (let i = 0; i + 1 < mids.length; i++) {
    const L = dist(mids[i], mids[i + 1]);
    if (L < 0.002 * unit) return null;
    const n = { x: -(mids[i + 1].y - mids[i].y) / L, y: (mids[i + 1].x - mids[i].x) / L };
    const across = (k: number) => Math.abs((v[k].x - v[k + 1].x) * n.x + (v[k].y - v[k + 1].y) * n.y);
    const w0 = across(2 * i);
    const w1 = across(2 * i + 2);
    // coordinates are rounded to 0.06 mm, which shows on short pieces of a curve
    if (Math.abs(w0 - w1) > 0.17 * unit + 0.1 * Math.max(w0, w1)) return null;
    if (i && Math.abs(w0 - width) > 0.17 * unit + 0.15 * width) return null;
    width = Math.max(width, w0, w1);
    length += L;
  }
  return width > MAX_WIDTH * unit || length < 2 * width ? null : { mids, width };
}

/** Turn strips of triangles that are thick lines into their centre line; other strips lose their hairline outlines. */
export function stripsToLines(paths: VPath[], unit: number, edges?: Map<VPath, number>): VPath[] {
  const eps = 0.002 * unit;
  const out: VPath[] = [];
  for (const p of paths) {
    if (!p.fill || (p.stroke && (p.stroke.width > 0.05 || p.stroke.color !== p.fill.color || p.stroke.dash))) {
      out.push(p);
      continue;
    }
    const v = p.subs.length ? stripVertices(p, eps) : null;
    if (!v) {
      out.push(p);
      continue;
    }
    let line = middleLine(v, unit);
    if (!line && edges) {
      // two triangles whose first side runs along the line instead of across it, or one too many at a corner
      if (v.length === 4) line = middleLine([v[0], v[2], v[1], v[3]], unit);
      for (const [extra, rest] of v.length % 2 && v.length > 4 ? ([[v[0], v.slice(1)], [v[v.length - 1], v.slice(0, -1)]] as const) : []) {
        const l = line ? null : middleLine(rest, unit);
        if (l && rest.some((q) => dist(q, extra) <= 2 * l.width)) line = l;
      }
    }
    if (!line) {
      out.push({ ...p, subs: distinctTriangles(p.subs, unit), stroke: null });
      continue;
    }
    const { mids, width } = line;
    const closed = mids.length > 3 && dist(mids[0], mids[mids.length - 1]) <= eps;
    if (closed) mids.pop();
    out.push({
      subs: [{ start: mids[0], segs: closed ? mids.slice(1).map((q) => ({ k: 0 as const, p: q })) : fitArcs(mids, 0.07 * unit), closed }],
      stroke: { color: p.fill.color, width: width / unit + (edges?.get(p) ?? 0), dash: null },
      fill: null,
      ocg: p.ocg,
    });
  }
  return out;
}

/** Strips plotted as one path for each triangle become one path again, so that they can be seen as lines. */
export function joinStrips(paths: VPath[], unit: number): VPath[] {
  const eps = 0.03 * unit;
  const triangle = (p: VPath): Vec2[] | null => {
    if (!p.fill || p.stroke || p.subs.length !== 1 || p.subs[0].segs.some((g) => g.k !== 0)) return null;
    const v = subPoints(p.subs[0]);
    if (v.length === 4 && dist(v[0], v[3]) <= eps) v.pop();
    return v.length === 3 ? v : null;
  };
  const out: VPath[] = [];
  for (let i = 0; i < paths.length; i++) {
    const p = paths[i];
    const first = triangle(p);
    if (!first) {
      out.push(p);
      continue;
    }
    const strip = [...first];
    for (; i + 1 < paths.length; i++) {
      const q = paths[i + 1];
      const v = q.ocg === p.ocg && q.fill?.color === p.fill!.color ? triangle(q) : null;
      if (!v || dist(v[0], strip[strip.length - 2]) > eps || dist(v[1], strip[strip.length - 1]) > eps) break;
      strip.push(v[2]);
    }
    if (strip.length === 3) out.push(p);
    else out.push({ ...p, subs: strip.slice(2).map((c, k) => ({ start: strip[k], segs: [strip[k + 1], c].map((q) => ({ k: 0 as const, p: q })), closed: true })) });
  }
  return out;
}

/**
 * Some plots draw every fill twice: the triangles, then the outline of each one as a stroke. The outlines go;
 * `edges` keeps their width (paper mm), which a thick line gains from them.
 */
export function dropOutlines(paths: VPath[], unit: number): { paths: VPath[]; edges: Map<VPath, number> } {
  const eps = 0.002 * unit;
  const edges = new Map<VPath, number>();
  const out: VPath[] = [];
  const corners = (s: VSubpath): Vec2[] | null => {
    if (s.segs.some((g) => g.k !== 0)) return null;
    const v = subPoints(s);
    if (v.length > 3 && dist(v[0], v[v.length - 1]) <= eps) v.pop();
    else if (!s.closed) return null;
    return v;
  };
  for (let i = 0; i < paths.length; i++) {
    const p = paths[i];
    out.push(p);
    if (!p.fill || p.stroke || !p.subs.length || i + p.subs.length >= paths.length) continue;
    const same = p.subs.every((s, k) => {
      const q = paths[i + 1 + k];
      if (q.fill || !q.stroke || q.stroke.dash || q.stroke.color !== p.fill!.color || q.ocg !== p.ocg || q.subs.length !== 1) return false;
      const a = corners(s);
      const b = corners(q.subs[0]);
      return !!a && !!b && a.length === 3 && b.length === 3 && a.every((v, n) => dist(v, b[n]) <= eps);
    });
    if (!same) continue;
    edges.set(p, paths[i + 1].stroke!.width);
    i += p.subs.length;
  }
  return { paths: out, edges };
}

/** Points along a path: the corners, and three on each curved piece. */
function pointsAlong(s: VSubpath): Vec2[] {
  const pts = [s.start];
  for (const g of s.segs) {
    const a = pts[pts.length - 1];
    if (g.k === 1) for (const t of [0.25, 0.5, 0.75]) pts.push(bezier([a, g.c1, g.c2, g.p], t));
    pts.push(g.p);
  }
  if (s.closed && dist(s.start, pts[pts.length - 1]) > 1e-9) pts.push(s.start);
  return pts;
}

/** The angle a row of points goes round a centre, or null when it turns back or takes corners (an octagon). */
function goesRound(pts: Vec2[], c: Vec2): number | null {
  let sum = 0;
  for (let i = 1; i < pts.length; i++) {
    const t = ((normAngle(Math.atan2(pts[i].y - c.y, pts[i].x - c.x) - Math.atan2(pts[i - 1].y - c.y, pts[i - 1].x - c.x)) + TAU / 2) % TAU) - TAU / 2;
    if (Math.abs(t) > 0.75 || t * sum < -0.02) return null;
    sum += t;
  }
  return sum;
}

/**
 * Round shapes whose points were rounded in the plot, or that were plotted as chords, become true arcs and
 * circles again, also circles in several paths one after the other (instrument bubbles).
 */
export function joinCircles(paths: VPath[], unit: number): VPath[] {
  const out: VPath[] = [];
  const thin = (p: VPath) => !!p.stroke && !p.fill && !p.stroke.dash && p.subs.length === 1 && p.subs[0].segs.length > 0;
  for (let i = 0; i < paths.length; i++) {
    const p = paths[i];
    out.push(p);
    if (!thin(p) || (p.subs[0].segs.length === 1 && p.subs[0].segs[0].k === 0)) continue;
    const arc = roundArc(pointsAlong(p.subs[0]), unit);
    if (arc) out[out.length - 1] = { ...p, subs: [{ start: p.subs[0].start, segs: arc, closed: false }] };
    const runs: Vec2[][] = [];
    for (let j = i; j < paths.length && j < i + 16; j++) {
      const q = paths[j];
      if (!thin(q) || q.ocg !== p.ocg || q.stroke!.color !== p.stroke!.color || q.stroke!.width !== p.stroke!.width) break;
      runs.push(pointsAlong(q.subs[0]));
      const pts = runs.flat();
      const xs = pts.map((v) => v.x);
      const ys = pts.map((v) => v.y);
      const [w, h] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
      const tol = Math.min(0.1 * unit, 0.07 * w);
      if (pts.length < 10 || Math.abs(w - h) > 4 * tol || w < 0.8 * unit) continue;
      const c = centre(pts, { x: Math.min(...xs) + w / 2, y: Math.min(...ys) + h / 2 });
      const r = pts.reduce((s, v) => s + dist(v, c), 0) / pts.length;
      if (pts.some((v) => Math.abs(dist(v, c) - r) > tol)) continue;
      const round = runs.map((run) => goesRound(run, c));
      if (round.includes(null) || Math.abs(round.reduce((s: number, a) => s + Math.abs(a!), 0) - TAU) > 0.04 * TAU) continue;
      const cs = arcToCubics(c, r, 0, TAU);
      out[out.length - 1] = { ...p, subs: [{ start: cs[0][0], segs: cs.map((q) => ({ k: 1 as const, c1: q[1], c2: q[2], p: q[3] })), closed: true }] };
      i = j;
      break;
    }
  }
  return out;
}

/** The arc from the first to the last of these points, when all of them lie on one (a cloud's scallop, a vessel's head). */
function roundArc(pts: Vec2[], unit: number): Seg[] | null {
  const [a, b] = [pts[0], pts[pts.length - 1]];
  const chord = dist(a, b);
  if (pts.length < 5 || chord < 0.3 * unit) return null;
  const sweep = goesRound(pts, centre(pts, pts[pts.length >> 1]));
  if (sweep === null || Math.abs(sweep) < 0.8 || Math.abs(sweep) > 0.95 * TAU) return null;
  // the ends stay where they are
  const h = chord / 2 / Math.tan(sweep / 2);
  const c = { x: (a.x + b.x) / 2 - ((b.y - a.y) / chord) * h, y: (a.y + b.y) / 2 + ((b.x - a.x) / chord) * h };
  const r = dist(a, c);
  if (pts.some((v) => Math.abs(dist(v, c) - r) > Math.min(0.12 * unit, 0.12 * r))) return null;
  const cs = arcToCubics(c, r, Math.atan2(a.y - c.y, a.x - c.x), sweep);
  return cs.map((q, k) => ({ k: 1, c1: q[1], c2: q[2], p: k === cs.length - 1 ? b : q[3] }));
}

/** Centre of the circle through points on it (least squares), measured from a point near it. */
function centre(pts: Vec2[], o: Vec2): Vec2 {
  let [xx, yy, xy, xz, yz, sx, sy, sz] = [0, 0, 0, 0, 0, 0, 0, 0];
  for (const p of pts) {
    const x = p.x - o.x;
    const y = p.y - o.y;
    const z = x * x + y * y;
    xx += x * x;
    yy += y * y;
    xy += x * y;
    xz += x * z;
    yz += y * z;
    sx += x;
    sy += y;
    sz += z;
  }
  const n = pts.length;
  const a = xx - (sx * sx) / n;
  const b = xy - (sx * sy) / n;
  const c = yy - (sy * sy) / n;
  const d = (xz - (sx * sz) / n) / 2;
  const e = (yz - (sy * sz) / n) / 2;
  const det = a * c - b * b;
  return Math.abs(det) < 1e-12 ? o : { x: o.x + (d * c - e * b) / det, y: o.y + (a * e - b * d) / det };
}

/** Runs of short chords lying on one circle (a curve plotted as a strip) become arcs again. */
function fitArcs(pts: Vec2[], tol: number): Seg[] {
  const out: Seg[] = [];
  let i = 0;
  while (i < pts.length - 1) {
    let best: { j: number; c: Vec2; r: number; sweep: number } | null = null;
    for (let j = i + 3; j < pts.length; j++) {
      const c = circle3P(pts[i], pts[(i + j) >> 1], pts[j]);
      if (!c || !pts.slice(i, j + 1).every((p) => Math.abs(dist(p, c.c) - c.r) <= tol)) break;
      const a = pts.slice(i, j + 1).map((p) => Math.atan2(p.y - c.c.y, p.x - c.c.x));
      const turns = a.slice(1).map((v, k) => ((normAngle(v - a[k]) + TAU / 2) % TAU) - TAU / 2);
      const sweep = turns.reduce((s, t) => s + t, 0);
      if (!turns.every((t) => Math.sign(t) === Math.sign(sweep) && Math.abs(t) < 1.2)) break;
      if (Math.abs(sweep) > TAU * 0.95) break;
      best = { j, c: c.c, r: c.r, sweep };
    }
    if (best && Math.abs(best.sweep) > 0.8) {
      const a0 = Math.atan2(pts[i].y - best.c.y, pts[i].x - best.c.x);
      const cs = arcToCubics(best.c, best.r, a0, best.sweep);
      cs.forEach((q, k) => out.push({ k: 1, c1: q[1], c2: q[2], p: k === cs.length - 1 ? pts[best!.j] : q[3] }));
      i = best.j;
    } else out.push({ k: 0, p: pts[++i] });
  }
  return out;
}

/** Solid fills plotted as hairlines drawn side by side (valve balls, dots) become one fill. */
export function scanFills(paths: VPath[], unit: number): VPath[] {
  const line = (p: VPath): [Vec2, Vec2] | null => {
    if (p.fill || !p.stroke || p.stroke.dash || p.stroke.width > 0.1 || p.subs.length !== 1) return null;
    const s = p.subs[0];
    return !s.closed && s.segs.length === 1 && s.segs[0].k === 0 ? [s.start, s.segs[0].p] : null;
  };
  const out: VPath[] = [];
  for (let i = 0; i < paths.length; i++) {
    const first = line(paths[i]);
    const p0 = paths[i];
    const L = first ? dist(...first) : 0;
    if (!first || L < 1e-9) {
      out.push(p0);
      continue;
    }
    // rows of the fill: parallel, a hair's breadth apart, always stepping the same way
    let d: Vec2 | null = null;
    const rows = [first];
    let step = 0;
    let j = i + 1;
    for (; j < paths.length; j++) {
      const q = line(paths[j]);
      if (!q || paths[j].ocg !== p0.ocg || paths[j].stroke!.color !== p0.stroke!.color) break;
      const len = dist(...q);
      if (len < 1e-9) break;
      let e = { x: (q[1].x - q[0].x) / len, y: (q[1].y - q[0].y) / len };
      const prev = rows[rows.length - 1];
      const e0 = { x: (prev[1].x - prev[0].x) / dist(...prev), y: (prev[1].y - prev[0].y) / dist(...prev) };
      let row = q;
      if (e.x * e0.x + e.y * e0.y < 0) {
        e = { x: -e.x, y: -e.y };
        row = [q[1], q[0]];
      }
      const slack = 0.1 + (0.13 * unit) / Math.min(len, dist(...prev));
      if (Math.abs(e.x * e0.y - e.y * e0.x) > slack) break;
      d ??= e0;
      const m = (r: [Vec2, Vec2]) => ({ x: (r[0].x + r[1].x) / 2, y: (r[0].y + r[1].y) / 2 });
      const a = m(prev);
      const b = m(row);
      const off = (b.y - a.y) * d.x - (b.x - a.x) * d.y;
      const slide = Math.abs((b.x - a.x) * d.x + (b.y - a.y) * d.y);
      if (Math.abs(off) > 0.12 * unit || slide > 0.35 * unit || (step && Math.abs(off) > 1e-6 * unit && Math.sign(off) !== Math.sign(step))) break;
      if (Math.abs(off) > 1e-6 * unit) step = off;
      rows.push(row);
    }
    if (rows.length < 10) {
      out.push(p0);
      continue;
    }
    const ring = [...rows.map((r) => r[0]), ...rows.map((r) => r[1]).reverse()];
    out.push({ subs: [{ start: ring[0], segs: ring.slice(1).map((p) => ({ k: 0 as const, p })), closed: true }], stroke: null, fill: { color: p0.stroke!.color, evenOdd: false }, ocg: p0.ocg });
    i = j - 1;
  }
  return out;
}

/** Most common value among numbers (within step), looking only at those inside [lo, hi]. */
function mode(vals: number[], lo: number, hi: number, step: number, fallback: number): number {
  let best = fallback;
  let bn = 0;
  const inside = vals.filter((v) => v >= lo && v <= hi).sort((a, b) => a - b);
  for (let i = 0, j = 0; i < inside.length; i++) {
    while (inside[i] - inside[j] > step) j++;
    if (i - j + 1 > bn) {
      bn = i - j + 1;
      best = (inside[i] + inside[j]) / 2;
    }
  }
  return best;
}

/**
 * Reading angle (0, up or down the page) of a string of 2-4 characters. Those are about as wide as high, so
 * each angle is scored on where the last letter should be from the first and on how wide the string should be.
 */
function shortTextAngle(str: string, first: Vec2, last: Vec2, w: number, h: number): number {
  const cells = [...str].reduce((s, c) => s + (/['".,:;!|1Iil ]/.test(c) ? 0.45 : 0.95), 0);
  let best = 0;
  let bs = -Infinity;
  for (const [rot, bias] of [
    [0, 0.15],
    [Math.PI / 2, 0.1],
    [-Math.PI / 2, 0],
  ]) {
    const d = { x: Math.round(Math.cos(rot)), y: Math.round(Math.sin(rot)) };
    const [long, tall] = rot ? [h, w] : [w, h];
    const run = ((last.x - first.x) * d.x + (last.y - first.y) * d.y) / Math.max(long, 1e-9);
    const rise = ((last.y - first.y) * d.x - (last.x - first.x) * d.y) / Math.max(tall, 1e-9);
    const raised = /['"]$/.test(str) ? 0.35 : 0; // inch marks hang from the cap line
    const score = bias + run - Math.abs(rise - raised) - Math.abs(Math.log(long / Math.max(tall, 1e-9) / cells));
    if (score > bs) {
      bs = score;
      best = rot;
    }
  }
  return best;
}

/** Text placed on the strokes that draw it. */
function fitText(str: string, strokes: VPath[], box: BBox, unit: number): TextFrag {
  const pts = strokes.map((p) => p.subs.flatMap(subPoints));
  const all = pts.flat();
  const spread = (d: Vec2) => {
    const s = all.map((p) => p.x * d.x + p.y * d.y);
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of s) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    return { lo, hi };
  };
  const ex = spread({ x: 1, y: 0 });
  const ey = spread({ x: 0, y: 1 });
  const w = ex.hi - ex.lo;
  const h = ey.hi - ey.lo;
  // glyphs are plotted in reading order: first strokes against last strokes give the direction
  const k = Math.max(1, Math.floor(pts.length / 4));
  const mean = (l: Vec2[]) => ({ x: l.reduce((s, p) => s + p.x, 0) / l.length, y: l.reduce((s, p) => s + p.y, 0) / l.length });
  const a = mean(pts.slice(0, k).flat());
  const b = mean(pts.slice(-k).flat());
  const n = str.length;
  let rot = 0;
  const slant = Math.atan2(b.y - a.y, b.x - a.x);
  const sx = spread({ x: Math.cos(slant), y: Math.sin(slant) });
  const sy = spread({ x: -Math.sin(slant), y: Math.cos(slant) });
  // slanted text fills a slanted box much better than an upright one
  if (n >= 5 && (sx.hi - sx.lo) * (sy.hi - sy.lo) < 0.65 * w * h) rot = slant;
  else if (n > 4) {
    if (runsUp(n, w, h)) rot = a.y - b.y > 0.4 * h ? -Math.PI / 2 : Math.PI / 2;
  } else if (n > 1) rot = shortTextAngle(str, a, b, w, h);
  const d = { x: Math.cos(rot), y: Math.sin(rot) };
  const u = { x: -d.y, y: d.x };
  const along = spread(d);
  const up = spread(u);
  // baseline and cap line: where most strokes end, so commas, brackets and slashes do not count
  const H = Math.max(up.hi - up.lo, 1e-6);
  let spans = pts.map((l) => {
    const t = l.map((p) => p.x * u.x + p.y * u.y);
    return [Math.min(...t), Math.max(...t)];
  });
  if (/[()[\]/|#]/.test(str)) {
    const letters = spans.filter(([lo, hi]) => hi - lo < 0.95 * H);
    if (letters.some(([lo, hi]) => hi - lo > 0.55 * H)) spans = letters;
  }
  const ends = spans.flat();
  let base = mode(ends, up.lo, up.lo + 0.35 * H, 0.05 * H, up.lo);
  let cap = mode(ends, up.hi - 0.35 * H, up.hi, 0.05 * H, up.hi);
  if (!/[A-Za-z0-9]/.test(str) || cap - base < 0.5 * unit) {
    // dashes, dots and quotes alone say nothing about the height
    base = up.lo;
    cap = up.lo + Math.max(H, 1.5 * unit);
  }
  if (rot % (Math.PI / 2) === 0) {
    // strokes of the row above or below slipped in: the box, less its margins, gives the height
    const [lo, hi] = [box.minX * u.x + box.minY * u.y, box.maxX * u.x + box.maxY * u.y].sort((p, q) => p - q);
    const room = hi - lo - 2 * unit;
    if (room > 0.5 * unit && cap - base > 1.4 * room) {
      base = lo + 1.1 * unit;
      cap = hi - 0.9 * unit;
    }
  }
  let start = along.lo;
  let width = along.hi - along.lo;
  if (n === 1) {
    // a lone 1 or I is far narrower than its letter cell
    const cellW = Math.max(width, 0.75 * (cap - base));
    start -= (cellW - width) / 2;
    width = cellW;
  }
  return {
    text: str,
    p: { x: start * d.x + base * u.x, y: start * d.y + base * u.y },
    rot,
    fs: (cap - base) / CAP_FROM_EM,
    width,
    color: strokes[0].stroke?.color ?? strokes[0].fill?.color ?? '#000000',
    ocg: strokes[0].ocg,
  };
}

/** Clearance (mm) between the foot of the letters and the edge of an SHX box, and letters reaching below it. */
const FOOT = 0.92;
const DESCENDS = /[,;()_Qgjpqy]/;

/** Replace the strokes inside each SHX box by the text they draw. Boxes without strokes are ignored. */
export function strokesToText(paths: VPath[], shx: ShxText[], W: Mat, unit: number): { paths: VPath[]; frags: TextFrag[] } {
  if (!shx.length) return { paths, frags: [] };
  const pad = 0.15 * unit;
  // the boxes stand clear of the letters, most at the foot: what reaches into the margin is something else
  const inside = (b: BBox, r: BBox, up: boolean, str: string) => {
    const [x, top, foot] = up ? [0.5, 0.35, 0.35] : [0.35, 0.4, DESCENDS.test(str) ? 0.6 : FOOT];
    return b.minX >= r.minX + x * unit && b.maxX <= r.maxX - x * unit && b.minY >= r.minY + foot * unit && b.maxY <= r.maxY - top * unit;
  };
  const boxes = shx.map((t) => rectBox(t.rect, W));
  const cell = 10 * unit;
  const grid = new Map<string, number[]>();
  boxes.forEach((b, i) => {
    for (let x = Math.floor(b.minX / cell); x <= Math.floor(b.maxX / cell); x++)
      for (let y = Math.floor(b.minY / cell); y <= Math.floor(b.maxY / cell); y++) {
        const key = x + ',' + y;
        const l = grid.get(key);
        if (l) l.push(i);
        else grid.set(key, [i]);
      }
  });
  const thin: number[][] = shx.map(() => []);
  const filled: number[][] = shx.map(() => []);
  const margin: number[][] = shx.map(() => []);
  paths.forEach((p, i) => {
    if (p.fill && lightness(p.fill.color) >= 0.9) return;
    // letters are plotted as straight strokes; curves are symbols the text sits in
    if (p.subs.some((s) => s.segs.some((g) => g.k !== 0))) return;
    const b = pathBox(p);
    const c = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
    let best = -1;
    let bd = Infinity;
    let bup = false;
    for (const j of grid.get(Math.floor(c.x / cell) + ',' + Math.floor(c.y / cell)) ?? []) {
      const r = boxes[j];
      if (b.minX < r.minX - pad || b.maxX > r.maxX + pad || b.minY < r.minY - pad || b.maxY > r.maxY + pad) continue;
      // boxes of neighbouring rows overlap: the stroke belongs to the row it is centred in
      const w = r.maxX - r.minX;
      const h = r.maxY - r.minY;
      const up = runsUp(shx[j].str.length, w, h);
      // underlines stay lines
      const long = up ? b.maxY - b.minY : b.maxX - b.minX;
      if (shx[j].str.length > 2 && long > 0.75 * (up ? h : w) && (up ? b.maxX - b.minX : b.maxY - b.minY) < 0.05 * unit) continue;
      const d = up ? Math.abs(c.x - (r.minX + r.maxX) / 2) / w : Math.abs(c.y - (r.minY + r.maxY) / 2) / h;
      if (d < bd) {
        bd = d;
        best = j;
        bup = up;
      }
    }
    if (best < 0) return;
    if (inside(b, boxes[best], bup, shx[best].str)) (p.fill ? filled : thin)[best].push(i);
    else if (!p.fill) margin[best].push(i);
  });
  const gone = new Set<number>();
  const frags: TextFrag[] = [];
  shx.forEach((t, j) => {
    // fills only draw letters when nothing else does (text with a plotted lineweight)
    const idx = [thin[j], filled[j], margin[j]].find((l) => l.length) ?? [];
    // a string that is not plotted (hidden, clipped) has at most a stray line in its box, not a stroke per letter
    if (!idx.length || idx.length < 0.5 * t.str.replace(/\s/g, '').length) return;
    // lettering turned edge-on to the sheet plots as a flat line: nobody can read it, so it is not text
    if (t.str.length > 2) {
      const b = idx.map((i) => pathBox(paths[i]));
      const flat = (lo: 'minX' | 'minY', hi: 'maxX' | 'maxY') => Math.max(...b.map((q) => q[hi])) - Math.min(...b.map((q) => q[lo])) < 0.05 * unit;
      if (flat('minX', 'maxX') || flat('minY', 'maxY')) return;
    }
    const fit = (l: number[]) => fitText(t.str, l.map((i) => paths[i]), boxes[j], unit);
    let own = idx;
    let f = fit(own);
    if (f.rot === Math.PI / 2 && !DESCENDS.test(t.str)) {
      // reading up the page, the foot of the letters is on the right
      const clear = idx.filter((i) => pathBox(paths[i]).maxX <= boxes[j].maxX - FOOT * unit);
      if (clear.length && clear.length < idx.length) f = fit((own = clear));
    }
    for (const i of own) gone.add(i);
    frags.push(f);
  });
  return { paths: paths.filter((_, i) => !gone.has(i)), frags };
}

/** Only the lettering of a plot that is drawn as lines. */
export const letteringOf = (paths: VPath[], unit: number): TextFrag[] => readStrokeText(dropDoubles(paths, unit), unit).frags;

/**
 * All clean-up passes. unit = world units per paper mm. A plot that names its SHX strings names all of them. With
 * none, `lettering` says whether to read the lettering itself; such plots also draw their fills with outlines and
 * their round shapes in pieces. `lettering` undefined: a drawing imported before any of that, which must come out
 * as it did.
 */
export function cleanCadPlot(paths: VPath[], shx: ShxText[], W: Mat, unit: number, lettering?: boolean): { paths: VPath[]; frags: TextFrag[] } {
  const once = dropDoubles(paths, unit);
  const t = shx.length || !lettering ? strokesToText(once, shx, W, unit) : readStrokeText(once, unit);
  if (lettering === undefined || shx.length) return { paths: stripsToLines(scanFills(t.paths, unit), unit), frags: t.frags };
  const bare = dropOutlines(t.paths, unit);
  return { paths: stripsToLines(scanFills(joinCircles(joinStrips(bare.paths, unit), unit), unit), unit, bare.edges), frags: t.frags };
}
