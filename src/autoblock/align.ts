// Lining text up with the drawing around it: the middle of the tank it is in, the sides and middles
// of the parts near it. Only geometry; the commands and the dragging are in align-tools.ts.

import { type BBox, type Vec2, bboxEmpty, bboxOf, dist, rotate } from '../core/geom';
import { translateEntity } from '../core/entity-utils';
import type { MTextEnt, TextEnt } from '../core/types';
import { mtextBox, realignMText, realignText } from '../features/draw/geometry';
import { textWidth } from '../core/text-metrics';
import type { Prim } from '../render/flatten';

export type Words = TextEnt | MTextEnt;
/** Which side of a text stays put when it changes: -1 left or bottom, 0 the middle, 1 right or top. */
type Side = -1 | 0 | 1;

export const middleOf = (b: BBox): Vec2 => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });

/** The text held by its middle, without moving it. */
function byMiddle(e: Words): Words {
  return e.type === 'text' ? realignText(e, 'center', 'middle') : realignMText(e, 5);
}

/** The letters as they are seen, without the room fonts keep above and below them. */
export function wordsBox(e: Words): BBox {
  const c = byMiddle(e).p;
  const { w, h } = e.type === 'text' ? { w: textWidth(e.text, e.height, e.font, e.widthFactor ?? 1), h: e.height } : mtextBox(e);
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => rotate({ x: (x * w) / 2, y: (y * h) / 2 }, e.rot));
  return bboxOf(corners.map((p) => ({ x: c.x + p.x, y: c.y + p.y })));
}

/** Held on these sides without moving, so that it stays lined up when it gets longer, shorter or smaller. */
export function holdBy(e: Words, x: Side | undefined, y: Side | undefined): Words {
  if (x === 0 && y === 0) return byMiddle(e);
  if (Math.abs(Math.sin(e.rot)) > 1e-6 || Math.cos(e.rot) < 0) return e;
  if (e.type === 'text') return realignText(e, x === undefined ? e.align : x < 0 ? 'left' : x > 0 ? 'right' : 'center', y === 0 ? 'middle' : e.valign);
  const at = Math.max(1, e.attach || 1) - 1;
  return realignMText(e, (y === 0 ? 1 : Math.floor(at / 3)) * 3 + (x === undefined ? at % 3 : x + 1) + 1);
}

// ------------------------------------------------------------------ what is around

interface Outline {
  pts: Vec2[];
  box: BBox;
}

export interface Around {
  /** Closed shapes, also those drawn as loose lines and arcs that meet end to end. */
  shapes: Outline[];
  lines: [Vec2, Vec2][];
  /** Boxes text can line up with. */
  parts: BBox[];
}

function arcPts(p: Extract<Prim, { k: 'arc' }>): Vec2[] {
  let sweep = p.full ? Math.PI * 2 : (p.a1 - p.a0) % (Math.PI * 2);
  if (sweep <= 0) sweep += Math.PI * 2;
  const n = Math.max(4, Math.ceil(sweep / (Math.PI / 24)));
  return Array.from({ length: n + 1 }, (_, i) => ({ x: p.c.x + p.r * Math.cos(p.a0 + (sweep * i) / n), y: p.c.y + p.r * Math.sin(p.a0 + (sweep * i) / n) }));
}

/** Strokes that meet end to end, all the way around. */
function chains(strokes: Vec2[][], tol: number): Vec2[][] {
  const nodes: { p: Vec2; on: Set<number> }[] = [];
  const nodeAt = (p: Vec2, i: number) => {
    let n = nodes.findIndex((o) => dist(o.p, p) <= tol);
    if (n < 0) n = nodes.push({ p, on: new Set() }) - 1;
    nodes[n].on.add(i);
    return n;
  };
  const ends = strokes.map((s, i) => [nodeAt(s[0], i), nodeAt(s[s.length - 1], i)]);
  // what ends in the open is not part of an outline
  const loose = nodes.map((n, i) => ({ n, i })).filter(({ n }) => n.on.size === 1).map(({ i }) => i);
  while (loose.length) {
    const [s] = nodes[loose.pop()!].on;
    if (s === undefined) continue;
    for (const k of ends[s]) {
      nodes[k].on.delete(s);
      if (nodes[k].on.size === 1) loose.push(k);
    }
  }
  const out: Vec2[][] = [];
  const done = new Set<number>();
  strokes.forEach((_, first) => {
    if (done.has(first) || !nodes[ends[first][0]].on.has(first)) return;
    const pts: Vec2[] = [];
    let s = first;
    let from = ends[first][0];
    const start = from;
    for (;;) {
      done.add(s);
      const back = ends[s][0] !== from;
      pts.push(...(back ? [...strokes[s]].reverse() : strokes[s]));
      from = back ? ends[s][0] : ends[s][1];
      if (from === start) return void out.push(pts);
      const next = [...nodes[from].on].filter((i) => i !== s);
      // (a fork: it is not clear which way the outline goes)
      if (next.length !== 1 || done.has(next[0])) return;
      s = next[0];
    }
  });
  return out;
}

