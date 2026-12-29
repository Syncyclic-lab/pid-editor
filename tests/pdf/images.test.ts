import { describe, expect, it } from 'vitest';
import { dropUnusedImages } from '../../src/core/images';
import { Drawing } from '../../src/core/document';
import { transformEntity } from '../../src/core/entity-utils';
import type { Entity, ImageEnt } from '../../src/core/types';
import { findImages, placeImages } from '../../src/io/pdf/images';
import { nodePdfJs } from './node-pdfjs';

const page = { minX: 0, minY: 0, maxX: 400, maxY: 300 };
const im = (id: string, o: Partial<ImageEnt> = {}): ImageEnt => ({ id, type: 'image', layer: 'IMAGES', p: { x: 10, y: 20 }, w: 40, h: 20, rot: 0, asset: 'image-a', ...o });

describe('images of a PDF page', () => {
  const find = async (list: (ops: Record<string, number>) => [number, any][]) => {
    const ops = (await nodePdfJs()).OPS;
    const l = list(ops);
    return findImages({ fnArray: l.map((x) => x[0]), argsArray: l.map((x) => x[1]) }, ops as any, [1, 0, 0, 1, 0, 0], page, 1);
  };
  const paint = (o: Record<string, number>, m: number[], w = 100, h = 100): [number, any][] => [[o.save, null], [o.transform, m], [o.paintImageXObject, ['i', w, h]], [o.restore, null]];

  it('joins strips, keeps separate images apart and leaves dots out', async () => {
    const r = await find((o) => [...paint(o, [60, 0, 0, 10, 100, 50]), ...paint(o, [60, 0, 0, 10, 100, 60]), ...paint(o, [20, 0, 0, -20, 200, 100]), ...paint(o, [0.4, 0, 0, 0.4, 300, 100])]);
    expect(r.map((s) => s.box)).toEqual([{ minX: 100, minY: 50, maxX: 160, maxY: 70 }, { minX: 200, minY: 80, maxX: 220, maxY: 100 }]);
    expect(r[1].res).toBe(5);
  });

  it('is only as big as its clipping shows', async () => {
    const r = await find((o) => [[o.save, null], [o.clip, null], [o.constructPath, [o.endPath, [null], [110, 0, 130, 300]]], ...paint(o, [60, 0, 0, 10, 100, 50]), [o.restore, null], ...paint(o, [10, 0, 0, 10, 300, 50])]);
    expect(r.map((s) => [s.box.minX, s.box.maxX])).toEqual([[110, 130], [300, 310]]);
  });

  it('goes above the colored area it lies on, else below everything', async () => {
    const fill = (o: Record<string, number>, c: string): [number, any][] => [[o.setFillRGBColor, [c]], [o.constructPath, [o.fill, [null], [90, 40, 180, 90]]]];
    const [on] = await find((o) => [...fill(o, '#ffff00'), ...paint(o, [60, 0, 0, 10, 100, 50])]);
    const [white] = await find((o) => [...fill(o, '#ffffff'), ...paint(o, [60, 0, 0, 10, 100, 50])]);
    expect(white.on).toBeUndefined();
    const line = { id: 'L', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } } as Entity;
    const hatch = { id: 'H', type: 'hatch', layer: '0', pattern: 'SOLID', loops: [[{ x: 90, y: 40 }, { x: 180, y: 40 }, { x: 180, y: 90 }, { x: 90, y: 90 }]] } as Entity;
    expect(placeImages([line, hatch, { ...line, id: 'M' }], [{ ent: im('A'), on: on.on }, { ent: im('B') }]).map((e) => e.id)).toEqual(['B', 'L', 'H', 'A', 'M']);
  });
});

describe('image objects', () => {
  it('mirroring moves the picture and leaves it readable', () => {
    const r = transformEntity(im('A'), [-1, 0, 0, 1, 0, 0]);
    expect(r.p.x).toBeCloseTo(-50);
    expect(r.p.y).toBeCloseTo(20);
    expect(Math.cos(r.rot)).toBeCloseTo(1);
  });

  it('pictures nothing shows are not stored, those in groups are', () => {
    const d = new Drawing();
    d.tx('x', () => {
      for (const k of ['image-a', 'image-b', 'image-c', 'pdf-import']) d.setAsset(k, 'data:,' + k);
      d.setBlock({ name: 'G', base: { x: 0, y: 0 }, entities: [im('1', { asset: 'image-b' })], attdefs: [] });
      d.add(im('A'));
    });
    expect(Object.keys(dropUnusedImages(d.toJSON()).assets).sort()).toEqual(['image-a', 'image-b', 'pdf-import']);
    expect(d.assets.has('image-c')).toBe(true);
  });
});
