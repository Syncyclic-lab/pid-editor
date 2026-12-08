// Auto-block on PDF-style geometry: bubbles drawn as arcs, lettering drawn as strokes, note boxes and
// instrument text held in one multi-line text.
import { describe, expect, it } from 'vitest';
import { Drawing } from '../../src/core/document';
import type { Entity, InsertEnt } from '../../src/core/types';
import { autoBlockDoc } from '../../src/autoblock/apply';
import { detect } from '../../src/autoblock/detect';
import { readTag } from '../../src/pid/smart/common';

let n = 0;
const id = () => 'P' + ++n;
const line = (x1: number, y1: number, x2: number, y2: number): Entity => ({ id: id(), type: 'line', layer: '0', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as any;
const pl = (pts: [number, number][], closed = false): Entity => ({ id: id(), type: 'polyline', layer: '0', closed, pts: pts.map(([x, y]) => ({ x, y })) }) as any;
const arc = (x: number, y: number, r: number, a0: number, a1: number): Entity => ({ id: id(), type: 'arc', layer: '0', c: { x, y }, r, a0, a1 }) as any;
/** A circle as `k` arcs, the way PDF Bezier circles import. */
const arcCircle = (x: number, y: number, r: number, k = 8) => Array.from({ length: k }, (_, i) => arc(x, y, r, (i * 2 * Math.PI) / k, ((i + 1) * 2 * Math.PI) / k));
/** A stroke letter (an N-like zigzag) with its lower-left corner at x, y. */
const glyph = (x: number, y: number, h = 1.1) => pl([[x, y], [x, y + h], [x + 0.7 * h, y], [x + 0.7 * h, y + h]]);
/** A word of stroke letters. */
const word = (x: number, y: number, len: number, h = 1.1) => Array.from({ length: len }, (_, i) => glyph(x + i * h, y, h));
const run = (ents: Entity[]) => detect(ents, { unit: 1, categories: { frame: false } }).detections;

describe('auto-block on PDF sheets', () => {
  it('makes one instrument of a bubble drawn as arcs with its stroke lettering, never a cloud', () => {
    const bubble = arcCircle(50, 50, 2.9);
    const letters = [...word(48.6, 50.4, 2), ...word(48.1, 48.4, 3)];
    const tap = line(50, 40, 50, 47.1); // connection to the process: stays loose
    const d = run([...bubble, ...letters, tap]);
    expect(d.some((x) => x.kind === 'cloud')).toBe(false);
    const inst = d.filter((x) => x.kind === 'instrument');
    expect(inst).toHaveLength(1);
    expect(new Set(inst[0].ids)).toEqual(new Set([...bubble, ...letters].map((e) => e.id)));
    expect(d.some((x) => x.ids.includes(tap.id))).toBe(false);
  });

  it('keeps a bubble apart from an angled leader and from a symbol touching it', () => {
    const bubble = arcCircle(100, 100, 2.9);
    const leader = line(94, 92, 100 - 2.9 * Math.cos(1), 100 - 2.9 * Math.sin(1));
    // a D-shaped symbol whose arc just touches the bubble's left side
    const dArc = arc(92.17, 100, 5, -0.5, 0.5);
    const dTop = line(92.17 + 5 * Math.cos(0.5) - 4, 100 + 5 * Math.sin(0.5), 92.17 + 5 * Math.cos(0.5), 100 + 5 * Math.sin(0.5));
    const d = run([...bubble, leader, dArc, dTop]);
    const inst = d.find((x) => x.kind === 'instrument');
    expect(new Set(inst?.ids)).toEqual(new Set(bubble.map((e) => e.id)));
  });

  it('keeps two touching bubbles as two instruments', () => {
    const d = run([...arcCircle(0, 0, 2.9), ...arcCircle(5.8, 0, 2.9)]);
    expect(d.filter((x) => x.kind === 'instrument')).toHaveLength(2);
  });

  it('leaves stroke lettering alone instead of making a symbol per letter', () => {
    const d = run([...word(10, 10, 12), ...word(10, 12, 6, 1.4), ...word(30, 10, 1), pl([[31.5, 10.5], [32.3, 10.5]]), ...word(33, 10, 1)]);
    expect(d).toHaveLength(0);
  });

  it('does not call a box round a note equipment', () => {
    const box = pl([[0, 0], [50, 0], [50, 7], [0, 7]], true);
    const d = run([box, ...word(2, 4, 40), ...word(2, 1.5, 30)]);
    expect(d.filter((x) => x.kind === 'equipment')).toHaveLength(0);
  });

  it('still calls a box with a tag in it equipment', () => {
    const box = pl([[0, 0], [40, 0], [40, 30], [0, 30]], true);
    const tag: Entity = { id: id(), type: 'text', layer: '0', p: { x: 20, y: 15 }, text: 'TK-101', height: 2.5, rot: 0, align: 'center', valign: 'middle' } as any;
    const d = run([box, tag]);
    expect(d.filter((x) => x.kind === 'equipment')).toHaveLength(1);
  });
});

describe('instrument text held in one text', () => {
  const mtext = (x: number, y: number, text: string, attach = 5): Entity =>
    ({ id: id(), type: 'mtext', layer: '0', p: { x, y }, text, height: 2, rot: 0, width: 0, attach }) as any;
  const circle = (x: number, y: number, r: number): Entity => ({ id: id(), type: 'circle', layer: '0', c: { x, y }, r }) as any;

  it('splits a two-line text in a bubble into function and loop attributes', () => {
    const bub = circle(0, 0, 5);
    const t = mtext(0, 0, 'FT\n101');
    const d = run([bub, t]).find((x) => x.kind === 'instrument')!;
    expect(d.ids.sort()).toEqual([bub.id, t.id].sort());
    expect(d.attrs).toEqual([
      { id: t.id, tag: 'FUNC', line: 0 },
      { id: t.id, tag: 'LOOP', line: 1 },
    ]);
  });

  it('builds the block with each line as its own attribute where it was drawn', () => {
    const doc = new Drawing();
    doc.add(circle(100, 100, 5));
    const t = doc.add(mtext(100, 100, 'PT\n2040'));
    autoBlockDoc(doc, { unit: 1, categories: { frame: false } });
    const ins = [...doc.entities.values()].find((e) => e.type === 'insert') as InsertEnt;
    expect(ins).toBeTruthy();
    expect(doc.entities.has(t.id)).toBe(false);
    const func = ins.attribs.find((a) => a.tag === 'FUNC')!;
    const loop = ins.attribs.find((a) => a.tag === 'LOOP')!;
    expect(func.value).toBe('PT');
    expect(loop.value).toBe('2040');
    // first line above the second, both centred on the bubble
    expect(ins.p.y + func.p.y).toBeGreaterThan(100);
    expect(ins.p.y + loop.p.y).toBeLessThan(100);
    expect(ins.p.x + func.p.x).toBeCloseTo(100, 6);
    const def = doc.blocks.get(ins.block)!;
    expect(def.entities.some((e) => e.type === 'mtext' || e.type === 'text')).toBe(false);
    expect(readTag(doc, ins)).toMatchObject({ mode: 'loop', full: 'PT-2040' });
  });

  it('keeps a one-line text as the tag attribute', () => {
    const doc = new Drawing();
    doc.add(circle(0, 0, 5));
    doc.add(mtext(0, 0, 'FT 101'));
    autoBlockDoc(doc, { unit: 1, categories: { frame: false } });
    const ins = [...doc.entities.values()].find((e) => e.type === 'insert') as InsertEnt;
    expect(ins.attribs.map((a) => [a.tag, a.value])).toEqual([['TAG', 'FT 101']]);
    expect(readTag(doc, ins).full).toBe('FT 101');
  });
});
