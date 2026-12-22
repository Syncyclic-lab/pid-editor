// Symbols as real plotted sheets draw them: stacked square bubbles sharing edges, bubbles broken at their
// lettering, ground markers that look like bow-ties, sizes and tags written beside the object.
import { describe, expect, it } from 'vitest';
import type { Entity } from '../../src/core/types';
import { DEFAULT_CATEGORIES, detect } from '../../src/autoblock/detect';

type P = [number, number];
let n = 0;
const id = () => 'S' + ++n;
const v = ([x, y]: P) => ({ x, y });
const pl = (pts: P[], closed = false): Entity => ({ id: id(), type: 'polyline', layer: '0', closed, pts: pts.map(v) }) as any;
const line = (a: P, b: P): Entity => ({ id: id(), type: 'line', layer: '0', p1: v(a), p2: v(b) }) as any;
const text = (x: number, y: number, t: string, h = 1.1): Entity => ({ id: id(), type: 'text', layer: '0', p: { x, y }, text: t, height: h, rot: 0, align: 'center', valign: 'middle' }) as any;
const arc = (x: number, y: number, r: number, a0: number, a1: number): Entity => ({ id: id(), type: 'arc', layer: '0', c: { x, y }, r, a0: (a0 * Math.PI) / 180, a1: (a1 * Math.PI) / 180 }) as any;
const circle = (x: number, y: number, r: number): Entity => ({ id: id(), type: 'circle', layer: '0', c: { x, y }, r }) as any;
const arrow = (tip: P, a: P, b: P): Entity => ({ id: id(), type: 'hatch', layer: '0', pattern: 'SOLID', loops: [[v(tip), v(a), v(b)]] }) as any;
const valve = (x: number, y: number): Entity => pl([[x - 1.5, y - 0.9], [x - 1.5, y + 0.9], [x + 1.5, y - 0.9], [x + 1.5, y + 0.9]], true);

const run = (ents: Entity[]) => {
  const { detections } = detect(ents, { unit: 1, categories: { ...DEFAULT_CATEGORIES, frame: false } });
  const str = new Map(ents.map((e) => [e.id, (e as { text?: string }).text]));
  return detections.map((d) => ({ ...d, a: Object.fromEntries(d.attrs.map((a) => [a.tag, str.get(a.id)])) }));
};

