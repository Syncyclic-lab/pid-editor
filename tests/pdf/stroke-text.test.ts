// Plots without any text: the lettering is drawn with a stroke font or as filled outlines, bubbles are plotted
// in pieces, thick pipes as triangles that are outlined one by one.
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { detect } from '../../src/autoblock/detect';
import { Drawing } from '../../src/core/document';
import type { Entity } from '../../src/core/types';
import { cleanCadPlot } from '../../src/io/pdf/cad-plot';
import { buildDrawingFromPdf, closePdfDocument, importPageVectors, openPdfDocument, readPageLettering } from '../../src/io/pdf/import';
import { DEFAULT_PLOT } from '../../src/io/pdf/layout';
import { DEFAULT_IMPORT_OPTIONS } from '../../src/io/pdf/options';
import { buildPdf } from '../../src/io/pdf/pdf-export';
import { fontData, readStrokeText } from '../../src/io/pdf/stroke-text';
import { runVectorJobInline } from '../../src/io/pdf/vector-job';
import type { VPath } from '../../src/io/pdf/vectorize';
import { rawContent } from './fixtures';
import { nodePdfJs } from './node-pdfjs';

type P = [number, number];
const ink = { color: '#000000', width: 0, dash: null };
const black = { color: '#000000', evenOdd: false };
const sub = (pts: P[], closed = false) => ({ start: { x: pts[0][0], y: pts[0][1] }, segs: pts.slice(1).map(([x, y]) => ({ k: 0 as const, p: { x, y } })), closed });
const path = (pts: P[], closed = false): VPath => ({ subs: [sub(pts, closed)], stroke: ink, fill: null, ocg: null });

/** Strokes (one path each) or filled outlines (one path a letter) of a string with cap height h. */
function write(str: string, x: number, y: number, h: number, o: { font?: string; up?: boolean } = {}): VPath[] {
  const font = o.font ?? 'simplex';
  const data = fontData(font);
  const k = h / 21;
  // plots round to a hundredth of a millimetre or so
  const r = (v: number) => Math.round(v * 80) / 80;
  const at = (u: number, v: number): P => (o.up ? [r(x - v * k), r(y + u * k)] : [r(x + u * k), r(y + v * k)]);
  const out: VPath[] = [];
  let pen = 0;
  for (const ch of str) {
    if (ch === ' ') {
      pen += font === 'outline' ? 8 : 16;
      continue;
    }
    const g = data[ch.charCodeAt(0) - 33];
    const rows = g.strokes.map((s) => Array.from({ length: s.length / 2 }, (_, i) => at(pen + s[2 * i], s[2 * i + 1])));
    if (font === 'outline') out.push({ subs: rows.map((p) => sub(p, true)), stroke: null, fill: black, ocg: null });
    else out.push(...rows.map((p) => path(p)));
    pen += g.adv;
  }
  return out;
}

const ring = (cx: number, cy: number, r: number, n: number, a0 = 0, a1 = 2 * Math.PI): P[] => Array.from({ length: n + 1 }, (_, i) => [cx + r * Math.cos(a0 + ((a1 - a0) * i) / n), cy + r * Math.sin(a0 + ((a1 - a0) * i) / n)]);
const read = (paths: VPath[]) => readStrokeText(paths, 1);

describe('lettering drawn as lines', () => {
  it('reads a stroke font, with spaces and inch marks', () => {
    const r = read([...write('3"-CW-2047-B2', 20, 30, 1.5), ...write('COOLING LOOP No. 58', 20, 40, 2)]);
    expect(r.frags.map((f) => f.text)).toEqual(['3"-CW-2047-B2', 'COOLING LOOP No. 58']);
    expect(r.paths).toEqual([]);
    expect(r.frags[0].p.x).toBeCloseTo(20, 0);
    expect(r.frags[0].p.y).toBeCloseTo(30, 1);
    expect(r.frags[0].fs * 0.7).toBeCloseTo(1.5, 1);
  });

  it('reads filled outlines, and rows that run up the page', () => {
    const r = read([...write('FEED PUMP P-305', 20, 30, 2, { font: 'outline' }), ...write('6"-RW-1183', 90, 30, 1.5, { up: true })]);
    expect(r.frags.map((f) => f.text)).toEqual(['FEED PUMP P-305', '6"-RW-1183']);
    expect(r.frags[1].rot).toBeCloseTo(Math.PI / 2);
    expect(r.frags[1].p.x).toBeCloseTo(90, 1);
  });

  it('keeps the cells of a table apart', () => {
    const cells = write('4 PUMP MOVED', 20, 30, 1.5);
    const rule = path([[21.7, 25], [21.7, 35]]);
    expect(read([...cells, rule]).frags.map((f) => f.text)).toEqual(['4', 'PUMP MOVED']);
    expect(read([...cells, rule]).paths).toEqual([rule]);
  });

  it('leaves symbols alone', () => {
    const symbols = [
      path([[0, 0], [0, 2], [3, 0], [3, 2]], true), // gate valve
      path([[10, 0], [10, 2]]), // flanges
      path([[10.5, 0], [10.5, 2]]),
      path(ring(20, 1, 1, 24)), // rings
      path(ring(23, 1, 1, 24)),
      path([[30, 0], [31, 2]]), // ticks of a pneumatic line
      path([[30.5, 0], [31.5, 2]]),
      path([[40, 1], [60, 1]]),
      path([[50, 1], [50, 9]]),
    ];
    const r = read(symbols);
    expect(r.frags).toEqual([]);
    expect(r.paths).toEqual(symbols);
  });
});

