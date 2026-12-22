// Lines that arrive in pieces: plotted sheets draw every dash of a dashed line, and every stretch
// between the small circles of a data link, as a line of its own. Each comes back as one polyline
// with the matching linetype. Pure; sizes in paper millimetres (`unit` = drawing units per paper mm).

import { type BBox, type Vec2, distPointSeg } from '../core/geom';
import { DEFAULT_LINETYPES } from '../core/linetypes';
import type { Entity } from '../core/types';
import { Grid, type Item, distPointCurve, makeItem } from './geometry';

/** A line put back together: its vertices and how it is drawn. */
export interface LinePath {
  pts: Vec2[];
  linetype: string;
  ltscale: number;
}

export interface JoinedLine {
  path: LinePath;
  used: Item[];
}

/** One drawn line that is both a signal and the divider of a bubble, cut where it enters the symbol. */
export interface Split {
  whole: Item;
  parts: Item[];
}

/** Id of part k of n of a cut line. */
const partId = (id: string, k: number, n: number) => `${id}~${k}/${n}`;

/** Straight strokes that run on through the middle of a symbol, cut at its edges. `boxes`: the symbols. */
function cutAtSymbols(items: Item[], boxes: BBox[], unit: number): Split[] {
  if (!boxes.length) return [];
  const grid = new Grid(5 * unit);
  boxes.forEach((b, k) => grid.add(k, b));
  const tol = 0.15 * unit;
  const out: Split[] = [];
  for (const it of items) {
    if (it.e.type !== 'line' || (it.straight !== 'h' && it.straight !== 'v')) continue;
    const [u, v] = it.straight === 'h' ? (['x', 'y'] as const) : (['y', 'x'] as const);
    const [lo, hi] = u === 'x' ? (['minX', 'maxX'] as const) : (['minY', 'maxY'] as const);
    const [vlo, vhi] = u === 'x' ? (['minY', 'maxY'] as const) : (['minX', 'maxX'] as const);
    const { p1, p2 } = it.e;
    const at = p1[v];
    const cuts = new Set<number>();
    for (const k of grid.query(it.box, tol)) {
      const b = boxes[k];
      // through the middle, from side to side
      if (Math.abs((b[vlo] + b[vhi]) / 2 - at) > 2 * tol || it.box[lo] > b[lo] + tol || it.box[hi] < b[hi] - tol) continue;
      for (const x of [b[lo], b[hi]]) if (x > it.box[lo] + 0.5 * unit && x < it.box[hi] - 0.5 * unit && ![...cuts].some((y) => Math.abs(x - y) < 0.5 * unit)) cuts.add(x);
    }
    if (!cuts.size) continue;
    const forward = p1[u] <= p2[u];
    const stops = [p1[u], ...[...cuts].sort((x, y) => (forward ? x - y : y - x)), p2[u]];
    const n = stops.length - 1;
    const point = (x: number): Vec2 => (u === 'x' ? { x, y: at } : { x: at, y: x });
    out.push({ whole: it, parts: stops.slice(1).map((x, k) => makeItem({ ...it.e, id: partId(it.e.id, k + 1, n), p1: k ? point(stops[k]) : p1, p2: k + 1 < n ? point(x) : p2 } as Entity, it.i)!) });
  }
  return out;
}

/** Longest dash (phantom lines have long ones) and widest gap of a dashed line. */
const DASH_MAX = 14;
const GAP = [0.2, 2.5] as const;
/** The same where the line steps over another one, and in a data link, which also stops for lettering. */
const GAP_OVER = 5.5;
/** The widest break of a data link, round lettering and a pipe. */
const GAP_LINK = 11;
/** Pieces of a pipe broken where it crosses others are longer than dashes. */
const DASH_TYPICAL = 6;
/** Radius of the circles on a data link. */
const MARK_R = [0.15, 0.9] as const;

const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
/** The vertices of an open run of straight strokes (a dash can go round a corner). */
const vertices = (it: Item): Vec2[] => [(it.curves[0] as { a: Vec2 }).a, ...it.curves.map((c) => (c as { b: Vec2 }).b)];
const median = (v: number[]) => v.slice().sort((x, y) => x - y)[v.length >> 1];

/** A circle, whole or in arcs. */
const circleOf = (it: Item) => it.circle ?? (it.e.type === 'circle' ? { c: it.e.c, r: it.e.r } : null);

