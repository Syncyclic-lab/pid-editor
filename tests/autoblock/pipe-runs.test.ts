// Auto-block must leave pipe runs loose: bypasses, header ladders, elbowed spools, line ends and
// skid boxes used to be welded into one block. Texts of an object must come in as attributes.
import { describe, expect, it } from 'vitest';
import { Drawing } from '../../src/core/document';
import type { Entity, InsertEnt } from '../../src/core/types';
import { autoBlockDoc } from '../../src/autoblock/apply';
import { DEFAULT_CATEGORIES, detect } from '../../src/autoblock/detect';
import { buildMatcher, targetsFromDefs } from '../../src/autoblock/match';
import { builtinSymbols } from '../../src/pid/library/symbols';

const matcher = buildMatcher(targetsFromDefs(builtinSymbols().filter((d) => d.category !== 'Sheets')));
type P = [number, number];
let n = 0;
const id = () => 'Q' + ++n;
const pl = (pts: P[], closed = false): Entity => ({ id: id(), type: 'polyline', layer: '0', closed, pts: pts.map(([x, y]) => ({ x, y })) }) as any;
const line = (a: P, b: P): Entity => ({ id: id(), type: 'line', layer: '0', p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } }) as any;
const text = (x: number, y: number, t: string, h = 2.5): Entity => ({ id: id(), type: 'text', layer: '0', p: { x, y }, text: t, height: h, rot: 0, align: 'center', valign: 'middle' }) as any;
const arc = (x: number, y: number, r: number, a0: number, a1: number): Entity => ({ id: id(), type: 'arc', layer: '0', c: { x, y }, r, a0, a1 }) as any;
const circle = (x: number, y: number, r: number): Entity => ({ id: id(), type: 'circle', layer: '0', c: { x, y }, r }) as any;
/** Filled flow arrow with its tip at x, y pointing right. */
const arrow = (x: number, y: number): Entity => ({ id: id(), type: 'hatch', layer: '0', pattern: 'SOLID', loops: [[{ x, y }, { x: x - 3, y: y + 1 }, { x: x - 3, y: y - 1 }]] }) as any;
/** Bow-tie valve as one crossed outline, 6 x 3, centred at x, y. */
const valve = (x: number, y: number, v = false): Entity => pl(v ? [[x - 1.5, y - 3], [x + 1.5, y - 3], [x - 1.5, y + 3], [x + 1.5, y + 3]] : [[x - 3, y - 1.5], [x - 3, y + 1.5], [x + 3, y - 1.5], [x + 3, y + 1.5]], true);

const run = (ents: Entity[]) => detect(ents, { unit: 1, matcher, categories: { ...DEFAULT_CATEGORIES, frame: false } }).detections;
const owner = (d: ReturnType<typeof run>, e: Entity) => d.find((x) => x.ids.includes(e.id));
const loose = (d: ReturnType<typeof run>, es: Entity[]) => expect(es.filter((e) => owner(d, e)).map((e) => `${JSON.stringify((e as any).pts ?? [(e as any).p1, (e as any).p2])} in ${owner(d, e)!.name}`)).toEqual([]);
const apart = (d: ReturnType<typeof run>, es: Entity[], kind: string) => {
  expect(es.map((e) => owner(d, e)?.kind)).toEqual(es.map(() => kind));
  expect(new Set(es.map((e) => owner(d, e))).size).toBe(es.length);
};

