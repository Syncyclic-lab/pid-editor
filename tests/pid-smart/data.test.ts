import { describe, expect, it } from 'vitest';
import type { Entity } from '../../src/core/types';
import {
  composeLineNumber,
  csvEscape,
  diffSnapshot,
  entityHash,
  formatTag,
  isAssignedTag,
  nextRevision,
  parseTag,
  stableStringify,
  toCSV,
} from '../../src/pid/smart/data';

describe('CSV', () => {
  it('escapes quotes, separators, line breaks and padding', () => {
    expect(csvEscape('plain')).toBe('plain');
    expect(csvEscape('2" pipe')).toBe('"2"" pipe"');
    expect(csvEscape('a,b')).toBe('"a,b"');
    expect(csvEscape('line1\nline2')).toBe('"line1\nline2"');
    expect(csvEscape('cr\r')).toBe('"cr\r"');
    expect(csvEscape(' lead')).toBe('" lead"');
    expect(csvEscape('trail ')).toBe('"trail "');
    expect(csvEscape(12.5)).toBe('12.5');
    expect(csvEscape(NaN)).toBe('');
    expect(csvEscape(null)).toBe('');
    expect(csvEscape(undefined)).toBe('');
  });

  it('builds RFC 4180 CSV with CRLF and pads short rows', () => {
    const csv = toCSV(['Tag', 'Desc', 'Size'], [
      ['P-101', 'Feed pump, "A"', '2"'],
      ['V-1', 'Drum'],
    ]);
    expect(csv).toBe('Tag,Desc,Size\r\nP-101,"Feed pump, ""A""","2"""\r\nV-1,Drum,\r\n');
  });
});

describe('line numbers', () => {
  it('composes size-service-seq-spec-insulation and skips blanks', () => {
    expect(composeLineNumber({ size: '2"', service: 'P', seq: 1001, spec: 'A1A' })).toBe('2"-P-1001-A1A');
    expect(composeLineNumber({ size: '6"', service: 'CW', seq: '2003', spec: 'B2', insulation: 'IH' })).toBe('6"-CW-2003-B2-IH');
    expect(composeLineNumber({ service: ' P ', seq: 7 })).toBe('P-7');
    expect(composeLineNumber({}, '-')).toBe('');
  });
});

describe('tags', () => {
  it('parses tags at the last number group', () => {
    expect(parseTag('FV-101')).toEqual({ head: 'FV-', prefix: 'FV', num: 101, width: 3, suffix: '' });
    expect(parseTag('P-101A')).toEqual({ head: 'P-', prefix: 'P', num: 101, width: 3, suffix: 'A' });
    expect(parseTag('HV0042')).toEqual({ head: 'HV', prefix: 'HV', num: 42, width: 4, suffix: '' });
    expect(parseTag('10-pt-7')?.prefix).toBe('10-PT');
    expect(parseTag('FIC')).toBeNull();
    expect(parseTag('')).toBeNull();
  });
  it('formats with zero padding', () => {
    expect(formatTag('HV', 7, 4)).toBe('HV0007');
    expect(formatTag('P-', 1234, 3, 'B')).toBe('P-1234B');
  });
  it('recognises placeholders as unassigned', () => {
    expect(isAssignedTag('FV-101')).toBe(true);
    expect(isAssignedTag('FV-???')).toBe(false);
    expect(isAssignedTag('P-###')).toBe(false);
    expect(isAssignedTag('TAG')).toBe(false);
    expect(isAssignedTag('')).toBe(false);
    expect(isAssignedTag(undefined)).toBe(false);
  });
});

describe('revisions', () => {
  it('increments numeric, alphabetic and prefixed revisions', () => {
    expect(nextRevision('')).toBe('1');
    expect(nextRevision(undefined)).toBe('1');
    expect(nextRevision('1')).toBe('2');
    expect(nextRevision('09')).toBe('10');
    expect(nextRevision('A')).toBe('B');
    expect(nextRevision('Z')).toBe('AA');
    expect(nextRevision('AZ')).toBe('BA');
    expect(nextRevision('b')).toBe('c');
    expect(nextRevision('P1')).toBe('P2');
    expect(nextRevision('B.3')).toBe('B.4');
    expect(nextRevision('IFC')).toBe('IFD');
  });
});

describe('baseline diff', () => {
  const line = (id: string, x: number, extra: Partial<Entity> = {}): Entity => ({ id, type: 'line', layer: 'PROCESS', p1: { x, y: 0 }, p2: { x: x + 10, y: 0 }, ...extra }) as Entity;

  it('stable stringify ignores key order and float noise', () => {
    expect(stableStringify({ b: 1, a: [1, { d: 2, c: 0.1 + 0.2 }] })).toBe(stableStringify({ a: [1, { c: 0.3, d: 2 }], b: 1 }));
    expect(stableStringify({ a: undefined, b: -0 })).toBe('{"b":0}');
  });

  it('entity hash ignores id and draw order but sees geometry / data', () => {
    expect(entityHash(line('A', 0))).toBe(entityHash(line('B', 0, { z: 5 })));
    expect(entityHash(line('A', 0))).not.toBe(entityHash(line('A', 1)));
    expect(entityHash(line('A', 0))).not.toBe(entityHash(line('A', 0, { data: { lineNumber: '2"-P-1' } })));
  });

  it('reports added, modified and deleted entities', () => {
    const base = [line('A', 0), line('B', 20), line('C', 40), line('R', 60, { layer: 'REVISION' })];
    const snap = { hashes: Object.fromEntries(base.map((e) => [e.id, entityHash(e)])) };
    const now = [line('A', 0), line('B', 25), line('D', 80), line('R', 65, { layer: 'REVISION' }), line('S', 90, { layer: 'REVISION' })];
    const d = diffSnapshot(snap, now, (e) => e.layer !== 'REVISION');
    expect(d.added).toEqual(['D']);
    expect(d.modified).toEqual(['B']);
    expect(d.deleted).toEqual(['C']);
  });

  it('a fresh snapshot shows no changes', () => {
    const ents = [line('A', 0), line('B', 20)];
    const snap = { hashes: Object.fromEntries(ents.map((e) => [e.id, entityHash(e)])) };
    // structurally equal copies (e.g. after save / reload) hash the same
    const copies = ents.map((e) => JSON.parse(JSON.stringify(e)) as Entity);
    expect(diffSnapshot(snap, copies)).toEqual({ added: [], modified: [], deleted: [] });
  });
});