describe('symbols on plotted sheets', () => {
  it('stacked and side-by-side square instruments stay separate, signal lines loose', () => {
    // two bubbles in squares sharing an edge, drawn in pieces; a logic diamond beside them
    const ents: Entity[] = [];
    [0, 6].forEach((y, i) => {
      ents.push(circle(3, y + 3, 3), text(3, y + 4.2, 'PI'), text(3, y + 1.8, i ? '102' : '101'));
      ents.push(line([0, y + 1], [0, y + 5]), line([6, y + 1], [6, y + 5]), pl([[0, y + 1], [0, y], [6, y], [6, y + 1]]), pl([[0, y + 5], [0, y + 6], [6, y + 6], [6, y + 5]]));
    });
    ents.push(pl([[6, 0], [12, 0], [12, 6], [6, 6]], true), line([6, 3], [9, 6]), line([9, 6], [12, 3]), line([12, 3], [9, 0]), line([9, 0], [6, 3]), text(9, 4, 'PLC'), text(9, 2, '7'));
    const signal = [line([12, 3], [16, 3]), line([-4, 9], [0, 9])];
    const d = run([...ents, ...signal]);
    expect(d.map((x) => x.kind)).toEqual(['instrument', 'instrument', 'instrument']);
    expect(d.map((x) => x.a)).toEqual(expect.arrayContaining([{ FUNC: 'PI', LOOP: '101' }, { FUNC: 'PI', LOOP: '102' }, { FUNC: 'PLC', LOOP: '7' }]));
    expect(d.some((x) => signal.some((s) => x.ids.includes(s.id)))).toBe(false);
  });

  it('a square cut by a diagonal is a specialty item tag', () => {
    const d = run([pl([[0, 0], [4.4, 0], [4.4, 4.4], [0, 4.4]], true), line([0, 0], [4.4, 4.4]), text(1.3, 3.2, 'SP'), text(3.1, 1.1, '16'), line([4.4, 4.4], [9, 6])]);
    expect(d).toMatchObject([{ name: 'SPECIALTY ITEM', a: { FUNC: 'SP', LOOP: '16' } }]);
    expect(d[0].ids).toHaveLength(4);
  });

  it('a bubble broken where its lettering crosses the outline', () => {
    const d = run([arc(0, 0, 2.9, 0, 170), arc(0, 0, 2.9, 215, 260), arc(0, 0, 2.9, 260, 320), text(0, 1, 'XV'), text(0, -1, '02431')]);
    expect(d).toMatchObject([{ kind: 'instrument', a: { FUNC: 'XV', LOOP: '02431' } }]);
  });

  it('an above / below ground marker is not a valve', () => {
    const d = run([line([0, -3], [0, 3]), line([-6, 0], [6, 0]), arrow([0, 0], [-2.2, 0.5], [-2.2, -0.5]), arrow([0, 0], [2.2, 0.5], [2.2, -0.5]), text(-3, 1, 'AG'), text(3, 1, 'UG')]);
    expect(d.filter((x) => x.kind === 'valve')).toEqual([]);
  });

  it('a size beside a valve belongs to it; notes and pipe classes are no tags', () => {
    const size = text(0, 2, '3/4"');
    const d = run([valve(0, 0), size, valve(40, 0), text(40, 2, 'NOTE 4'), valve(80, 0), text(80, 2, 'A2')]);
    expect(d.map((x) => x.a)).toEqual([{ SIZE: '3/4"' }, {}, {}]);
  });

  it('a leader with an arrowhead is no symbol', () => {
    expect(run([line([0, 0], [9, 3]), arrow([0, 0], [2, 1.1], [2.2, 0.3])])).toEqual([]);
  });

  it('an outline drawing becomes equipment once a tag stands by it', () => {
    const pump = () => [pl([[0, 0], [16, 0], [16, 1.4], [0, 1.4]], true), line([2, 1.4], [2, 6]), line([2, 6], [6, 6]), line([6, 6], [6, 1.4]), arc(9, 1.4, 3, 0, 180), line([12, 1.4], [12, 7]), line([12, 7], [14, 7]), line([14, 7], [14, 1.4])];
    expect(run(pump())).toEqual([]);
    expect(run([...pump(), text(8, -3, 'P-101A', 2)])).toMatchObject([{ kind: 'equipment', a: { TAG: 'P-101A' } }]);
  });

  it('a long pipe between two small boxes is not part of an outline', () => {
    const box = (x: number, y: number) => [line([x, y], [x + 3, y]), line([x + 3, y], [x + 3, y + 3]), line([x + 3, y + 3], [x, y + 3]), line([x, y + 3], [x, y])];
    const pipe = pl([[3, 1.5], [40, 1.5], [40, 30]]);
    const d = run([...box(0, 0), pipe, ...box(38.5, 30)]);
    expect(d.some((x) => x.ids.includes(pipe.id))).toBe(false);
  });

  it('a double circle round an arrow is an off-page connector', () => {
    const d = run([circle(0, 0, 2.9), circle(0, 0, 2.3), line([-1.4, 1.2], [1.8, 0]), line([1.8, 0], [-1.4, -1.2]), line([-1.4, -1.2], [-1.4, 1.2])]);
    expect(d).toMatchObject([{ name: 'OFF-PAGE CONNECTOR', kind: 'symbol' }]);
  });

  it('a shell with a curved head on each end is one vessel, with a number still to be given out', () => {
    const top = arc(20, 24.5, 12.5, 53.2, 126.8); // through (12.5, 34.5) and (27.5, 34.5)
    const foot = arc(20, 20, 12.5, 233.2, 306.8);
    const shell = pl([[12.5, 10], [27.5, 10], [27.5, 34.5], [12.5, 34.5]], true);
    const d = run([shell, top, foot, text(20, 22, 'V-X12', 2)]);
    expect(d).toMatchObject([{ kind: 'equipment', a: { TAG: 'V-X12' } }]);
    expect(d[0].ids).toEqual(expect.arrayContaining([shell.id, top.id, foot.id]));
  });

  it('a casing as small as a bubble is a pump only with a pump tag beside it', () => {
    const pump = () => [circle(50, 20, 2), pl([[50, 22], [54, 22], [54, 20.5], [52, 20.5]]), pl([[48.6, 18.6], [47.5, 17], [52.5, 17], [51.4, 18.6]])];
    expect(run([...pump(), text(50, 14.5, 'P-204', 2)])).toMatchObject([{ kind: 'equipment', name: 'PUMP', a: { TAG: 'P-204' } }]);
    expect(run(pump()).filter((x) => x.name === 'PUMP')).toEqual([]);
  });

  it('a leader with a small ring on the pipe is no symbol', () => {
    expect(run([line([0, 0], [40, 0]), circle(20, 0, 0.5), line([20.4, 0.4], [26, 6])])).toEqual([]);
  });
});
