import { describe, expect, it } from 'vitest';
import { Drawing } from '../../src/core/document';
import { matApply, matInsert } from '../../src/core/geom';
import type { BlockDef, Entity, InsertEnt, TextEnt } from '../../src/core/types';
import { readableRotation } from '../../src/render/flatten';
import {
  type PlaceState,
  attdefFromText,
  autoValues,
  buildAttribs,
  cleanAngle,
  collectDeps,
  computePlacement,
  consumeValues,
  explodeInsert,
  followTyped,
  geometryBBox,
  inlineMetaFromGeometry,
  isInsideAttdef,
  loopFor,
  makeAttrib,
  makeBlockDef,
  mergeAttdefs,
  nearestEnd,
  nearestSegment,
  normalizeAxis,
  parseAttdefLines,
  parseLibrary,
  parseLoop,
  parseTag,
  purgeAnalysis,
  referencesBlock,
  renameBlock,
  renameLayerEverywhere,
  serializeLibrary,
  syncAttribs,
  usedTagNumbers,
  validBlockName,
  validateBlockDef,
} from '../../src/pid/library/logic';
import { alignModeOf, builtinSymbol, isDirectional } from '../../src/pid/library/symbols';

const D = Math.PI / 180;
const st = (o: Partial<PlaceState> = {}): PlaceState => ({ rot: 0, scale: 1, flipX: false, flipY: false, baseLocal: null, align: true, ...o });
const line = (id: string, x1: number, y1: number, x2: number, y2: number, layer = 'PROCESS'): Entity => ({ id, type: 'line', layer, p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const gate = builtinSymbol('PID_VALVE_GATE')!;
const check = builtinSymbol('PID_VALVE_CHECK')!;
const bubble = builtinSymbol('PID_INST_FIELD')!;
const cap = builtinSymbol('PID_PIPE_CAP')!;

function worldOf(def: BlockDef, ins: { p: { x: number; y: number }; sx: number; sy: number; rot: number }, a: { p: { x: number; y: number }; rot: number }) {
  const M = matInsert(ins.p, ins.sx, ins.sy, ins.rot, def.base);
  return { p: matApply(M, a.p), rot: readableRotation(M, a.rot) };
}

describe('pipe alignment', () => {
  it('normalizes line directions so symbols are never upside down', () => {
    expect(normalizeAxis(0)).toBeCloseTo(0);
    expect(normalizeAxis(Math.PI)).toBeCloseTo(0);
    expect(normalizeAxis(-Math.PI / 2)).toBeCloseTo(Math.PI / 2);
    expect(normalizeAxis(Math.PI / 2)).toBeCloseTo(Math.PI / 2);
    expect(normalizeAxis(135 * D)).toBeCloseTo(-45 * D);
    expect(normalizeAxis(-170 * D)).toBeCloseTo(10 * D);
    expect(cleanAngle(2 * Math.PI + 1e-12)).toBe(0);
    expect(cleanAngle(-Math.PI)).toBeCloseTo(Math.PI);
  });

  it('snaps inline symbols onto the nearest pipe segment', () => {
    const ents = [line('A', 0, 0, 100, 0), line('B', 50, -50, 50, 50)];
    const h = computePlacement(gate, { x: 20, y: 1.5 }, st(), ents, 3, 'inline', false);
    expect(h.aligned).toBe('pipe');
    expect(h.p).toEqual({ x: 20, y: 0 });
    expect(h.rot).toBe(0);
    const v = computePlacement(gate, { x: 51, y: 30 }, st(), ents, 3, 'inline', false);
    expect(v.p.x).toBeCloseTo(50);
    expect(v.rot).toBeCloseTo(Math.PI / 2);
    // right-to-left drawn line still gives an upright symbol
    const r = computePlacement(gate, { x: 10, y: 0.5 }, st(), [line('C', 100, 0, 0, 0)], 3, 'inline', false);
    expect(r.rot).toBe(0);
    // too far: free placement
    const f = computePlacement(gate, { x: 20, y: 10 }, st({ rot: 90 * D }), ents, 3, 'inline', false);
    expect(f.aligned).toBeNull();
    expect(f.p).toEqual({ x: 20, y: 10 });
    expect(f.rot).toBeCloseTo(Math.PI / 2);
    // auto-align off
    expect(computePlacement(gate, { x: 20, y: 1 }, st({ align: false }), ents, 3, 'inline', false).aligned).toBeNull();
  });

  it('directional symbols follow the flow arrows of a pipe', () => {
    const pipe: Entity = { id: 'P', type: 'polyline', layer: 'PROCESS', closed: false, pts: [{ x: 100, y: 0 }, { x: 0, y: 0 }], arrows: { end: true } };
    expect(isDirectional(check)).toBe(true);
    const c = computePlacement(check, { x: 40, y: 1 }, st(), [pipe], 3, alignModeOf(check), true);
    expect(c.rot).toBeCloseTo(Math.PI);
    // non-directional valve on the same pipe stays upright
    expect(computePlacement(gate, { x: 40, y: 1 }, st(), [pipe], 3, 'inline', false).rot).toBe(0);
  });

  it('ignores non-pipe layers and revision clouds', () => {
    expect(nearestSegment([line('T', 0, 0, 10, 0, 'TEXT'), line('R', 0, 0, 10, 0, 'REVISION')], { x: 5, y: 0 }, 1)).toBeNull();
    const cloud: Entity = { id: 'C', type: 'polyline', layer: 'PROCESS', closed: true, cloud: true, pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] };
    expect(nearestSegment([cloud], { x: 5, y: 0 }, 1)).toBeNull();
  });

  it('end-of-line symbols point away from the pipe end', () => {
    const ents = [line('A', 0, 0, 0, 40)];
    const e = nearestEnd(ents, { x: 1, y: 39 }, 3)!;
    expect(e.pt).toEqual({ x: 0, y: 40 });
    expect(e.ang).toBeCloseTo(Math.PI / 2);
    const pl = computePlacement(cap, { x: 0.5, y: 1 }, st(), ents, 3, 'end', false);
    expect(pl.aligned).toBe('end');
    expect(pl.p).toEqual({ x: 0, y: 0 });
    expect(pl.rot).toBeCloseTo(-Math.PI / 2);
  });

  it('flip, mirror and alternate base point', () => {
    const pl = computePlacement(gate, { x: 0, y: 0 }, st({ flipX: true, flipY: true, scale: 2 }), [], 3, 'none', false);
    expect(pl.sx).toBe(-2);
    expect(pl.sy).toBe(-2);
    const b = computePlacement(gate, { x: 10, y: 10 }, st({ baseLocal: { x: -3, y: 0 }, scale: 2 }), [], 3, 'none', false);
    // the local point (-3,0) lands on the cursor
    const M = matInsert(b.p, b.sx, b.sy, b.rot, gate.base);
    expect(matApply(M, { x: -3, y: 0 })).toEqual({ x: 10, y: 10 });
  });
});

describe('attribute layout', () => {
  it('unrotated inserts keep the attdef layout', () => {
    const ad = gate.attdefs.find((a) => a.tag === 'TAG')!;
    const a = makeAttrib(gate, ad, 'HV-101', { p: { x: 5, y: 5 }, sx: 1, sy: 1, rot: 0 });
    expect(a).toMatchObject({ tag: 'TAG', value: 'HV-101', p: ad.p, align: ad.align, valign: ad.valign, rot: 0 });
  });

  it('outside labels on a vertical valve read horizontally beside the pipe', () => {
    const ad = gate.attdefs.find((a) => a.tag === 'TAG')!;
    expect(isInsideAttdef(gate, ad)).toBe(false);
    const ins = { p: { x: 50, y: 20 }, sx: 2, sy: 2, rot: Math.PI / 2 };
    const a = makeAttrib(gate, ad, 'HV-101', ins);
    const w = worldOf(gate, ins, a);
    expect(w.rot).toBeCloseTo(0);
    // tag was above the valve -> now left of the vertical pipe, right-aligned against it
    expect(w.p.x).toBeLessThan(50);
    expect(w.p.y).toBeCloseTo(20);
    expect(a.align).toBe('right');
    expect(a.valign).toBe('middle');
  });

  it('labels inside a rotated bubble stay stacked upright', () => {
    const func = bubble.attdefs.find((a) => a.tag === 'FUNC')!;
    const loop = bubble.attdefs.find((a) => a.tag === 'LOOP')!;
    expect(isInsideAttdef(bubble, func)).toBe(true);
    const ins = { p: { x: 0, y: 0 }, sx: 1, sy: 1, rot: Math.PI / 2 };
    const f = worldOf(bubble, ins, makeAttrib(bubble, func, 'PT', ins));
    const l = worldOf(bubble, ins, makeAttrib(bubble, loop, '101', ins));
    expect(f.rot).toBeCloseTo(0);
    expect(f.p.x).toBeCloseTo(0);
    expect(f.p.y).toBeCloseTo(func.p.y);
    expect(l.p.y).toBeCloseTo(loop.p.y);
  });

  it('mirrored inserts keep text readable', () => {
    const sb = builtinSymbol('PID_PIPE_SPEC_BREAK')!;
    const ad = sb.attdefs.find((a) => a.tag === 'SPEC_L')!;
    const ins = { p: { x: 0, y: 0 }, sx: -1, sy: 1, rot: 0 };
    const a = makeAttrib(sb, ad, 'A1A', ins);
    const w = worldOf(sb, ins, a);
    expect(w.rot).toBeCloseTo(0);
    expect(w.p.x).toBeGreaterThan(0);
    expect(a.align).toBe('left');
  });

  it('sync keeps values, adds new and drops removed attributes', () => {
    const def: BlockDef = { ...structuredClone(gate), name: 'X', attdefs: [...structuredClone(gate.attdefs), { tag: 'SIZE', prompt: 'Size', value: '2"', p: { x: 0, y: -3 }, height: 2, rot: 0, align: 'center', valign: 'top' }] };
    const ins: InsertEnt = { id: 'I', type: 'insert', layer: 'VALVES', block: 'X', p: { x: 0, y: 0 }, sx: 1, sy: 1, rot: 0, attribs: [{ tag: 'TAG', value: 'HV-7', p: { x: 9, y: 9 }, height: 9, rot: 0, align: 'left', valign: 'top' }, { tag: 'OLD', value: 'x', p: { x: 0, y: 0 }, height: 1, rot: 0, align: 'left', valign: 'top' }] };
    const s = syncAttribs(def, ins);
    expect(s.map((a) => a.tag)).toEqual(['TAG', 'SIZE']);
    expect(s[0].value).toBe('HV-7');
    expect(s[0].p).toEqual(def.attdefs[0].p);
    expect(s[1].value).toBe('2"');
  });
});

describe('tag numbering', () => {
  it('parses tags and loop numbers', () => {
    expect(parseTag('HV-101')).toEqual({ prefix: 'HV', n: 101 });
    expect(parseTag('fic 2003a')).toEqual({ prefix: 'FIC', n: 2003 });
    expect(parseTag('XX')).toBeNull();
    expect(parseLoop('101A')).toBe(101);
    expect(parseLoop('')).toBeNull();
  });

  it('auto-numbers and consumes tags, skipping numbers in use', () => {
    const doc = new Drawing();
    const used = usedTagNumbers(doc);
    expect(autoValues(doc, gate, used).TAG).toBe('HV-101');
    doc.tx('t', () => consumeValues(doc, gate, { TAG: 'HV-101' }, used));
    expect(doc.peekTag('HV')).toBe(102);
    // user typed a higher number: the counter jumps past it
    doc.tx('t', () => consumeValues(doc, gate, { TAG: 'HV-150' }, used));
    expect(doc.peekTag('HV')).toBe(151);
    // a lower number does not move the counter back
    doc.tx('t', () => consumeValues(doc, gate, { TAG: 'HV-120' }, used));
    expect(doc.peekTag('HV')).toBe(151);
    // numbers already used by existing inserts are skipped
    const d2 = new Drawing();
    d2.add({ type: 'insert', layer: 'VALVES', block: 'PID_VALVE_GATE', p: { x: 0, y: 0 }, sx: 1, sy: 1, rot: 0, attribs: [{ tag: 'TAG', value: 'HV-101', p: { x: 0, y: 0 }, height: 2.5, rot: 0, align: 'center', valign: 'bottom' }] });
    expect(autoValues(d2, gate, usedTagNumbers(d2)).TAG).toBe('HV-102');
  });

  it('instrument loops number per function letters', () => {
    const doc = new Drawing();
    const used = usedTagNumbers(doc);
    const v = autoValues(doc, bubble, used);
    expect(v.FUNC).toBe('PT');
    expect(v.LOOP).toBe('101');
    doc.tx('t', () => consumeValues(doc, bubble, { FUNC: 'PT', LOOP: '101' }, used));
    expect(doc.peekTag('PT')).toBe(102);
    expect(loopFor(doc, 'pt', used)).toBe('102');
    expect(loopFor(doc, 'TIC', used)).toBe('101');
    expect(loopFor(doc, '', used)).toBe('');
  });

  it('buildAttribs uses constants and defaults', () => {
    const def: BlockDef = { name: 'K', base: { x: 0, y: 0 }, entities: [line('e1', -1, 0, 1, 0, '0')], attdefs: [{ tag: 'A', prompt: 'A', value: 'dflt', p: { x: 0, y: 1 }, height: 2, rot: 0, align: 'center', valign: 'bottom' }, { tag: 'C', prompt: 'C', value: 'K1', p: { x: 0, y: -1 }, height: 2, rot: 0, align: 'center', valign: 'top', constant: true }] };
    const a = buildAttribs(def, { C: 'changed' }, { p: { x: 0, y: 0 }, sx: 1, sy: 1, rot: 0 });
    expect(a.map((x) => x.value)).toEqual(['dflt', 'K1']);
  });
});

describe('explode / preview', () => {
  it('moves layer-0 geometry to the insert layer and turns attributes into text', () => {
    const ins = { p: { x: 10, y: 0 }, sx: 2, sy: 2, rot: 0, layer: 'VALVES', attribs: buildAttribs(gate, { TAG: 'HV-1' }, { p: { x: 10, y: 0 }, sx: 2, sy: 2, rot: 0 }) };
    const ents = explodeInsert(ins, gate);
    expect(ents.every((e) => e.layer === 'VALVES')).toBe(true);
    const txt = ents.filter((e) => e.type === 'text') as TextEnt[];
    expect(txt.map((t) => t.text)).toEqual(['HV-1']);
    expect(txt[0].height).toBeCloseTo(gate.attdefs[0].height * 2);
    const xs = ents.flatMap((e) => (e.type === 'polyline' ? e.pts.map((p) => p.x) : e.type === 'line' ? [e.p1.x, e.p2.x] : []));
    expect(Math.min(...xs)).toBeCloseTo(4);
    expect(Math.max(...xs)).toBeCloseTo(16);
  });

  it('recurses into nested blocks for previews', () => {
    const inner: BlockDef = { name: 'IN', base: { x: 0, y: 0 }, entities: [line('e1', 0, 0, 1, 0, '0')], attdefs: [] };
    const outer: BlockDef = { name: 'OUT', base: { x: 0, y: 0 }, entities: [{ id: 'e1', type: 'insert', layer: '0', block: 'IN', p: { x: 5, y: 0 }, sx: 1, sy: 1, rot: 0, attribs: [] }], attdefs: [] };
    const ents = explodeInsert({ p: { x: 0, y: 0 }, sx: 1, sy: 1, rot: 0, layer: 'L', attribs: [] }, outer, { recurse: true, getBlock: (n) => (n === 'IN' ? inner : undefined) });
    expect(ents).toHaveLength(1);
    expect(ents[0]).toMatchObject({ type: 'line', layer: 'L', p1: { x: 5, y: 0 } });
  });
});

describe('purge', () => {
  it('finds unused blocks (including nested chains) and empty layers', () => {
    const doc = new Drawing();
    doc.tx('setup', () => {
      doc.setBlock({ name: 'USED', base: { x: 0, y: 0 }, entities: [{ id: 'e1', type: 'insert', layer: 'INNER', block: 'NESTED', p: { x: 0, y: 0 }, sx: 1, sy: 1, rot: 0, attribs: [] }], attdefs: [] });
      doc.setBlock({ name: 'NESTED', base: { x: 0, y: 0 }, entities: [line('e1', 0, 0, 1, 0, '0')], attdefs: [] });
      doc.setBlock({ name: 'ORPHAN', base: { x: 0, y: 0 }, entities: [{ id: 'e1', type: 'insert', layer: '0', block: 'ORPHAN_CHILD', p: { x: 0, y: 0 }, sx: 1, sy: 1, rot: 0, attribs: [] }], attdefs: [] });
      doc.setBlock({ name: 'ORPHAN_CHILD', base: { x: 0, y: 0 }, entities: [line('e1', 0, 0, 1, 0, '0')], attdefs: [] });
      doc.add({ type: 'insert', layer: 'VALVES', block: 'USED', p: { x: 0, y: 0 }, sx: 1, sy: 1, rot: 0, attribs: [] });
      doc.setLayer({ name: 'EMPTY', color: 'FG', linetype: 'CONTINUOUS', lineweight: 0.25, on: true, frozen: false, locked: false, plot: true });
      doc.setLayer({ name: 'INNER', color: 'FG', linetype: 'CONTINUOUS', lineweight: 0.25, on: true, frozen: false, locked: false, plot: true });
    });
    const p = purgeAnalysis(doc);
    expect(p.blocks).toEqual(['ORPHAN', 'ORPHAN_CHILD']);
    expect(p.layers).toEqual(['EMPTY']);
  });
});

describe('block creation', () => {
  it('builds a definition around the base point with attribute texts', () => {
    const ents: Entity[] = [
      line('A', 10, 10, 20, 10, 'VALVES'),
      { id: 'T', type: 'text', layer: 'TEXT', p: { x: 15, y: 12 }, text: '{TAG=XV-1}', height: 2.5, rot: 0, align: 'center', valign: 'bottom' },
      { id: 'U', type: 'text', layer: 'TEXT', p: { x: 15, y: 8 }, text: 'SVC', height: 2, rot: 0, align: 'center', valign: 'top', data: { attdef: 'svc', prompt: 'Service', default: 'WATER', invisible: '1' } },
      { id: 'N', type: 'text', layer: 'TEXT', p: { x: 15, y: 5 }, text: 'plain {not}', height: 2, rot: 0, align: 'center', valign: 'top' },
    ];
    const def = makeBlockDef(ents, { name: ' MYVALVE ', base: { x: 15, y: 10 }, toLayer0: true, description: 'd', category: 'c' });
    expect(def.name).toBe('MYVALVE');
    expect(def.base).toEqual({ x: 0, y: 0 });
    expect(def.entities).toHaveLength(2);
    expect(def.entities[0]).toMatchObject({ id: 'e1', layer: '0', p1: { x: -5, y: 0 }, p2: { x: 5, y: 0 } });
    expect(def.attdefs.map((a) => [a.tag, a.value, a.prompt, !!a.invisible])).toEqual([
      ['TAG', 'XV-1', 'TAG', false],
      ['SVC', 'WATER', 'Service', true],
    ]);
    expect(def.attdefs[0].p).toEqual({ x: 0, y: 2 });
    expect(attdefFromText(ents[3])).toBeNull();
    const meta = inlineMetaFromGeometry(def, 'valve', 'xv');
    expect(meta).toMatchObject({ kind: 'valve', inline: true, gap: [-5, 5], tagPrefix: 'XV' });
    expect(geometryBBox(def)).toEqual({ minX: -5, minY: 0, maxX: 5, maxY: 0 });
  });

  it('validates names and detects self references', () => {
    expect(validBlockName('')).toBeTruthy();
    expect(validBlockName('A/B')).toBeTruthy();
    expect(validBlockName('*U2')).toBeTruthy();
    expect(validBlockName('PUMP-01 A')).toBeNull();
    const blocks = new Map<string, BlockDef>([['B', { name: 'B', base: { x: 0, y: 0 }, entities: [{ id: '1', type: 'insert', layer: '0', block: 'A', p: { x: 0, y: 0 }, sx: 1, sy: 1, rot: 0, attribs: [] }], attdefs: [] }]]);
    const sel: Entity[] = [{ id: 'x', type: 'insert', layer: '0', block: 'B', p: { x: 0, y: 0 }, sx: 1, sy: 1, rot: 0, attribs: [] }];
    expect(referencesBlock((n) => blocks.get(n), sel, 'A')).toBe(true);
    expect(referencesBlock((n) => blocks.get(n), sel, 'C')).toBe(false);
  });

  it('parses extra attribute lines', () => {
    const a = parseAttdefLines('tag|Tag number|\nservice|Service|WATER\n\ntag|dup', { x: 0, y: 0 }, 2);
    expect(a.map((x) => [x.tag, x.prompt, x.value])).toEqual([
      ['TAG', 'Tag number', ''],
      ['SERVICE', 'Service', 'WATER'],
    ]);
    expect(a[1].p.y).toBeCloseTo(-3.2);
  });
});

describe('renaming', () => {
  it('renames blocks with all references, nested ones included', () => {
    const doc = new Drawing();
    doc.tx('s', () => {
      doc.setBlock({ name: 'OLD', base: { x: 0, y: 0 }, entities: [line('e1', 0, 0, 1, 0, '0')], attdefs: [] });
      doc.setBlock({ name: 'HOST', base: { x: 0, y: 0 }, entities: [{ id: 'e1', type: 'insert', layer: '0', block: 'OLD', p: { x: 0, y: 0 }, sx: 1, sy: 1, rot: 0, attribs: [] }], attdefs: [] });
      doc.add({ type: 'insert', layer: '0', block: 'OLD', p: { x: 0, y: 0 }, sx: 1, sy: 1, rot: 0, attribs: [] });
    });
    let n = 0;
    doc.tx('r', () => (n = renameBlock(doc, 'OLD', 'NEW')));
    expect(n).toBe(1);
    expect(doc.blocks.has('OLD')).toBe(false);
    expect(doc.blocks.get('NEW')?.name).toBe('NEW');
    expect((doc.blocks.get('HOST')!.entities[0] as InsertEnt).block).toBe('NEW');
    expect([...doc.entities.values()].every((e) => (e as InsertEnt).block === 'NEW')).toBe(true);
    doc.undo();
    expect(doc.blocks.has('OLD')).toBe(true);
    expect(doc.blocks.has('NEW')).toBe(false);
  });

  it('renames layers inside block definitions too', () => {
    const doc = new Drawing();
    doc.tx('s', () => {
      doc.setLayer({ name: 'A', color: 'FG', linetype: 'CONTINUOUS', lineweight: 0.25, on: true, frozen: false, locked: false, plot: true });
      doc.setBlock({ name: 'BK', base: { x: 0, y: 0 }, entities: [line('e1', 0, 0, 1, 0, 'A')], attdefs: [] });
      doc.add(line('', 0, 0, 1, 1, 'A') as any);
    });
    doc.tx('r', () => renameLayerEverywhere(doc, 'A', 'B'));
    expect(doc.layers.has('B')).toBe(true);
    expect(doc.blocks.get('BK')!.entities[0].layer).toBe('B');
    expect([...doc.entities.values()][0].layer).toBe('B');
  });
});

describe('library files', () => {
  it('round-trips entries with dependencies', () => {
    const inner: BlockDef = { name: 'IN', base: { x: 0, y: 0 }, entities: [line('e1', 0, 0, 1, 0, '0')], attdefs: [] };
    const outer: BlockDef = { name: 'OUT', base: { x: 0, y: 0 }, entities: [{ id: 'e1', type: 'insert', layer: '0', block: 'IN', p: { x: 0, y: 0 }, sx: 1, sy: 1, rot: 0, attribs: [] }], attdefs: [{ tag: 'tag', prompt: 'Tag', value: '', p: { x: 0, y: 0 }, height: 2, rot: 0, align: 'center', valign: 'middle' }], description: 'Outer', pid: { kind: 'valve' } };
    const deps = collectDeps((n) => (n === 'IN' ? inner : undefined), outer);
    expect(deps.map((d) => d.name)).toEqual(['IN']);
    const text = serializeLibrary([{ name: 'OUT', def: outer, deps, paperScale: 2 }]);
    const { entries, errors } = parseLibrary(text);
    expect(errors).toEqual([]);
    expect(entries).toHaveLength(1);
    expect(entries[0].paperScale).toBe(2);
    expect(entries[0].deps[0].name).toBe('IN');
    expect(entries[0].def.attdefs[0].tag).toBe('TAG');
    expect(entries[0].def.pid?.kind).toBe('valve');
  });

  it('accepts bare definition arrays and drawing JSON, rejects garbage', () => {
    const bare = parseLibrary(JSON.stringify([{ name: 'A', base: { x: 0, y: 0 }, entities: [line('e1', 0, 0, 1, 0, '0')] }]), 5);
    expect(bare.entries[0].paperScale).toBe(5);
    expect(bare.entries[0].def.attdefs).toEqual([]);
    const dwg = parseLibrary(JSON.stringify({ format: 'pidx', settings: { symbolScale: 25.4 }, blocks: [{ name: '*U1', base: { x: 0, y: 0 }, entities: [line('e1', 0, 0, 1, 0, '0')] }, { name: 'B', base: { x: 0, y: 0 }, entities: [line('e1', 0, 0, 1, 0, '0')], attdefs: [] }] }));
    expect(dwg.entries.map((e) => e.name)).toEqual(['B']);
    expect(dwg.entries[0].paperScale).toBe(25.4);
    expect(parseLibrary('nope').errors.length).toBe(1);
    expect(parseLibrary('{"x":1}').errors.length).toBe(1);
    const bad = parseLibrary(JSON.stringify([{ name: 'Z', base: { x: 0, y: 0 }, entities: [{ type: 'blob', layer: '0' }] }, { name: '', base: { x: 0, y: 0 }, entities: [] }]));
    expect(bad.entries).toHaveLength(0);
    expect(bad.errors).toHaveLength(2);
    expect(validateBlockDef({ name: 'Q', base: { x: 0, y: NaN }, entities: [] })).toMatch(/base/);
  });
});

describe('mergeAttdefs (redefinition keeps attributes)', () => {
  const ad = (tag: string, value: string, x = 0) => ({ tag, prompt: tag, value, p: { x, y: 0 }, height: 2.5, rot: 0, align: 'center' as const, valign: 'middle' as const });
  it('keeps old tags, replaces same tags, appends new ones', () => {
    const out = mergeAttdefs([ad('TAG', 'HV-1'), ad('DESC', 'x')], [ad('SIZE', '2"', 5), ad('tag', 'NEW', 9)]);
    expect(out.map((a) => a.tag)).toEqual(['tag', 'DESC', 'SIZE']);
    expect(out[0].value).toBe('NEW');
    expect(out[0].p.x).toBe(9);
    expect(mergeAttdefs([], [ad('A', '')]).map((a) => a.tag)).toEqual(['A']);
    expect(mergeAttdefs([ad('A', '')], []).map((a) => a.tag)).toEqual(['A']);
  });
});

describe('tags go on from what was typed', () => {
  const tank = builtinSymbol('PID_EQ_TANK_CONE_ROOF')!;
  const openTank = builtinSymbol('PID_EQ_TANK_OPEN')!;
  const pump = builtinSymbol('PID_EQ_PUMP_CENTRIFUGAL')!;
  /** Put one down as the app does, with the automatic tag. */
  const place = (doc: Drawing, def: BlockDef) => {
    const vals = autoValues(doc, def, usedTagNumbers(doc));
    let id = '';
    doc.tx('place', () => {
      if (!doc.blocks.has(def.name)) doc.setBlock(def);
      const at = { p: { x: 0, y: 0 }, sx: 1, sy: 1, rot: 0 };
      id = doc.add({ type: 'insert', layer: 'EQUIPMENT', block: def.name, ...at, attribs: buildAttribs(def, vals, at) }).id;
      consumeValues(doc, def, vals, usedTagNumbers(doc));
    });
    return id;
  };
  const read = (doc: Drawing, id: string, tag = 'TAG') => (doc.get(id) as InsertEnt).attribs.find((a) => a.tag === tag)!.value;
  const retype = (doc: Drawing, id: string, vals: Record<string, string>) =>
    doc.tx('edit', () => {
      const cur = doc.get(id) as InsertEnt;
      const next = { ...cur, attribs: cur.attribs.map((a) => ({ ...a, value: vals[a.tag] ?? a.value })) };
      doc.update(next);
      followTyped(doc, cur, next);
    });

  it('a tank retagged T-126 is followed by T-127, T-128', () => {
    const doc = new Drawing();
    const a = place(doc, tank);
    expect(read(doc, a)).toBe('TK-101');
    retype(doc, a, { TAG: 'T-126' });
    expect(read(doc, place(doc, tank))).toBe('T-127');
    expect(read(doc, place(doc, openTank))).toBe('T-128');
    expect(read(doc, place(doc, pump))).toBe('P-101');
  });

  it.each([
    ['P-50', 'P-51'],
    ['P-0042', 'P-0043'],
    ['P126', 'P127'],
    ['620-P-126', '620-P-127'],
    ['P-201A', 'P-202'],
    ['126', '127'],
  ])('%s is followed by %s', (typed, next) => {
    const doc = new Drawing();
    const a = place(doc, pump);
    retype(doc, a, { TAG: typed });
    const b = place(doc, pump);
    expect(read(doc, b)).toBe(next);
    expect(read(doc, place(doc, pump))).not.toBe(next);
  });

  it('skips tags already on the sheet', () => {
    const doc = new Drawing();
    const [a, b] = [place(doc, tank), place(doc, tank)];
    retype(doc, b, { TAG: 'T-127' });
    retype(doc, a, { TAG: 'T-126' });
    expect(read(doc, place(doc, tank))).toBe('T-128');
  });

  it('an edit that leaves the number alone changes nothing', () => {
    const doc = new Drawing();
    const a = place(doc, pump);
    doc.tx('n', () => doc.setSettings({ tagCounters: { P: 300 } }));
    retype(doc, a, { DESC: 'FEED PUMP' });
    retype(doc, a, { TAG: 'P-101A' });
    retype(doc, a, { TAG: '' });
    expect(read(doc, place(doc, pump))).toBe('P-300');
  });

  it('undo takes the numbering back too', () => {
    const doc = new Drawing();
    const a = place(doc, tank);
    retype(doc, a, { TAG: 'T-126' });
    doc.undo();
    expect(read(doc, place(doc, tank))).toBe('TK-102');
  });

  it('an instrument retyped LT 0205 is followed by LT 0206', () => {
    const doc = new Drawing();
    const a = place(doc, bubble);
    retype(doc, a, { FUNC: 'LT', LOOP: '0205' });
    const b = place(doc, bubble);
    expect([read(doc, b, 'FUNC'), read(doc, b, 'LOOP')]).toEqual(['LT', '0206']);
  });
});
