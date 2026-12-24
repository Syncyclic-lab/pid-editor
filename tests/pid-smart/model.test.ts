// Drawing-level tests (real core Drawing, no DOM): gap cutting of entities, tagging,
// renumbering, baseline capture / diff and revision marks.
import { describe, expect, it } from 'vitest';
import { Drawing } from '../../src/core/document';
import type { BlockDef, Entity, InsertEnt, LineEnt, PolylineEnt } from '../../src/core/types';
import { followTyped } from '../../src/pid/library/logic';
import { readTag, replaceWithPieces } from '../../src/pid/smart/common';
import { cutPath, pathOf } from '../../src/pid/smart/geo';
import { FALLBACK_DELTA, captureBaseline, computeChanges, ensureDeltaBlock, makeCloud, makeDelta, readBaseline } from '../../src/pid/smart/revisions';
import { autoTag, renumberTags, tagProblems } from '../../src/pid/smart/tagging';

const valveDef = (name = 'T_VALVE', prefix = 'HV'): BlockDef => ({
  name,
  base: { x: 0, y: 0 },
  entities: [{ id: 'a', type: 'polyline', layer: '0', closed: true, pts: [{ x: -3, y: -2 }, { x: 3, y: 2 }, { x: 3, y: -2 }, { x: -3, y: 2 }] } as Entity],
  attdefs: [{ tag: 'TAG', prompt: 'Tag', value: `${prefix}-???`, p: { x: 0, y: 4 }, height: 2, rot: 0, align: 'center', valign: 'bottom' }],
  description: 'Test valve',
  pid: { kind: 'valve', inline: true, gap: [-3, 3], ports: [{ x: -3, y: 0 }, { x: 3, y: 0 }], tagPrefix: prefix },
});

const instDef = (): BlockDef => ({
  name: 'T_INST',
  base: { x: 0, y: 0 },
  entities: [{ id: 'c', type: 'circle', layer: '0', c: { x: 0, y: 0 }, r: 5 } as Entity],
  attdefs: [
    { tag: 'FUNC', prompt: 'Function', value: 'PT', p: { x: 0, y: 1 }, height: 2, rot: 0, align: 'center', valign: 'baseline' },
    { tag: 'LOOP', prompt: 'Loop', value: '', p: { x: 0, y: -1 }, height: 2, rot: 0, align: 'center', valign: 'top' },
  ],
  pid: { kind: 'instrument', tagPrefix: 'PT' },
});

function insert(doc: Drawing, block: string, x: number, y: number, attribs: Record<string, string> = {}): InsertEnt {
  const def = doc.blocks.get(block)!;
  return doc.add({
    type: 'insert',
    layer: 'VALVES',
    block,
    p: { x, y },
    sx: 1,
    sy: 1,
    rot: 0,
    attribs: def.attdefs.map((a) => ({ tag: a.tag, value: attribs[a.tag] ?? a.value, p: { ...a.p }, height: a.height, rot: a.rot, align: a.align, valign: a.valign })),
  }) as InsertEnt;
}

describe('replaceWithPieces (gap cutting on entities)', () => {
  it('splits a polyline keeping data, layer, style and arrows (start/end on the outer pieces, mid on all)', () => {
    const doc = new Drawing();
    const pl = doc.add({
      type: 'polyline',
      layer: 'PROCESS',
      color: '#ff0000',
      pts: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }],
      closed: false,
      arrows: { start: true, end: true, mid: true, size: 3 },
      data: { lineNumber: '2"-P-1001-A1A', service: 'P' },
    }) as PolylineEnt;
    let ids: string[] = [];
    doc.tx('cut', () => {
      ids = replaceWithPieces(doc, pl, cutPath(pathOf(pl), [{ seg: 0, t0: 0.45, t1: 0.55 }]));
    });
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(pl.id);
    const [a, b] = ids.map((id) => doc.get(id) as PolylineEnt);
    expect(a.type).toBe('polyline');
    const r6 = (pts: { x: number; y: number }[]) => pts.map((q) => ({ x: Math.round(q.x * 1e6) / 1e6, y: Math.round(q.y * 1e6) / 1e6 + 0 }));
    expect(r6(a.pts)).toEqual([{ x: 0, y: 0 }, { x: 45, y: 0 }]);
    expect(r6(b.pts)).toEqual([{ x: 55, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }]);
    expect(a.arrows).toEqual({ start: true, end: false, mid: true, size: 3 });
    expect(b.arrows).toEqual({ start: false, end: true, mid: true, size: 3 });
    for (const e of [a, b]) {
      expect(e.layer).toBe('PROCESS');
      expect(e.color).toBe('#ff0000');
      expect(e.data).toEqual({ lineNumber: '2"-P-1001-A1A', service: 'P' });
    }
    // one undo restores the original
    doc.undo();
    expect(doc.entities.size).toBe(1);
    expect((doc.get(pl.id) as PolylineEnt).pts).toHaveLength(3);
  });

  it('splits a line into two lines', () => {
    const doc = new Drawing();
    const ln = doc.add({ type: 'line', layer: 'PROCESS', p1: { x: 0, y: 0 }, p2: { x: 0, y: 100 }, data: { lineNumber: 'L1' } }) as LineEnt;
    let ids: string[] = [];
    doc.tx('cut', () => {
      ids = replaceWithPieces(doc, ln, cutPath(pathOf(ln), [{ seg: 0, t0: 0.2, t1: 0.3 }]));
    });
    const [a, b] = ids.map((id) => doc.get(id) as LineEnt);
    expect(a.type).toBe('line');
    expect(b.type).toBe('line');
    expect([a.p1, a.p2]).toEqual([{ x: 0, y: 0 }, { x: 0, y: 20 }]);
    expect([b.p1, b.p2]).toEqual([{ x: 0, y: 30 }, { x: 0, y: 100 }]);
    expect(b.data).toEqual({ lineNumber: 'L1' });
  });
});

