import { describe, expect, it } from 'vitest';
import { Drawing } from '../../src/core/document';
import type { ArcEnt, Entity, HatchEnt, InsertEnt, LineEnt, MTextEnt, PolylineEnt, TextEnt } from '../../src/core/types';
import { importDxf, importSummary, ocsMatrix } from '../../src/io/cad/dxf-import';
import { AsciiScanner, BinaryScanner, RecordReader, createScanner, decodeDxfBytes, isBinaryDxf } from '../../src/io/cad/dxf-reader';
import { decodeDxfText, encodeDxfText, encodeMText, mtextToPlain } from '../../src/io/cad/dxf-text';
import { catmullRom, evalBSpline } from '../../src/io/cad/nurbs';
import { guessUnits } from '../../src/io/cad/units';
import { bigDxf, r12Dxf, realisticDxf, toBinaryDxf } from './fixtures';

const close = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;
const byType = (ents: Entity[], t: string) => ents.filter((e) => e.type === t);

describe('dxf-reader', () => {
  it('scans LF and CRLF files identically', () => {
    const a = new RecordReader(new AsciiScanner('0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n'));
    const b = new RecordReader(new AsciiScanner('  0\r\nSECTION\r\n  2\r\nHEADER\r\n  0\r\nENDSEC\r\n  0\r\nEOF\r\n'));
    for (const rr of [a, b]) {
      const s = rr.read()!;
      expect(s.type).toBe('SECTION');
      expect(s.c).toEqual([2]);
      expect(s.v).toEqual(['HEADER']);
      expect(rr.read()!.type).toBe('ENDSEC');
      expect(rr.read()!.type).toBe('EOF');
      expect(rr.read()).toBeNull();
    }
  });

  it('keeps leading/trailing spaces in values but trims group codes', () => {
    const sc = new AsciiScanner('  1\r\n  two words  \r\n');
    expect(sc.next()).toBe(true);
    expect(sc.code).toBe(1);
    expect(sc.value).toBe('  two words  ');
  });

  it('reports bad group codes with a line number', () => {
    const sc = new AsciiScanner('0\nSECTION\nfoo\nbar\n');
    sc.next();
    expect(() => sc.next()).toThrow(/line 3/);
  });

  it('decodes code pages and UTF-8', () => {
    const latin = new Uint8Array([...new TextEncoder().encode('0\nTEXT\n1\n'), 0xb0, 0x0a]);
    expect(decodeDxfBytes(latin)).toContain('°');
    const utf = new TextEncoder().encode('0\nTEXT\n1\n°C\n');
    expect(decodeDxfBytes(utf)).toContain('°C');
  });

  it('reads binary DXF', () => {
    const bin = toBinaryDxf(realisticDxf('\n'));
    expect(isBinaryDxf(bin)).toBe(true);
    expect(createScanner(bin)).toBeInstanceOf(BinaryScanner);
    const a = importDxf(bin);
    const b = importDxf(realisticDxf());
    expect(a.json.entities.length).toBe(b.json.entities.length);
    expect(a.imported).toEqual(b.imported);
  });
});

describe('dxf-text', () => {
  it('decodes TEXT control codes', () => {
    expect(decodeDxfText('%%c50 90%%d %%p1 100%%%')).toBe('Ø50 90° ±1 100%');
    expect(decodeDxfText('%%uUNDER%%u')).toBe('UNDER');
    expect(decodeDxfText('A\\U+00B0B')).toBe('A°B');
    expect(decodeDxfText('%%065')).toBe('A');
  });

  it('strips MTEXT formatting', () => {
    expect(mtextToPlain('{\\fArial|b1|i0|c0|p34;\\C1;LINE 1}\\PSecond')).toBe('LINE 1\nSecond');
    expect(mtextToPlain('\\H2.5x;\\A1;Big\\~text')).toBe('Big text');
    expect(mtextToPlain('\\S1/2;" and \\S3^4;')).toBe('1/2" and 3/4');
    expect(mtextToPlain('\\Lunder\\l \\Oover\\o \\Kstrike\\k')).toBe('under over strike');
    expect(mtextToPlain('a\\\\b\\{c\\}')).toBe('a\\b{c}');
    expect(mtextToPlain('%%c10 \\U+2205')).toBe('Ø10 ∅');
    expect(mtextToPlain('\\pxqc;Centered\\PLine')).toBe('Centered\nLine');
    expect(mtextToPlain('\\Tracked;\\Q15;\\W0.8;x')).toBe('x');
  });

  it('round-trips text encoding', () => {
    const s = 'Ø50 ±1 90° 100%% ünï ^x';
    expect(decodeDxfText(encodeDxfText(s))).toBe(s);
    const m = 'Line {1}\nback\\slash ünï';
    expect(mtextToPlain(encodeMText(m))).toBe(m);
  });
});

