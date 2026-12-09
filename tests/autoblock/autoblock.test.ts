import { describe, expect, it } from 'vitest';
import { Drawing } from '../../src/core/document';
import type { Entity, InsertEnt, PolylineEnt } from '../../src/core/types';
import { AB_SRC, autoBlockDoc, autoBlockJson, autoUnchanged } from '../../src/autoblock/apply';
import { detect } from '../../src/autoblock/detect';
import { buildMatcher, targetsFromDefs } from '../../src/autoblock/match';
import { builtinSymbols } from '../../src/pid/library/symbols';
import { makeSheet } from './fixture';

const library = buildMatcher(targetsFromDefs(builtinSymbols().filter((d) => d.category !== 'Sheets')));

describe('auto-block detection', () => {
  it('finds the frame, symbols, cloud and delta and leaves pipes loose', () => {
    const { ents, ids } = makeSheet();
    const { detections } = detect(ents, { unit: 1, matcher: library });
    const byKind = (k: string) => detections.filter((d) => d.kind === k);
    const owner = (id: string) => detections.find((d) => d.ids.includes(id));
    for (const k of ['frame', 'cloud', 'delta', 'instrument', 'equipment']) expect(byKind(k).length, k).toBe(1);
    expect(byKind('valve').length).toBe(2);
    for (const id of ids.pipes) expect(owner(id), 'pipe ' + id).toBeUndefined();
    expect(owner(ids.loose[0])).toBeUndefined();
    for (const key of ['gate', 'globe', 'inst', 'pump', 'cloud', 'delta', 'border', 'titleblock']) {
      const d = owner(ids[key][0]);
      expect(d, key).toBeDefined();
      for (const id of ids[key]) expect(owner(id), `${key}: ${id}`).toBe(d);
    }
  });

  it('names symbols from the library', () => {
    const { ents, ids } = makeSheet();
    const { detections } = detect(ents, { unit: 1, matcher: library });
    const owner = (id: string) => detections.find((d) => d.ids.includes(id))!;
    expect(owner(ids.gate[0]).name).toBe('GATE VALVE');
    expect(owner(ids.globe[0]).name).toBe('GLOBE VALVE');
    expect(owner(ids.pump[0]).pid?.kind).toMatch(/pump|equipment/);
    expect(owner(ids.inst[0]).kind).toBe('instrument');
  });

  it('reads title-block fields and revision rows as attributes', () => {
    const { ents } = makeSheet();
    const frame = detect(ents, { unit: 1 }).detections.find((d) => d.kind === 'frame')!;
    const text = (id: string) => (ents.find((e) => e.id === id) as any).text;
    const f = Object.fromEntries(frame.attrs.map((a) => [a.tag, text(a.id)]));
    expect(f.DWG_NO).toBe('PID-100-001');
    expect(f.REV).toBe('2');
    expect(f.TITLE1).toBe('COOLING WATER');
    expect(f.TITLE2).toBe('SUPPLY SYSTEM');
    expect(f.R1_REV).toBe('1');
    expect(f.R1_DESC).toBe('ISSUED FOR REVIEW');
    expect(f.R1_BY).toBe('KM');
    // empty rows are ready to fill in
    expect(frame.empty?.map((e) => e.tag)).toEqual(expect.arrayContaining(['R2_REV', 'R2_DESC', 'R5_BY']));
  });

  it('applies a learned template to another sheet with different values', () => {
    const a = makeSheet();
    const learned = detect(a.ents, { unit: 1 }).frame!.learned;
    const b = makeSheet({ dwgNo: 'PID-100-002', title: ['FIRE WATER'], rows: [['A', '2026-02-01', 'IFC', 'JD'], ['B', '2026-03-01', 'AS BUILT', 'JD']] });
    const r = detect(b.ents, { unit: 1, template: learned });
    expect(r.frame!.usedTemplate).toBe(true);
    const text = (id: string) => (b.ents.find((e) => e.id === id) as any).text;
    const f = Object.fromEntries(r.frame!.fields.map((x) => [x.tag, text(x.id)]));
    expect(f.DWG_NO).toBe('PID-100-002');
    expect(f.TITLE1).toBe('FIRE WATER');
    expect(f.R2_DESC).toBe('AS BUILT');
    expect(r.frame!.empty.map((e) => e.tag)).toEqual(expect.arrayContaining(['TITLE2', 'R3_REV']));
  });

  it('respects category switches', () => {
    const { ents } = makeSheet();
    const { detections } = detect(ents, { unit: 1, categories: { frame: false, valves: false } });
    expect(detections.some((d) => d.kind === 'frame' || d.kind === 'valve')).toBe(false);
    expect(detections.some((d) => d.kind === 'instrument')).toBe(true);
  });
});

