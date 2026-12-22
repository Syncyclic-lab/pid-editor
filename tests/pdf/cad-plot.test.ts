// PDFs plotted by AutoCAD: SHX text as strokes with its string in an annotation, thick lines as strips of
// triangles, small fills as hairlines, everything twice.
import { PDFDocument, PDFHexString, PDFName, degrees } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import type { Mat } from '../../src/core/geom';
import { detect } from '../../src/autoblock/detect';
import type { Entity } from '../../src/core/types';
import { cleanCadPlot, dropDoubles, plainShx, scanFills, shxPageText, shxTexts, stripsToLines } from '../../src/io/pdf/cad-plot';
import { closePdfDocument, importPageVectors, openPdfDocument } from '../../src/io/pdf/import';
import { DEFAULT_IMPORT_OPTIONS } from '../../src/io/pdf/options';
import type { VPath } from '../../src/io/pdf/vectorize';
import { rawContent } from './fixtures';
import { nodePdfJs } from './node-pdfjs';

type P = [number, number];
const ID: Mat = [1, 0, 0, 1, 0, 0];
const ink = { color: '#000000', width: 0, dash: null };
const path = (pts: P[], closed = false): VPath => ({ subs: [{ start: { x: pts[0][0], y: pts[0][1] }, segs: pts.slice(1).map(([x, y]) => ({ k: 0, p: { x, y } })), closed }], stroke: ink, fill: null, ocg: null });
/** Strip of triangles v0 v1 v2, v1 v2 v3, … filled and outlined with a hairline, as AutoCAD plots a thick line. */
const strip = (v: P[]): VPath => ({
  subs: v.slice(2).map((_, i) => path([v[i], v[i + 1], v[i + 2]], true).subs[0]),
  stroke: ink,
  fill: { color: '#000000', evenOdd: false },
  ocg: null,
});

// a few stroke letters in a 0.8 x 1 cell
const GLYPHS: Record<string, P[][]> = {
  P: [[[0, 0], [0, 1], [0.6, 1], [0.6, 0.5], [0, 0.5]]],
  T: [[[0, 1], [0.6, 1]], [[0.3, 0], [0.3, 1]]],
  L: [[[0, 1], [0, 0], [0.6, 0]]],
  '1': [[[0.1, 0.8], [0.3, 1], [0.3, 0]]],
  '0': [[[0, 0], [0, 1], [0.6, 1], [0.6, 0], [0, 0]]],
  '6': [[[0.6, 1], [0, 0.6], [0, 0], [0.6, 0], [0.6, 0.5], [0, 0.5]]],
  '"': [[[0.1, 1], [0.1, 0.75]], [[0.3, 1], [0.3, 0.75]]],
  '-': [[[0, 0.5], [0.5, 0.5]]],
};
/** Strokes of a string at (x, y), height h, and its annotation box. */
function shx(str: string, x: number, y: number, h: number, rot = 0): { paths: VPath[]; rect: number[] } {
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const at = (u: number, v: number): P => [x + u * c - v * s, y + u * s + v * c];
  const paths = [...str].flatMap((ch, i) => (GLYPHS[ch] ?? []).map((g) => path(g.map(([u, v]) => at((u + i * 0.85) * h, v * h)))));
  const w = (str.length * 0.85 - 0.25) * h;
  const a = at(-0.8, -1.1);
  const b = at(w + 0.8, h + 0.9);
  return { paths, rect: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])] };
}