describe('tagging', () => {
  it('reads TAG and FUNC/LOOP style tags', () => {
    const doc = new Drawing();
    doc.tx('t', () => {
      doc.setBlock(valveDef());
      doc.setBlock(instDef());
    });
    const v = insert(doc, 'T_VALVE', 0, 0, { TAG: 'HV-105' });
    const i = insert(doc, 'T_INST', 0, 0, { LOOP: '201' });
    expect(readTag(doc, v)).toMatchObject({ expects: true, full: 'HV-105', prefix: 'HV', num: 105, assigned: true, mode: 'tag' });
    expect(readTag(doc, i)).toMatchObject({ expects: true, full: 'PT-201', prefix: 'PT', num: 201, assigned: true, mode: 'loop' });
    const u = insert(doc, 'T_VALVE', 10, 0);
    expect(readTag(doc, u)).toMatchObject({ assigned: false, prefix: 'HV' });
  });

  it('auto-tags untagged symbols in column order, skipping numbers in use', () => {
    const doc = new Drawing();
    doc.tx('t', () => doc.setBlock(valveDef()));
    insert(doc, 'T_VALVE', 0, 0, { TAG: 'HV-101' });
    const right = insert(doc, 'T_VALVE', 100, 50);
    const leftTop = insert(doc, 'T_VALVE', 2, 80);
    const leftBottom = insert(doc, 'T_VALVE', 1, 20);
    doc.tx('auto', () => autoTag(doc, [right, leftTop, leftBottom], 8));
    const tag = (e: Entity) => readTag(doc, doc.get(e.id) as InsertEnt).full;
    expect(tag(leftTop)).toBe('HV-102');
    expect(tag(leftBottom)).toBe('HV-103');
    expect(tag(right)).toBe('HV-104');
    expect(doc.settings.tagCounters?.HV).toBe(105);
    expect(tagProblems(doc).untagged).toHaveLength(0);
  });

  it('auto-tags the way the last tag of that kind was typed', () => {
    const doc = new Drawing();
    doc.tx('t', () => doc.setBlock(valveDef()));
    const typed = insert(doc, 'T_VALVE', 0, 0, { TAG: 'XV-0040' });
    doc.tx('follow', () => followTyped(doc, { ...typed, attribs: [] }, typed));
    const u = insert(doc, 'T_VALVE', 10, 0);
    doc.tx('auto', () => autoTag(doc, [u], 8));
    expect(readTag(doc, doc.get(u.id) as InsertEnt).full).toBe('XV-0041');
  });

  it('renumbers per prefix by position (columns and rows) and updates the counter', () => {
    const doc = new Drawing();
    doc.tx('t', () => {
      doc.setBlock(valveDef());
      doc.setBlock(instDef());
    });
    const a = insert(doc, 'T_VALVE', 0, 100, { TAG: 'HV-7' });
    const b = insert(doc, 'T_VALVE', 0, 0, { TAG: 'HV-3' });
    const c = insert(doc, 'T_VALVE', 50, 60, { TAG: 'HV-9' });
    const p = insert(doc, 'T_INST', 25, 25, { LOOP: '0042' });
    const ents = [a, b, c, p];
    const tag = (e: Entity) => readTag(doc, doc.get(e.id) as InsertEnt).full;
    doc.tx('r', () => expect(renumberTags(doc, ents, { filter: '*', start: 201, step: 2, order: 'columns', band: 8 })).toBe(4));
    expect([tag(a), tag(b), tag(c)]).toEqual(['HV-201', 'HV-203', 'HV-205']);
    expect(tag(p)).toBe('PT-0201'); // zero padding of the LOOP attribute is kept
    expect(doc.settings.tagCounters?.HV).toBe(207);
    const fresh = ents.map((e) => doc.get(e.id) as InsertEnt);
    doc.tx('r', () => renumberTags(doc, fresh, { filter: 'HV', start: 1, step: 1, order: 'rows', band: 8 }));
    expect([tag(a), tag(c), tag(b)]).toEqual(['HV-1', 'HV-2', 'HV-3']);
    expect(tag(p)).toBe('PT-0201');
  });

  it('finds duplicate tags', () => {
    const doc = new Drawing();
    doc.tx('t', () => doc.setBlock(valveDef()));
    insert(doc, 'T_VALVE', 0, 0, { TAG: 'HV-101' });
    insert(doc, 'T_VALVE', 10, 0, { TAG: 'hv-101' });
    insert(doc, 'T_VALVE', 20, 0, { TAG: 'HV-102' });
    const { duplicates, untagged } = tagProblems(doc);
    expect([...duplicates.keys()]).toEqual(['HV-101']);
    expect(duplicates.get('HV-101')).toHaveLength(2);
    expect(untagged).toHaveLength(0);
  });
});