export function around(prims: Prim[], words: BBox[], textHeight: number): Around {
  const out: Around = { shapes: [], lines: [], parts: [...words] };
  const open: Vec2[][] = [];
  for (const p of prims) {
    if (p.k === 'image' || p.k === 'text') continue;
    const runs: Vec2[][] = [[]];
    for (const q of p.k === 'arc' ? arcPts(p) : p.pts) Number.isFinite(q.x) ? runs[runs.length - 1].push(q) : runs.push([]);
    for (const pts of runs) {
      if (pts.length < 2) continue;
      const ring = p.k === 'arc' ? p.full : p.k === 'wipe' || p.closed || (pts.length > 3 && dist(pts[0], pts[pts.length - 1]) < textHeight * 0.02);
      const box = bboxOf(pts);
      out.parts.push(box);
      const segs = pts.slice(1).map((q, i): [Vec2, Vec2] => [pts[i], q]);
      if (ring) segs.push([pts[pts.length - 1], pts[0]]);
      out.lines.push(...segs);
      // the straight sides of a shape are parts too
      const straight = ([s, t]: [Vec2, Vec2]) => Math.min(Math.abs(s.x - t.x), Math.abs(s.y - t.y)) < dist(s, t) * 1e-3;
      if (p.k !== 'arc' && segs.length > 1) for (const s of segs) if (dist(s[0], s[1]) > textHeight * 2 && straight(s)) out.parts.push(bboxOf(s));
      if (ring) out.shapes.push({ pts, box });
      else open.push(pts);
    }
  }
  if (open.length <= 1500) for (const pts of chains(open, textHeight * 0.05)) {
    const box = bboxOf(pts);
    out.shapes.push({ pts, box });
    out.parts.push(box);
  }
  return out;
}

function inside(pts: Vec2[], p: Vec2): boolean {
  let on = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) on = !on;
  }
  return on;
}

/** The first line met from p in each direction (infinite: none). */
function walls(lines: [Vec2, Vec2][], p: Vec2): BBox {
  const b: BBox = { minX: -Infinity, minY: -Infinity, maxX: Infinity, maxY: Infinity };
  for (const [s, t] of lines) {
    if (s.y > p.y !== t.y > p.y) {
      const x = s.x + ((t.x - s.x) * (p.y - s.y)) / (t.y - s.y);
      if (x >= p.x) b.maxX = Math.min(b.maxX, x);
      if (x <= p.x) b.minX = Math.max(b.minX, x);
    }
    if (s.x > p.x !== t.x > p.x) {
      const y = s.y + ((t.y - s.y) * (p.x - s.x)) / (t.x - s.x);
      if (y >= p.y) b.maxY = Math.min(b.maxY, y);
      if (y <= p.y) b.minY = Math.max(b.minY, y);
    }
  }
  return b;
}

/**
 * What a text of this size at p is in: the smallest closed shape it fits in, or else the lines on
 * all four sides, or on two opposite ones (the box is infinite in the open direction).
 */
export function roomAt(a: Around, p: Vec2, w: number, h: number): BBox | null {
  const size = (b: BBox) => (b.maxX - b.minX) * (b.maxY - b.minY);
  const holds = a.shapes.filter((s) => p.x > s.box.minX && p.x < s.box.maxX && p.y > s.box.minY && p.y < s.box.maxY && inside(s.pts, p)).sort((x, y) => size(x.box) - size(y.box));
  const fit = holds.find((s) => s.box.maxX - s.box.minX >= w && s.box.maxY - s.box.minY >= h) ?? holds.at(-1);
  if (fit) return fit.box;
  const b = walls(a.lines, p);
  const wide = Number.isFinite(b.minX) && Number.isFinite(b.maxX);
  const high = Number.isFinite(b.minY) && Number.isFinite(b.maxY);
  if (!wide && !high) return null;
  return { minX: wide ? b.minX : -Infinity, maxX: wide ? b.maxX : Infinity, minY: high ? b.minY : -Infinity, maxY: high ? b.maxY : Infinity };
}

// ------------------------------------------------------------------ while it is dragged

export interface Lined {
  /** How much further it has to go to be lined up. */
  d: Vec2;
  /** The side it is lined up by (undefined: not lined up in this direction). */
  x?: Side;
  y?: Side;
  /** Lines that show what it is lined up with. */
  show: [Vec2, Vec2][];
}