describe('auto-block leaves pipe runs loose', () => {
  it('control-valve station with a bypass', () => {
    const pipes = [line([0, 0], [47, 0]), line([53, 0], [67, 0]), line([73, 0], [87, 0]), line([93, 0], [150, 0]), pl([[40, 0], [40, 20], [67, 20]]), pl([[73, 20], [100, 20], [100, 0]])];
    const valves = [valve(50, 0), valve(70, 0), valve(90, 0), valve(70, 20)];
    const d = run([...pipes, ...valves]);
    loose(d, pipes);
    apart(d, valves, 'valve');
  });

  it('two headers joined by branches (a ladder of closed loops)', () => {
    const pipes = [line([0, 0], [120, 0]), line([0, 40], [120, 40]), line([20, 0], [20, 40]), line([60, 0], [60, 40]), line([100, 0], [100, 40])];
    loose(run(pipes), pipes);
  });

  it('a plain rectangular pipe loop with valves and an inlet', () => {
    const pipes = [line([0, 0], [80, 0]), line([80, 0], [80, 30]), line([80, 30], [43, 30]), line([37, 30], [0, 30]), line([0, 30], [0, 0]), line([-30, 0], [0, 0])];
    const v = valve(40, 30);
    const d = run([...pipes, v]);
    loose(d, pipes);
    apart(d, [v], 'valve');
  });

  it('short elbowed spools between symbols', () => {
    const pipes = [line([0, 0], [47, 0]), pl([[53, 0], [58, 0], [58, 7]]), pl([[58, 13], [58, 17], [64, 17]]), line([70, 17], [120, 17])];
    const valves = [valve(50, 0), valve(58, 10, true), valve(67, 17)];
    const d = run([...pipes, ...valves]);
    loose(d, pipes);
    apart(d, valves, 'valve');
  });

  it('line ends: arrows and stacked off-page connectors stay apart from the runs and each other', () => {
    const conn = (y: number) => pl([[100, y - 4], [130, y - 4], [135, y], [130, y + 4], [100, y + 4]], true);
    const pipes = [line([0, 0], [100, 0]), line([0, 8], [100, 8]), line([0, 16], [100, 16])];
    const arrows = [arrow(100, 0), arrow(100, 8), arrow(100, 16)];
    const cs = [conn(0), conn(8), conn(16)];
    const txt = [0, 8, 16].flatMap((y, i) => [text(115, y + 1.6, `TO V-20${i}`, 2), text(115, y - 1.6, `PID-10${i}`, 2)]);
    const d = run([...pipes, ...arrows, ...cs, ...txt]);
    loose(d, pipes);
    expect(new Set(cs.map((c) => owner(d, c))).size).toBe(3);
    cs.forEach((c, i) => {
      const o = owner(d, c)!;
      expect(o).toBeDefined();
      expect(o.attrs.map((a) => a.id)).toEqual(expect.arrayContaining([txt[2 * i].id, txt[2 * i + 1].id]));
    });
  });

  it('a station drawn only with short pieces', () => {
    const pipes = [line([0, 0], [12, 0]), line([18, 0], [27, 0]), line([33, 0], [45, 0])];
    const valves = [valve(15, 0), valve(30, 0)];
    const d = run([...pipes, ...valves]);
    loose(d, pipes);
    apart(d, valves, 'valve');
  });

  it('a skid box does not swallow the piping inside it', () => {
    const box = pl([[0, 0], [150, 0], [150, 80], [0, 80]], true);
    const pipes = [line([-30, 40], [47, 40]), line([53, 40], [180, 40]), line([20, 60], [60, 60])];
    const v = valve(50, 40);
    const bubble = circle(50, 60, 5);
    const d = run([box, ...pipes, v, bubble, text(75, 75, 'SKID A')]);
    loose(d, [box, ...pipes]);
    apart(d, [v], 'valve');
    apart(d, [bubble], 'instrument');
  });

  it('a vessel drawn with lines is one object without its pipes', () => {
    const shell = [line([0, 0], [0, 60]), line([20, 0], [20, 60]), line([0, 60], [20, 60]), line([0, 0], [20, 0]), arc(10, 60, 10, 0, Math.PI), arc(10, 0, 10, Math.PI, 0)];
    const pipes = [line([20, 45], [80, 45]), pl([[10, -10], [10, -25], [60, -25]]), line([-50, 30], [0, 30])];
    const d = run([...shell, ...pipes, text(10, 32, 'V-201')]);
    loose(d, pipes);
    const o = owner(d, shell[0])!;
    expect(o?.kind).toBe('equipment');
    expect(shell.every((e) => owner(d, e) === o)).toBe(true);
  });

  it('two vessels joined by two pipes stay two objects', () => {
    const box = (x: number) => [line([x, 0], [x, 50]), line([x + 25, 0], [x + 25, 50]), line([x, 50], [x + 25, 50]), line([x, 0], [x + 25, 0])];
    const a = box(0);
    const b = box(80);
    const pipes = [line([25, 10], [80, 10]), line([25, 40], [80, 40])];
    const d = run([...a, ...b, ...pipes, text(12, 25, 'TK-1'), text(92, 25, 'TK-2')]);
    loose(d, pipes);
    expect(owner(d, a[0])?.kind).toBe('equipment');
    expect(owner(d, b[0])?.kind).toBe('equipment');
    expect(owner(d, a[0])).not.toBe(owner(d, b[0]));
  });
});

