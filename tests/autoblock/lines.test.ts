// Lines drawn in pieces come back as one line; control valves keep their stem and actuator.
import { describe, expect, it } from 'vitest';
import { autoBlockDoc, autoUnchanged } from '../../src/autoblock/apply';
import { DEFAULT_CATEGORIES, detect } from '../../src/autoblock/detect';
import { buildMatcher, targetsFromDefs } from '../../src/autoblock/match';
import { Drawing } from '../../src/core/document';
import type { Entity, PolylineEnt } from '../../src/core/types';
import { builtinSymbols } from '../../src/pid/library/symbols';

const matcher = buildMatcher(targetsFromDefs(builtinSymbols().filter((d) => d.category !== 'Sheets')));
type P = [number, number];
let n = 0;
const id = () => 'D' + ++n;
const v = ([x, y]: P) => ({ x, y });
const line = (a: P, b: P, layer = '0'): Entity => ({ id: id(), type: 'line', layer, p1: v(a), p2: v(b) }) as any;
const pl = (pts: P[], closed = false): Entity => ({ id: id(), type: 'polyline', layer: '0', closed, pts: pts.map(v) }) as any;
const text = (x: number, y: number, t: string): Entity => ({ id: id(), type: 'text', layer: '0', p: { x, y }, text: t, height: 1.1, rot: 0, align: 'center', valign: 'middle' }) as any;
const circle = (x: number, y: number, r: number): Entity => ({ id: id(), type: 'circle', layer: '0', c: { x, y }, r }) as any;
const bubble = (x: number, y: number) => [circle(x, y, 2.9), text(x, y + 0.9, 'FT'), text(x, y - 0.9, '100')];
const bowtie = (x: number, y: number) => pl([[x - 1.45, y - 0.85], [x - 1.45, y + 0.85], [x + 1.45, y - 0.85], [x + 1.45, y + 0.85]], true);
const dome = (x: number, y: number) => [{ id: id(), type: 'arc', layer: '0', c: { x, y }, r: 1.17, a0: 0, a1: Math.PI } as any as Entity, line([x - 1.17, y], [x + 1.17, y])];

/** Dashes of 1.2 mm with 0.6 mm gaps along the x or y axis. */
const dashes = (from: P, to: P, dash = 1.2, gap = 0.6): Entity[] => {
  const L = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const at = (d: number): P => [from[0] + ((to[0] - from[0]) * d) / L, from[1] + ((to[1] - from[1]) * d) / L];
  const out: Entity[] = [];
  for (let d = 0; d < L - 1e-6; d += dash + gap) out.push(line(at(d), at(Math.min(L, d + dash))));
  return out;
};
/** Where the dash after k periods ends. */
const dashEnd = (k: number) => 1.8 * k + 1.2;

const run = (ents: Entity[]) => detect(ents, { unit: 1, matcher, categories: { ...DEFAULT_CATEGORIES, frame: false } }).detections;
const lines = (ents: Entity[]) => run(ents).filter((d) => d.kind === 'line');
const ends = (d: { line?: { pts: { x: number; y: number }[] } }) => d.line!.pts.map((p) => [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10]);