describe('nurbs', () => {
  it('clamped B-spline interpolates its end control points', () => {
    const ctrl = [
      { x: 0, y: 0 },
      { x: 10, y: 20 },
      { x: 20, y: -20 },
      { x: 30, y: 0 },
    ];
    const pts = evalBSpline(3, [0, 0, 0, 0, 1, 1, 1, 1], ctrl);
    expect(close(pts[0].x, 0) && close(pts[0].y, 0)).toBe(true);
    const last = pts[pts.length - 1];
    expect(close(last.x, 30) && close(last.y, 0)).toBe(true);
    // Bezier midpoint: (P0 + 3P1 + 3P2 + P3) / 8
    const mid = pts[Math.floor(pts.length / 2)];
    expect(close(mid.x, 15, 1e-6)).toBe(true);
    expect(close(mid.y, 0, 1e-6)).toBe(true);
  });

  it('rational quadratic spline draws an exact circle arc', () => {
    const w = Math.SQRT1_2;
    const pts = evalBSpline(2, [0, 0, 0, 1, 1, 1], [{ x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }], [1, w, 1], 16);
    for (const p of pts) expect(close(Math.hypot(p.x, p.y), 1, 1e-9)).toBe(true);
  });

  it('Catmull-Rom passes through fit points', () => {
    const fit = [
      { x: 0, y: 0 },
      { x: 10, y: 5 },
      { x: 20, y: 0 },
    ];
    const pts = catmullRom(fit);
    for (const f of fit) expect(pts.some((p) => close(p.x, f.x) && close(p.y, f.y))).toBe(true);
  });
});

describe('units', () => {
  it('uses $INSUNITS and finds the sheet scale', () => {
    expect(guessUnits(4, 1, { w: 841, h: 594 }, []).symbolScale).toBe(1);
    const inch = guessUnits(1, 0, { w: 34, h: 22 }, []);
    expect(inch.units).toBe('in');
    expect(close(inch.symbolScale, 1 / 25.4)).toBe(true);
    const ft = guessUnits(2, 0, null, []);
    expect(close(ft.symbolScale, 1 / 304.8)).toBe(true);
    const m = guessUnits(6, 1, null, []);
    expect(close(m.symbolScale, 0.001)).toBe(true);
  });

  it('infers unknown units from the sheet size', () => {
    const d = guessUnits(undefined, undefined, { w: 34, h: 22 }, []);
    expect(d.units).toBe('in');
    const a1 = guessUnits(undefined, undefined, { w: 841, h: 594 }, []);
    expect(a1.units).toBe('mm');
    expect(a1.symbolScale).toBe(1);
    // A1 drawn at 1:50 in mm
    const big = guessUnits(4, 1, { w: 841 * 50, h: 594 * 50 }, []);
    expect(big.symbolScale).toBe(50);
  });
});

