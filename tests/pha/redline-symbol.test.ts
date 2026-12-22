import { describe, expect, it } from 'vitest';
import type { BlockDef } from '../../src/core/types';
import { freeName, matches, redlineDef, tagValues } from '../../src/pha/redline-symbol';
import { builtinSymbol } from '../../src/pid/library/symbols';

const gate = builtinSymbol('PID_VALVE_GATE')!;
const pump = builtinSymbol('PID_EQ_PUMP_CENTRIFUGAL')!;
const bubble = builtinSymbol('PID_INST_FIELD')!;

describe('redline symbols', () => {
  it('drops every color and layer so the symbol is red, also in nested blocks', () => {
    const def = { name: 'MINE', base: { x: 0, y: 0 }, attdefs: [], entities: [
      { id: 'a', type: 'line', layer: 'VALVES', color: '#00ff00', lineweight: 0.1, p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } },
      { id: 'b', type: 'insert', layer: 'X', block: 'SUB', p: { x: 0, y: 0 }, sx: 1, sy: 1, rot: 0, attribs: [] },
    ] } as unknown as BlockDef;
    const r = redlineDef(def, 1, 1);
    expect(r.entities.every((e) => e.layer === '0' && !e.color && e.lineweight === undefined)).toBe(true);
    expect(r.entities[1]).toMatchObject({ block: '_RL_SUB' });
    expect(def.entities[0].color).toBe('#00ff00');
  });

  it('hides the pipe behind an inline valve only, at any drawing scale', () => {
    const mask = (d: BlockDef) => d.entities.filter((e) => e.type === 'wipeout') as { pts: { x: number; y: number }[] }[];
    expect(mask(redlineDef(gate, 1, 1))[0].pts.map((p) => [p.x, p.y])).toEqual([[-3, -1], [3, -1], [3, 1], [-3, 1]]);
    expect(mask(redlineDef(gate, 25, 25))[0].pts[2]).toEqual({ x: 3, y: 1 });
    expect(mask(redlineDef(pump, 1, 1))).toEqual([]);
    expect(mask(redlineDef(gate, 1, 1, false))).toEqual([]); // scans
    expect(redlineDef(gate, 1, 1).pid?.inline).toBeUndefined();
  });

  it('writes the typed tag and never makes one up', () => {
    expect(tagValues(gate, '').TAG).toBe('');
    expect(tagValues(gate, ' HV-2205 ').TAG).toBe('HV-2205');
    expect(tagValues(bubble, 'PSH-2201A')).toMatchObject({ FUNC: 'PSH', LOOP: '2201A' });
    expect(tagValues(bubble, 'lt 7')).toMatchObject({ FUNC: 'LT', LOOP: '7' });
    expect(tagValues(bubble, '').LOOP).toBe('');
  });

  it('keeps earlier redlines when a block of the same name has changed', () => {
    const r = redlineDef(gate, 1, 1);
    expect(freeName(new Map([[r.name, structuredClone(r)]]), r).name).toBe(r.name);
    expect(freeName(new Map([[r.name, { ...r, entities: [] }]]), r).name).toBe(`${r.name}-2`);
  });

  it('finds symbols by words in any order', () => {
    expect(matches(gate, 'valve gate')).toBe(true);
    expect(matches(gate, 'globe')).toBe(false);
  });
});