describe('auto-block objects', () => {
  const json = () => {
    const d = new Drawing();
    const { ents } = makeSheet();
    const j = d.toJSON();
    return { ...j, entities: ents, nextId: 1000 };
  };

  it('replaces sources with one block per object, keeping the look', () => {
    const src = json();
    const { json: out, summary } = autoBlockJson(src, { unit: 1, matcher: library });
    expect(summary.total).toBe(7);
    const inserts = out.entities.filter((e) => e.type === 'insert') as InsertEnt[];
    expect(inserts.length).toBe(6);
    expect(new Set(inserts.map((i) => i.block)).size).toBe(6);
    const cloud = out.entities.find((e) => e.type === 'polyline' && (e as PolylineEnt).cloud) as PolylineEnt;
    expect(cloud.closed).toBe(true);
    expect(cloud.pts.length).toBeGreaterThanOrEqual(5);
    // instrument tag text became FUNC / LOOP attributes
    const inst = inserts.find((i) => i.data?.['ab.kind'] === 'instrument')!;
    expect(Object.fromEntries(inst.attribs.map((a) => [a.tag, a.value]))).toMatchObject({ FUNC: 'FT', LOOP: '101' });
    // world positions are unchanged: block geometry + insert point = original geometry
    const gate = inserts.find((i) => i.block.startsWith('GATE VALVE'))!;
    const def = out.blocks.find((b) => b.name === gate.block)!;
    const firstSrc = src.entities.find((e) => e.id === gate.data![AB_SRC].split(',')[0]) as any;
    const local = def.entities[0] as any;
    expect(local.pts[0].x + gate.p.x).toBeCloseTo(firstSrc.pts[0].x, 6);
    // every source is gone, untouched entities remain
    const allSrc = new Set(inserts.flatMap((i) => i.data![AB_SRC].split(',')));
    expect(out.entities.some((e) => allSrc.has(e.id))).toBe(false);
    expect(out.entities.filter((e) => e.type === 'line').length).toBe(4);
    // the objects know they are untouched
    const getBlock = (n: string) => out.blocks.find((b) => b.name === n);
    expect(inserts.every((i) => autoUnchanged(i, getBlock))).toBe(true);
    expect(autoUnchanged({ ...gate, p: { x: 1, y: 1 } }, getBlock)).toBe(false);
  });

  it('loads into a drawing and runs on a live drawing as one undo step', () => {
    const d = new Drawing();
    d.load(json());
    const before = d.entities.size;
    const s = autoBlockDoc(d, { unit: 1, matcher: library });
    expect(s.total).toBe(7);
    expect(d.entities.size).toBeLessThan(before);
    d.undo();
    expect(d.entities.size).toBe(before);
  });
});

