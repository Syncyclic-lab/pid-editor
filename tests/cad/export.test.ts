import DxfParser from 'dxf-parser';
import { describe, expect, it } from 'vitest';
import type { DimensionEnt, EllipseEnt, Entity, HatchEnt, InsertEnt, MTextEnt, PolylineEnt, TextEnt } from '../../src/core/types';
import { exportDxf, fnum, triangulate } from '../../src/io/cad/dxf-export';
import { importDxf } from '../../src/io/cad/dxf-import';
import { AsciiScanner } from '../../src/io/cad/dxf-reader';
import { sampleDrawing } from './sample';

const close = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;
const near = (p: { x: number; y: number }, q: { x: number; y: number }, eps = 1e-6) => close(p.x, q.x, eps) && close(p.y, q.y, eps);
const of = <T extends Entity>(list: Entity[], t: T['type']) => list.filter((e) => e.type === t) as T[];

/** Parse group pairs and check basic structural rules of a modern DXF. */
function structure(text: string) {
  const sc = new AsciiScanner(text);
  const handles = new Set<string>();
  const owners: string[] = [];
  let dupes = 0;
  let prevCode = -1;
  let curType = '';
  let section = '';
  const types: Record<string, number> = {};
  while (sc.next()) {
    if (sc.code === 0) {
      curType = String(sc.value);
      types[curType] = (types[curType] ?? 0) + 1;
    }
    if (sc.code === 2 && curType === 'SECTION' && prevCode === 0) section = String(sc.value);
    if ((sc.code === 5 || sc.code === 105) && section !== 'HEADER' && prevCode !== 1001 && prevCode < 1000) {
      const h = String(sc.value);
      if (handles.has(h)) dupes++;
      handles.add(h);
    }
    if (sc.code === 330 || sc.code === 340 || sc.code === 350 || sc.code === 360 || sc.code === 390) owners.push(String(sc.value));
    prevCode = sc.code;
  }
  return { handles, owners, dupes, types };
}