describe('auto-block names objects for what they are', () => {
  const conn = (y: number) => pl([[100, y - 4], [135, y - 4], [140, y], [135, y + 4], [100, y + 4]], true);

  it('a bare bow-tie is a gate valve', () => {
    const v = valve(50, 0);
    expect(owner(run([v]), v)?.name).toBe('GATE VALVE');
  });

  it('an off-page connector is no column, with the sheet it refers to as REF', () => {
    const c = conn(0);
    const a = text(117, 1.7, 'FEED FROM U-90', 2);
    const b = text(117, -1.7, 'PID-100', 2);
    const o = owner(run([c, a, b]), c)!;
    expect(o.name).toBe('OFF-PAGE CONNECTOR');
    expect(o.attrs).toEqual([{ id: a.id, tag: 'TEXT1' }, { id: b.id, tag: 'REF' }]);
  });

  it('a pump keeps its discharge line, not the valve behind it, and takes its tag and service', () => {
    const casing = circle(100, 100, 6);
    const discharge = line([100, 106], [114, 106]);
    const v = valve(117, 106);
    const pipes = [line([120, 106], [160, 106]), line([50, 100], [94, 100])];
    const tag = text(100, 90, 'P-101A');
    const svc = text(100, 86.5, 'FEED PUMP', 2);
    const d = run([casing, discharge, v, ...pipes, tag, svc]);
    loose(d, pipes);
    const p = owner(d, casing)!;
    expect(p.pid?.kind).toBe('pump');
    expect(new Set(p.ids)).toEqual(new Set([casing.id, discharge.id, tag.id, svc.id]));
    expect(owner(d, v)?.kind).toBe('valve');
    // the same with a discharge long enough to be a pipe
    const long = line([100, 106], [160, 106]);
    expect(owner(run([casing, long, tag]), casing)?.pid?.kind).toBe('pump');
  });

  it('a control valve keeps its stem below a dashed signal line', () => {
    const v = valve(50, 0);
    const stem = line([50, 0], [50, 8]);
    const dome = arc(50, 8, 3, 0, Math.PI);
    const flat = line([47, 8], [53, 8]);
    const signal = { ...line([50, 11], [50, 40]), linetype: 'HIDDEN' } as Entity;
    const pipes = [line([0, 0], [47, 0]), line([53, 0], [100, 0])];
    const d = run([v, stem, dome, flat, signal, ...pipes]);
    loose(d, [signal, ...pipes]);
    expect(new Set(owner(d, v)?.ids)).toEqual(new Set([v.id, stem.id, dome.id, flat.id]));
  });
});

describe('auto-block brings text in as attributes', () => {
  const block = (ents: Entity[]) => {
    const doc = new Drawing();
    for (const e of ents) doc.add({ ...(e as any), id: undefined });
    autoBlockDoc(doc, { unit: 1, matcher, categories: { ...DEFAULT_CATEGORIES, frame: false } });
    return { doc, ins: [...doc.entities.values()].filter((e) => e.type === 'insert') as InsertEnt[] };
  };
  const vals = (i: InsertEnt) => Object.fromEntries(i.attribs.map((a) => [a.tag, a.value]));

  it('every text inside equipment is editable, none is baked into the block', () => {
    const { doc, ins } = block([pl([[0, 0], [60, 0], [60, 40], [0, 40]], true), text(30, 30, 'TK-101'), text(30, 24, 'CONDENSATE TANK'), text(30, 18, '50 M3')]);
    expect(ins).toHaveLength(1);
    expect(vals(ins[0])).toEqual({ TAG: 'TK-101', TEXT1: 'CONDENSATE TANK', TEXT2: '50 M3' });
    expect(doc.blocks.get(ins[0].block)!.entities.some((e) => e.type === 'text')).toBe(false);
  });

  it('a third line in a bubble is an attribute too', () => {
    const { ins } = block([circle(0, 0, 6), text(0, 3, 'FIC', 2), text(0, 0, '101', 2), text(0, -3, 'A', 2)]);
    expect(vals(ins[0])).toEqual({ FUNC: 'FIC', LOOP: '101', TEXT1: 'A' });
  });

  it('a tag written on two lines beside a valve becomes FUNC and LOOP', () => {
    const { ins } = block([valve(50, 0), text(50, 6, 'HV'), text(50, 2.8, '1002')]);
    expect(vals(ins[0])).toEqual({ FUNC: 'HV', LOOP: '1002' });
  });

  it('records where pipes meet the object as connection points', () => {
    const { doc, ins } = block([line([0, 0], [47, 0]), valve(50, 0), line([53, 0], [100, 0])]);
    const ports = doc.blocks.get(ins[0].block)!.pid!.ports!.map((p) => [p.x + ins[0].p.x, p.y + ins[0].p.y]).sort((a, b) => a[0] - b[0]);
    expect(ports).toHaveLength(2);
    expect(ports[0][0]).toBeCloseTo(47, 6);
    expect(ports[1][0]).toBeCloseTo(53, 6);
  });

  it('client tag formats are recognised beside a valve', () => {
    for (const t of ['100-HV-1001', 'HV-1001A/B', 'XV 12-101', '10HV101']) {
      const { ins } = block([valve(50, 0), text(50, 5, t)]);
      expect(vals(ins[0])).toEqual({ TAG: t });
    }
  });

  it('a line number beside a valve is not taken as its tag', () => {
    const { ins } = block([valve(50, 0), text(50, 5, '6"-CW-101-A1')]);
    expect(vals(ins[0])).toEqual({});
  });
});
