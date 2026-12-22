// A sheet whose title block is a strip across the whole width, with a column down the right side: the
// strip's top line and the column's side are as long as border lines but are not the border.
import { describe, expect, it } from 'vitest';
import { estimateUnit } from '../../src/autoblock/apply';
import { detect } from '../../src/autoblock/detect';
import type { Entity } from '../../src/core/types';

type P = [number, number];
let n = 0;
const id = () => 'T' + ++n;
const line = (a: P, b: P): Entity => ({ id: id(), type: 'line', layer: '0', p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } }) as any;
const rect = (x0: number, y0: number, x1: number, y1: number): Entity => ({ id: id(), type: 'polyline', layer: '0', closed: true, pts: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] }) as any;
const text = (x: number, y: number, t: string, h = 1.4): Entity => ({ id: id(), type: 'text', layer: '0', p: { x, y }, text: t, height: h, rot: 0, align: 'center', valign: 'middle' }) as any;

const W = 400;
const H = 250;
function sheet(): Entity[] {
  const out: Entity[] = [rect(0, 0, W, H), line([0, 24], [W, 24]), line([330, 24], [330, H]), text(350, 240, 'EQUIPMENT:', 2)];
  // revisions: a heading row (one heading set higher, over a split column) and four rows under it
  for (const x of [190, 200, 240, 250, 260, 270, 280]) out.push(line([x, 0], [x, 24]));
  for (const y of [5, 10, 15, 20]) out.push(line([190, y], [280, y]));
  out.push(line([275, 0], [275, 21]));
  for (const [x, t] of [[195, 'NO.'], [220, 'REVISIONS'], [245, 'BY'], [255, 'CHK.'], [265, 'DATE']] as [number, string][]) out.push(text(x, 21.6, t, 1.2));
  out.push(text(275, 22.9, 'APPR.', 1.2));
  [['0', 'ISSUED FOR USE', 'AB', 'CD', '1/2/03'], ['1', 'ADDED VALVE', 'EF', 'GH', '4/5/06']].forEach((r, i) =>
    r.forEach((t, k) => out.push(text([195, 220, 245, 255, 265][k], 17.5 - 5 * i, t, 1))),
  );
  // signatures: label over value, one of them not filled in; the title and the number to their right
  for (const x of [290, 310]) out.push(line([x, 0], [x, 14]));
  out.push(line([280, 14], [W, 14]), line([280, 7], [W, 7]), line([330, 0], [330, 24]), line([380, 0], [380, 7]));
  out.push(text(285, 12.8, 'DRAWN'), text(285, 9, 'JKL'), text(300, 12.8, 'CHECKED'), text(320, 12.8, 'APPROVED'));
  out.push(text(285, 5.8, 'DATE'), text(285, 2, '7/8/09'), text(300, 5.8, 'DATE'), text(300, 2, '9/9/09'), text(320, 5.8, 'SCALE'), text(320, 2, 'NONE'));
  out.push(text(365, 21, 'PIPING AND INSTRUMENT DIAGRAM', 2.2), text(365, 17, 'COOLING LOOP', 2.2));
  out.push(text(340, 3.5, 'DRAWING NO.'), text(365, 3.5, '100-M-201', 2.2), text(390, 5.8, 'REV.'), text(390, 2, '1'));
  return out;
}