describe('auto-block shapes', () => {
  let n = 0;
  const id = () => 'S' + ++n;
  const line = (x1: number, y1: number, x2: number, y2: number, layer = '0'): Entity => ({ id: id(), type: 'line', layer, p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as any;
  const circle = (x: number, y: number, r: number): Entity => ({ id: id(), type: 'circle', layer: '0', c: { x, y }, r }) as any;
  const text = (x: number, y: number, t: string): Entity => ({ id: id(), type: 'text', layer: '0', p: { x, y }, text: t, height: 2.5, rot: 0, align: 'center', valign: 'middle' }) as any;
  const rect = (x: number, y: number, w: number, h: number): Entity =>
    ({ id: id(), type: 'polyline', layer: '0', closed: true, pts: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] }) as any;
  const kinds = (ents: Entity[]) => detect(ents, { unit: 1, categories: { frame: false } }).detections;

  it('finds a vessel drawn with long lines and keeps the pipes off it', () => {
    const shell = [line(100, 100, 100, 160), line(130, 100, 130, 160), line(100, 160, 130, 160), line(100, 100, 130, 100)];
    const tag = text(115, 130, 'V-201');
    const pipes = [line(130, 150, 200, 150), line(20, 110, 100, 110), line(200, 150, 200, 40)];
    const d = kinds([...shell, tag, ...pipes]);
    const v = d.find((x) => x.kind === 'equipment');
    expect(v).toBeTruthy();
    expect(new Set(v!.ids)).toEqual(new Set([...shell, tag].map((e) => e.id)));
    expect(v!.attrs).toEqual([{ id: tag.id, tag: 'TAG' }]);
    for (const p of pipes) expect(d.some((x) => x.ids.includes(p.id))).toBe(false);
  });

  it('leaves a pipe loop alone', () => {
    const loop = [line(0, 0, 300, 0), line(300, 0, 300, 250), line(300, 250, 0, 250), line(0, 250, 0, 0)];
    expect(kinds(loop)).toHaveLength(0);
  });

  it('keeps an instrument bubble out of a surrounding box', () => {
    const box = rect(0, 0, 40, 35);
    const bub = circle(20, 17, 5);
    const t1 = text(20, 19, 'LT');
    const t2 = text(20, 15, '102');
    const d = kinds([box, bub, t1, t2]);
    const inst = d.find((x) => x.kind === 'instrument');
    expect(inst?.ids.sort()).toEqual([bub.id, t1.id, t2.id].sort());
  });

  it('names a bow-tie a valve, never another kind', () => {
    const bow: Entity = { id: id(), type: 'polyline', layer: '0', closed: true, pts: [{ x: 0, y: 0 }, { x: 0, y: 5.6 }, { x: 7, y: 0 }, { x: 7, y: 5.6 }] } as any;
    const m = buildMatcher(targetsFromDefs(builtinSymbols().filter((d) => d.category !== 'Sheets')));
    const d = detect([bow], { unit: 1, matcher: m }).detections;
    expect(d[0].kind).toBe('valve');
    expect(d[0].pid?.kind).toBe('valve');
  });

  it('calls a circle with a tangent discharge a pump, not an instrument', () => {
    const d = kinds([circle(0, 0, 7), line(0, 7, 8, 7)]);
    expect(d[0].kind).not.toBe('instrument');
  });
});

describe('auto-block objects', () => {
  it('keeps every child where it was and the drawing order of the sources', () => {
    const d = new Drawing();
    const ring = d.add({ type: 'circle', layer: '0', c: { x: 300, y: 200 }, r: 4 } as any);
    const fill = d.add({ type: 'hatch', layer: '0', loops: [[{ x: 298, y: 198 }, { x: 302, y: 198 }, { x: 302, y: 202 }, { x: 298, y: 202 }]], pattern: 'SOLID' } as any);
    const t1 = d.add({ type: 'text', layer: '0', p: { x: 300, y: 201 }, text: 'PI', height: 2, rot: 0, align: 'center', valign: 'middle' } as any);
    const t2 = d.add({ type: 'text', layer: '0', p: { x: 300, y: 198.5 }, text: '7', height: 2, rot: 0, align: 'center', valign: 'middle' } as any);
    const zMin = Math.min(ring.z!, fill.z!, t1.z!, t2.z!);
    const zMax0 = Math.max(...[...d.entities.values()].map((e) => e.z!));
    autoBlockDoc(d, { unit: 1 });
    const ins = [...d.entities.values()].find((e) => e.type === 'insert') as InsertEnt;
    expect(ins).toBeTruthy();
    expect(ins.z).toBe(zMin);
    // nothing was added above the existing objects
    expect(Math.max(...[...d.entities.values()].map((e) => e.z!))).toBeLessThanOrEqual(zMax0);
    const def = d.blocks.get(ins.block)!;
    const c = def.entities.find((e) => e.type === 'circle') as any;
    const h = def.entities.find((e) => e.type === 'hatch') as any;
    expect(c.c.x + ins.p.x).toBeCloseTo(300);
    expect(c.c.y + ins.p.y).toBeCloseTo(200);
    expect(h.loops[0][0].x + ins.p.x).toBeCloseTo(298);
    expect(h.loops[0][0].y + ins.p.y).toBeCloseTo(198);
  });

  it('shares one definition between identical objects, each with its own values', () => {
    const d = new Drawing();
    for (let i = 0; i < 40; i++) {
      d.add({ type: 'circle', layer: '0', c: { x: i * 30, y: 0 }, r: 4 } as any);
      d.add({ type: 'text', layer: '0', p: { x: i * 30, y: 0 }, text: 'TI ' + (100 + i), height: 2, rot: 0, align: 'center', valign: 'middle' } as any);
    }
    autoBlockDoc(d, { unit: 1 });
    const ins = [...d.entities.values()].filter((e) => e.type === 'insert') as InsertEnt[];
    expect(ins).toHaveLength(40);
    expect(new Set(ins.map((i) => i.block)).size).toBe(1);
    expect(ins.map((i) => i.attribs[0].value)).toEqual(Array.from({ length: 40 }, (_, i) => 'TI ' + (100 + i)));
  });

  it('numbers objects of one kind uniquely when their shapes differ', () => {
    const d = new Drawing();
    for (let i = 0; i < 20; i++) {
      d.add({ type: 'circle', layer: '0', c: { x: i * 30, y: 0 }, r: 3 + i * 0.1 } as any);
      d.add({ type: 'text', layer: '0', p: { x: i * 30, y: 0 }, text: 'TI', height: 2, rot: 0, align: 'center', valign: 'middle' } as any);
    }
    autoBlockDoc(d, { unit: 1 });
    const names = [...d.entities.values()].filter((e) => e.type === 'insert').map((e) => (e as InsertEnt).block);
    expect(names).toHaveLength(20);
    expect(new Set(names.map((n) => n.toUpperCase())).size).toBe(20);
  });
});
