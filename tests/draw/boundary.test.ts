import { describe, expect, it } from 'vitest';
import { polygonArea } from '../../src/core/geom';
import type { Entity } from '../../src/core/types';
import { entityPaths, findBoundary, loopsFromPaths } from '../../src/features/draw/boundary';
import { findInEntities, replaceAllIn, replaceInString, findRegex, snippet } from '../../src/features/draw/find-core';

const L = (id: string, x1: number, y1: number, x2: number, y2: number): Entity => ({ id, type: 'line', layer: '0', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const rect = (id: string, x: number, y: number, w: number, h: number): Entity => ({
  id,
  type: 'polyline',
  layer: '0',
  closed: true,
  pts: [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ],
});
const paths = (ents: Entity[], tol = 0.01) => ents.flatMap((e) => entityPaths(e, tol));

describe('hatch boundary detection', () => {
  it('closed polyline', () => {
    const r = findBoundary(paths([rect('A', 0, 0, 100, 50)]), { x: 10, y: 10 }, { tol: 0.01 })!;
    expect(r).not.toBeNull();
    expect(Math.abs(polygonArea(r.outer))).toBeCloseTo(5000);
    expect(r.outer).toHaveLength(4);
    expect(r.ids).toEqual(['A']);
    expect(r.islands).toHaveLength(0);
  });
  it('outside every boundary -> null', () => {
    expect(findBoundary(paths([rect('A', 0, 0, 100, 50)]), { x: 200, y: 10 }, { tol: 0.01 })).toBeNull();
  });
  it('smallest enclosing region of nested shapes + islands', () => {
    const ents = [rect('OUT', 0, 0, 100, 100), rect('IN', 40, 40, 20, 20), { id: 'C', type: 'circle', layer: '0', c: { x: 20, y: 20 }, r: 5 } as Entity];
    // inside the inner rect -> inner rect only
    const a = findBoundary(paths(ents), { x: 50, y: 50 }, { tol: 0.01 })!;
    expect(Math.abs(polygonArea(a.outer))).toBeCloseTo(400);
    expect(a.ids).toEqual(['IN']);
    // between -> outer with two islands
    const b = findBoundary(paths(ents), { x: 80, y: 80 }, { tol: 0.01 })!;
    expect(Math.abs(polygonArea(b.outer))).toBeCloseTo(10000);
    expect(b.islands).toHaveLength(2);
    expect(b.ids).toEqual(['OUT']);
    // inside the circle
    const c = findBoundary(paths(ents), { x: 20, y: 20 }, { tol: 0.01 })!;
    expect(Math.abs(polygonArea(c.outer))).toBeCloseTo(Math.PI * 25, 0);
  });
  it('region formed by separate overlapping line segments (planar graph walk)', () => {
    // a # shape: two horizontal and two vertical lines crossing, with overhangs
    const ents = [L('h1', -10, 0, 110, 0), L('h2', -10, 50, 110, 50), L('v1', 0, -10, 0, 60), L('v2', 100, -10, 100, 60)];
    const r = findBoundary(paths(ents), { x: 50, y: 25 }, { tol: 0.01 })!;
    expect(r).not.toBeNull();
    expect(Math.abs(polygonArea(r.outer))).toBeCloseTo(5000);
    expect(r.outer).toHaveLength(4);
    expect(new Set(r.ids)).toEqual(new Set(['h1', 'h2', 'v1', 'v2']));
  });
  it('region split by a line picks the side containing the point', () => {
    const ents = [rect('R', 0, 0, 100, 50), L('cut', 30, 0, 30, 50)];
    const r = findBoundary(paths(ents), { x: 70, y: 25 }, { tol: 0.01 })!;
    expect(Math.abs(polygonArea(r.outer))).toBeCloseTo(3500);
    const l = findBoundary(paths(ents), { x: 10, y: 25 }, { tol: 0.01 })!;
    expect(Math.abs(polygonArea(l.outer))).toBeCloseTo(1500);
  });
  it('small gaps within tolerance are closed, larger gaps are not', () => {
    const ents = [L('a', 0, 0, 100, 0), L('b', 100, 0.004, 100, 50), L('c', 100, 50, 0, 50), L('d', 0, 50, 0, 0)];
    expect(findBoundary(paths(ents), { x: 50, y: 25 }, { tol: 0.01 })).not.toBeNull();
    const open = [L('a', 0, 0, 100, 0), L('b', 100, 2, 100, 50), L('c', 100, 50, 0, 50), L('d', 0, 50, 0, 0)];
    expect(findBoundary(paths(open), { x: 50, y: 25 }, { tol: 0.01 })).toBeNull();
  });
  it('arc + line region (D shape)', () => {
    const ents: Entity[] = [L('l', 0, -10, 0, 10), { id: 'a', type: 'arc', layer: '0', c: { x: 0, y: 0 }, r: 10, a0: -Math.PI / 2, a1: Math.PI / 2 }];
    const r = findBoundary(paths(ents), { x: 5, y: 0 }, { tol: 0.01 })!;
    expect(r).not.toBeNull();
    expect(Math.abs(polygonArea(r.outer))).toBeCloseTo((Math.PI * 100) / 2, 0);
  });
  it('loopsFromPaths for selected objects', () => {
    const loops = loopsFromPaths(paths([rect('A', 0, 0, 10, 10), L('a', 20, 0, 30, 0), L('b', 30, 0, 30, 10), L('c', 30, 10, 20, 0)]), 0.01);
    expect(loops).toHaveLength(2);
    for (const l of loops) expect(polygonArea(l)).toBeGreaterThan(0);
  });
});

describe('find & replace core', () => {
  const ents: Entity[] = [
    { id: '1', type: 'text', layer: 'T', p: { x: 0, y: 0 }, text: 'PUMP P-101 inlet', height: 2.5, rot: 0, align: 'left', valign: 'baseline' },
    { id: '2', type: 'mtext', layer: 'T', p: { x: 0, y: 0 }, text: 'Line 2"-P-1010\nsee P-101', height: 2.5, rot: 0, width: 0, attach: 1 },
    {
      id: '3',
      type: 'insert',
      layer: 'S',
      block: 'B',
      p: { x: 0, y: 0 },
      sx: 1,
      sy: 1,
      rot: 0,
      attribs: [{ tag: 'TAG', value: 'p-101', p: { x: 0, y: 0 }, height: 2, rot: 0, align: 'left', valign: 'baseline' }],
    },
    { id: '4', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 }, data: { lineNo: 'P-101-A' } },
  ];
  it('finds case-insensitively in text, mtext, attributes and data', () => {
    const hits = findInEntities(ents, 'p-101');
    expect(hits.map((h) => h.id)).toEqual(['1', '2', '3', '4']);
    expect(hits[1].count).toBe(2);
  });
  it('match case and whole word', () => {
    expect(findInEntities(ents, 'p-101', { matchCase: true }).map((h) => h.id)).toEqual(['3']);
    const ww = findInEntities(ents, 'P-101', { wholeWord: true });
    // "P-1010" is not a whole-word match but "see P-101" is
    expect(ww.find((h) => h.id === '2')!.count).toBe(1);
  });
  it('replace all, including special characters', () => {
    const { changed, count } = replaceAllIn(ents, 'P-101', 'P-$1(x)', { wholeWord: true });
    expect(count).toBe(4);
    expect((changed.find((e) => e.id === '1') as any).text).toBe('PUMP P-$1(x) inlet');
    expect((changed.find((e) => e.id === '2') as any).text).toBe('Line 2"-P-1010\nsee P-$1(x)');
    expect((changed.find((e) => e.id === '3') as any).attribs[0].value).toBe('P-$1(x)');
    // originals untouched (immutability)
    expect((ents[0] as any).text).toBe('PUMP P-101 inlet');
  });
  it('regex escaping and snippets', () => {
    expect(findRegex('a.b')!.test('axb')).toBe(false);
    expect(replaceInString('1+1=2', '1+1', 'two').value).toBe('two=2');
    const s = snippet({ value: 'x'.repeat(40) + 'HIT' + 'y'.repeat(40), index: 40, length: 3 });
    expect(s.match).toBe('HIT');
    expect(s.before.startsWith('…')).toBe(true);
  });
});