describe('importDxf (realistic AutoCAD 2000 file)', () => {
  const r = importDxf(realisticDxf(), { fileName: 'plant.dxf' });
  const ents = r.json.entities;
  const layer = (n: string) => r.json.layers.find((l) => l.name === n)!;

  it('reads header and units', () => {
    expect(r.version).toBe('AC1015');
    expect(r.versionName).toBe('2000');
    expect(r.json.settings.units).toBe('mm');
    expect(r.json.settings.symbolScale).toBe(1);
    expect(r.json.settings.ltscale).toBe(10);
    expect(r.json.settings.currentLayer).toBe('PIPE');
    expect(r.json.info.title).toBe('plant');
  });

  it('reads layer table properties', () => {
    expect(layer('0').color).toBe('FG');
    expect(layer('PIPE').color.toLowerCase()).toBe('#ff0000');
    expect(layer('PIPE').lineweight).toBe(0.5);
    expect(layer('INSTR').on).toBe(false);
    expect(layer('INSTR').linetype).toBe('DASHED');
    expect(layer('FROZEN').frozen).toBe(true);
    expect(layer('LOCKED').locked).toBe(true);
    expect(layer('NOPLOT').plot).toBe(false);
    expect(layer('TRUECOLOR').color.toLowerCase()).toBe('#123456');
    expect(layer('Defpoints').plot).toBe(false);
  });

  it('reads linetypes', () => {
    const lt = r.json.linetypes.find((l) => l.name === 'PHANTOM2')!;
    expect(lt.pattern).toEqual([15.875, -3.175, 3.175, -3.175, 3.175, -3.175]);
  });

  it('reads block definitions with attdefs', () => {
    const v = r.json.blocks.find((b) => b.name === 'VALVE')!;
    expect(v.entities.length).toBeGreaterThanOrEqual(2);
    const tag = v.attdefs.find((a) => a.tag === 'TAG')!;
    expect(tag.prompt).toBe('Valve tag');
    expect(tag.value).toBe('XV-100');
    expect(tag.align).toBe('center');
    expect(tag.p).toEqual({ x: 0, y: 5 });
    expect(v.attdefs.find((a) => a.tag === 'HIDDEN')!.invisible).toBe(true);
    // constant attribute becomes plain text in the block
    expect(v.entities.some((e) => e.type === 'text' && (e as TextEnt).text === 'GATE')).toBe(true);
    expect(v.attdefs.some((a) => a.tag === 'TYPE')).toBe(false);
    expect(r.json.blocks.some((b) => /model_space|paper_space/i.test(b.name))).toBe(false);
  });

  it('converts entity types', () => {
    expect(r.imported.LINE).toBe(2);
    expect(r.imported.MINSERT).toBe(6);
    expect(r.imported.INSERT).toBe(1);
    expect(r.imported.HATCH).toBe(3);
    expect(r.skipped.IMAGE).toBe(1);
    expect(r.skipped.OLE2FRAME).toBe(1);
    expect(r.paperCount).toBe(1);
    expect(r.modelCount).toBeGreaterThan(30);
    expect(importSummary(r)).toMatch(/objects imported/);
  });

  it('keeps entity properties (color, linetype, lineweight, ltscale, xdata)', () => {
    const l = byType(ents, 'line')[1] as LineEnt;
    expect(l.layer).toBe('PIPE');
    expect(l.linetype).toBe('DASHED');
    expect(l.color?.toLowerCase()).toBe('#00ff00');
    expect(l.lineweight).toBe(0.35);
    expect(l.ltscale).toBe(2);
    expect(l.data).toEqual({ lineNo: '100-P-001', service: 'Cooling water' });
  });

  it('reads polylines (bulges, width, POLYLINE/VERTEX, tapered segments)', () => {
    const polys = byType(ents, 'polyline') as PolylineEnt[];
    const bulged = polys.find((p) => p.closed && p.width === 0.5)!;
    expect(bulged.pts.length).toBe(4);
    expect(close(bulged.bulges![0], 0.414213562)).toBe(true);
    const old = polys.find((p) => p.pts[0].x === 400 && p.pts[0].y === 100)!;
    expect(old.bulges![0]).toBe(1);
    expect(old.closed).toBe(false);
    // tapered segment: centre line + filled outline
    const tapered = polys.find((p) => p.pts[0].x === 300 && p.pts[0].y === 100)!;
    expect(tapered).toBeTruthy();
    const fill = (byType(ents, 'hatch') as HatchEnt[]).find((h) => h.loops[0].some((p) => close(p.x, 320) && close(p.y, 102)));
    expect(fill?.pattern).toBe('SOLID');
  });

  it('converts ARC angles and mirrors OCS (extrusion -Z) entities', () => {
    const arcs = byType(ents, 'arc') as ArcEnt[];
    const a = arcs.find((x) => x.c.x === 600)!;
    expect(close(a.a0, 0) && close(a.a1, Math.PI / 2)).toBe(true);
    const m = arcs.find((x) => close(x.c.x, -10))!;
    expect(m).toBeTruthy();
    expect(close(m.c.y, 0)).toBe(true);
    // CCW 0..90 in a -Z OCS = world 90..180
    const s = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    expect(close(s(m.a0), Math.PI / 2)).toBe(true);
    expect(close(s(m.a1), Math.PI)).toBe(true);
    expect(ocsMatrix(0, 0, 1)).toBeNull();
    expect(ocsMatrix(0, 0, -1)!.map((x) => x + 0)).toEqual([-1, 0, 0, 1, 0, 0]);
  });

  it('reads ellipses and splines', () => {
    const el = byType(ents, 'ellipse')[0] as any;
    expect(el.rx).toBe(20);
    expect(el.ry).toBe(10);
    expect(close(el.a1, Math.PI)).toBe(true);
    const splines = (byType(ents, 'polyline') as PolylineEnt[]).filter((p) => p.pts.length > 10);
    expect(splines.length).toBeGreaterThanOrEqual(1);
    const sp = splines.find((p) => close(p.pts[0].x, 0) && close(p.pts[0].y, 500))!;
    expect(sp).toBeTruthy();
    const end = sp.pts[sp.pts.length - 1];
    expect(close(end.x, 30) && close(end.y, 500)).toBe(true);
    // fit-point spline passes through its fit points
    const fitSp = (byType(ents, 'polyline') as PolylineEnt[]).find((p) => close(p.pts[0].x, 40) && close(p.pts[0].y, 500))!;
    expect(fitSp.pts.some((p) => close(p.x, 50) && close(p.y, 510))).toBe(true);
  });

  it('reads TEXT alignment and MTEXT content', () => {
    const texts = byType(ents, 'text') as TextEnt[];
    const left = texts.find((t) => t.text.startsWith('LEFT'))!;
    expect(left.text).toBe('LEFT Ø50 90° ±1');
    expect(left.height).toBe(3.5);
    const c = texts.find((t) => t.text === 'CENTER')!;
    expect(c.align).toBe('center');
    expect(c.valign).toBe('middle');
    expect(c.p).toEqual({ x: 100, y: 60 });
    expect(close(c.rot, Math.PI / 2)).toBe(true);
    expect(c.widthFactor).toBe(0.8);
    const al = texts.find((t) => t.text === 'ALIGNED')!;
    expect(al.p).toEqual({ x: 200, y: 50 });
    expect(al.height).toBeGreaterThan(0);
    const mt = byType(ents, 'mtext')[0] as MTextEnt;
    expect(mt.text).toBe('LINE 1\nSecond 1/2 line end');
    expect(mt.width).toBe(80);
    expect(mt.attach).toBe(1);
    expect(close(mt.rot, Math.PI / 2)).toBe(true);
  });

  it('converts ATTRIB to block-local coordinates', () => {
    const ins = (byType(ents, 'insert') as InsertEnt[]).find((i) => i.block === 'VALVE' && i.p.x === 100)!;
    expect(ins.sx).toBe(2);
    expect(close(ins.rot, Math.PI / 2)).toBe(true);
    expect(ins.attribs.length).toBe(1);
    const a = ins.attribs[0];
    expect(a.tag).toBe('TAG');
    expect(a.value).toBe('XV-101');
    expect(close(a.p.x, 0) && close(a.p.y, 5)).toBe(true);
    expect(close(a.height, 2.5)).toBe(true);
    expect(close(a.rot, 0)).toBe(true);
    expect(a.align).toBe('center');
  });

  it('expands MINSERT rows and columns', () => {
    const m = (byType(ents, 'insert') as InsertEnt[]).filter((i) => i.block === 'VALVE' && i.p.x >= 600);
    expect(m.length).toBe(6);
    const xs = [...new Set(m.map((i) => i.p.x))].sort((a, b) => a - b);
    const ys = [...new Set(m.map((i) => i.p.y))].sort((a, b) => a - b);
    expect(xs).toEqual([600, 620]);
    expect(ys).toEqual([200, 230, 260]);
  });

  it('reads hatches (bulge polyline path, line/arc edges, ellipse edge, pattern)', () => {
    const hs = byType(ents, 'hatch') as HatchEnt[];
    const solid = hs.find((h) => h.loops[0].some((p) => close(p.x, 700) && close(p.y, 100)))!;
    expect(solid.pattern).toBe('SOLID');
    expect(solid.loops[0].length).toBeGreaterThan(4); // bulge expanded
    const pat = hs.find((h) => h.pattern === 'ANSI31')!;
    expect(pat).toBeTruthy();
    // arc edge (centre 640,510 r10, 270..90) bulges out to x=650
    const maxX = Math.max(...pat.loops[0].map((p) => p.x));
    expect(close(maxX, 650, 0.05)).toBe(true);
    expect(pat.patternScale).toBeGreaterThan(0);
    const ell = hs.find((h) => h.loops[0].some((p) => p.x > 785))!;
    expect(ell.loops[0].length).toBeGreaterThan(20);
    // SOLID entity: vertex order 1,2,4,3
    const sq = hs.find((h) => h.loops[0].length === 4 && h.loops[0].some((p) => p.x === 700 && p.y === 300))!;
    expect(sq.loops[0]).toEqual([
      { x: 700, y: 300 },
      { x: 710, y: 300 },
      { x: 710, y: 310 },
      { x: 700, y: 310 },
    ]);
  });

  it('inserts dimension blocks, leaders, wipeouts, xlines, rays and 3D faces', () => {
    const dimIns = (byType(ents, 'insert') as InsertEnt[]).find((i) => i.block === '*D1');
    expect(dimIns).toBeTruthy();
    expect(r.json.blocks.find((b) => b.name === '*D1')!.entities.length).toBe(3);
    const leader = (byType(ents, 'polyline') as PolylineEnt[]).find((p) => p.arrows?.start)!;
    expect(leader.pts.length).toBe(3);
    const w = byType(ents, 'wipeout')[0] as any;
    expect(w.pts.length).toBe(4);
    const xs = w.pts.map((p: any) => p.x);
    expect(close(Math.min(...xs), 300) && close(Math.max(...xs), 340)).toBe(true);
    const lines = byType(ents, 'line') as LineEnt[];
    const xl = lines.find((l) => close(l.p1.y, 250) && close(l.p2.y, 250))!;
    expect(xl).toBeTruthy();
    expect(Math.abs(xl.p2.x - xl.p1.x)).toBeGreaterThan(800);
    const ray = lines.find((l) => close(l.p1.x, 400) && close(l.p2.x, 400))!;
    expect(Math.min(ray.p1.y, ray.p2.y)).toBeCloseTo(0, 6);
    const face = (byType(ents, 'polyline') as PolylineEnt[]).find((p) => p.closed && p.pts.length === 4 && p.pts[2].x === 10 && p.pts[2].y === 10);
    expect(face).toBeTruthy();
    expect(byType(ents, 'point').length).toBe(1);
  });

  it('loads into a Drawing', () => {
    const d = new Drawing();
    d.load(r.json);
    expect(d.entities.size).toBe(ents.length);
    expect(d.blocks.has('VALVE')).toBe(true);
  });

  it('imports the paper space layout on request', () => {
    const p = importDxf(realisticDxf(), { space: 'paper' });
    expect(p.space).toBe('paper');
    expect(p.json.entities.length).toBe(1);
  });
});