describe('plots of triangles and pieces', () => {
  const tri = (a: P, b: P, c: P, stroke = false): VPath => ({ subs: [sub([a, b, c], true)], stroke: stroke ? ink : null, fill: stroke ? null : black, ocg: null });
  const line = (r: { paths: VPath[] }) => r.paths.map((p) => [p.subs[0].start, ...p.subs[0].segs.map((s) => s.p)].map((q) => [Math.round(q.x), Math.round(q.y)]));

  it('one path for each triangle, each outlined again, is still one thick pipe', () => {
    const v: P[] = [[20, 50.2], [20, 49.8], [80, 50.2], [80, 49.8]];
    const t: [P, P, P][] = [[v[0], v[1], v[2]], [v[1], v[2], v[3]]];
    const r = cleanCadPlot(t.flatMap((x) => [tri(...x), tri(...x, true)]), [], [1, 0, 0, 1, 0, 0], 1, true);
    expect(line(r)).toEqual([[[20, 50], [80, 50]]]);
    expect(r.paths[0].stroke!.width).toBeGreaterThan(0.3);
  });

  it('a bubble plotted as chords in pieces is a circle again', () => {
    const pieces = [0, 1, 2, 3].map((i) => path(ring(30, 30, 3, 8, (i * Math.PI) / 2, ((i + 1) * Math.PI) / 2)));
    const r = cleanCadPlot(pieces, [], [1, 0, 0, 1, 0, 0], 1, true);
    expect(r.paths).toHaveLength(1);
    expect(r.paths[0].subs[0].segs.every((s) => s.k !== 0)).toBe(true);
  });
});

/** A sheet without any text: a pipe through a gate valve with its size, a tagged bubble, a tag up the page. */
async function plotted(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const k = 72 / 25.4;
  const page = doc.addPage([420 * k, 297 * k]);
  const n = (q: { x: number; y: number }) => `${(q.x * k).toFixed(3)} ${(q.y * k).toFixed(3)}`;
  const paths = [
    path([[20, 50], [80, 50]]),
    path([[83, 50], [150, 50]]),
    path([[80, 49], [80, 51], [83, 49], [83, 51]], true),
    ...[0, 1, 2, 3].map((i) => path(ring(103, 83, 4, 8, (i * Math.PI) / 2, ((i + 1) * Math.PI) / 2))),
    ...write('4"', 80.4, 52, 1.5),
    ...write('PT', 101.6, 83.6, 1.5),
    ...write('205', 100.9, 81, 1.5),
    ...write('4"-CW-2047-B2', 30, 51.5, 1.5),
    ...write('COOLING WATER SUPPLY', 200, 20, 3, { font: 'outline' }),
  ];
  const draw = (p: VPath) => p.subs.map((s) => `${n(s.start)} m ${s.segs.map((g) => n(g.p) + ' l').join(' ')}${s.closed ? ' h' : ''}`).join(' ') + (p.fill ? ' f' : ' S');
  rawContent(doc, page, '0 0 0 RG 0 0 0 rg 0 w ' + paths.map(draw).join(' '));
  return doc.save();
}

describe('a sheet without text', () => {
  const texts = (es: readonly unknown[]) => (es as Entity[]).flatMap((e) => (e.type === 'text' ? [e.text] : [])).sort();
  const all = ['205', '4"', '4"-CW-2047-B2', 'COOLING WATER SUPPLY', 'PT'];

  it('gives texts that auto-group makes attributes of', async () => {
    const pdfjs = await nodePdfJs();
    const pdf = await openPdfDocument(pdfjs, await plotted());
    const r = await importPageVectors(pdfjs, pdf, { ...DEFAULT_IMPORT_OPTIONS });
    const { readLettering: _r, ...before } = DEFAULT_IMPORT_OPTIONS;
    void _r;
    const old = await importPageVectors(pdfjs, pdf, before);
    const index = await readPageLettering(pdfjs, pdf, 1, runVectorJobInline);
    await closePdfDocument(pdf);
    expect(texts(r.entities)).toEqual(all);
    const ents = r.entities.map((e, i) => ({ ...e, id: String(i) }) as Entity);
    const str = new Map(ents.map((e) => [e.id, (e as { text?: string }).text]));
    const attrs = (kind: string) => detect(ents, { unit: 1 }).detections.filter((d) => d.kind === kind).map((d) => Object.fromEntries(d.attrs.map((a) => [a.tag, str.get(a.id)])));
    expect(attrs('instrument')).toEqual([{ FUNC: 'PT', LOOP: '205' }]);
    expect(attrs('valve')).toEqual([{ SIZE: '4"' }]);
    // a drawing imported before this keeps its strokes
    expect(texts(old.entities)).toEqual([]);
    expect(index!.map((t) => t.str).sort()).toEqual(all);
    expect(index!.find((t) => t.str === 'PT')!.x).toBeCloseTo(((101.6 + (4 * 1.5) / 21) * 72) / 25.4, 0);
  });

  it('exports over the original page, which keeps its own lettering', async () => {
    const pdfjs = await nodePdfJs();
    const src = await plotted();
    const pdf = await openPdfDocument(pdfjs, src);
    const built = await buildDrawingFromPdf(pdfjs, pdf, src, 'sheet.pdf', { ...DEFAULT_IMPORT_OPTIONS });
    await closePdfDocument(pdf);
    const d = new Drawing();
    d.load(built.json);
    const plot = () => buildPdf({ doc: d, opts: { ...DEFAULT_PLOT, embed: false, overlay: true }, pdfjs });
    expect((await plot()).stats).toMatchObject({ overlay: true, changed: 0, masked: 0 });
    const size = [...d.entities.values()].find((e) => e.type === 'text' && e.text === '4"')!;
    d.tx('edit', () => d.modify(size.id, (e) => void ((e as { text: string }).text = '6"')));
    expect((await plot()).stats).toMatchObject({ overlay: true, changed: 1, masked: 1, warnings: [] });
  });
});
