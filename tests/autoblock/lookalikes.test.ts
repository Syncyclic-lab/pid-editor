// Shapes that look alike: lettered squares, sight flow indicators, wells, slivers; and equipment and
// clouds whose outline is interrupted.
import { describe, expect, it } from 'vitest';
import { DEFAULT_CATEGORIES, detect } from '../../src/autoblock/detect';
import { buildMatcher, targetsFromDefs } from '../../src/autoblock/match';
import type { Entity } from '../../src/core/types';
import { builtinSymbols } from '../../src/pid/library/symbols';

const matcher = buildMatcher(targetsFromDefs(builtinSymbols().filter((d) => d.category !== 'Sheets')));
type P = [number, number];
let n = 0;
const id = () => 'L' + ++n;
const v = ([x, y]: P) => ({ x, y });
const pl = (pts: P[], closed = false): Entity => ({ id: id(), type: 'polyline', layer: '0', closed, pts: pts.map(v) }) as any;
const line = (a: P, b: P): Entity => ({ id: id(), type: 'line', layer: '0', p1: v(a), p2: v(b) }) as any;
const text = (x: number, y: number, t: string, h = 1.1): Entity => ({ id: id(), type: 'text', layer: '0', p: { x, y }, text: t, height: h, rot: 0, align: 'center', valign: 'middle' }) as any;
const circle = (x: number, y: number, r: number): Entity => ({ id: id(), type: 'circle', layer: '0', c: { x, y }, r }) as any;
const arc = (x: number, y: number, r: number, a0: number, a1: number): Entity => ({ id: id(), type: 'arc', layer: '0', c: { x, y }, r, a0: (a0 * Math.PI) / 180, a1: (a1 * Math.PI) / 180 }) as any;
const box = (x: number, y: number, w: number, h = w) => pl([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], true);

const run = (ents: Entity[]) => {
  const { detections } = detect(ents, { unit: 1, matcher, categories: { ...DEFAULT_CATEGORIES, frame: false } });
  const str = new Map(ents.map((e) => [e.id, (e as { text?: string }).text]));
  return detections.map((d) => ({ ...d, a: Object.fromEntries(d.attrs.map((a) => [a.tag, str.get(a.id)])) }));
};

describe('look-alike symbols', () => {
  it('the letter in a small square says what it is', () => {
    const d = run([box(0, 0, 3), text(1.5, 1.5, 'T'), text(1.5, 5, 'ST-0101'), box(40, 0, 3), text(41.5, 1.5, 'M'), box(80, 0, 3), text(81.5, 1.5, 'S')]);
    expect(d).toMatchObject([{ kind: 'symbol', name: 'STEAM TRAP', a: { TAG: 'ST-0101' } }, { kind: 'instrument', name: 'METER' }, { name: 'SOLENOID' }]);
  });

  it('a flow indicator with a cone on one side is an instrument, not a motor or pump', () => {
    const c = Math.sqrt(0.5) * 2.9;
    const d = run([circle(0, 0, 2.9), text(0, 1, 'FI'), line([c, c], [2 * c, 0]), line([c, -c], [2 * c, 0])]);
    expect(d).toMatchObject([{ kind: 'instrument', a: { TAG: 'FI' } }]);
  });

  it('PT is a pressure transmitter, a pipe class or a highway is no tag', () => {
    const valve = (x: number) => pl([[x - 1.5, -0.9], [x - 1.5, 0.9], [x + 1.5, -0.9], [x + 1.5, 0.9]], true);
    const d = run([valve(0), text(0, 2, 'PT-7301'), valve(40), text(40, 2, 'HWY 12'), valve(80), text(80, 2, 'B1')]);
    expect(d.map((x) => x.a)).toEqual([{ TAG: 'PT-7301' }, {}, {}]);
  });

  it('a tiny circle with a line along it is no pump', () => {
    const d = run([line([0, 0], [0, 4]), circle(0.35, 4, 0.35), line([-0.6, 0], [0.6, 0]), line([-0.6, 0.5], [0.6, 0.5])]);
    expect(d.filter((x) => x.kind === 'equipment')).toEqual([]);
  });

  it('a library name the tag speaks against is dropped; a P tag makes a pump', () => {
    const def = builtinSymbols().find((b) => /U-tube/i.test(b.description ?? ''))!;
    const at = (dx: number) => def.entities.filter((e) => e.type !== 'text').map((e) => ({ ...structuredClone(e), id: id(), ...shift(e, dx) }) as Entity);
    const shift = (e: any, dx: number) => {
      const m = (p: { x: number; y: number }) => ({ x: p.x * 0.5 + dx, y: p.y * 0.5 });
      return { ...(e.pts && { pts: e.pts.map(m) }), ...(e.c && { c: m(e.c), r: e.r * 0.5 }), ...(e.p1 && { p1: m(e.p1), p2: m(e.p2) }) };
    };
    const d = run([...at(0), text(0, -8, 'E-101', 2), ...at(100), text(100, -8, 'WX9', 2), ...at(200), text(200, -8, 'P-7', 2)]).filter((x) => x.kind === 'equipment');
    expect(d.map((x) => [x.a.TAG, x.name])).toEqual([['E-101', expect.stringContaining('HEAT EXCHANGER')], ['WX9', 'EQUIPMENT'], ['P-7', 'PUMP']]);
  });

  it('a bubble beside a square panel stays a bubble', () => {
    const d = run([circle(-3, 3, 3), line([-6, 3], [0, 3]), text(-3, 4.2, 'HS'), text(-3, 1.8, '101'), box(0, 0, 6), text(3, 3, 'VFD')]);
    expect(d).toMatchObject([{ kind: 'instrument', a: { FUNC: 'HS', LOOP: '101' } }]);
  });
});