describe('AutoCAD plot clean-up', () => {
  it('reads SHX strings from their annotations', () => {
    expect(plainShx('%%uFEED PUMP%%u')).toBe('FEED PUMP');
    expect(plainShx('90%%d %%p5')).toBe('90° ±5');
    const ann = (title: string, str: string) => ({ titleObj: { str: title }, contentsObj: { str }, rect: [0, 0, 10, 4] });
    expect(shxTexts([ann('AutoCAD SHX Text', 'PT'), ann('AutoCAD SHX Text', 'PT'), ann('A reviewer', 'check this')])).toEqual([{ str: 'PT', rect: [0, 0, 10, 4] }]);
  });

  it('puts strings upright in displayed page space for the sheet index', () => {
    // viewport of a page with /Rotate 90: x' = y, y' = x
    const [t] = shxPageText([{ str: 'PT-101', rect: [10, 100, 16, 130] }], [0, 1, 1, 0, 0, 0], 500);
    expect(t).toMatchObject({ str: 'PT-101', x: 100, w: 30, h: 6 });
  });

  it('turns the strokes in a box into one text of the right place, height and angle', () => {
    for (const [str, rot] of [['PT-101', 0], ['PT-101', Math.PI / 2], ['6"', 0], ['6"', Math.PI / 2], ['PL', 0], ['PL', Math.PI / 2]] as const) {
      const t = shx(str, 50, 40, 1.2, rot);
      const r = cleanCadPlot(t.paths, [{ str, rect: t.rect }], ID, 1);
      expect(r.paths).toHaveLength(0);
      expect(r.frags).toHaveLength(1);
      const f = r.frags[0];
      expect(f.text).toBe(str);
      expect(f.rot).toBeCloseTo(rot, 3);
      expect(f.fs * 0.7).toBeCloseTo(1.2, 1);
      expect(Math.hypot(f.p.x - 50, f.p.y - 40)).toBeLessThan(0.3);
    }
  });

  it('keeps underlines and the symbol around a text as linework', () => {
    const t = shx('PT-101', 50, 40, 1.2);
    const underline = path([[50, 39.6], [56, 39.6]]);
    const box = path([[48, 37], [58, 37], [58, 43], [48, 43]], true);
    const bar = path([[49.3, 39], [49.3, 39.4]]);
    const r = cleanCadPlot([...t.paths, underline, box, bar], [{ str: 'PT-101', rect: t.rect }], ID, 1);
    expect(r.paths).toEqual([underline, box, bar]);
  });

  it('ignores a string that is not plotted', () => {
    const border = path([[20, 40.5], [24, 40.5]]);
    const r = cleanCadPlot([border], [{ str: 'HIDDEN BORDER NOTE', rect: [10, 38, 40, 43] }], ID, 1);
    expect(r).toEqual({ paths: [border], frags: [] });
    // lettering turned edge-on: every stroke on one line
    const edgeOn = Array.from({ length: 6 }, (_, i) => path([[20 + i, 40.5], [20.7 + i, 40.5]]));
    expect(cleanCadPlot(edgeOn, [{ str: 'NOT 3D', rect: [18, 38, 28, 43] }], ID, 1).frags).toEqual([]);
  });

  it('gives a thick pipe back as its centre line', () => {
    // an elbow, 0.4 wide, mitred at the corner
    const [p] = stripsToLines([strip([[0, 0.2], [0, -0.2], [30.2, 0.2], [29.8, -0.2], [30.2, -20], [29.8, -20]])], 1);
    expect(p.fill).toBeNull();
    expect(p.stroke!.width).toBeCloseTo(0.4, 5);
    const pts = [p.subs[0].start, ...p.subs[0].segs.map((s) => s.p)];
    expect(pts.map((q) => [+q.x.toFixed(3), +q.y.toFixed(3)])).toEqual([[0, 0], [30, 0], [30, -20]]);
  });

  it('gives a thick curve back as an arc', () => {
    const v: P[] = [];
    for (let i = 0; i <= 6; i++) for (const r of [3.1, 2.9]) v.push([r * Math.cos((i * Math.PI) / 6), r * Math.sin((i * Math.PI) / 6)]);
    const [p] = stripsToLines([strip(v)], 1);
    expect(p.subs[0].segs.every((s) => s.k === 1)).toBe(true);
  });

  it('keeps an arrowhead as one solid triangle', () => {
    // plotted as a strip that folds back on itself
    const [p] = stripsToLines([strip([[2, 0], [0, 0.5], [0, -0.5], [2, 0]])], 1);
    expect(p.fill).not.toBeNull();
    expect(p.stroke).toBeNull();
    expect(p.subs).toHaveLength(1);
  });

  it('gives a dot drawn with hairlines back as one fill, and leaves open hatching alone', () => {
    const rows = (gap: number) => Array.from({ length: 20 }, (_, i) => path([[-0.5, i * gap], [0.5, i * gap]]));
    expect(scanFills(rows(0.06), 1)).toMatchObject([{ stroke: null, fill: { color: '#000000' } }]);
    expect(scanFills(rows(0.8), 1)).toHaveLength(20);
  });

  it('drops linework drawn twice, but not what is redrawn over a white fill', () => {
    const a = path([[0, 0], [5, 0]]);
    const white: VPath = { ...path([[0, 0], [9, 0], [9, 9]], true), stroke: null, fill: { color: '#ffffff', evenOdd: false } };
    expect(dropDoubles([a, a], 1)).toHaveLength(1);
    expect(dropDoubles([a, white, a], 1)).toHaveLength(3);
  });
});

