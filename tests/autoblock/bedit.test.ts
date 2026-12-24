import { describe, expect, it } from 'vitest';
import type { BlockDef, Entity, InsertEnt, LineEnt, TextEnt } from '../../src/core/types';
import { closeDefinition, openEntities } from '../../src/autoblock/bedit';
import { legendTargets } from '../../src/autoblock/profiles';
import { buildMatcher } from '../../src/autoblock/match';

const def: BlockDef = {
  name: 'GATE VALVE-1',
  base: { x: 0, y: 0 },
  entities: [
    { id: 'e1', type: 'line', layer: '0', p1: { x: -3, y: -2 }, p2: { x: 3, y: 2 } } as LineEnt,
    { id: 'e2', type: 'line', layer: 'PIPE', p1: { x: -3, y: 2 }, p2: { x: 3, y: -2 } } as LineEnt,
  ],
  attdefs: [{ tag: 'TAG', prompt: 'Tag', value: '', p: { x: 0, y: 4 }, height: 2.5, rot: 0, align: 'center', valign: 'bottom' }],
  pid: { kind: 'valve' },
};
const ins: InsertEnt = { id: 'I1', type: 'insert', layer: 'VALVES', block: def.name, p: { x: 100, y: 50 }, sx: 2, sy: 2, rot: Math.PI / 2, attribs: [{ tag: 'TAG', value: 'HV-101', p: { x: 0, y: 4 }, height: 2.5, rot: 0, align: 'center', valign: 'bottom' }] } as InsertEnt;

const withIds = (ents: any[]): Entity[] => ents.map((e, i) => ({ ...e, id: 'T' + i }));

describe('block editor', () => {
  it('opens the definition in place and round-trips unchanged', () => {
    const ents = withIds(openEntities(ins, def, 's1'));
    expect(ents).toHaveLength(3);
    const l = ents[0] as LineEnt;
    // rotated 90° and scaled 2x about the insertion point
    expect(l.p1.x).toBeCloseTo(104);
    expect(l.p1.y).toBeCloseTo(44);
    expect(l.layer).toBe('VALVES');
    const t = ents[2] as TextEnt;
    expect(t.text).toBe('HV-101');
    expect(t.data?.attdef).toBe('TAG');
    const { def: back, attribs } = closeDefinition(def, ins, ents);
    expect(attribs[0].value).toBe('HV-101');
    expect(back.entities).toHaveLength(2);
    expect(back.entities[0].layer).toBe('0');
    expect(back.entities[1].layer).toBe('PIPE');
    expect((back.entities[0] as LineEnt).p1.x).toBeCloseTo(-3);
    expect((back.entities[0] as LineEnt).p1.y).toBeCloseTo(-2);
    expect(back.entities[0].data).toBeUndefined();
    expect(back.attdefs[0].p.x).toBeCloseTo(0);
    expect(back.attdefs[0].p.y).toBeCloseTo(4);
    expect(back.attdefs[0].height).toBeCloseTo(2.5);
    expect(back.pid?.kind).toBe('valve');
  });

  it('keeps added geometry and renamed attribute values', () => {
    const ents = withIds(openEntities(ins, def, 's1'));
    (ents[2] as TextEnt).text = 'HV-102';
    ents.push({ id: 'N1', type: 'line', layer: 'VALVES', p1: { x: 100, y: 50 }, p2: { x: 100, y: 60 } } as LineEnt);
    const { def: back, attribs } = closeDefinition(def, ins, ents);
    expect(attribs[0].value).toBe('HV-102');
    expect(back.entities).toHaveLength(3);
    const n = back.entities[2] as LineEnt;
    // world (100,60) → local: undo 2x scale and 90° rotation
    expect(n.p2.x).toBeCloseTo(5);
    expect(n.p2.y).toBeCloseTo(0);
  });
});

describe('texts of an opened group', () => {
  const own = { tag: 'TAG', value: 'HV-101', p: { x: 1, y: 6 }, height: 3, rot: 0, align: 'left', valign: 'middle', widthFactor: 0.8, color: '#ff0000' } as const;
  it.each([
    ['turned', { rot: Math.PI / 2 }],
    ['mirrored', { rot: 0, sx: -2 }],
  ])('are where this group shows them, also when it is %s, and stay there', (_, o) => {
    const extra = { ...own, tag: 'NOTE', value: 'SPARE', p: { x: 0, y: -5 } };
    const here: InsertEnt = { ...ins, ...o, attribs: [own, extra] };
    const ents = withIds(openEntities(here, def, 's1'));
    const { def: back, attribs } = closeDefinition(def, here, ents);
    expect(attribs.map((a) => a.value)).toEqual(['HV-101', 'SPARE']);
    expect(attribs[0]).toMatchObject({ align: 'left', valign: 'middle', widthFactor: 0.8, color: '#ff0000' });
    expect(attribs[0].p.x).toBeCloseTo(1);
    expect(attribs[0].p.y).toBeCloseTo(6);
    expect(attribs[0].height).toBeCloseTo(3);
    expect(back.attdefs.map((a) => a.tag)).toEqual(['TAG', 'NOTE']);
    const again = openEntities({ ...here, attribs }, back, 's2') as TextEnt[];
    expect(again[2].p.x).toBeCloseTo((ents[2] as TextEnt).p.x);
    expect(Math.cos(again[2].rot - (ents[2] as TextEnt).rot)).toBeCloseTo(1);
  });
});

describe('legend profile', () => {
  it('legend symbols match ahead of others', () => {
    const tri = (dx: number) => [
      { id: 'a', type: 'line', layer: '0', p1: { x: -4 + dx, y: -3 }, p2: { x: 4 + dx, y: -3 } },
      { id: 'b', type: 'line', layer: '0', p1: { x: 4 + dx, y: -3 }, p2: { x: dx, y: 4 } },
      { id: 'c', type: 'line', layer: '0', p1: { x: dx, y: 4 }, p2: { x: -4 + dx, y: -3 } },
    ] as Entity[];
    const targets = legendTargets({ id: 'p', name: 'P', legend: [{ name: 'FLAME ARRESTOR', description: 'Flame arrestor', kind: 'fitting', entities: tri(0) }], updated: 0 });
    expect(targets).toHaveLength(1);
    expect(targets[0].legend).toBe(true);
    const m = buildMatcher(targets);
    const curves = tri(200).flatMap((e: any) => [{ k: 'seg', a: e.p1, b: e.p2 }]);
    const r = m.match(curves as any, { minX: 196, minY: -3, maxX: 204, maxY: 4 }, 1);
    expect(r?.name).toBe('FLAME ARRESTOR');
  });
});
