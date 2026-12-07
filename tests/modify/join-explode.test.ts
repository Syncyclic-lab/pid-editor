import { describe, expect, it } from 'vitest';
import { Drawing } from '../../src/core/document';
import { matMirror, matScale } from '../../src/core/geom';
import type { Entity } from '../../src/core/types';
import { explodeEntity, explodeHatch, explodeInsert, explodeMText, explodePolyline, transformAny } from '../../src/features/modify/geo/explode';
import { joinEntities, linesMergeable } from '../../src/features/modify/geo/join';
import { arc, deg, expectNum, expectPt, line, pline } from './helpers';

describe('join', () => {
  it('chains lines and arcs end to end into one polyline with bulges', () => {
    const a = line(0, 0, 50, 0);
    const b = line(50, 0, 50, 50);
    const c = arc(60, 50, 10, Math.PI, 0); // from (50,50) CCW through (60,40)?? -> a0=pi a1=0 sweeps pi CCW via 3pi/2
    const d = line(70, 50, 70, 0);
    const r = joinEntities([a, b, c, d]);
    expect(r.add.length).toBe(1);
    expect(r.remove.sort()).toEqual([a.id, b.id, c.id, d.id].sort());
    const pl = r.add[0] as any;
    expect(pl.type).toBe('polyline');
    expect(pl.pts.length).toBe(5);
    expect(pl.closed).toBe(false);
    // arc runs from (50,50) to (70,50) CCW through (60,40): bulge +1
    expectNum(pl.bulges[2], 1);
    expectPt(pl.pts[4], 70, 0);
  });

  it('reverses pieces as needed and closes loops', () => {
    const r = joinEntities([line(0, 0, 10, 0), line(10, 10, 10, 0), line(0, 10, 10, 10), line(0, 0, 0, 10)]);
    expect(r.add.length).toBe(1);
    const pl = r.add[0] as any;
    expect(pl.closed).toBe(true);
    expect(pl.pts.length).toBe(4);
  });

  it('respects the tolerance for gaps', () => {
    expect(joinEntities([line(0, 0, 10, 0), line(10.5, 0, 20, 5)], 0.1).add.length).toBe(0);
    const r = joinEntities([line(0, 0, 10, 0), line(10.05, 0, 20, 5)], 0.1);
    expect(r.add.length).toBe(1);
    expect((r.add[0] as any).pts.length).toBe(3);
  });

  it('merges collinear overlapping lines into one line', () => {
    const r = joinEntities([line(0, 0, 10, 0), line(5, 0, 20, 0)]);
    expect(r.add.length).toBe(1);
    const l = r.add[0] as any;
    expect(l.type).toBe('line');
    expectPt(l.p1, 0, 0);
    expectPt(l.p2, 20, 0);
    expect(linesMergeable({ p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }, { p1: { x: 11, y: 0 }, p2: { x: 20, y: 0 } }, 1e-6)).toBe(false);
  });

  it('merges co-circular arcs and closes them into a circle', () => {
    const r = joinEntities([arc(0, 0, 5, 0, Math.PI), arc(0, 0, 5, Math.PI, 0)]);
    expect(r.add.length).toBe(1);
    expect(r.add[0].type).toBe('circle');
    const r2 = joinEntities([arc(0, 0, 5, 0, deg(90)), arc(0, 0, 5, deg(90), deg(200))]);
    expect(r2.add[0].type).toBe('arc');
    expectNum((r2.add[0] as any).a1, deg(200));
  });

  it('joins a polyline with a line and keeps flow arrows on the right ends', () => {
    const p = pline([[0, 0], [10, 0]], false, undefined, { arrows: { end: true } });
    const l = line(20, 0, 10, 0);
    const r = joinEntities([p, l]);
    const pl = r.add[0] as any;
    expect(pl.pts.length).toBe(3);
    expectPt(pl.pts[2], 20, 0);
    // the arrow was at the end of the first piece, not at the chain end
    expect(pl.arrows?.end ?? false).toBe(false);
  });

  it('does nothing for a single object or disjoint objects', () => {
    expect(joinEntities([line(0, 0, 1, 0)]).add.length).toBe(0);
    expect(joinEntities([line(0, 0, 1, 0), line(5, 5, 6, 6)]).add.length).toBe(0);
  });
});

