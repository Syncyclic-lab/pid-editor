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
    expect(d.find((x) => x.name === 'STEAM TRAP')).toMatchObject({ kind: 'symbol', a: { TAG: 'ST-0101' } });
    expect(d.find((x) => x.name === 'METER')).toMatchObject({ kind: 'instrument' });
    expect(d.map((x) => x.name).sort()).toEqual(['METER', 'SOLENOID', 'STEAM TRAP']);
  });

  it('a column of lettered squares is a row of traps, not lettering; a lost side does not matter', () => {
    const sq = (y: number, open = false) => [line([0, y + 3], [3, y + 3]), line([0, y], [0, y + 3]), line([3, y], [3, y + 3]), ...(open ? [] : [line([0, y], [3, y])]), text(1.5, y + 1.5, 'T'), line([-8, y + 1.5], [0, y + 1.5]), line([3, y + 1.5], [11, y + 1.5])];
    const d = run([...sq(0), ...sq(5.8), ...sq(11.6, true)]);
    expect(d.map((x) => [x.name, x.ids.length])).toEqual([['STEAM TRAP', 5], ['STEAM TRAP', 5], ['STEAM TRAP', 4]]);
  });

  it('a valve on a sloped branch, met a little off its middle, is a valve', () => {
    const r = ([x, y]: P): P => [(x - y) * Math.SQRT1_2, (x + y) * Math.SQRT1_2];
    const d = run([line(r([-1.46, 0.02]), r([-4, 0])), pl(([[1.5, -0.9], [1.5, 0.9], [-1.5, -0.9], [-1.5, 0.9]] as P[]).map(r), true), text(2, -1, `3/8"`)]);
    expect(d).toMatchObject([{ kind: 'valve' }]);
  });

  it('the instrument air symbol needs its letters', () => {
    // (a capped pipe end looks much the same)
    const cap = [line([0, 0], [0, 8.6]), pl([[-0.7, 0.7], [-0.7, 0], [0.7, 0], [0.7, 0.7]]), line([0, 0], [0, 8.6]), line([0, 8.6], [1.5, 8.6]), line([0, 8.6], [0, 10])];
    expect(run([...cap, text(-0.6, 3, `2"`)]).filter((x) => x.kind === 'instrument')).toEqual([]);
    expect(run([...cap, text(0, 11.5, 'IA')])).toMatchObject([{ name: 'INSTRUMENT AIR SUPPLY' }]);
  });

  it('a mechanical linkage is no equipment', () => {
    const d = run([pl([[6, 8], [0, 8], [0, 0], [14, 0], [14, 8], [8, 8]]), line([6, 8], [7, 9]), line([7, 9], [8, 8]), line([7, 9], [3, 14]), line([7, 9], [11, 14]), text(4, 5, 'MECH.'), text(4, 3, 'LINK')]);
    expect(d).toEqual([]);
  });

  it('the number of another drawing is no equipment tag', () => {
    const d = run([box(0, 0, 12, 24), text(6, 14, 'SEE DWG'), text(6, 12, '100-M-201')]);
    expect(d.filter((x) => x.a.TAG)).toEqual([]);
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
  it('a small exchanger with nozzles breaking one wall, by the tag beside it', () => {
    const shell = [line([6, 0], [6, 19]), line([0, 0], [6, 0]), line([0, 19], [6, 19]), line([0, 0], [0, 3]), line([0, 4.4], [0, 14.6]), line([0, 16], [0, 19])];
    const pipes = [line([-30, 3.7], [3, 3.7]), line([-30, 15.3], [3, 15.3])];
    expect(run([...shell, ...pipes, text(14, 9, 'E-101', 2)])).toMatchObject([{ kind: 'equipment', a: { TAG: 'E-101' }, ids: expect.arrayContaining(shell.map((e) => e.id)) }]);
    expect(run([...shell, ...pipes]).filter((x) => x.kind === 'equipment')).toEqual([]);
  });

  it('a burner under a boiler that carries on on another sheet', () => {
    const burner = [line([5, -6], [55, -6]), line([5, -6], [5, 0]), line([55, -6], [55, 0]), text(30, -3, 'BURNER')];
    const boiler = [line([0, 0], [60, 0]), line([0, 0], [0, 6]), line([60, 0], [60, 6]), text(30, 13, 'B-100', 2)];
    const d = run([...burner, ...boiler]);
    expect(d.map((x) => new Set(x.ids))).toEqual(expect.arrayContaining([new Set(burner.map((e) => e.id)), new Set(boiler.map((e) => e.id))]));
    expect(d).toHaveLength(2);
  });

  it('a small pump without a tag, by the name under it', () => {
    const lobe = (y: number) => [line([3, y], [6, y]), line([3, y + 2.6], [6, y + 2.6]), arc(6, y + 1.3, 1.3, -90, 90), arc(3, y + 1.3, 1.3, 90, 270)];
    const body = [...lobe(0), ...lobe(6), line([4.5, 2.6], [4.5, 6]), pl([[7.3, 1.3], [8.8, 1.3], [8.8, 7.3], [7.3, 7.3]]), pl([[1.7, 1.3], [0.2, 1.3], [0.2, 7.3], [1.7, 7.3]])];
    expect(run([...body, text(4.5, -2, 'DIAPHRAGM', 2), text(4.5, -5, 'PUMP', 2)])).toMatchObject([{ kind: 'equipment', name: 'PUMP', a: { TEXT1: 'DIAPHRAGM', TEXT2: 'PUMP' } }]);
    expect(run(body).filter((x) => x.kind === 'equipment')).toEqual([]);
  });

  it('a dome on a vessel, with its packing, belongs to the vessel', () => {
    const shell = [line([0, 0], [80, 0]), line([0, 25], [80, 25]), line([0, 0], [0, 25]), line([80, 0], [80, 25])];
    const dome = [line([30, 25], [30, 50]), line([48, 25], [48, 40]), line([48, 42], [48, 50]), line([29, 50], [49, 50])];
    const packing = [box(31.5, 28, 15, 6), line([31.5, 28], [46.5, 34]), line([31.5, 34], [46.5, 28])];
    const d = run([...shell, ...dome, ...packing, text(40, 10, 'V-100', 2)]);
    expect(d).toMatchObject([{ kind: 'equipment', a: { TAG: 'V-100' } }]);
    expect(d[0].ids).toHaveLength(12);
  });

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

  /** Scallops round a w x h box from (x0, 0); `skip` leaves some out. */
  const cloud = (w: number, h: number, skip: number[] = [], x0 = 0, r = 1.5) => {
    const at: [number, number, number][] = [];
    for (let x = r; x < w; x += 2 * r) at.push([x, 0, 180]);
    for (let y = r; y < h; y += 2 * r) at.push([w, y, 270]);
    for (let x = w - r; x > 0; x -= 2 * r) at.push([x, h, 0]);
    for (let y = h - r; y > 0; y -= 2 * r) at.push([0, y, 90]);
    return at.flatMap(([x, y, a], i) => (skip.includes(i) ? [] : [arc(x0 + x, y, r, a, a + 180)]));
  };

  it('two broken clouds side by side stay two', () => {
    // (each open towards the other, wider than the way across)
    const a = cloud(30, 15, [11, 12]);
    const b = cloud(12, 15, [44, 45, 46, 47, 48, 49], 35, 0.5);
    const d = run([...a, ...b]);
    expect(d.map((x) => x.ids.length).sort((x, y) => x - y)).toEqual([a.length, b.length]);
  });

  it('strokes beside a break are not part of the cloud', () => {
    const c = cloud(30, 15, [4]);
    const near = line([13.2, -1.7], [13.8, -1.7]);
    const tick = line([13.2, 0], [13.8, 0]);
    expect(run([...c, near, tick])[0].ids.sort()).toEqual([...c, tick].map((e) => e.id).sort());
  });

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
