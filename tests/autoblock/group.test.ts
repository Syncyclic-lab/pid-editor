import { describe, expect, it } from 'vitest';
import { addToGroup, closeOpenGroups, groupParts, makeGroup, removeFromGroup } from '../../src/autoblock/group';
import { Drawing } from '../../src/core/document';
import type { BlockDef, Entity, InsertEnt, LineEnt, TextEnt } from '../../src/core/types';
import { groupedSymbols, innerAttribs, ownDefinition, setInnerAttribs, usedTagNumbers } from '../../src/pid/library/logic';
import { flattenRoot } from '../../src/render/flatten';

const line = (id: string, x1: number, y1: number, x2: number, y2: number): LineEnt => ({ id, type: 'line', layer: 'VALVES', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const text = (value: string, x: number, y: number, o: Partial<TextEnt> = {}): TextEnt => ({ id: 'T' + value, type: 'text', layer: 'VALVES', p: { x, y }, text: value, height: 2.5, rot: 0, align: 'left', valign: 'baseline', ...o });
const def: BlockDef = { name: 'GATE VALVE-1', base: { x: 0, y: 0 }, entities: [line('e1', -3, -2, 3, 2), line('e2', -3, 2, 3, -2)], attdefs: [], auto: true };
const ins = (id: string, o: Partial<InsertEnt> = {}): InsertEnt => ({ id, type: 'insert', layer: 'VALVES', block: def.name, p: { x: 100, y: 50 }, sx: 2, sy: 2, rot: Math.PI / 2, attribs: [], z: 5, ...o });

const drawing = (...ents: Entity[]) => {
  const d = new Drawing();
  d.tx('x', () => {
    d.setBlock(def);
    for (const e of ents) d.add(e);
  });
  return d;
};
const color = (d: Drawing) => (e: Entity) => e.color ?? d.layerOf(e).color;
/** Everything drawn, rounded, in a fixed order: what the sheet looks like. */
const look = (d: Drawing) =>
  [...d.entities.values()]
    .flatMap((e) => flattenRoot(d, e))
    .map((p) => JSON.stringify(p, (_k, v) => (typeof v === 'number' ? Math.round(v * 1e4) / 1e4 + 0 : v)))
    .sort();
const add = (d: Drawing, id: string, ids: string[]) => {
  const g = d.get(id) as InsertEnt;
  const r = addToGroup(g, ownDefinition(d, g, d.blocks.get(g.block)!), ids.map((x) => d.get(x)!), color(d));
  d.tx('add', () => {
    d.setBlock(r.def);
    d.update(r.ins);
    d.removeMany(ids);
  });
  return r;
};

describe('groups', () => {
  for (const [what, o] of [['turned and scaled', {}], ['mirrored', { sx: -2, rot: 0.3 }]] as const)
    it(`adding changes nothing on the sheet (${what})`, () => {
      const d = drawing(ins('G', o), line('L', 90, 40, 120, 40), text('NOTE', 105, 60, { rot: 0.2, widthFactor: 0.8, color: '#ff0000' }), ins('V', { p: { x: 130, y: 50 }, rot: 0 }));
      const before = look(d);
      add(d, 'G', ['L', 'TNOTE', 'V']);
      expect(d.entities.size).toBe(1);
      expect(look(d)).toEqual(before);
    });

  it('text becomes an attribute that can be edited; a tag is called one', () => {
    const d = drawing(ins('G'), text('HV-101', 100, 60), text('NC', 100, 56), { id: 'M', type: 'mtext', layer: 'VALVES', p: { x: 0, y: 0 }, text: 'ONE\nTWO', height: 2, rot: 0, width: 0, attach: 7 });
    const r = add(d, 'G', ['THV-101', 'TNC', 'M']);
    expect(r.ins.attribs.map((a) => [a.tag, a.value]).sort()).toEqual([['TAG', 'HV-101'], ['TEXT1', 'NC'], ['TEXT2', 'ONE'], ['TEXT3', 'TWO']]);
    expect(r.def.attdefs.map((a) => a.tag)).toEqual(r.ins.attribs.map((a) => a.tag));
  });

  it('a group that looks the same is left alone', () => {
    const d = drawing(ins('G'), ins('H', { p: { x: 0, y: 0 } }), line('L', 90, 40, 120, 40));
    add(d, 'G', ['L']);
    expect((d.get('G') as InsertEnt).block).toBe('GATE VALVE-2');
    expect((d.get('H') as InsertEnt).block).toBe('GATE VALVE-1');
    expect(d.blocks.get('GATE VALVE-1')!.entities).toHaveLength(2);
    // its own by now: no new name each time
    d.tx('x', () => d.add(line('K', 0, 0, 1, 1)));
    add(d, 'G', ['K']);
    expect((d.get('G') as InsertEnt).block).toBe('GATE VALVE-2');
  });

  it('a library symbol keeps its definition for the next one that is placed', () => {
    const d = drawing(ins('G'));
    expect(ownDefinition(d, d.get('G') as InsertEnt, { ...def, name: 'PID_VALVE_GATE', auto: undefined }).name).toBe('PID_VALVE_GATE-1');
  });

  it('what was added comes out as it went in', () => {
    const valve = ins('V', { p: { x: 130, y: 50 }, rot: 0, attribs: [{ tag: 'TAG', value: 'HV-7', p: { x: 0, y: 3 }, height: 1, rot: 0, align: 'center', valign: 'bottom' }], data: { note: 'x' } });
    const d = drawing(ins('G'), line('L', 90, 40, 120, 40), valve);
    const before = look(d);
    add(d, 'G', ['L', 'V']);
    const g = d.get('G') as InsertEnt;
    const parts = groupParts(g, d.blocks.get(g.block)!);
    const out = parts.slice(2);
    expect(out.map((p) => p.entity.type).sort()).toEqual(['insert', 'line']);
    expect(out.find((p) => p.entity.type === 'insert')!.entity.data).toEqual({ note: 'x' });
    const r = removeFromGroup(g, d.blocks.get(g.block)!, new Set(out.map((p) => p.key)))!;
    d.tx('out', () => {
      d.setBlock(r.def);
      d.update(r.ins);
      for (const p of out) d.add(p.entity);
    });
    expect(look(d)).toEqual(before);
    expect(r.def.entities).toHaveLength(2);
  });

  it('nothing is left of a group when everything is taken out', () => {
    expect(removeFromGroup(ins('G'), def, new Set(['e:e1', 'e:e2']))).toBeNull();
  });

  it('tagged equipment in a group still counts', () => {
    const valve = ins('V', { p: { x: 130, y: 50 }, attribs: [{ tag: 'TAG', value: 'HV-7', p: { x: 0, y: 3 }, height: 1, rot: 0, align: 'center', valign: 'bottom' }] });
    const d = drawing(ins('G'), valve);
    add(d, 'G', ['V']);
    const [found] = groupedSymbols((n) => d.blocks.get(n), d.get('G')!);
    expect(found.id).toBe('G');
    expect(found.p.x).toBeCloseTo(130);
    expect(usedTagNumbers(d).get('HV')).toEqual(new Set([7]));
  });

  it('a drawing saved while a group was open gets the group back', () => {
    const g = ins('G');
    const parts = groupParts(g, def).map((p, i) => ({ ...p.entity, id: 'p' + i, data: { 'grp.part': p.key, ...(i ? {} : { 'grp.open': JSON.stringify(g) }) } }) as Entity);
    expect(closeOpenGroups({ entities: [...parts, line('L', 0, 0, 1, 1)] }).entities).toEqual([g, line('L', 0, 0, 1, 1)]);
  });

  it('a new group looks like what it was made of, and all its text can be edited', () => {
    const d = drawing(
      line('A', 0, 0, 30, 0),
      { ...line('B', 0, 5, 30, 5), layer: 'RED' },
      { ...line('C', 0, 9, 30, 9), layer: '0' },
      text('P-101', 5, 12),
      { id: 'M', type: 'mtext', layer: 'RED', p: { x: 0, y: 40 }, text: 'COOLING WATER SUPPLY\nSPARE', height: 2, rot: 0.3, width: 18, attach: 5 },
      ins('V', { p: { x: 60, y: 0 } }),
    );
    d.tx('x', () => d.setLayer({ ...d.layerOf({ layer: 'RED' }), name: 'RED', color: '#ff0000' }));
    const before = look(d);
    const r = makeGroup(d, [...d.entities.values()], { x: 20, y: 10 }, color(d));
    d.tx('group', () => {
      d.setBlock(r.def);
      d.removeMany([...d.entities.keys()]);
      d.add({ ...r.ins, id: undefined });
    });
    expect(d.entities.size).toBe(1);
    expect(look(d)).toEqual(before);
    expect(r.def.name).toBe('GROUP-1');
    expect(r.def.entities.some((e) => e.type === 'text' || e.type === 'mtext')).toBe(false);
    expect(r.ins.attribs.find((a) => a.tag === 'TAG')?.value).toBe('P-101');
    expect(r.ins.attribs.map((a) => a.value).join(' ')).toMatch(/COOLING.*WATER.*SUPPLY.*SPARE/);
  });

  it('something added on layer 0 keeps its color', () => {
    const d = drawing(ins('G'), { ...line('L', 0, 0, 1, 1), layer: '0' });
    d.tx('x', () => d.setLayer({ ...d.layerOf({ layer: 'VALVES' }), name: 'VALVES', color: '#00ff00' }));
    const before = look(d);
    add(d, 'G', ['L']);
    expect(look(d)).toEqual(before);
  });

  it('the tag of a symbol in a group can be changed, there and nowhere else', () => {
    const valve = ins('V', { p: { x: 130, y: 50 }, attribs: [{ tag: 'TAG', value: 'HV-7', p: { x: 0, y: 3 }, height: 1, rot: 0, align: 'center', valign: 'bottom' }] });
    const d = drawing(ins('G'), valve);
    add(d, 'G', ['V']);
    // and that group in another one, twice
    const outer = makeGroup(d, [d.get('G')!], { x: 0, y: 0 }, color(d));
    d.tx('x', () => {
      d.setBlock(outer.def);
      d.remove('G');
      d.add({ ...outer.ins, id: 'O' });
      d.add({ ...outer.ins, id: 'O2' });
    });
    const get = (n: string) => d.blocks.get(n);
    const [inner] = innerAttribs(get, d.get('O') as InsertEnt);
    expect(inner.attrib.value).toBe('HV-7');
    d.tx('x', () => d.update(setInnerAttribs(d, d.get('O') as InsertEnt, { [inner.key]: 'HV-8' })));
    expect(innerAttribs(get, d.get('O') as InsertEnt).map((x) => x.attrib.value)).toEqual(['HV-8']);
    expect(innerAttribs(get, d.get('O2') as InsertEnt).map((x) => x.attrib.value)).toEqual(['HV-7']);
  });
});