describe('lines drawn in pieces', () => {
  it('a dashed line round a corner is one line', () => {
    const ents = [...dashes([0, 0], [dashEnd(10), 0]), ...dashes([dashEnd(10), 0], [dashEnd(10), dashEnd(6)])];
    const d = run(ents);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ kind: 'line', line: { linetype: 'HIDDEN' } });
    expect(ends(d[0]).sort()).toEqual([[0, 0], [dashEnd(10), 0], [dashEnd(10), dashEnd(6)]].sort());
    expect(d[0].ids).toHaveLength(ents.length);
  });

  it('it steps over a pipe that crosses it and leaves the pipe alone', () => {
    const pipe = line([10.5, -20], [10.5, 20]);
    const d = run([...dashes([0, 0], [dashEnd(4), 0]), ...dashes([12, 0], [12 + dashEnd(5), 0]), pipe]);
    expect(d).toHaveLength(1);
    expect(d[0].ids).not.toContain(pipe.id);
  });

  it('between instruments it is an electric signal, even with two dashes', () => {
    const d = lines([...bubble(0, 0), ...bubble(40, 0), ...dashes([2.9, 0], [37.1, 0], 1.2, 0.6333333), ...bubble(0, 40), ...bubble(8.7, 40), ...dashes([2.9, 40], [5.8, 40], 1.15, 0.6)]);
    expect(d.map((x) => x.line!.linetype)).toEqual(['ISA_ELECTRIC', 'ISA_ELECTRIC']);
  });

  it('a data link with small circles is one line', () => {
    const y = 0;
    const parts: Entity[] = [];
    for (let k = 0; k < 5; k++) parts.push(line([k * 8 + 0.4, y], [k * 8 + 7.6, y]), circle(k * 8 + 8, y, 0.4));
    parts.push(line([40.4, y], [47.6, y]));
    const d = run(parts);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ kind: 'line', line: { linetype: 'ISA_SOFTWARE' } });
    expect(ends(d[0]).sort()).toEqual([[0.4, 0], [47.6, 0]]);
    expect(d[0].ids).toHaveLength(parts.length);
  });

  it('also with circles that stand clear of it, one of them on a corner, and round lettering at a pipe', () => {
    const y = 60;
    const d = run([
      line([0, 0], [4, 0]), circle(5.2, 0, 0.3), line([6.4, 0], [10.4, 0]),
      circle(11.6, 0.1, 0.3),
      line([11.6, 1.3], [11.6, 5]), circle(11.6, 6.2, 0.3), line([11.6, 7.4], [11.6, 11]),
      // a pipe and its label in a break of the line
      line([-20, 14], [40, 14], 'PIPES'), text(11.6, 16.5, 'TO TANK'),
      line([11.6, 19], [11.6, 23]),
      // from one instrument to the next one circle will do
      ...bubble(0, y), ...bubble(12.8, y), line([2.9, y], [5.2, y]), circle(6.4, y, 0.3), line([7.6, y], [9.9, y]),
    ]).filter((x) => x.kind === 'line');
    expect(d.map((x) => x.line!.linetype)).toEqual(['ISA_SOFTWARE', 'ISA_SOFTWARE']);
    expect(ends(d[0]).sort()).toEqual([[0, 0], [11.6, 0], [11.6, 23]].sort());
  });

  it('a pneumatic line is one line with its slashes', () => {
    const slash = (x: number) => [line([x - 0.4, -0.4], [x + 0.4, 0.4]), line([x, -0.4], [x + 0.8, 0.4])];
    const d = run([line([0, 0], [6, 0]), line([6, 0], [13, 0]), line([13, 0], [20, 0]), ...slash(3), ...slash(9), ...slash(16)]);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ kind: 'line', line: { linetype: 'ISA_PNEUMATIC' } });
    expect(ends(d[0]).sort()).toEqual([[0, 0], [20, 0]]);
  });

  it('pipes broken at crossings, valves in a row and pieces on other layers are not joined', () => {
    // broken only where others cross it
    const broken = [0, 1, 2, 3].flatMap((k) => [line([k * 12, 0], [k * 12 + 11, 0]), line([k * 12 + 11.5, -9], [k * 12 + 11.5, 9])]);
    expect(lines(broken)).toEqual([]);
    // the end bars of flanges in parallel pipes
    const bars = [0, 1, 2, 3].flatMap((k) => [line([0, k * 2.4], [0, k * 2.4 + 1.8]), line([0, k * 2.4 + 0.9], [-15, k * 2.4 + 0.9])]);
    expect(lines(bars)).toEqual([]);
    expect(lines([0, 1, 2, 3, 4].map((k) => line([k * 1.8, 0], [k * 1.8 + 1.2, 0], 'L' + k)))).toEqual([]);
  });

  it('a line put back together remembers its pieces and can be edited', () => {
    const doc = new Drawing();
    const src = dashes([0, 0], [dashEnd(10), 0]);
    doc.tx('t', () => src.forEach((e) => doc.add(e as any)));
    const sum = autoBlockDoc(doc, { unit: 1, categories: { ...DEFAULT_CATEGORIES, frame: false } });
    expect(sum.text).toContain('1 dashed or signal line');
    const all = [...doc.entities.values()];
    expect(all).toHaveLength(1);
    const e = all[0] as PolylineEnt;
    expect(e).toMatchObject({ type: 'polyline', closed: false, linetype: 'HIDDEN' });
    expect(autoUnchanged(e, () => undefined)).toBe(true);
    expect(autoUnchanged({ ...e, pts: [e.pts[0], { x: 5, y: 5 }] }, () => undefined)).toBe(false);
  });
});

