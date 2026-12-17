import { describe, expect, it } from 'vitest';
import { Drawing } from '../../src/core/document';
import { entityGrips } from '../../src/core/entity-utils';
import type { Entity } from '../../src/core/types';
import { movePart } from '../../src/pha/prep';

const part = (kind: string, e: object) => ({ layer: 'PHA-NODES', data: { 'pha.id': 'n1', 'pha.kind': kind, 'pha.node': 'N-1' }, ...e }) as unknown as Entity;
const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];

describe('dragging a grip of a highlight', () => {
  const outline = part('area', { id: 'a', type: 'polyline', pts: square, closed: true });
  const fill = part('area', { id: 'b', type: 'hatch', loops: [square], pattern: 'SOLID' });

  it('keeps fill and outline of an area together, for corners and sides', () => {
    const mid = entityGrips(outline).findIndex((g) => g.x === 10 && g.y === 5);
    for (const [e, i, p] of [[outline, 2, { x: 14, y: 12 }], [fill, 2, { x: 14, y: 12 }], [outline, mid, { x: 14, y: 5 }]] as const) {
      const [o, h] = movePart([outline, fill], e, i, p) as any[];
      expect(h.loops[0]).toEqual(o.pts);
      expect(Math.max(...o.pts.map((q: any) => q.x))).toBe(14);
    }
  });

  it('moves every part of a boundary by the same amount', () => {
    const pole = part('boundary', { id: 'c', type: 'polyline', pts: [{ x: 5, y: 5 }, { x: 5, y: 19 }], closed: false });
    const dot = part('boundary', { id: 'd', type: 'circle', c: { x: 5, y: 5 }, r: 1 });
    const [p, c] = movePart([pole, dot], dot, 0, { x: 8, y: 4 }) as any[];
    expect(p.pts).toEqual([{ x: 8, y: 4 }, { x: 8, y: 18 }]);
    expect(c).toMatchObject({ c: { x: 8, y: 4 }, r: 1 });
  });
});

describe('changes the app makes on its own', () => {
  it('are announced but neither undoable nor unsaved work', () => {
    const d = new Drawing();
    const seen: boolean[] = [];
    d.on('change', (ch) => seen.push(ch.layers));
    d.silently(() => d.setLayer({ ...d.layers.get('0')!, name: 'PHA-NODES' }));
    expect(seen).toEqual([true]);
    expect([d.layers.has('PHA-NODES'), d.canUndo(), d.dirty, d.untouched]).toEqual([true, false, false, true]);
    d.add({ type: 'point', layer: '0', p: { x: 0, y: 0 } } as any);
    d.silently(() => d.setAsset('x', 'data:,'));
    expect([d.dirty, d.untouched, d.peekUndo()?.ops.length]).toEqual([true, false, 1]);
  });
});