/** Points in square cells: many thousands of ends, each asked for its neighbours. */
class Points {
  private cells = new Map<number, number[]>();
  constructor(
    private pts: Vec2[],
    private cell: number,
  ) {
    pts.forEach((p, k) => {
      const key = this.key(Math.floor(p.x / cell), Math.floor(p.y / cell));
      const at = this.cells.get(key);
      if (at) at.push(k);
      else this.cells.set(key, [k]);
    });
  }
  private key(i: number, j: number) {
    return i * 4194304 + j;
  }
  /** The points in a box, `pad` wider all round. */
  in(b: BBox, pad: number): number[] {
    const out: number[] = [];
    const [x0, x1, y0, y1] = [b.minX - pad, b.maxX + pad, b.minY - pad, b.maxY + pad];
    for (let i = Math.floor(x0 / this.cell); i <= Math.floor(x1 / this.cell); i++)
      for (let j = Math.floor(y0 / this.cell); j <= Math.floor(y1 / this.cell); j++)
        for (const k of this.cells.get(this.key(i, j)) ?? []) {
          const p = this.pts[k];
          if (p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1) out.push(k);
        }
    return out;
  }
}

interface Link {
  /** End it leads to: 2 x piece + 0 / 1. */
  to: number;
  gap: number;
  /** The circle drawn in the gap. */
  mark?: Item[];
  /** Something else runs through the gap. */
  over?: boolean;
  /** The corner the line turns between the two ends. */
  via?: Vec2;
}

/**
 * `symbols`: strokes that belong to a boxed symbol and are no lines; `boxes`: those symbols. `splits` holds the
 * drawn lines of which only a part went into a joined line.
 */