/** Where a box lines up with something less than tol away. */
export function lineUp(a: Around, b: BBox, tol: number): Lined {
  const c = middleOf(b);
  const room = roomAt(a, c, b.maxX - b.minX, b.maxY - b.minY);
  const out: Lined = { d: { x: 0, y: 0 }, show: [] };
  const along = (axis: 'x' | 'y') => {
    const [lo, hi, lo2, hi2] = axis === 'x' ? (['minX', 'maxX', 'minY', 'maxY'] as const) : (['minY', 'maxY', 'minX', 'maxX'] as const);
    let best: { off: number; far: number; side: Side; part: BBox } | null = null;
    const offer = (off: number, side: Side, part: BBox, reach = tol, far = Math.abs(off)) => {
      if (Math.abs(off) <= reach && (!best || far < best.far - 1e-9)) best = { off, far, side, part };
    };
    // the middle of what it is in goes before everything else
    if (room && Number.isFinite(room[lo])) offer((room[lo] + room[hi]) / 2 - c[axis], 0, room, tol * 1.5, -1);
    for (const p of a.parts) {
      offer((p[lo] + p[hi]) / 2 - c[axis], 0, p);
      if (p[hi] - p[lo] > tol / 4) {
        offer(p[lo] - b[lo], -1, p);
        offer(p[hi] - b[hi], 1, p);
      }
    }
    const got = best as { off: number; side: Side; part: BBox } | null;
    if (!got) return;
    out.d[axis] = got.off;
    out[axis] = got.side;
    const at = (got.side < 0 ? b[lo] : got.side > 0 ? b[hi] : c[axis]) + got.off;
    const from = Math.min(b[lo2], Number.isFinite(got.part[lo2]) ? got.part[lo2] : b[lo2]);
    const to = Math.max(b[hi2], Number.isFinite(got.part[hi2]) ? got.part[hi2] : b[hi2]);
    out.show.push(axis === 'x' ? [{ x: at, y: from }, { x: at, y: to }] : [{ x: from, y: at }, { x: to, y: at }]);
  };
  along('x');
  along('y');
  return out;
}

// ------------------------------------------------------------------ moved in one go

export const boxOf = (texts: Words[]): BBox => {
  const b = texts.map(wordsBox);
  return b.reduce((m, n) => ({ minX: Math.min(m.minX, n.minX), minY: Math.min(m.minY, n.minY), maxX: Math.max(m.maxX, n.maxX), maxY: Math.max(m.maxY, n.maxY) }), bboxEmpty());
};

/** The texts in the middle of a room; several of them stay lines under each other. */
export function centerIn(texts: Words[], room: BBox): Words[] {
  const all = middleOf(boxOf(texts));
  const to = middleOf(room);
  const wide = Number.isFinite(room.minX) && Number.isFinite(room.maxX);
  const high = Number.isFinite(room.minY) && Number.isFinite(room.maxY);
  const upright = texts.every((e) => Math.abs(Math.sin(e.rot)) > 0.7);
  return texts.map((e) => {
    const own = middleOf(wordsBox(e));
    const d = { x: wide ? to.x - (upright ? all.x : own.x) : 0, y: high ? to.y - (upright ? own.y : all.y) : 0 };
    return holdBy(translateEntity(e, d) as Words, wide ? 0 : undefined, high ? 0 : undefined);
  });
}

export interface Spot {
  /** Middle of the text there. */
  at: Vec2;
  x: Side;
  y: Side;
  name?: string;
}

/** The places a text can have at a part: around it, and in it as far as it fits. */
export function spotsAt(part: BBox, w: number, h: number, gap: number): Spot[] {
  const c = middleOf(part);
  const across = (lo: number, hi: number, size: number) => {
    const mid = (lo + hi) / 2;
    const list: { at: number; side: Side; out: boolean }[] = [
      { at: lo - gap - size / 2, side: 1, out: true },
      { at: mid, side: 0, out: false },
      { at: hi + gap + size / 2, side: -1, out: true },
    ];
    if (hi - lo > size + gap * 2) list.push({ at: lo + gap + size / 2, side: -1, out: false }, { at: hi - gap - size / 2, side: 1, out: false });
    return list;
  };
  const xs = across(part.minX, part.maxX, w);
  const ys = across(part.minY, part.maxY, h);
  const name = (x: (typeof xs)[0], y: (typeof ys)[0]) =>
    !x.side && !y.side ? 'Middle' : !x.side && y.out ? (y.at > c.y ? 'Above' : 'Below') : !y.side && x.out ? (x.at < c.x ? 'Left' : 'Right') : undefined;
  return xs.flatMap((x) => ys.filter((y) => !(x.out && y.out)).map((y) => ({ at: { x: x.at, y: y.at }, x: x.side, y: y.side, name: name(x, y) })));
}

/** The texts moved to a spot as one block. */
export function putAt(texts: Words[], s: Spot): Words[] {
  const all = boxOf(texts);
  const c = middleOf(all);
  const d = { x: s.at.x - c.x, y: s.at.y - c.y };
  return texts.map((e) => {
    const own = wordsBox(e);
    // each line goes to the side the block is held by
    const side = s.x < 0 ? all.minX - own.minX : s.x > 0 ? all.maxX - own.maxX : (all.minX + all.maxX - own.minX - own.maxX) / 2;
    return holdBy(translateEntity(e, { x: d.x + (Math.abs(Math.sin(e.rot)) < 1e-6 ? side : 0), y: d.y }) as Words, s.x, s.y === 0 ? 0 : undefined);
  });
}
