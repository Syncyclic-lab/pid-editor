import { describe, expect, it } from 'vitest';
import { boxGrips, squareTurn } from '../../src/app/box-grips';
import { followPipe, movedBy, steady, stretchEnd } from '../../src/app/drag-move';
import { WheelReader } from '../../src/app/wheel';
import { Drawing } from '../../src/core/document';
import { inkOnPaper } from '../../src/core/colors';
import type { Entity } from '../../src/core/types';
import { thinStroke } from '../../src/pha/ink';
import { isChatter, plainOption, plainPrompt } from '../../src/ui/hints';

const pt = (x: number, y: number) => ({ x, y });
const line = (id: string, a: number[], b: number[]) => ({ id, type: 'line', layer: '0', p1: pt(a[0], a[1]), p2: pt(b[0], b[1]) }) as Entity;

describe('pipes follow what they are connected to', () => {
  it('slides the next corner so the pipe stays square', () => {
    expect(stretchEnd([pt(0, 0), pt(10, 0), pt(10, 20)], pt(3, 5))).toEqual([pt(3, 5), pt(10, 5), pt(10, 20)]);
  });
  it('gives a straight pipe a step when it is pulled sideways', () => {
    expect(stretchEnd([pt(0, 0), pt(10, 0)], pt(0, 4))).toEqual([pt(0, 4), pt(5, 4), pt(5, 0), pt(10, 0)]);
  });
  it('only lengthens a pipe that is pulled along itself', () => {
    expect(stretchEnd([pt(0, 0), pt(10, 0)], pt(-4, 0))).toEqual([pt(-4, 0), pt(10, 0)]);
  });
  it('moves a pipe that hangs on the symbol with both ends', () => {
    expect(followPipe(line('a', [0, 0], [10, 0]), [pt(0, 0), pt(10, 0)], pt(1, 2), 0.1)).toMatchObject({ p1: pt(1, 2), p2: pt(11, 2) });
  });
  it('leaves other pipes alone', () => {
    const doc = new Drawing();
    const ids = doc.tx('x', () => [doc.add({ type: 'line', layer: '0', p1: pt(0, 0), p2: pt(10, 0) }).id, doc.add({ type: 'line', layer: '0', p1: pt(50, 0), p2: pt(60, 0) }).id]);
    expect(movedBy(doc, [], pt(5, 0), [pt(10, 0)], 0.1).map((e) => e.id)).toEqual([ids[0]]);
  });
  it('holds a nearly straight drag straight', () => {
    expect(steady(pt(20, 1), 2, false)).toEqual(pt(20, 0));
    expect(steady(pt(20, 15), 2, false)).toEqual(pt(20, 15));
    expect(steady(pt(14, 15), 2, true)).toEqual(pt(0, 15));
  });
});

describe('trackpad or wheel', () => {
  const ev = (o: object) => ({ deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, timeStamp: 0, ...o });
  it('zooms with a wheel', () => {
    expect(new WheelReader().read(ev({ deltaY: 100, wheelDeltaY: -120 }))).toBe('zoom');
    expect(new WheelReader().read(ev({ deltaY: 3, deltaMode: 1 }))).toBe('zoom');
  });
  it('slides with two fingers, also once the swipe speeds up', () => {
    const w = new WheelReader();
    expect(w.read(ev({ deltaY: 4, timeStamp: 0 }))).toBe('pan');
    expect(w.read(ev({ deltaY: 120, wheelDeltaY: -360, timeStamp: 16 }))).toBe('pan');
  });
  it('takes a pinch as a zoom and does what the user chose', () => {
    expect(new WheelReader().read(ev({ deltaY: 2, ctrlKey: true }))).toBe('pinch');
    expect(new WheelReader().read(ev({ deltaY: 4 }), 'zoom')).toBe('zoom');
  });
});

describe('hints', () => {
  it('says what to do in plain words', () => {
    expect(plainPrompt('Specify start point')).toBe('Click where the line starts');
    expect(plainPrompt('Specify start point', 'Tap')).toBe('Tap where the line starts');
    expect(plainPrompt('Specify insertion point for Gate valve (PID_VALVE_GATE) (rot 0°, scale 1, auto-align on)', 'Tap')).toBe('Tap where the Gate valve goes');
    expect(plainPrompt('Select objects (3 selected)', 'Tap')).toBe('3 picked. Tap more, or press Done');
  });
  it('leaves no placeholders in the View hint', () => {
    expect(plainPrompt('Drag to pan. Press Esc or Enter to exit', 'Tap')).toBe('Drag to move, double-tap to zoom. Nothing can be changed');
  });
  it('names options without CAD spelling', () => {
    expect(plainOption('aLign')).toBe('Follow pipe');
    expect(plainOption('ELectric')).toBe('Electric');
  });
  it('keeps echoes out of the way but shows errors', () => {
    expect(isChatter('Command: LINE')).toBe(true);
    expect(isChatter('No pipe there.')).toBe(false);
  });
});

describe('colors on white', () => {
  it('darkens bright ones and leaves the rest', () => {
    expect(inkOnPaper('#ffff00')).toBe('#797900');
    expect(inkOnPaper('#ff0000')).toBe('#ff0000');
    expect(inkOnPaper('#c0c0c0')).toBe('#c0c0c0');
    expect(inkOnPaper('FG')).toBe('FG');
  });
});

describe('handles and ink', () => {
  it('scales from the opposite corner', () => {
    const grips = boxGrips(line('a', [0, 0], [10, 10]), { minX: 0, minY: 0, maxX: 10, maxY: 10 });
    expect(grips).toHaveLength(5);
    const big = grips[2].edit!(pt(20, 20)) as Extract<Entity, { type: 'line' }>;
    expect(big.p1.x).toBeCloseTo(0);
    expect(big.p2.y).toBeCloseTo(20);
  });
  it('snaps a turn to a quarter', () => {
    expect(squareTurn(1.55)).toBe(Math.PI / 2);
    expect(squareTurn(1)).toBe(1);
  });
  it('keeps the shape of a stroke with fewer points', () => {
    const pts = Array.from({ length: 101 }, (_, i) => pt(i, i < 50 ? 0 : i - 50));
    expect(thinStroke(pts, 0.1)).toEqual([pt(0, 0), pt(50, 0), pt(100, 50)]);
  });
});
