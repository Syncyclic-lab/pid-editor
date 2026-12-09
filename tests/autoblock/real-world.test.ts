// Auto-block on geometry as real exports draw it: circles as arcs, valves as loose lines, short
// spools between symbols, tags beside symbols, repeated symbols, sloped lines, segmented borders.
import { describe, expect, it } from 'vitest';
import { Drawing } from '../../src/core/document';
import { toCurves } from '../../src/core/entity-utils';
import type { Entity, InsertEnt } from '../../src/core/types';
import { autoBlockDoc, estimateUnit } from '../../src/autoblock/apply';
import { DEFAULT_CATEGORIES, detect } from '../../src/autoblock/detect';
import { buildMatcher, countCircles, targetsFromDefs } from '../../src/autoblock/match';
import { explodeInsert } from '../../src/pid/library/logic';
import { builtinSymbols } from '../../src/pid/library/symbols';
import { symbol } from './fixture';

const library = buildMatcher(targetsFromDefs(builtinSymbols().filter((d) => d.category !== 'Sheets')));

let n = 0;
const id = () => 'R' + ++n;
const line = (x1: number, y1: number, x2: number, y2: number): Entity => ({ id: id(), type: 'line', layer: '0', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as any;
const text = (x: number, y: number, t: string, h = 2.5): Entity => ({ id: id(), type: 'text', layer: '0', p: { x, y }, text: t, height: h, rot: 0, align: 'center', valign: 'middle' }) as any;
/** Circles replaced by 8 arcs each, the way PDF Bezier circles import. */
const asArcs = (ents: Entity[]): Entity[] =>
  ents.flatMap((e) =>
    e.type === 'circle'
      ? Array.from({ length: 8 }, (_, i) => ({ id: id(), type: 'arc', layer: e.layer, c: e.c, r: e.r, a0: (i * Math.PI) / 4, a1: ((i + 1) * Math.PI) / 4 }) as any)
      : [e],
  );
/** A bow-tie valve centred at x, y drawn as four separate lines (6 x 3). */
const bowTie = (x: number, y: number): Entity[] => [line(x - 3, y - 1.5, x - 3, y + 1.5), line(x + 3, y - 1.5, x + 3, y + 1.5), line(x - 3, y - 1.5, x + 3, y + 1.5), line(x - 3, y + 1.5, x + 3, y - 1.5)];
const run = (ents: Entity[], o: object = {}) => detect(ents, { unit: 1, categories: { frame: false }, ...o }).detections;
const owner = (dets: ReturnType<typeof run>, e: Entity) => dets.find((d) => d.ids.includes(e.id));

describe('auto-block on real exports', () => {
  it('counts a circle drawn as arcs as a circle, so PDF symbols still match the library', () => {
    expect(countCircles(asArcs(symbol('PID_INST_FIELD', { x: 0, y: 0 })).flatMap((e) => toCurves(e)))).toBe(1);
    const inst = asArcs(symbol('PID_INST_FIELD', { x: 100, y: 100 }));
    const pump = asArcs(symbol('PID_EQ_PUMP_CENTRIFUGAL', { x: 200, y: 100 }));
    const d = run([...inst, ...pump], { matcher: library });
    expect(owner(d, inst[0])?.kind).toBe('instrument');
    expect(owner(d, pump[0])?.pid?.kind).toMatch(/pump|equipment/);
    expect(owner(d, pump[0])?.match).toBeTruthy();
  });

  it('finds a valve drawn as separate lines, but not a box with an X', () => {
    const v = bowTie(50, 50);
    const box = [line(80, 47, 86, 47), line(86, 47, 86, 53), line(86, 53, 80, 53), line(80, 53, 80, 47), line(80, 47, 86, 53), line(80, 53, 86, 47)];
    const d = run([...v, ...box]);
    const valve = owner(d, v[0]);
    expect(valve?.kind).toBe('valve');
    expect(new Set(valve!.ids)).toEqual(new Set(v.map((e) => e.id)));
    expect(owner(d, box[0])?.kind).not.toBe('valve');
  });

  it('keeps a short spool between two valves loose, and a valve stem on its valve', () => {
    const pipeA = line(0, 0, 47, 0);
    const v1 = bowTie(50, 0);
    const spool = line(53, 0, 61, 0); // 8 mm: shorter than any long pipe
    const v2 = bowTie(64, 0);
    const stem = line(64, 0, 64, 5);
    const act = line(62, 5, 66, 5);
    const pipeB = line(67, 0, 120, 0);
    const drain = line(90, 0, 90, -8); // a branch off the pipe
    const d = run([pipeA, ...v1, spool, ...v2, stem, act, pipeB, drain]);
    const a = owner(d, v1[0]);
    const b = owner(d, v2[0]);
    expect(a?.kind).toBe('valve');
    expect(b?.kind).toBe('valve');
    expect(a).not.toBe(b);
    expect(owner(d, spool)).toBeUndefined();
    expect(owner(d, drain)).toBeUndefined();
    expect(b!.ids).toEqual(expect.arrayContaining([stem.id, act.id]));
  });

  it('binds a tag written beside a valve, and each tag to one object only', () => {
    const v1 = bowTie(50, 50);
    const v2 = bowTie(80, 50);
    const t1 = text(50, 55, 'HV-101');
    const t2 = text(80, 45, 'HV-102');
    const far = text(150, 50, 'HV-999');
    const d = run([...v1, ...v2, t1, t2, far]);
    const tagOf = (v: Entity[]) => owner(d, v[0])!.attrs.find((x) => x.tag === 'TAG')?.id;
    expect(tagOf(v1)).toBe(t1.id);
    expect(tagOf(v2)).toBe(t2.id);
    expect(owner(d, far)).toBeUndefined();
  });

  it('leaves unrecognised shapes loose by default, library symbols are still blocked', () => {
    const arrow = [line(10, 10, 14, 12), line(10, 14, 14, 12)];
    const gate = symbol('PID_VALVE_GATE', { x: 50, y: 10 });
    const d = run([...arrow, ...gate], { matcher: library, categories: { ...DEFAULT_CATEGORIES, frame: false } });
    expect(owner(d, arrow[0])).toBeUndefined();
    expect(owner(d, gate[0])?.name).toBe('GATE VALVE');
  });

  it('matches a symbol on a sloped line', () => {
    const gate = symbol('PID_VALVE_GATE', { x: 50, y: 50 }, 30);
    expect(owner(run(gate, { matcher: library }), gate[0])?.name).toBe('GATE VALVE');
  });

  it('shares one definition between a symbol and its turned copy, keeping both in place', () => {
    const d = new Drawing();
    const a = symbol('PID_VALVE_GATE', { x: 50, y: 50 });
    const b = symbol('PID_VALVE_GATE', { x: 120, y: 80 }, 90);
    for (const e of [...a, ...b]) d.add({ ...(e as any), id: undefined });
    const before = [...d.entities.values()].flatMap((e) => toCurves(e));
    autoBlockDoc(d, { unit: 1, matcher: library });
    const ins = [...d.entities.values()].filter((e) => e.type === 'insert') as InsertEnt[];
    expect(ins).toHaveLength(2);
    expect(ins[0].block).toBe(ins[1].block);
    expect(ins.some((i) => Math.abs(Math.abs(i.rot) - Math.PI / 2) < 1e-9 || Math.abs(i.rot - (3 * Math.PI) / 2) < 1e-9)).toBe(true);
    // exploded back, the geometry is where it was drawn
    const after = ins.flatMap((i) => explodeInsert(i, d.blocks.get(i.block)!, { getBlock: (n) => d.blocks.get(n) })).flatMap((e) => toCurves(e as Entity));
    const pts = (cs: typeof before) => cs.flatMap((c) => (c.k === 'seg' ? [c.a, c.b] : [c.c])).map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`).sort();
    expect(pts(after)).toEqual(pts(before));
  });

  it('finds a sheet border drawn in pieces and keeps a process line out of the title block', () => {
    const ents: Entity[] = [];
    // border sides each split into 4 pieces
    for (let i = 0; i < 4; i++) {
      ents.push(line(10 + i * 205, 10, 10 + (i + 1) * 205, 10), line(10 + i * 205, 584, 10 + (i + 1) * 205, 584));
      ents.push(line(10, 10 + i * 143.5, 10, 10 + (i + 1) * 143.5), line(830, 10 + i * 143.5, 830, 10 + (i + 1) * 143.5));
    }
    const tb = [line(630, 10, 630, 90), line(630, 90, 830, 90), line(630, 50, 830, 50), line(730, 10, 730, 50), text(680, 30, 'DWG NO.'), text(780, 30, 'PID-1')];
    const pipe = line(700, 90, 700, 200); // a process line ending on the title block
    const v = bowTie(700, 203);
    ents.push(...tb, pipe, ...v);
    const r = detect(ents, { unit: 1 });
    const frame = r.detections.find((d) => d.kind === 'frame')!;
    expect(frame).toBeDefined();
    expect(frame.ids).toEqual(expect.arrayContaining(tb.map((e) => e.id)));
    expect(frame.ids).not.toContain(pipe.id);
    expect(owner(r.detections, v[0])?.kind).toBe('valve');
  });

  it('judges the drawing scale from text height, and from the sheet size when text is implausible', () => {
    // 1:50 in model space with 2.5 mm text
    const sheet = (k: number, h: number) => {
      const ents: Entity[] = [line(0, 0, 841 * k, 0), line(0, 0, 0, 594 * k)];
      for (let i = 0; i < 9; i++) ents.push(text(i * 10 * k, 10 * k, 'TAG', h));
      for (let i = 0; i < 10; i++) ents.push(line(i * 80 * k, 100 * k, i * 80 * k + 10 * k, 100 * k));
      return { entities: ents, settings: {} as any, info: { source: 'dxf' } as any };
    };
    expect(estimateUnit(sheet(50, 2.5 * 50))).toBeCloseTo(50, 6);
    // a paper-mm sheet whose only texts are tiny (0.1): the sheet size decides
    expect(estimateUnit(sheet(1, 0.1))).toBeGreaterThan(0.8);
    expect(estimateUnit(sheet(1, 0.1))).toBeLessThan(1.25);
  });
});