describe('title strip across the sheet', () => {
  const ents = sheet();
  const str = new Map(ents.map((e) => [e.id, (e as { text?: string }).text]));
  const r = detect(ents, { unit: 1 });
  const f = Object.fromEntries((r.frame?.fields ?? []).map((x) => [x.tag, str.get(x.id)]));

  it('takes the outer rectangle as the border, not the lines that divide the sheet', () => {
    expect(r.frame!.inner).toEqual({ minX: 0, minY: 0, maxX: W, maxY: H });
  });

  it('reads the fields, both dates and a title without a label', () => {
    expect(f).toMatchObject({ DRAWN: 'JKL', DATE: '7/8/09', DATE2: '9/9/09', SCALE: 'NONE', DWG_NO: '100-M-201', REV: '1', TITLE1: 'PIPING AND INSTRUMENT DIAGRAM', TITLE2: 'COOLING LOOP' });
  });

  it('a signature that is missing stays an empty field and does not take its neighbour', () => {
    expect(f.CHECKED).toBeUndefined();
    expect(f.APPROVED).toBeUndefined();
    expect(r.frame!.empty.map((e) => e.tag)).toEqual(expect.arrayContaining(['CHECKED', 'APPROVED']));
  });

  it('reads the revision rows and leaves the others ready to fill in', () => {
    expect(f).toMatchObject({ R1_REV: '0', R1_DESC: 'ISSUED FOR USE', R1_BY: 'AB', R1_CHK: 'CD', R1_DATE: '1/2/03', R2_DESC: 'ADDED VALVE' });
    expect(r.frame!.empty.map((e) => e.tag)).toEqual(expect.arrayContaining(['R1_APP', 'R3_REV', 'R4_DATE']));
  });

  it('the learned template gives the same fields on the next sheet', () => {
    const next = sheet();
    const t = detect(next, { unit: 1, template: r.frame!.learned }).frame!;
    expect(t.usedTemplate).toBe(true);
    expect(t.fields.map((x) => x.tag).sort()).toEqual(r.frame!.fields.map((x) => x.tag).sort());
  });
});

describe('title block in steps', () => {
  // the table is an L: low on the left, higher on the right; its column lines run from one part into the next, and
  // the approvals beside the revisions have dates and names of their own
  const ents: Entity[] = [rect(0, 0, W, H), line([180, 30], [W, 30]), line([180, 0], [180, 30]), line([340, 30], [340, 70]), line([340, 70], [W, 70]), line([340, 50], [W, 50])];
  for (const x of [190, 210, 260]) ents.push(line([x, 5], [x, 30]));
  for (const y of [5, 10, 15, 20, 25]) ents.push(line([180, y], [280, y]));
  for (const x of [280, 295, 310]) ents.push(line([x, 0], [x, 30]));
  ents.push(text(185, 7.5, 'NO.'), text(200, 7.5, 'DATE'), text(235, 7.5, 'DESCRIPTION'), text(270, 7.5, 'DRN BY'), text(230, 2.5, 'REVISIONS'));
  ents.push(text(287, 7.5, 'NAME'), text(302, 7.5, 'DATE'), text(295, 2.5, 'APPROVALS'));
  ents.push(text(185, 12.5, '1'), text(200, 12.5, '1/2/03'), text(235, 12.5, 'ISSUED'), text(185, 17.5, '2'), text(200, 17.5, '4/5/06'), text(235, 17.5, 'VALVE ADDED'));
  ents.push(line([310, 10], [W, 10]), line([380, 0], [380, 10]), text(320, 8, 'DRAWING NO.', 1), text(345, 4, '100-M-305', 2.2), text(384, 8, 'REV.', 1), text(390, 4, '2', 2.2), text(355, 20, 'COOLING LOOP', 2.2));
  // process lines in the notch of the L stay out of it
  const pipe = [line([200, 60], [330, 60]), line([200, 60], [200, 120])];
  ents.push(...pipe);
  const str = new Map(ents.map((e) => [e.id, (e as { text?: string }).text]));
  const r = detect(ents, { unit: 1 });
  const f = Object.fromEntries((r.frame?.fields ?? []).map((x) => [x.tag, str.get(x.id)]));

  it('reads its revisions and leaves the drawing in the notch alone', () => {
    expect(f).toMatchObject({ R1_REV: '1', R1_DATE: '1/2/03', R1_DESC: 'ISSUED', R2_REV: '2', R2_DATE: '4/5/06', R2_DESC: 'VALVE ADDED', DWG_NO: '100-M-305', REV: '2' });
    expect(r.frame!.regions.some((b) => b.minX < 200 && b.maxY > 60)).toBe(false);
  });
});

describe('scale of a reopened project', () => {
  it('a PDF drawing saved as a project keeps its scale of 1', () => {
    // small lettering on a full-size sheet: judged by its text the scale would come out below 1
    const entities = sheet();
    const info = { source: 'pdf', props: { 'pdf.page': '1' } } as any;
    const settings = { symbolScale: 1 } as any;
    expect(estimateUnit({ entities, settings, info })).toBe(1);
    expect(estimateUnit({ entities, settings, info: { ...info, source: 'project' } })).toBe(1);
    expect(estimateUnit({ entities, settings, info: { source: 'project' } as any })).toBeLessThan(0.9);
  });
});