describe('explode', () => {
  it('polyline -> lines and arcs (bulge kept as arc)', () => {
    const p = pline([[0, 0], [10, 0], [10, 10]], false, [0, 1, 0], { color: '#ff0000', width: 2 });
    const out = explodePolyline(p as any)!;
    expect(out.map((e) => e.type)).toEqual(['line', 'arc']);
    const a = out[1] as any;
    expectPt(a.c, 10, 5);
    expectNum(a.r, 5);
    expect(a.color).toBe('#ff0000');
    expect((out[0] as any).width).toBeUndefined();
  });

  it('revision cloud -> arcs', () => {
    const p = pline([[0, 0], [10, 0], [10, 10], [0, 10]], true, [0.5, 0.5, 0.5, 0.5], { cloud: true });
    const out = explodeEntity(new Drawing(), p)!;
    expect(out.length).toBe(4);
    expect(out.every((e) => e.type === 'arc')).toBe(true);
  });

  it('hatch -> closed boundary polylines', () => {
    const h: Entity = { id: 'h', type: 'hatch', layer: 'X', loops: [[{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }]], pattern: 'SOLID' } as any;
    const out = explodeHatch(h as any);
    expect(out.length).toBe(1);
    expect((out[0] as any).closed).toBe(true);
    expect(out[0].layer).toBe('X');
  });

  it('mtext -> one text per line', () => {
    const m: any = { id: 'm', type: 'mtext', layer: '0', p: { x: 0, y: 0 }, text: 'LINE ONE\nLINE TWO\n\nFOUR', height: 2.5, rot: 0, width: 0, attach: 1 };
    const out = explodeMText(m);
    expect(out.map((t: any) => t.text)).toEqual(['LINE ONE', 'LINE TWO', 'FOUR']);
    expect((out[0] as any).p.y).toBeGreaterThan((out[1] as any).p.y);
  });

  it('insert -> world entities, BYBLOCK color and layer 0 resolved, attributes as text', () => {
    const d = new Drawing();
    d.tx('t', () => {
      d.setBlock({
        name: 'V',
        base: { x: 0, y: 0 },
        entities: [
          { id: 'b1', type: 'line', layer: '0', p1: { x: -5, y: 0 }, p2: { x: 5, y: 0 }, color: 'BYBLOCK' } as any,
          { id: 'b2', type: 'circle', layer: 'OTHER', c: { x: 0, y: 0 }, r: 1, color: '#00ff00' } as any,
          { id: 'b3', type: 'insert', layer: '0', block: 'W', p: { x: 1, y: 0 }, sx: 1, sy: 1, rot: 0, attribs: [] } as any,
        ],
        attdefs: [],
      } as any);
    });
    const ins: any = {
      id: 'i',
      type: 'insert',
      layer: 'PIPE',
      color: '#ff0000',
      block: 'V',
      p: { x: 100, y: 0 },
      sx: 2,
      sy: 2,
      rot: Math.PI / 2,
      attribs: [
        { tag: 'TAG', value: 'HV-1', p: { x: 0, y: 6 }, height: 2.5, rot: 0, align: 'center', valign: 'middle' },
        { tag: 'HID', value: 'X', p: { x: 0, y: 0 }, height: 2.5, rot: 0, align: 'left', valign: 'baseline', invisible: true },
      ],
    };
    const out = explodeInsert(d, ins)! as any[];
    const l = out.find((e) => e.type === 'line');
    expect(l.layer).toBe('PIPE');
    expect(l.color).toBe('#ff0000');
    expectPt(l.p1, 100, -10);
    expectPt(l.p2, 100, 10);
    const c = out.find((e) => e.type === 'circle');
    expect(c.layer).toBe('OTHER');
    expect(c.color).toBe('#00ff00');
    expectNum(c.r, 2);
    const nested = out.find((e) => e.type === 'insert');
    expect(nested.layer).toBe('PIPE');
    expectPt(nested.p, 100, 2);
    expectNum(nested.sx, 2);
    const texts = out.filter((e) => e.type === 'text');
    expect(texts.map((t) => t.text)).toEqual(['HV-1']);
    expectPt(texts[0].p, 88, 0);
    expectNum(texts[0].height, 5);
  });

  it('non-uniform transform turns circles into ellipses and keeps mirrored arcs on the right side', () => {
    const e = transformAny({ type: 'circle', layer: '0', c: { x: 1, y: 1 }, r: 2 } as any, matScale(2, 1)) as any;
    expect(e.type).toBe('ellipse');
    expectNum(Math.max(e.rx, e.ry), 4);
    expectNum(Math.min(e.rx, e.ry), 2);
    expectPt(e.c, 2, 1);
    const m = transformAny(arc(0, 0, 1, 0, Math.PI / 2) as any, matMirror({ x: 0, y: 0 }, { x: 0, y: 1 })) as any;
    expect(m.type).toBe('arc');
    // quarter in +x+y mirrored about the y axis -> quarter in -x+y
    expectNum(m.a0, Math.PI / 2);
    expectNum(m.a1, Math.PI);
  });
});