describe('control valves', () => {
  const only = (ents: Entity[]) => run(ents).filter((d) => d.kind !== 'line' && d.kind !== 'instrument');

  it('body, stem and diaphragm are one block; the signal stays a line', () => {
    const own = [bowtie(0, 0), line([0, 0], [0, 3.2]), ...dome(0, 3.2)];
    const ents = [...own, ...dashes([0, 4.37], [0, 4.37 + dashEnd(6)]), line([-20, 0], [-2, 0]), line([2, 0], [20, 0])];
    const d = only(ents);
    expect(d).toMatchObject([{ kind: 'valve', name: 'CONTROL VALVE' }]);
    expect([...d[0].ids].sort()).toEqual(own.map((e) => e.id).sort());
    expect(lines(ents)).toMatchObject([{ line: { linetype: 'ISA_ELECTRIC' } }]);
  });

  it('also with a ball in the body', () => {
    const r = 0.6;
    const k = Math.hypot(1.45, 0.85);
    const e: P = [(1.45 / k) * r, (0.85 / k) * r];
    const side = (s: number) => pl([[s * e[0], -e[1]], [s * 1.45, -0.85], [s * 1.45, 0.85], [s * e[0], e[1]]]);
    const own = [side(-1), side(1), circle(0, 0, r), line([0, r], [0, 3.2]), ...dome(0, 3.2)];
    const d = only(own);
    expect(d).toMatchObject([{ kind: 'valve', name: 'CONTROL VALVE' }]);
    expect(d[0].ids).toHaveLength(own.length);
  });

  it('and with a piston; a capped branch on a pipe is no actuator', () => {
    const own = [bowtie(0, 0), line([0, 0], [0, 3]), pl([[-1.15, 3], [1.15, 3], [1.15, 5.8], [-1.15, 5.8]], true), line([-1.15, 4.4], [1.15, 4.4])];
    expect(only(own)).toMatchObject([{ kind: 'valve', name: 'CONTROL VALVE' }]);
    expect(only([line([-20, 0], [20, 0]), line([0, 0], [0, 3.2]), ...dome(0, 3.2)]).filter((x) => x.name === 'CONTROL VALVE')).toEqual([]);
  });

  it('a relief valve is its body and spring, without the arrow at its outlet', () => {
    const body = pl([[0, 0], [0.9, -1.4], [-0.9, -1.4], [0, 0], [1.4, 0.9], [1.4, -0.9]], true);
    const own = [body, line([0, 0], [0, 2]), ...[0.6, 1.15, 1.7].map((y) => line([-0.3, y - 0.3], [0.3, y + 0.3]))];
    const arrow = { id: id(), type: 'hatch', layer: '0', pattern: 'SOLID', loops: [[[5.2, 0.4], [5.2, -0.4], [7.3, 0]].map((p) => v(p as P))] } as any as Entity;
    const d = only([...own, line([1.4, 0], [5.2, 0]), arrow, line([0, -1.4], [0, -12]), text(12, 0, 'TO ATM')]);
    expect(d).toMatchObject([{ kind: 'valve', name: 'PRESSURE RELIEF VALVE' }]);
    expect([...d[0].ids].sort()).toEqual(own.map((e) => e.id).sort());
  });

  it('a panel with arrows at its sides is no compressor', () => {
    const arrow = (y: number) => [line([-6, y], [0, y]), pl([[-2.3, y - 0.6], [-2.3, y + 0.6], [0, y]], true)];
    const d = run([pl([[0, 0], [24, 0], [24, 19], [0, 19]], true), text(12, 12, 'CONTROL'), text(12, 9, 'PANEL'), ...arrow(5), ...arrow(14)]);
    expect(d.filter((x) => x.kind === 'equipment').map((x) => x.name)).toEqual(['EQUIPMENT']);
  });
});