/** A plotted sheet (rotated page): a thick pipe through a gate valve with its size, and a tagged bubble in a square. */
async function plotted(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 600]);
  page.setRotation(degrees(90));
  const k = 72 / 25.4;
  // displayed mm (x right, y up) -> user space of a page turned by 90 degrees
  const u = (x: number, y: number): P => [400 - y * k, x * k];
  const n = ([x, y]: P) => `${u(x, y).map((v) => v.toFixed(3)).join(' ')}`;
  const draw = (p: VPath) =>
    p.subs.map((s) => `${n([s.start.x, s.start.y])} m ${s.segs.map((g) => n([g.p.x, g.p.y]) + ' l').join(' ')}${s.closed ? ' h' : ''}`).join(' ') + (p.fill ? ' B' : ' S');
  const pipe = (x0: number, x1: number) => strip([[x0, 50.15], [x0, 49.85], [x1, 50.15], [x1, 49.85]]);
  const paths = [pipe(20, 80), pipe(83, 150), path([[80, 49], [80, 51], [83, 49], [83, 51]], true), path([[100, 80], [106, 80], [106, 86], [100, 86]], true)];
  const texts = [shx('6"', 80.6, 52, 1.1), shx('PT', 102.1, 83.7, 1.1), shx('101', 101.7, 81.2, 1.1), shx('6"-PL-101', 30, 51.5, 1.1)];
  const strs = ['6"', 'PT', '101', '6"-PL-101'];
  let c = '0 0 0 RG 0 0 0 rg 0 w ';
  for (let twice = 0; twice < 2; twice++) c += [...paths, ...texts.flatMap((t) => t.paths)].map(draw).join(' ') + ' ';
  const h = 0.5522847498 * 3;
  const [cx, cy] = [103, 83];
  c += `${n([cx + 3, cy])} m ${n([cx + 3, cy + h])} ${n([cx + h, cy + 3])} ${n([cx, cy + 3])} c ${n([cx - h, cy + 3])} ${n([cx - 3, cy + h])} ${n([cx - 3, cy])} c ${n([cx - 3, cy - h])} ${n([cx - h, cy - 3])} ${n([cx, cy - 3])} c ${n([cx + h, cy - 3])} ${n([cx + 3, cy - h])} ${n([cx + 3, cy])} c S`;
  rawContent(doc, page, c);
  const refs = texts.map((t, i) => {
    const [a, b] = [u(t.rect[0], t.rect[1]), u(t.rect[2], t.rect[3])];
    return doc.context.register(
      doc.context.obj({ Type: 'Annot', Subtype: 'Square', F: 4, Rect: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])], T: PDFHexString.fromText('AutoCAD SHX Text'), Contents: PDFHexString.fromText(strs[i]) }),
    );
  });
  page.node.set(PDFName.of('Annots'), doc.context.obj(refs));
  return doc.save();
}

describe('import and auto-block of an AutoCAD plot', () => {
  const load = async (opts = {}) => {
    const pdfjs = await nodePdfJs();
    const pdf = await openPdfDocument(pdfjs, await plotted());
    const r = await importPageVectors(pdfjs, pdf, { ...DEFAULT_IMPORT_OPTIONS, ...opts });
    await closePdfDocument(pdf);
    return r.entities.map((e, i) => ({ ...e, id: String(i) }) as Entity);
  };

  it('leaves the pipe loose and puts tag and size on the objects', async () => {
    const ents = await load();
    expect(ents.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).sort()).toEqual(['101', '6"', '6"-PL-101', 'PT']);
    expect(ents.some((e) => e.type === 'hatch')).toBe(false);
    const { detections } = detect(ents, { unit: 1 });
    const attrs = (kind: string) => detections.filter((d) => d.kind === kind).map((d) => Object.fromEntries(d.attrs.map((a) => [a.tag, (ents.find((e) => e.id === a.id) as { text: string }).text])));
    expect(attrs('instrument')).toEqual([{ FUNC: 'PT', LOOP: '101' }]);
    expect(attrs('valve')).toEqual([{ SIZE: '6"' }]);
    const owned = new Set(detections.flatMap((d) => d.ids));
    const pipes = ents.filter((e) => e.type === 'line' && Math.abs(e.p1.x - e.p2.x) > 50);
    expect(pipes).toHaveLength(2);
    expect(pipes.some((e) => owned.has(e.id))).toBe(false);
  });

  it('re-imports drawings from before the clean-up exactly as they were', async () => {
    const { cadCleanup: _c, ...old } = DEFAULT_IMPORT_OPTIONS;
    void _c;
    const ents = await load({ ...old, cadCleanup: undefined });
    expect(ents.some((e) => e.type === 'text')).toBe(false);
    expect(ents.some((e) => e.type === 'hatch')).toBe(true);
  });
});
