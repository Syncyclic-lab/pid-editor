import { describe, expect, it } from 'vitest';
import { Drawing } from '../../src/core/document';
import type { DrawingJSON } from '../../src/core/types';
import { importDxf } from '../../src/io/cad/dxf-import';

const line = (x: number) => ({ type: 'line' as const, layer: '0', p1: { x, y: 0 }, p2: { x, y: 10 } });

function withIds(ids: string[], nextId?: number): Drawing {
  const json = new Drawing().toJSON();
  json.entities = ids.map((id, i) => ({ ...line(i), id, z: i + 1 })) as DrawingJSON['entities'];
  (json as any).nextId = nextId;
  const d = new Drawing();
  d.load(json);
  return d;
}

describe('entity ids after load', () => {
  it('keeps handing out new ids when a loaded id is long', () => {
    const d = withIds(['A1B2C3D4E5F60718', 'zzzzzzzzzzzz', '5']);
    const added = Array.from({ length: 50 }, (_, i) => d.add(line(100 + i)).id);
    expect(new Set(added).size).toBe(50);
    expect(d.entities.size).toBe(53);
  });
  it('recovers a file that was saved with an exhausted counter', () => {
    const d = withIds(['1', '2', '3'], 2 ** 53);
    for (let i = 0; i < 10; i++) d.add(line(i));
    expect(d.entities.size).toBe(13);
  });
  it('never reuses an id that is already in the drawing', () => {
    // the counter skips ids it cannot count past
    const d = withIds(['1', '100000000'], 36 ** 8);
    d.add(line(1));
    d.add(line(2));
    expect(d.entities.size).toBe(4);
    expect(d.entities.has('100000000')).toBe(true);
  });
  it('continues after normal ids', () => {
    expect(withIds(['1', 'A', 'Z']).add(line(0)).id).toBe('10');
  });
});

describe('very large drawings', () => {
  const N = 200_000;
  it('groups an edit of many objects into one undo step', () => {
    const d = new Drawing();
    d.beginGroup('Big');
    d.tx('Add', () => {
      for (let i = 0; i < N; i++) d.add(line(i));
    });
    d.endGroup();
    expect(d.entities.size).toBe(N);
    d.undo();
    expect(d.entities.size).toBe(0);
  });
  it('imports a DXF whose model space block holds many objects', () => {
    const ent = '0\nPOINT\n8\n0\n10\n1\n20\n2\n';
    const dxf = `0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\n*Model_Space\n70\n0\n10\n0\n20\n0\n${ent.repeat(N)}0\nENDBLK\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n`;
    expect(importDxf(dxf).json.entities.length).toBe(N);
  });
});