export function joinLines(drawn: Item[], unit: number, symbols: ReadonlySet<Item> = new Set(), boxes: BBox[] = []): { lines: JoinedLine[]; splits: Split[] } {
  const round = drawn.flatMap((it) => {
    const c = circleOf(it);
    return c && c.r >= 2 * unit && c.r <= 5 * unit && (!it.circle || it.circleRep) ? [{ minX: c.c.x - c.r, minY: c.c.y - c.r, maxX: c.c.x + c.r, maxY: c.c.y + c.r }] : [];
  });
  const cut = new Map(cutAtSymbols(drawn, [...boxes, ...round], unit).map((s) => [s.whole, s]));
  const items = cut.size ? drawn.flatMap((it) => cut.get(it)?.parts ?? [it]) : drawn;
  const eps = 0.06 * unit;
  const all = new Grid(2 * unit);
  items.forEach((it, k) => {
    if (it.kind !== 'text') all.add(k, it.box);
  });
  const near = (p: Vec2, r: number) => [...all.query({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, r)].map((k) => items[k]).filter(({ box: b }) => b.minX <= p.x + r && b.maxX >= p.x - r && b.minY <= p.y + r && b.maxY >= p.y - r);
  const plain = items.filter((it) => !symbols.has(it) && (it.e.type === 'line' || it.e.type === 'polyline') && it.kind === 'open' && it.curves.length <= 6 && it.curves.every((c) => c.k === 'seg') && it.len > 0.15 * unit && /^(|BYLAYER|CONTINUOUS)$/i.test(it.e.linetype ?? ''));
  const look = (it: Item) => `${it.e.layer}|${it.e.color ?? ''}|${it.e.lineweight ?? ''}`;
  const marks = items.filter((it) => {
    const c = circleOf(it);
    return !!c && c.r >= MARK_R[0] * unit && c.r <= MARK_R[1] * unit;
  });
  const markSet = new Set(marks);
  const markGrid = new Grid(5 * unit);
  marks.forEach((m, k) => markGrid.add(k, m.box));
  const bubbles = items.flatMap((it) => {
    const c = circleOf(it);
    return c && c.r >= 2 * unit ? [c] : [];
  });

  // the short slanted strokes across a pneumatic line
  const slashes = plain.filter((it) => it.straight === 'd' && it.len >= 0.6 * unit && it.len <= 3 * unit);
  const slashSet = new Set(slashes);
  const slashGrid = new Grid(2 * unit);
  slashes.forEach((s, k) => slashGrid.add(k, s.box));
  const across = (it: Item) =>
    it.curves.flatMap((c) => {
      const { a, b } = c as { a: Vec2; b: Vec2 };
      const L = dist(a, b);
      return [...slashGrid.query(it.box, 0)].map((k) => slashes[k]).filter((s) => {
        const [p, q] = vertices(s);
        const cos = Math.abs((q.x - p.x) * (b.x - a.x) + (q.y - p.y) * (b.y - a.y)) / (L * s.len);
        return cos > 0.25 && cos < 0.9 && distPointSeg({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, a, b) <= 0.25 * unit;
      });
    });

  const strokes = new Set(plain.filter((it) => !slashSet.has(it)).flatMap(across));
  // a signal ends at a bubble or on top of a diaphragm
  const atInstrument = (p: Vec2) =>
    bubbles.some((c) => Math.abs(dist(p, c.c) - c.r) <= 4 * eps) ||
    near(p, 2 * eps).some((it) => it.curves.length <= 2 && it.curves.some((c) => c.k === 'arc' && !c.full && c.r >= unit && c.r <= 2.4 * unit && c.a1 - c.a0 > 2.7 && distPointCurve(p, c) <= 2 * eps));

  // a line stops for lettering and for the pipes it crosses: is there any between two points?
  const words = items.filter((it) => it.kind === 'text');
  const inBreak = (p: Vec2, q: Vec2) => {
    const b = { minX: Math.min(p.x, q.x), minY: Math.min(p.y, q.y), maxX: Math.max(p.x, q.x), maxY: Math.max(p.y, q.y) };
    return words.some(({ box: t }) => t.minX <= b.maxX + 0.5 * unit && t.maxX >= b.minX - 0.5 * unit && t.minY <= b.maxY && t.maxY >= b.minY);
  };

  const out: JoinedLine[] = [];
  const taken = new Set<Item>();

  const pass = (pieces: Item[], kind: 'data' | 'pneumatic' | 'dashed') => {
    const data = kind === 'data';
    // what does not count as something drawn at a joint
    const aside = kind === 'pneumatic' ? strokes : new Set<Item>();
    const path = pieces.map(vertices);
    const ends = path.flatMap((v) => [v[0], v[v.length - 1]]);
    // the way out of a piece at an end
    const dir = ends.map((p, k) => {
      const v = path[k >> 1];
      const q = k & 1 ? v[v.length - 2] : v[1];
      const d = dist(p, q);
      return { x: (p.x - q.x) / d, y: (p.y - q.y) / d };
    });
    const grid = new Points(ends, unit);
    const at = (p: Vec2, r: number) => grid.in({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, r).filter((k) => dist(ends[k], p) <= r);
    // an end where nothing else is drawn (but the circle that follows it)
    const freeAt: (boolean | undefined)[] = [];
    const free = (k: number) => (freeAt[k] ??= !near(ends[k], eps).some((it) => it !== pieces[k >> 1] && !markSet.has(it) && !aside.has(it) && it.curves.some((c) => distPointCurve(ends[k], c) <= eps)));
    const link: (Link | undefined)[] = ends.map(() => undefined);
    const pairs: { a: number; b: number; gap: number; mark?: Item[]; over?: boolean }[] = [];
    const reach = (data ? GAP_LINK : GAP_OVER) * unit;
    ends.forEach((p, a) => {
      // straight ahead
      const far = { x: p.x + dir[a].x * reach, y: p.y + dir[a].y * reach };
      const ahead = { minX: Math.min(p.x, far.x), minY: Math.min(p.y, far.y), maxX: Math.max(p.x, far.x), maxY: Math.max(p.y, far.y) };
      for (const b of grid.in(ahead, 0.3 * unit)) {
        if (b <= a || a >> 1 === b >> 1 || look(pieces[a >> 1]) !== look(pieces[b >> 1])) continue;
        const q = ends[b];
        const gap = dist(p, q);
        if (gap < GAP[0] * unit || gap > reach) continue;
        const u = { x: (q.x - p.x) / gap, y: (q.y - p.y) / gap };
        const off = (d: Vec2) => Math.abs(d.x * u.y - d.y * u.x);
        // in line, facing each other
        if (off(dir[a]) > 0.05 || off(dir[b]) > 0.05 || dir[a].x * u.x + dir[a].y * u.y < 0 || dir[b].x * u.x + dir[b].y * u.y > 0 || !free(a) || !free(b)) continue;
        let mark: Item[] | undefined;
        const m = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
        const over = near(m, gap / 2).some((it) => it.kind !== 'text' && it !== pieces[a >> 1] && it !== pieces[b >> 1] && it.curves.some((c) => distPointCurve(m, c) <= 0.35 * gap));
        if (gap > GAP[1] * unit && !over && !data) continue;
        if (gap > GAP_OVER * unit && !(off(dir[a]) < 0.01 && off(dir[b]) < 0.01 && inBreak(p, q))) continue;
        const on = [...markGrid.query({ minX: m.x, minY: m.y, maxX: m.x, maxY: m.y }, unit)].map((k) => marks[k]).filter((it) => {
          const c = circleOf(it)!;
          return dist(c.c, m) <= 0.2 * unit && 2 * c.r <= gap + 4 * eps && (data || 2 * c.r >= 0.35 * gap);
        });
        if (on.length) mark = on;
        // (with a ball in the gap it is no dash)
        if (mark && !data) continue;
        pairs.push({ a, b, gap, mark, over });
      }
    });
    // a circle right on a corner
    if (data)
      for (const m of marks) {
        const { c } = circleOf(m)!;
        const here = at(c, 0.5 * GAP_OVER * unit).filter((k) => {
          const d = dist(ends[k], c);
          return !link[k] && d > 0 && (dir[k].x * (c.x - ends[k].x) + dir[k].y * (c.y - ends[k].y)) / d > 0.9 && Math.abs(dir[k].x * (c.y - ends[k].y) - dir[k].y * (c.x - ends[k].x)) <= 0.4 * unit && free(k);
        });
        if (here.length !== 2) continue;
        const [a, b] = here;
        const den = dir[a].x * dir[b].y - dir[a].y * dir[b].x;
        if (Math.abs(den) < 0.3 || a >> 1 === b >> 1 || look(pieces[a >> 1]) !== look(pieces[b >> 1])) continue;
        const t = ((ends[b].x - ends[a].x) * dir[b].y - (ends[b].y - ends[a].y) * dir[b].x) / den;
        const via = { x: ends[a].x + t * dir[a].x, y: ends[a].y + t * dir[a].y };
        const gap = dist(ends[a], via) + dist(via, ends[b]);
        link[a] = { to: b, gap, mark: [m], via };
        link[b] = { to: a, gap, mark: [m], via };
      }
    for (const { a, b, gap, mark, over } of pairs.sort((x, y) => x.gap - y.gap)) {
      if (link[a] || link[b]) continue;
      link[a] = { to: b, gap, mark, over };
      link[b] = { to: a, gap, mark, over };
    }
    // corners: two pieces that end in one point where nothing else is drawn
    ends.forEach((p, a) => {
      if (link[a]) return;
      const here = at(p, 2.5 * eps).filter((k) => k !== a && k >> 1 !== a >> 1);
      if (here.length !== 1 || link[here[0]] || look(pieces[a >> 1]) !== look(pieces[here[0] >> 1])) return;
      const own = [pieces[a >> 1], pieces[here[0] >> 1]];
      if (near(p, 2.5 * eps).some((it) => !own.includes(it) && !aside.has(it) && it.curves.some((c) => distPointCurve(p, c) <= 2.5 * eps))) return;
      link[a] = { to: here[0], gap: 0 };
      link[here[0]] = { to: a, gap: 0 };
    });

    const done = new Set<number>();
    for (let i = 0; i < pieces.length; i++) {
      if (done.has(i)) continue;
      let start = 2 * i;
      for (let n = 0; n < pieces.length && link[start]; n++) {
        const next = link[start]!.to ^ 1;
        if (next === 2 * i) break;
        start = next;
      }
      const run: number[] = [];
      const links: Link[] = [];
      for (let e = start; ; ) {
        if (done.has(e >> 1)) break;
        done.add(e >> 1);
        run.push(e);
        const l = link[e ^ 1];
        if (!l) break;
        links.push(l);
        e = l.to;
      }
      if (run.length < 2 && kind !== 'pneumatic') continue;
      const own = run.map((e) => pieces[e >> 1]);
      const gaps = links.filter((l) => l.gap > 0);
      const circles = gaps.filter((l) => l.mark);
      const scale = (name: string, period: number) => {
        const lt = DEFAULT_LINETYPES.find((x) => x.name === name)!;
        const own = lt.marks?.[0].spacing ?? lt.pattern.reduce((s, x) => s + Math.abs(x), 0);
        return Math.round((period / unit / own) * 100) / 100;
      };
      let linetype: string;
      let ltscale: number;
      let extra: Item[] = [];
      if (kind === 'pneumatic') {
        extra = [...new Set(own.flatMap(across))];
        const tips = [ends[run[0]], ends[run[run.length - 1] ^ 1]];
        const total = own.reduce((s, it) => s + it.len, 0);
        // pairs, all leaning the same way; one pair alone marks a signal only at an instrument
        if (extra.length < 2 || (extra.length < 4 && !tips.some(atInstrument))) continue;
        linetype = 'ISA_PNEUMATIC';
        ltscale = Math.min(1, Math.max(0.4, scale(linetype, (2 * total) / extra.length)));
      } else if (data) {
        // two circles, or one that stands clear between the ends (a ball in a valve touches its body)
        const clear = circles.some((l) => l.gap >= 2 * circleOf(l.mark![0])!.r + 0.8 * unit);
        if (!clear && !circles.some((l) => dist(circleOf(l.mark![0])!.c, circleOf(circles[0].mark![0])!.c) > unit)) continue;
        const total = own.reduce((s, it) => s + it.len, 0) + gaps.reduce((s, l) => s + l.gap, 0);
        linetype = 'ISA_SOFTWARE';
        // the circles stay about as big and as far apart as drawn
        ltscale = Math.min(1, Math.max(0.5, scale(linetype, total / (circles.length + 1))));
      } else {
        // (a pipe is broken only where it steps over others)
        const clear = gaps.filter((l) => !l.over);
        const tips = [ends[run[0]], ends[run[run.length - 1] ^ 1]];
        // (two dashes will do from one instrument to the next)
        const short = run.length === 2 && clear.length === 1 && tips.every(atInstrument) && Math.abs(own[0].len - own[1].len) <= 0.5 * own[0].len;
        if (!short && (run.length < 3 || clear.length < 2 || clear.length < 0.4 * gaps.length)) continue;
        const dash = median(own.map((it) => it.len));
        const gap = median(clear.map((l) => l.gap));
        if (dash > DASH_TYPICAL * unit || clear.filter((l) => Math.abs(l.gap - gap) <= 0.25 * gap).length < 0.6 * clear.length) continue;
        // the end bars of fittings in parallel pipes line up like dashes, but each is met by its pipe
        const met = own.filter((it) => {
          const [v, w] = vertices(it);
          const m = { x: (v.x + w.x) / 2, y: (v.y + w.y) / 2 };
          return near(m, eps).some((o) => o !== it && o.curves.some((c) => distPointCurve(m, c) <= eps));
        });
        if (met.length > 0.4 * own.length) continue;
        // a divider across a bubble belongs to the bubble
        const box = own.reduce<BBox>((b, it) => ({ minX: Math.min(b.minX, it.box.minX), minY: Math.min(b.minY, it.box.minY), maxX: Math.max(b.maxX, it.box.maxX), maxY: Math.max(b.maxY, it.box.maxY) }), { ...own[0].box });
        if (bubbles.some((c) => [box.minX, box.maxX].every((x) => [box.minY, box.maxY].every((y) => dist({ x, y }, c.c) <= c.r + 4 * eps)))) continue;
        const long = own.filter((it) => it.len > 2.2 * dash).length;
        const phantom = long >= 2 && own.length - long >= long;
        // dashes are alike; the pieces of an outline broken by nozzles are not
        if (phantom ? own.length < 6 : own.filter((it) => it.len >= 0.65 * dash && it.len <= 1.5 * dash).length < 0.6 * own.length) continue;
        // a line at a bubble is a signal
        const signal = tips.some(atInstrument);
        const period = dash + gap;
        linetype = phantom ? 'PHANTOM' : signal ? 'ISA_ELECTRIC' : period >= 6.75 * unit ? 'DASHED' : 'HIDDEN';
        ltscale = phantom ? scale(linetype, 2 * dash + 3 * gap + median(own.filter((it) => it.len > 2.2 * dash).map((it) => it.len))) : scale(linetype, period);
      }
      if (!(ltscale > 0)) continue;
      const raw = run.flatMap((e, k) => [...(e & 1 ? path[e >> 1].slice().reverse() : path[e >> 1]), ...(links[k]?.via ? [links[k].via!] : [])]);
      // the corners only
      const pts = raw.slice(0, 1);
      for (let k = 1; k < raw.length; k++) {
        const last = pts[pts.length - 1];
        if (k < raw.length - 1 && (dist(last, raw[k]) <= eps || distPointSeg(raw[k], last, raw[k + 1]) <= eps)) continue;
        pts.push(raw[k]);
      }
      const used = [...new Set([...own, ...circles.flatMap((l) => l.mark!), ...extra])];
      for (const it of used) taken.add(it);
      out.push({ path: { pts, linetype, ltscale }, used });
    }
  };
  if (marks.length) pass(plain, 'data');
  if (strokes.size > 1)
    pass(
      plain.filter((it) => !taken.has(it) && !slashSet.has(it)),
      'pneumatic',
    );
  pass(
    plain.filter((it) => !taken.has(it) && it.len <= DASH_MAX * unit),
    'dashed',
  );
  return { lines: out, splits: [...cut.values()].filter((s) => s.parts.some((p) => taken.has(p))) };
}
