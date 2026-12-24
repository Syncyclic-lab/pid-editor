import { describe, expect, it } from 'vitest';
import type { Prim } from '../../src/render/flatten';
import type { TextEnt } from '../../src/core/types';
import { around, centerIn, holdBy, lineUp, middleOf, putAt, roomAt, spotsAt, wordsBox } from '../../src/autoblock/align';

const style = { color: 'FG', lw: 0.25, dash: null };
const poly = (closed: boolean, ...pts: number[][]): Prim => ({ k: 'poly', pts: pts.map(([x, y]) => ({ x, y })), closed, ...style });
const arc = (x: number, y: number, r: number, a0: number, a1: number, full = false): Prim => ({ k: 'arc', c: { x, y }, r, a0, a1, full, ...style });
const text = (x: number, y: number, o: Partial<TextEnt> = {}): TextEnt => ({ id: 't', type: 'text', layer: '0', p: { x, y }, text: 'TK-101', height: 3, rot: 0, align: 'left', valign: 'baseline', ...o });
const inTank = (prims: Prim[], x: number, y: number) => roomAt(around(prims, [], 3), { x, y }, 20, 3);

/** A tank of loose lines and arcs: x 0..60, y -30..130, with a nozzle outside and a level line inside. */
const loose = [
  poly(false, [0, 0], [0, 100]),
  poly(false, [60, 100], [60, 0]),
  arc(30, 100, 30, 0, Math.PI),
  arc(30, 0, 30, Math.PI, 2 * Math.PI),
  poly(false, [60, 50], [75, 50]),
  poly(false, [0, 70], [60, 70]),
];

describe('the shape text is in', () => {
  it('is the whole tank, also when that is drawn as loose lines and arcs', () => {
    const c = middleOf(inTank(loose, 12, 20)!);
    expect(c.x).toBeCloseTo(30);
    expect(c.y).toBeCloseTo(50);
  });
  it('is the smallest shape it fits in', () => {
    const small = poly(true, [10, 10], [15, 10], [15, 15], [10, 15]);
    const tank = poly(true, [0, 0], [60, 0], [60, 80], [0, 80]);
    expect(inTank([small, tank], 12, 12)!.maxX).toBe(60);
    expect(inTank([poly(true, [5, 5], [40, 5], [40, 20], [5, 20]), tank], 12, 12)!.maxX).toBe(40);
  });
  it('is what is between the lines around it when nothing is closed', () => {
    const sides = [poly(false, [0, -5], [0, 50]), poly(false, [40, -5], [40, 50])];
    expect(inTank(sides, 5, 10)).toMatchObject({ minX: 0, maxX: 40, maxY: Infinity });
    expect(inTank(sides, 50, 10)).toBeNull();
  });
});

describe('centered text', () => {
  const room = { minX: 0, minY: 0, maxX: 60, maxY: 100 };
  it('is held by its middle, so that it stays there when it changes', () => {
    const [e] = centerIn([text(3, 80)], room) as TextEnt[];
    expect(e).toMatchObject({ align: 'center', valign: 'middle' });
    expect(e.p.x).toBeCloseTo(30);
    expect(e.p.y).toBeCloseTo(50);
    expect(middleOf(wordsBox({ ...e, text: 'A LONGER ONE', height: 2 }))).toEqual(middleOf(wordsBox(e)));
  });
  it('keeps lines under each other, each centered', () => {
    const [a, b] = centerIn([text(3, 80), text(3, 74, { text: 'CAUSTIC STORAGE' })], room).map((e) => middleOf(wordsBox(e)));
    expect(a.x).toBeCloseTo(30);
    expect(b.x).toBeCloseTo(30);
    expect(a.y - b.y).toBeCloseTo(6);
    expect((a.y + b.y) / 2).toBeCloseTo(50);
  });
  it('works for turned text, and in one direction only', () => {
    const [e] = centerIn([text(3, 20, { rot: Math.PI / 2 })], room);
    expect(middleOf(wordsBox(e))).toMatchObject({ x: expect.closeTo(30), y: expect.closeTo(50) });
    const [f] = centerIn([text(3, 80)], { ...room, minY: -Infinity, maxY: Infinity });
    expect(middleOf(wordsBox(f)).x).toBeCloseTo(30);
    expect(wordsBox(f).minY).toBeCloseTo(80);
  });
});

describe('dragged text', () => {
  const a = around(loose, [], 3);
  const at = (x: number, y: number) => ({ minX: x - 10, maxX: x + 10, minY: y - 1.5, maxY: y + 1.5 });
  it('goes to the middle of the tank when it is close', () => {
    const l = lineUp(a, at(28.5, 48.8), 2);
    expect(l.d.x).toBeCloseTo(1.5);
    expect(l.d.y).toBeCloseTo(1.2);
    expect([l.x, l.y]).toEqual([0, 0]);
    expect(l.show).toHaveLength(2);
  });
  it('goes level with a nozzle, and is left alone far from everything', () => {
    expect(lineUp(a, at(100, 51), 2)).toMatchObject({ d: { x: 0, y: expect.closeTo(-1) }, y: 0 });
    expect(lineUp(a, at(130, 30), 2)).toEqual({ d: { x: 0, y: 0 }, show: [] });
  });
});

describe('text at a part', () => {
  const part = { minX: 0, minY: 0, maxX: 60, maxY: 100 };
  it('has places around it and in it', () => {
    const spots = spotsAt(part, 20, 3, 1.5);
    const named = (n: string) => spots.find((s) => s.name === n)!;
    expect(named('Middle').at).toEqual({ x: 30, y: 50 });
    expect(wordsBox(putAt([text(200, 200)], named('Above'))[0]).minY).toBeCloseTo(101.5);
    expect(named('Right').at.x).toBeCloseTo(71.5);
    expect(new Set(spots.map((s) => `${s.at.x},${s.at.y}`)).size).toBe(spots.length);
  });
  it('is held by the side at the part', () => {
    const left = spotsAt(part, 20, 3, 1.5).find((s) => s.name === 'Left')!;
    expect(putAt([text(200, 200)], left)[0]).toMatchObject({ align: 'right', valign: 'middle' });
  });
  it('fits a line too', () => {
    expect(spotsAt({ minX: 0, minY: 5, maxX: 0, maxY: 9 }, 20, 3, 1.5).map((s) => s.name)).toEqual(expect.arrayContaining(['Middle', 'Above', 'Below', 'Left', 'Right']));
  });
  it('holding text does not move it', () => {
    const e = text(10, 10);
    for (const [x, y] of [[0, 0], [1, 0], [-1, undefined], [undefined, 0]] as const) expect(wordsBox(holdBy(e, x, y)).minX).toBeCloseTo(wordsBox(e).minX);
  });
});