describe('importDxf (R12)', () => {
  const r = importDxf(r12Dxf());
  it('reads an R12 file without handles', () => {
    expect(r.version).toBe('AC1009');
    const poly = r.json.entities.find((e) => e.type === 'polyline') as PolylineEnt;
    expect(poly.closed).toBe(true);
    expect(poly.pts.length).toBe(3);
    expect(poly.bulges).toEqual([0, -1, 0]);
    const ins = r.json.entities.find((e) => e.type === 'insert') as InsertEnt;
    expect(ins.attribs[0].value).toBe('PT');
    expect(ins.attribs[0].valign).toBe('middle');
    expect(ins.attribs[0].p).toEqual({ x: 0, y: 0 });
    // 17 x 11 extents, no INSUNITS: ANSI B sheet in inches
    expect(r.units.units).toBe('in');
    expect(r.json.layers.find((l) => l.name === 'LINES')!.color.toLowerCase()).toBe('#ffff00');
  });
});

describe('importDxf errors and robustness', () => {
  it('rejects non-DXF input', () => {
    expect(() => importDxf('hello world')).toThrow();
    expect(() => importDxf('0\nSECTION\n2\nFOO\n0\nENDSEC\n0\nEOF\n')).toThrow(/does not look like a DXF/);
  });

  it('survives truncated files', () => {
    const s = realisticDxf();
    const r = importDxf(s.slice(0, Math.floor(s.length * 0.7)));
    expect(r.json.entities.length).toBeGreaterThan(0);
  });

  it('imports 20k entities quickly', () => {
    const s = bigDxf(20000);
    const t0 = performance.now();
    const r = importDxf(s);
    const ms = performance.now() - t0;
    expect(r.json.entities.length).toBe(20000);
    expect(ms).toBeLessThan(4000);
  });
});
