import { describe, expect, it } from 'vitest';
import { asNew, regroup } from '../../src/core/entity-utils';
import type { CircleEnt, Entity, MTextEnt, PolylineEnt, TextEnt } from '../../src/core/types';
import { moveNoteGrip, noteCorners, noteGrips, notePlace, rewrite, withText } from '../../src/pha/note';

const data = { 'rl.id': 'm1', 'rl.kind': 'note' };
const tip = { x: 0, y: 0 };
const note = (at: { x: number; y: number }, over: Partial<MTextEnt> = {}): Entity[] => {
  const text = { id: 't', type: 'mtext', layer: 'REDLINE', text: 'Check\nline size', height: 3, rot: 0, width: 0, ...notePlace(at, tip, 3), data, ...over } as unknown as MTextEnt;
  const c = noteCorners(text)[2];
  const b = { ...data, 'rl.part': 'bubble' };
  return [
    { id: 'l', type: 'polyline', layer: 'REDLINE', pts: [at, tip], closed: false, data },
    text,
    { id: 'c', type: 'circle', layer: 'REDLINE', c: { x: c.x + 2, y: c.y + 2 }, r: 4, data: b },
    { id: 'r', type: 'text', layer: 'REDLINE', p: { x: c.x + 2, y: c.y + 2 }, text: 'R-1', height: 2.8, rot: 0, align: 'center', valign: 'middle', data: b },
  ] as unknown as Entity[];
};
const get = <T>(es: Entity[], id: string) => es.find((e) => e.id === id) as T;
const near = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
};

describe('redline notes', () => {
  it.each([[{ x: 30, y: 20 }], [{ x: -30, y: 20 }]])('scales from any corner, with the opposite one fixed (text at %o)', (at) => {
    for (const rot of [0, 0.4]) for (const i of [0, 1, 2, 3]) {
      const parts = note(at, { rot });
      const t = get<MTextEnt>(parts, 't');
      const before = noteCorners(t);
      const f = before[(i + 2) % 4];
      const to = { x: f.x + (before[i].x - f.x) * 2, y: f.y + (before[i].y - f.y) * 2 };
      const out = moveNoteGrip(parts, t, i, to, 0.5);
      const now = get<MTextEnt>(out, 't');
      expect(now.height).toBeCloseTo(6, 6);
      near(noteCorners(now)[i], to);
      near(noteCorners(now)[(i + 2) % 4], f);
      const c = noteCorners(now);
      near(get<CircleEnt>(out, 'c').c, { x: c[2].x + 2, y: c[2].y + 2 });
      const [start, end] = get<PolylineEnt>(out, 'l').pts;
      expect(end).toEqual(tip);
      const side = at.x > 0 ? [c[0], c[3]] : [c[1], c[2]];
      if (!rot) near(start, { x: (side[0].x + side[1].x) / 2, y: (side[0].y + side[1].y) / 2 });
    }
  });

  it('never gets smaller than the minimum or turns inside out', () => {
    const parts = note({ x: 30, y: 20 });
    const t = get<MTextEnt>(parts, 't');
    const c = noteCorners(t);
    expect(get<MTextEnt>(moveNoteGrip(parts, t, 2, { x: c[0].x - 50, y: c[0].y - 50 }, 0.5), 't').height).toBeCloseTo(0.5, 6);
  });

  it('starts with the leader where it was clicked, and moves to the side that faces the arrow', () => {
    for (const at of [{ x: 30, y: 20 }, { x: -30, y: 20 }, { x: 0, y: 20 }]) {
      const parts = note(at);
      near(get<PolylineEnt>(withText(parts, get(parts, 't')), 'l').pts[0], at);
    }
    const parts = note({ x: 30, y: 20 });
    const t = get<MTextEnt>(parts, 't');
    const mid = noteGrips(t)[4];
    const out = moveNoteGrip(parts, t, 4, { x: -mid.x, y: mid.y }, 0.5);
    const c = noteCorners(get(out, 't'));
    near(get<PolylineEnt>(out, 'l').pts[0], { x: c[1].x, y: (c[1].y + c[2].y) / 2 });
    near(get<PolylineEnt>(out, 'l').pts[1], tip);
  });

  it('moves the arrow and the bubble by themselves', () => {
    const parts = note({ x: 30, y: 20 });
    const l = moveNoteGrip(parts, get(parts, 'l'), 0, { x: 5, y: -5 }, 0.5);
    expect(l.map((e) => e.id)).toEqual(['l']);
    expect((l[0] as PolylineEnt).pts[1]).toEqual({ x: 5, y: -5 });
    const b = moveNoteGrip(parts, get(parts, 'c'), 0, { x: 90, y: 90 }, 0.5);
    expect(b.map((e) => e.id).sort()).toEqual(['c', 'r']);
    expect(noteGrips(get(parts, 'r'))).toEqual([]);
  });

  it('keeps a note of an earlier version in place when its words change', () => {
    for (const align of ['left', 'right'] as const) {
      const old = { id: 't', type: 'text', layer: 'REDLINE', p: { x: 31, y: 20 }, text: 'Check', height: 3, rot: 0, align, valign: 'middle', data } as unknown as TextEnt;
      const now = rewrite(old, 'Check');
      expect(now.type).toBe('mtext');
      noteCorners(now).forEach((p, i) => near(p, noteCorners(old)[i]));
      const longer = noteCorners(rewrite(old, 'Check the line'));
      const fixed = align === 'left' ? 0 : 1;
      near(longer[fixed], noteCorners(old)[fixed]);
    }
  });

  it('gives a copy a group of its own', () => {
    const ids = note({ x: 30, y: 20 }).map(asNew).map(regroup()).map((e) => e.data!['rl.id']);
    expect(new Set(ids).size).toBe(1);
    expect(ids[0]).not.toBe('m1');
  });
});
