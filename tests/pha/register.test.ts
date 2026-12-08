import { describe, expect, it } from 'vitest';
import { Drawing } from '../../src/core/document';
import { PhaStore, itemsCsv, nodesCsv, normalizeNodeId } from '../../src/pha/register';
import { NODE_MAX, nodeStyle } from '../../src/pha/styles';
import { flattenRoot } from '../../src/render/flatten';

describe('node styles', () => {
  it('gives 60 unique color + line type combinations, line type changing every 15 nodes', () => {
    const keys = new Set<string>();
    for (let n = 1; n <= NODE_MAX; n++) keys.add(JSON.stringify(nodeStyle(n)));
    expect(keys.size).toBe(60);
    expect(nodeStyle(1).linetype).toBe('CONTINUOUS');
    expect(nodeStyle(16)).toEqual({ color: nodeStyle(1).color, linetype: 'DASHED' });
    expect(nodeStyle(31).linetype).toBe('DOT');
    expect(nodeStyle(60).linetype).toBe('DASHDOT');
    expect(nodeStyle(2).color).not.toBe(nodeStyle(1).color);
  });
});

describe('PHA register', () => {
  it('numbers nodes, refuses the 61st and duplicate numbers', () => {
    const s = new PhaStore();
    expect(s.addNode('Feed pumps').id).toBe('N-1');
    expect(s.addNode('Cooling water', 'n-5').id).toBe('N-5');
    expect(s.addNode('Tower').id).toBe('N-2');
    expect(() => s.addNode('dup', '5')).toThrow(/already exists/);
    for (let i = s.reg.nodes.length; i < NODE_MAX; i++) s.addNode(`Node ${i}`);
    expect(s.reg.nodes.length).toBe(60);
    expect(() => s.addNode('one too many')).toThrow(/up to 60 nodes/);
    expect(s.reg.current.node).toBeDefined();
    expect(normalizeNodeId('N3')).toBe('N-3');
  });

  it('suggests the next recommendation and clarification numbers, honouring manual numbers', () => {
    const s = new PhaStore();
    expect(s.nextRef('recommendation')).toBe('R-1');
    expect(s.nextRef('clarification')).toBe('C-1');
    s.upsertItem({ ref: 'R-12', type: 'recommendation', text: 'Add high level alarm' });
    expect(s.nextRef('recommendation')).toBe('R-13');
    s.upsertItem({ ref: 'C-1', type: 'clarification', text: 'Tag number wrong' });
    expect(s.nextRef('clarification')).toBe('C-2');
    s.upsertItem({ ref: 'R-12', type: 'recommendation', text: 'Add LAH on V-2601' });
    expect(s.reg.items.filter((i) => i.ref === 'R-12')).toHaveLength(1);
    expect(s.item('R-12')!.text).toBe('Add LAH on V-2601');
  });

  it('writes node and item CSVs with quoting', () => {
    const s = new PhaStore();
    s.addNode('Feed, pumps "A/B"');
    s.upsertItem({ ref: 'R-2', type: 'recommendation', text: 'Check PSV, size', node: 'N-1', priority: 'H' });
    s.upsertItem({ ref: 'R-10', type: 'recommendation', text: 'x' });
    s.upsertItem({ ref: 'C-1', type: 'clarification', text: 'y' });
    const n = nodesCsv(s.reg, new Map([['N-1', ['E-13103', 'E-13703']]]));
    expect(n).toContain('N-1,"Feed, pumps ""A/B""",#2563eb,CONTINUOUS,E-13103; E-13703');
    const c = itemsCsv(s.reg, new Map([['R-2', { count: 3, sheets: ['E-13103'] }]])).split('\r\n');
    expect(c[0]).toBe('Ref,Type,Node,Node name,Priority,Text,Markups,Sheets');
    expect(c[1]).toBe('R-2,Recommendation,N-1,"Feed, pumps ""A/B""",H,"Check PSV, size",3,E-13103');
    expect(c[2].startsWith('R-10,')).toBe(true);
    expect(c[3].startsWith('C-1,Clarification')).toBe(true);
  });
});

describe('entity opacity', () => {
  it('marks stroke and fill primitives of translucent entities', () => {
    const d = new Drawing();
    let id = '';
    d.tx('x', () => {
      id = d.add({ type: 'polyline', layer: '0', pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }], closed: false, opacity: 0.4 } as any).id;
    });
    const prims = flattenRoot(d, d.entities.get(id)!);
    expect(prims.length).toBeGreaterThan(0);
    expect(prims.every((p) => (p as any).op === 0.4)).toBe(true);
  });
});