describe('baseline and revision marks', () => {
  it('captures a baseline and reports added / modified / deleted, ignoring revision marks', () => {
    const doc = new Drawing();
    const keep = doc.add({ type: 'line', layer: 'PROCESS', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } });
    const mod = doc.add({ type: 'line', layer: 'PROCESS', p1: { x: 0, y: 10 }, p2: { x: 10, y: 10 } });
    const del = doc.add({ type: 'line', layer: 'PROCESS', p1: { x: 0, y: 20 }, p2: { x: 10, y: 20 } });
    doc.tx('baseline', () => captureBaseline(doc));
    const b = readBaseline(doc)!;
    expect(b.count).toBe(3);
    expect(computeChanges(doc, b)).toEqual({ added: [], modified: [], deleted: [] });

    let added: Entity;
    doc.tx('edit', () => {
      doc.modify(mod.id, (e) => void ((e as LineEnt).p2 = { x: 20, y: 10 }));
      doc.remove(del.id);
      added = doc.add({ type: 'circle', layer: 'EQUIPMENT', c: { x: 5, y: 5 }, r: 2 });
      ensureDeltaBlock(doc);
      doc.add(makeCloud(doc, { minX: 0, minY: 0, maxX: 20, maxY: 20 }, '1'));
      doc.add(makeDelta(doc, { x: 25, y: 25 }, '1'));
    });
    const d = computeChanges(doc, b);
    expect(d.added).toEqual([added!.id]);
    expect(d.modified).toEqual([mod.id]);
    expect(d.deleted).toEqual([del.id]);
    expect(b.ents[del.id]).toBeTruthy();
    expect(doc.get(keep.id)).toBeTruthy();

    // survives a save / load round trip without false "modified" entries
    const copy = new Drawing();
    copy.load(JSON.parse(JSON.stringify(doc.toJSON())));
    const b2 = readBaseline(copy)!;
    expect(b2).toBeTruthy();
    expect(computeChanges(copy, b2)).toEqual(d);
  });

  it('makes a closed bulged cloud and a delta with the revision number', () => {
    const doc = new Drawing();
    doc.tx('t', () => ensureDeltaBlock(doc));
    expect(doc.blocks.has(FALLBACK_DELTA)).toBe(true);
    const cloud = makeCloud(doc, { minX: 0, minY: 0, maxX: 40, maxY: 20 }, 'B') as PolylineEnt;
    expect(cloud.type).toBe('polyline');
    expect(cloud.closed).toBe(true);
    expect(cloud.cloud).toBe(true);
    expect(cloud.layer).toBe('REVISION');
    expect(cloud.bulges?.every((x) => x > 0)).toBe(true);
    expect(cloud.data).toEqual({ rev: 'B' });
    const delta = makeDelta(doc, { x: 1, y: 2 }, 'B') as InsertEnt;
    expect(delta.block).toBe(FALLBACK_DELTA);
    expect(delta.attribs.find((a) => a.tag === 'REV')?.value).toBe('B');
    // library delta block wins when present
    doc.tx('t', () => doc.setBlock({ ...valveDef('PID_REV_DELTA'), attdefs: [{ tag: 'REV', prompt: 'Rev', value: '1', p: { x: 0, y: 0 }, height: 2, rot: 0, align: 'center', valign: 'middle' }] }));
    const d2 = makeDelta(doc, { x: 0, y: 0 }, '3') as InsertEnt;
    expect(d2.block).toBe('PID_REV_DELTA');
    expect(d2.attribs).toHaveLength(1);
    expect(d2.attribs[0].value).toBe('3');
  });
});