describe('DXF export R2000', () => {
  const doc = sampleDrawing();
  const res = exportDxf(doc, { version: 'R2000' });
  const text = res.text;

  it('writes a structurally valid file', () => {
    expect(text.startsWith('  0\r\nSECTION\r\n  2\r\nHEADER')).toBe(true);
    expect(text.trimEnd().endsWith('EOF')).toBe(true);
    const st = structure(text);
    expect(st.dupes).toBe(0);
    // every pointer refers to an existing handle (or the null handle)
    const dangling = st.owners.filter((h) => h !== '0' && !st.handles.has(h));
    expect(dangling).toEqual([]);
    for (const t of ['BLOCK_RECORD', 'LAYER', 'LTYPE', 'STYLE', 'DIMSTYLE', 'APPID', 'VPORT', 'DICTIONARY', 'LAYOUT']) expect(st.types[t]).toBeGreaterThan(0);
    // $HANDSEED larger than every handle
    const seed = parseInt(/\$HANDSEED\r\n {2}5\r\n([0-9A-F]+)/.exec(text)![1], 16);
    for (const h of st.handles) expect(parseInt(h, 16)).toBeLessThan(seed);
    expect(text).toContain('AC1015');
    expect(text).toMatch(/\$INSUNITS\r\n 70\r\n4\r\n/);
  });

  it('reports counts and skips images with a warning', () => {
    expect(res.counts.LINE).toBeGreaterThanOrEqual(2);
    expect(res.counts.LWPOLYLINE).toBeGreaterThanOrEqual(2);
    expect(res.counts.INSERT).toBe(2);
    expect(res.counts.HATCH).toBe(2);
    expect(res.skipped.image).toBe(1);
    expect(res.warnings.some((w) => /image/.test(w))).toBe(true);
  });

  it('never writes floats in exponent notation', () => {
    expect(fnum(1e-20)).toBe('0.0');
    expect(fnum(1e21)).not.toMatch(/e/);
    expect(fnum(1.5e-7)).toBe('0.00000015');
    expect(fnum(42)).toBe('42.0');
    expect(text).not.toMatch(/\r\n-?\d+(\.\d+)?e[+-]?\d+\r\n/i);
  });

  it('round-trips through the importer', () => {
    const r = importDxf(text);
    const ents = r.json.entities;
    expect(r.json.settings.units).toBe('mm');
    expect(r.json.settings.symbolScale).toBe(1);
    // same visible model: one entity per source entity, images skipped
    const srcTypes = doc.sorted().filter((e) => e.type !== 'image').map((e) => e.type);
    expect(ents.map((e) => e.type)).toEqual(srcTypes);

    const line = ents[0];
    expect(line.type).toBe('line');
    expect(line.data).toEqual({ lineNo: '100-P-001', service: 'Cooling water' });

    const pl = of<PolylineEnt>(ents, 'polyline')[0];
    expect(pl.pts.length).toBe(4);
    expect(close(pl.bulges![1], 0.5)).toBe(true);
    expect(pl.width).toBeCloseTo(0.7, 9);
    expect(pl.arrows?.end).toBe(true);
    expect(pl.arrows?.mid).toBe(true);
    const sig = of<PolylineEnt>(ents, 'polyline')[1];
    expect(sig.layer).toBe('SIGNAL');
    expect(r.json.layers.find((l) => l.name === 'SIGNAL')!.linetype).toBe('ISA_PNEUMATIC');

    const [c] = of<any>(ents, 'circle');
    expect(c.r).toBe(8);
    expect(c.color.toLowerCase()).toMatch(/^#/); // nearest ACI in R2000
    const [a] = of<any>(ents, 'arc');
    expect(close(a.a0, 0.3, 1e-9) && close(a.a1, 2.5, 1e-9)).toBe(true);
    expect(a.color).toBe('FG');

    const els = of<EllipseEnt>(ents, 'ellipse');
    expect(close(els[0].rx, 20) && close(els[0].ry, 10) && close(els[0].rot, 0.3)).toBe(true);
    expect(close(els[0].a1 - els[0].a0, Math.PI)).toBe(true);
    // ry > rx is written with the major axis along Y
    expect(close(Math.max(els[1].rx, els[1].ry), 15) && close(Math.min(els[1].rx, els[1].ry), 5)).toBe(true);

    const t = of<TextEnt>(ents, 'text')[0];
    expect(t.text).toBe('TAG Ø50 ±1 90°');
    expect(t.align).toBe('center');
    expect(t.valign).toBe('middle');
    expect(near(t.p, { x: 10, y: 120 })).toBe(true);
    expect(close(t.rot, 0.5)).toBe(true);
    expect(close(t.widthFactor!, 0.8)).toBe(true);
    expect(t.layer).toBe('Mixed Case');

    const mt = of<MTextEnt>(ents, 'mtext')[0];
    expect(mt.text).toBe('Line 1\nLine 2 {braces} back\\slash');
    expect(mt.attach).toBe(5);
    expect(mt.width).toBe(50);

    const ins = of<InsertEnt>(ents, 'insert');
    expect(ins[0].block).toBe('VALVE');
    expect(ins[0].sx).toBe(2);
    expect(close(ins[0].rot, Math.PI / 2)).toBe(true);
    expect(ins[0].attribs.length).toBe(1);
    expect(ins[0].attribs[0].value).toBe('XV-101');
    expect(near(ins[0].attribs[0].p, { x: 0, y: 5 }, 1e-6)).toBe(true);
    expect(close(ins[0].attribs[0].height, 2.5)).toBe(true);
    expect(ins[0].data).toEqual({ tag: 'XV-101' });
    expect(ins[1].sx).toBe(-1);

    const hs = of<HatchEnt>(ents, 'hatch');
    expect(hs[0].pattern).toBe('SOLID');
    expect(hs[1].pattern).toBe('ANSI31');
    expect(hs[1].loops.length).toBe(2);
    expect(close(hs[1].patternScale!, 2, 1e-6)).toBe(true);

    const w = of<any>(ents, 'wipeout')[0];
    expect(w.frame).toBe(true);
    expect(w.pts.length).toBe(4);
    expect(w.pts.some((p: any) => near(p, { x: 330, y: 120 }, 1e-6))).toBe(true);

    const dims = of<DimensionEnt>(ents, 'dimension');
    expect(dims.length).toBe(2);
    expect(dims[1].kind).toBe('horizontal');
    expect(dims[1].text).toBe('<> TYP');
    expect(near(dims[0].p1, { x: 0, y: -20 })).toBe(true);

    const off = ents[ents.length - 1];
    expect(off.layer).toBe('OFF');
    expect(off.linetype).toBe('HIDDEN');
    expect(off.lineweight).toBe(0.7);
    expect(off.ltscale).toBe(2);
  });

  it('round-trips tables (layers, blocks)', () => {
    const r = importDxf(text);
    const L = (n: string) => r.json.layers.find((l) => l.name === n)!;
    expect(L('PIPE').color.toLowerCase()).toBe('#ff0000');
    expect(L('PIPE').lineweight).toBe(0.5);
    const off = L('OFF');
    expect([off.on, off.frozen, off.locked, off.plot]).toEqual([false, true, true, false]);
    expect(off.linetype).toBe('DASHED');
    expect(off.description).toBe('Hidden stuff');
    const v = r.json.blocks.find((b) => b.name === 'VALVE')!;
    expect(v.description).toBe('Gate valve');
    expect(v.pid?.kind).toBe('valve');
    expect(v.pid?.ports?.length).toBe(2);
    expect(v.attdefs[0]).toMatchObject({ tag: 'TAG', prompt: 'Valve tag', value: 'XV-1', align: 'center', valign: 'bottom' });
    expect(near(v.attdefs[0].p, { x: 0, y: 5 })).toBe(true);
    expect(v.entities[0].color).toBe('BYBLOCK');
  });

  it('is accepted by the independent dxf-parser package', () => {
    const parsed: any = new DxfParser().parseSync(text);
    expect(parsed.entities.length).toBeGreaterThan(15);
    const types = new Set(parsed.entities.map((e: any) => e.type));
    // (dxf-parser has no HATCH / WIPEOUT support and skips them)
    for (const t of ['LINE', 'LWPOLYLINE', 'CIRCLE', 'ARC', 'ELLIPSE', 'TEXT', 'MTEXT', 'INSERT', 'POINT', 'DIMENSION', 'SOLID']) expect([t, types.has(t)]).toEqual([t, true]);
    expect(Object.keys(parsed.tables.layer.layers)).toContain('Mixed Case');
    expect(parsed.blocks.VALVE).toBeTruthy();
  });
});

describe('DXF export R2004 and R12', () => {
  const doc = sampleDrawing();

  it('R2004 writes true colours', () => {
    const t = exportDxf(doc, { version: 'R2004' }).text;
    expect(t).toContain('AC1018');
    expect(t).toMatch(/\r\n420\r\n1193046\r\n/); // 0x123456
    const r = importDxf(t);
    const c = r.json.entities.find((e) => e.type === 'circle')!;
    expect(c.color).toBe('#123456');
    expect(r.json.layers.find((l) => l.name === 'Mixed Case')!.color).toBe('#123456');
  });

  it('R12 writes handle-less classic entities that re-import', () => {
    const res = exportDxf(doc, { version: 'R12' });
    const t = res.text;
    expect(t).toContain('AC1009');
    expect(t).not.toContain('LWPOLYLINE');
    expect(t).not.toContain('MTEXT');
    expect(t).not.toMatch(/\r\nHATCH\r\n/);
    expect(t).not.toContain('AcDb');
    const parsed: any = new DxfParser().parseSync(t);
    expect(parsed.entities.length).toBeGreaterThan(15);
    const r = importDxf(t);
    const pl = r.json.entities.find((e) => e.type === 'polyline' && e.layer === 'PIPE') as PolylineEnt;
    expect(pl.pts.length).toBe(4);
    expect(close(pl.bulges![1], 0.5)).toBe(true);
    // R12 names are upper case
    expect(r.json.layers.some((l) => l.name === 'MIXED_CASE')).toBe(true);
    // MTEXT became two TEXT lines
    expect(r.json.entities.filter((e) => e.type === 'text' && /Line [12]/.test((e as TextEnt).text)).length).toBe(2);
    // solid hatch became SOLID triangles (imported as solid hatches)
    expect(r.json.entities.filter((e) => e.type === 'hatch' && (e as HatchEnt).pattern === 'SOLID').length).toBeGreaterThanOrEqual(2);
  });

  it('inch drawings get INSUNITS 1 and scaled linetypes', () => {
    const d = sampleDrawing('in');
    const t = exportDxf(d, { version: 'R2000' }).text;
    expect(t).toMatch(/\$INSUNITS\r\n 70\r\n1\r\n/);
    const r = importDxf(t);
    expect(r.json.settings.units).toBe('in');
    expect(close(r.json.settings.symbolScale, 1 / 25.4)).toBe(true);
    const dashed = r.json.linetypes.find((l) => l.name === 'DASHED')!;
    // 6 mm dash on paper = 6/25.4 inch in the drawing
    expect(close(Math.abs(dashed.pattern[0]) * (dashed.paper ? 1 / 25.4 : 1), 6 / 25.4, 1e-6)).toBe(true);
  });

  it('options: wipeouts as hatch / skip, ISA marks as linetype only', () => {
    const h = exportDxf(doc, { wipeouts: 'hatch' });
    expect(h.counts['WIPEOUT (as solid fill)']).toBe(1);
    const s = exportDxf(doc, { wipeouts: 'skip' });
    expect(s.skipped.wipeout).toBe(1);
    const full = exportDxf(doc, { marks: 'explode' }).text;
    const lt = exportDxf(doc, { marks: 'linetype' }).text;
    expect(full.length).toBeGreaterThan(lt.length);
  });

  it('exports an empty drawing', () => {
    const d = sampleDrawing();
    d.tx('clear', () => {
      for (const id of [...d.entities.keys()]) d.remove(id);
    });
    const t = exportDxf(d).text;
    const r = importDxf(t);
    expect(r.json.entities.length).toBe(0);
    new DxfParser().parseSync(t);
  });
});

describe('triangulate', () => {
  it('triangulates a concave polygon', () => {
    const L = [
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 1 },
      { x: 1, y: 1 },
      { x: 1, y: 2 },
      { x: 0, y: 2 },
    ];
    const tris = triangulate(L);
    expect(tris.length).toBe(4);
    const area = tris.reduce((s, [a, b, c]) => s + Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2, 0);
    expect(close(area, 3)).toBe(true);
  });
});
