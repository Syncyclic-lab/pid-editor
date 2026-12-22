// Redline notes: a text with a leader to what it is about, and maybe the bubble of its tag.
// Picked, a note is a box: drag a corner to scale it, its middle to move it, the arrow to point
// it elsewhere. The leader stays on the side of the box that faces the arrow.

import { type Vec2, rotate, sub } from '../core/geom';
import { textAnchorOffset, textWidth } from '../core/text-metrics';
import type { CircleEnt, Entity, MTextEnt, PolylineEnt, TextEnt } from '../core/types';
import { mtextBox } from '../features/draw/geometry';
import { isRedline } from './context';

export type NoteText = TextEnt | MTextEnt;

export const isNote = (e: Entity) => isRedline(e) && e.data!['rl.kind'] === 'note';
const inBubble = (e: Entity) => e.data?.['rl.part'] === 'bubble';
/** The words of a note (not the reference in its bubble). */
export const isNoteText = (e: Entity): e is NoteText => isNote(e) && !inBubble(e) && (e.type === 'text' || e.type === 'mtext');

/** Space between the words and the leader, per unit of text height. */
const GAP = 1 / 3;

/** Where the text goes for a leader that starts at `at` and points to `tip`. */
export function notePlace(at: Vec2, tip: Vec2, height: number): { p: Vec2; attach: number } {
  const left = at.x < tip.x;
  return { p: { x: at.x + (left ? -1 : 1) * height * GAP, y: at.y }, attach: left ? 6 : 4 };
}

const world = (t: NoteText, q: Vec2): Vec2 => {
  const r = rotate(q, t.rot);
  return { x: t.p.x + r.x, y: t.p.y + r.y };
};

/** Box around the words, along the text and relative to its insertion point. */
function box(t: NoteText) {
  let x: number, y: number, w: number, h: number;
  if (t.type === 'mtext') {
    ({ w, h } = mtextBox(t));
    x = (-((t.attach - 1) % 3) / 2) * w;
    y = (Math.floor((t.attach - 1) / 3) / 2) * h - h;
  } else {
    w = textWidth(t.text, t.height, t.font, t.widthFactor ?? 1);
    h = t.height;
    const o = textAnchorOffset(w, h, t.align, t.valign);
    x = o.dx;
    y = o.dy;
  }
  const g = t.height * GAP;
  return { minX: x - g, minY: y - g, maxX: x + w + g, maxY: y + h + g };
}

/** Corners of a note: bottom left, bottom right, top right, top left. */
export function noteCorners(t: NoteText): Vec2[] {
  const b = box(t);
  return [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY }].map((q) => world(t, q));
}

const middle = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** Where the leader leaves the box. */
function leaderStart(t: NoteText, tip: Vec2): Vec2 {
  const b = box(t);
  const q = rotate(sub(tip, t.p), -t.rot);
  const eps = t.height * 1e-6;
  const x = (b.minX + b.maxX) / 2;
  const y = (b.minY + b.maxY) / 2;
  if (q.x <= b.minX + eps) return world(t, { x: b.minX, y });
  if (q.x >= b.maxX - eps) return world(t, { x: b.maxX, y });
  return world(t, { x, y: q.y < y ? b.minY : b.maxY });
}

/** Grips of one part of a note: the corners and middle of the text, the arrow, the bubble. */
export function noteGrips(e: Entity): Vec2[] {
  if (isNoteText(e)) {
    const c = noteCorners(e);
    return [...c, middle(c[0], c[2])];
  }
  if (e.type === 'polyline') return e.pts.slice(-1);
  return e.type === 'circle' ? [e.c] : [];
}

/** Put new text in a note: the leader and the bubble follow. */
export function withText(parts: Entity[], next: NoteText): Entity[] {
  const old = parts.find(isNoteText);
  if (!old) return [next];
  const d = sub(noteCorners(next)[2], noteCorners(old)[2]);
  const by = (p: Vec2): Vec2 => ({ x: p.x + d.x, y: p.y + d.y });
  return parts.map((e) => {
    if (e.id === old.id) return next;
    if (inBubble(e)) return e.type === 'circle' ? { ...e, c: by(e.c) } : e.type === 'text' ? { ...e, p: by(e.p) } : e;
    if (e.type !== 'polyline') return e;
    const tip = e.pts[e.pts.length - 1];
    return { ...e, pts: [leaderStart(next, tip), ...e.pts.slice(1)] };
  });
}

/** Every part of a note after grip `index` of e (see noteGrips) was dragged to p. */
export function moveNoteGrip(parts: Entity[], e: Entity, index: number, p: Vec2, minHeight: number): Entity[] {
  if (!isNoteText(e)) {
    if (e.type === 'circle') return parts.filter(inBubble).map((x) => (x.type === 'text' ? { ...x, p } : { ...(x as CircleEnt), c: p }));
    const text = parts.find(isNoteText);
    const line = e as PolylineEnt;
    return [{ ...line, pts: [text ? leaderStart(text, p) : line.pts[0], ...line.pts.slice(1, -1), p] }];
  }
  const grips = noteGrips(e);
  if (index > 3) {
    const d = sub(p, grips[4]);
    return withText(parts, { ...e, p: { x: e.p.x + d.x, y: e.p.y + d.y } });
  }
  return withText(parts, scaleNote(e, index, p, minHeight));
}

/** A text after corner `index` of its box was dragged to p. */
export function scaleNote(e: NoteText, index: number, p: Vec2, minHeight: number): NoteText {
  const grips = noteCorners(e);
  // the opposite corner stays where it is
  const fixed = grips[(index + 2) % 4];
  const diag = sub(grips[index], fixed);
  const to = sub(p, fixed);
  const s = Math.max(minHeight / e.height, (to.x * diag.x + to.y * diag.y) / (diag.x ** 2 + diag.y ** 2));
  const at = (q: Vec2): Vec2 => ({ x: fixed.x + (q.x - fixed.x) * s, y: fixed.y + (q.y - fixed.y) * s });
  return { ...e, p: at(e.p), height: e.height * s, ...(e.type === 'mtext' && { width: e.width * s }) } as NoteText;
}

/** The same note with other words. Notes of earlier versions were a single line of text. */
export function rewrite(t: NoteText, text: string): MTextEnt {
  if (t.type === 'mtext') return { ...t, text };
  const { align, valign: _v, widthFactor: _w, ...rest } = t;
  const c = noteCorners(t);
  const side = align === 'right' ? middle(c[1], c[2]) : middle(c[0], c[3]);
  const g = rotate({ x: (align === 'right' ? -1 : 1) * t.height * GAP, y: 0 }, t.rot);
  return { ...rest, type: 'mtext', text, p: { x: side.x + g.x, y: side.y + g.y }, width: 0, attach: align === 'right' ? 6 : 4 } as MTextEnt;
}
