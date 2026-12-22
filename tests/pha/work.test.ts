import { describe, expect, it } from 'vitest';
import { autoBlockDoc } from '../../src/autoblock/apply';
import { Drawing } from '../../src/core/document';
import type { Entity, MTextEnt } from '../../src/core/types';
import { exportDxf } from '../../src/io/cad/dxf-export';
import { closePdfDocument, openPdfDocument, readPidxAttachment } from '../../src/io/pdf/import';
import { DEFAULT_PLOT, defaultPrimsOf, plotEntities, plotExtents } from '../../src/io/pdf/layout';
import { buildPdf } from '../../src/io/pdf/pdf-export';
import { DEFAULT_SVG, buildSvg } from '../../src/io/pdf/svg-export';
import { WORK_LAYER, ensureLayer, groupEntities, isWorkMark } from '../../src/pha/context';
import { checkbox, isDone, memo, moveWorkGrip, toggleCheck, workGrips } from '../../src/pha/work';
import { nodePdfJs } from '../pdf/node-pdfjs';

function sheet() {
  const d = new Drawing();
  d.tx('setup', () => {
    d.add({ type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } });
    d.add({ type: 'text', layer: '0', p: { x: 0, y: 10 }, text: 'P-101', height: 5, rot: 0, align: 'left', valign: 'baseline' });
    ensureLayer(d, WORK_LAYER);
    for (const e of checkbox({ x: 500, y: 500 }, 5)) d.add(e);
    for (const e of memo({ p: { x: 600, y: 600 }, text: 'ASK OPERATIONS', height: 3, rot: 0, width: 0, attach: 1 }, 1)) d.add(e);
  });
  return d;
}
const marks = (d: Drawing) => [...d.entities.values()].filter(isWorkMark);
const checkId = (d: Drawing) => marks(d).find((e) => e.data!['pha.kind'] === 'check')!.data!['pha.id'];

describe('working checkboxes', () => {
  it('ticks and unticks in one undo step each, and keeps the state in the file', () => {
    const d = sheet();
    const id = checkId(d);
    const parts = () => groupEntities(d, 'pha.id', id);
    const before = JSON.stringify(parts());
    toggleCheck(d, id);
    expect(parts().map(isDone)).toEqual([true, true, true]);
    const again = new Drawing();
    again.load(JSON.parse(JSON.stringify(d.toJSON())));
    expect(groupEntities(again, 'pha.id', id).every(isDone)).toBe(true);
    toggleCheck(again, id);
    expect(groupEntities(again, 'pha.id', id)).toHaveLength(2);
    d.undo();
    expect(JSON.stringify(parts())).toBe(before);
  });

  it('resizes from a corner with its tick, and a note with its box', () => {
    const d = sheet();
    toggleCheck(d, checkId(d));
    const parts = groupEntities(d, 'pha.id', checkId(d));
    const box = parts.find((e) => e.type === 'polyline' && e.closed)!;
    const [a, , c] = workGrips(box);
    const next = moveWorkGrip(parts, box, 2, { x: c.x + (c.x - a.x), y: c.y + (c.y - a.y) }, 1);
    const big = next.find((e) => e.id === box.id) as Extract<Entity, { type: 'polyline' }>;
    expect(big.pts[0]).toEqual(a);
    expect(Math.abs(big.pts[2].x - big.pts[0].x)).toBeCloseTo(10);
    expect(next).toHaveLength(3);

    const note = marks(d).filter((e) => e.data!['pha.kind'] === 'memo');
    const text = note.find((e) => e.type === 'mtext') as MTextEnt;
    const g = workGrips(text);
    const out = moveWorkGrip(note, text, 1, { x: g[1].x + (g[1].x - g[3].x), y: g[1].y + (g[1].y - g[3].y) }, 1);
    const t = out.find((e) => e.type === 'mtext') as MTextEnt;
    expect(t.height).toBeCloseTo(6);
    expect((out.find((e) => e.type === 'polyline') as any).pts).toEqual(workGrips(t));
  });
});

describe('working marks stay out of the drawing', () => {
  it('are not plotted, even when layer settings are ignored', () => {
    const d = sheet();
    for (const honour of [true, false]) {
      expect(plotEntities(d, honour).some(isWorkMark)).toBe(false);
      expect(plotExtents(d, defaultPrimsOf(d), honour).maxX).toBeLessThan(101);
      expect(plotEntities(d, honour, true).filter(isWorkMark)).toHaveLength(5);
    }
    d.setLayer({ ...d.layers.get(WORK_LAYER)!, plot: true });
    expect(plotEntities(d).some(isWorkMark)).toBe(false);
  });

  it('are left out of SVG and DXF unless asked for', () => {
    const d = sheet();
    expect(buildSvg(d, DEFAULT_SVG).svg).not.toContain('ASK OPERATIONS');
    expect(buildSvg(d, { ...DEFAULT_SVG, workMarks: true }).svg).toContain('ASK OPERATIONS');
    for (const version of ['R12', 'R2000', 'R2004'] as const) {
      const text = exportDxf(d, { version }).text;
      expect(text).toContain('P-101');
      expect(text).not.toMatch(/ASK OPERATIONS|PHA-WORK/);
    }
    expect(exportDxf(d, { workMarks: true }).text).toContain('ASK OPERATIONS');
    expect(marks(d)).toHaveLength(5);
  });

  it('are left out of the PDF page and of its editable copy, each unless asked for', async () => {
    const pdfjs = await nodePdfJs();
    const look = async (workMarks?: 'none' | 'copy' | 'print') => {
      const r = await buildPdf({ doc: sheet(), opts: { ...DEFAULT_PLOT, embed: true, overlay: false, workMarks } });
      const pdf = await openPdfDocument(pdfjs, r.bytes);
      const page = ((await (await pdf.getPage(1)).getTextContent()) as any).items.map((i: any) => i.str).join(' ');
      const copy = (await readPidxAttachment(pdf))!;
      await closePdfDocument(pdf);
      expect(page).toContain('P-101');
      return [page.includes('ASK OPERATIONS'), JSON.stringify(copy).includes('ASK OPERATIONS')];
    };
    expect(await look()).toEqual([false, false]);
    expect(await look('none')).toEqual([false, false]);
    expect(await look('copy')).toEqual([false, true]);
    expect(await look('print')).toEqual([true, true]);
  });

  it('are not taken into groups by auto-group', () => {
    const d = sheet();
    const before = JSON.stringify(marks(d));
    autoBlockDoc(d, { unit: 1 } as any);
    expect(JSON.stringify(marks(d))).toBe(before);
  });
});