describe('interrupted outlines', () => {
  it('a drum with gauges drawn inside and a nozzle breaking its wall', () => {
    const head = (x: number, s: 1 | -1): P[] => Array.from({ length: 13 }, (_, i) => [x + s * 7 * Math.sin((i * Math.PI) / 12), 15 - 15 * Math.cos((i * Math.PI) / 12)]);
    const wall = [line([0, 0], [14, 0]), line([20, 0], [70, 0]), line([0, 30], [70, 30]), line([0, 0], [0, 30]), line([70, 0], [70, 30]), pl(head(70, 1)), pl(head(0, -1))];
    const gauge = (x: number, l: string) => [circle(x, 15, 2.9), text(x, 16, 'LT'), text(x, 14, l)];
    const d = run([...wall, ...gauge(10, '101'), ...gauge(30, '102'), text(50, 8, 'V-100', 2)]);
    const drum = d.filter((x) => x.kind === 'equipment');
    expect(drum).toMatchObject([{ a: { TAG: 'V-100' } }]);
    expect(new Set(drum[0].ids)).toEqual(new Set([...wall.map((e) => e.id), drum[0].attrs[0].id]));
    expect(d.filter((x) => x.kind === 'instrument').map((x) => x.a.LOOP)).toEqual(['101', '102']);
  });

  it('a pump casing left open at the suction line', () => {
    const d = run([arc(0, 0, 2.9, -80, 260), line([0, 0], [0, -30]), pl([[2.9, 0], [2.9, 3.5], [1.5, 3.5], [1.5, 2.5]]), text(-4, -5, 'P7', 2)]);
    expect(d).toMatchObject([{ kind: 'equipment', name: 'PUMP', a: { TAG: 'P7' } }]);
  });

  /** Scallops round a w x h box, r = 1.5; `skip` leaves some out. */
  const cloud = (w: number, h: number, skip: number[] = []) => {
    const at: [number, number, number][] = [];
    for (let x = 1.5; x < w; x += 3) at.push([x, 0, 180]);
    for (let y = 1.5; y < h; y += 3) at.push([w, y, 270]);
    for (let x = w - 1.5; x > 0; x -= 3) at.push([x, h, 0]);
    for (let y = h - 1.5; y > 0; y -= 3) at.push([0, y, 90]);
    return at.flatMap(([x, y, a], i) => (skip.includes(i) ? [] : [arc(x, y, 1.5, a, a + 180)]));
  };

  it('a cloud with a break where a revision triangle stands is found as drawn', () => {
    const d = run(cloud(30, 15, [4, 17]));
    expect(d).toMatchObject([{ kind: 'cloud' }]);
    expect(d[0].ids).toHaveLength(28);
    expect(d[0].cloud).toBeUndefined();
  });

  it('a whole cloud becomes one closed outline', () => {
    expect(run(cloud(30, 15))[0].cloud?.pts).toHaveLength(30);
  });

  it('a few loose arcs are no cloud', () => {
    expect(run(cloud(30, 15, Array.from({ length: 22 }, (_, i) => i))).filter((x) => x.kind === 'cloud')).toEqual([]);
  });
});
