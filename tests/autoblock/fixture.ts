// Synthetic exploded P&ID sheet (paper mm, unit 1): border, title block + revision table, pipes,
// exploded library symbols, an instrument bubble with tag text, a revision cloud and a delta.
import { transformEntity } from '../../src/core/entity-utils';
import { type Vec2, matInsert } from '../../src/core/geom';
import type { Entity } from '../../src/core/types';
import { builtinSymbol } from '../../src/pid/library/symbols';

let n = 0;
const id = () => 'S' + (++n).toString(36);
const line = (x1: number, y1: number, x2: number, y2: number, layer = 'PDF'): Entity => ({ id: id(), type: 'line', layer, p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
const text = (x: number, y: number, s: string, h = 2.5, align: 'left' | 'center' = 'left'): Entity => ({ id: id(), type: 'text', layer: 'PDF-TEXT', p: { x, y }, text: s, height: h, rot: 0, align, valign: 'baseline' });
const rect = (x0: number, y0: number, x1: number, y1: number): Entity => ({
  id: id(),
  type: 'polyline',
  layer: 'PDF',
  pts: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }],
  closed: true,
});

/** Exploded library symbol placed at p (rotation in degrees). */
export function symbol(name: string, p: Vec2, rotDeg = 0, scale = 1): Entity[] {
  const def = builtinSymbol(name)!;
  const m = matInsert(p, scale, scale, (rotDeg * Math.PI) / 180);
  return def.entities.map((e) => ({ ...(transformEntity(e, m) as any), id: id(), layer: 'PDF' }));
}

export function arcCloud(cx: number, cy: number, w: number, h: number, r = 3): Entity[] {
  // scallops along a rectangle: arcs whose ends meet
  const out: Entity[] = [];
  const pts: Vec2[] = [];
  const nx = Math.round(w / (2 * r));
  const ny = Math.round(h / (2 * r));
  const x0 = cx - w / 2;
  const y0 = cy - h / 2;
  for (let i = 0; i < nx; i++) pts.push({ x: x0 + (w * i) / nx, y: y0 });
  for (let i = 0; i < ny; i++) pts.push({ x: x0 + w, y: y0 + (h * i) / ny });
  for (let i = 0; i < nx; i++) pts.push({ x: x0 + w - (w * i) / nx, y: y0 + h });
  for (let i = 0; i < ny; i++) pts.push({ x: x0, y: y0 + h - (h * i) / ny });
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const rr = Math.hypot(b.x - a.x, b.y - a.y) / 2;
    // semicircle bulging outward (to the right of travel for a CCW loop = clockwise arc from b to a)
    const a0 = Math.atan2(b.y - c.y, b.x - c.x);
    out.push({ id: id(), type: 'arc', layer: 'PDF', c, r: rr, a0, a1: a0 + Math.PI });
  }
  return out;
}

export interface Sheet {
  ents: Entity[];
  ids: Record<string, string[]>;
}

export function makeSheet(opts: { dwgNo?: string; title?: string[]; rows?: string[][] } = {}): Sheet {
  n = 0;
  const ids: Record<string, string[]> = {};
  const ents: Entity[] = [];
  const add = (key: string, es: Entity[]) => {
    ids[key] = es.map((e) => e.id);
    ents.push(...es);
  };
  // border: outer trim + inner border
  add('border', [rect(0, 0, 841, 594), rect(10, 10, 831, 584)]);
  // title block (bottom right) with labels and values
  const tb: Entity[] = [
    line(631, 10, 631, 90),
    line(631, 90, 831, 90),
    line(631, 30, 831, 30),
    line(631, 50, 831, 50),
    line(731, 10, 731, 50),
    text(634, 22, 'DWG NO.'),
    text(734, 22, opts.dwgNo ?? 'PID-100-001', 3.5),
    text(634, 42, 'REV'),
    text(734, 42, '2', 3.5),
    text(634, 84, 'TITLE'),
    ...(opts.title ?? ['COOLING WATER', 'SUPPLY SYSTEM']).map((t, i) => text(660, 72 - i * 8, t, 3.5)),
    text(634, 54, 'ACME ENGINEERING'),
  ];
  // revision table above it: header row at the bottom, rows above
  const rt: Entity[] = [line(631, 98, 831, 98), line(651, 90, 651, 140), line(681, 90, 681, 140), line(801, 90, 801, 140), line(631, 140, 831, 140), line(631, 90, 631, 140), line(831, 90, 831, 140)];
  for (const y of [106, 114, 122, 130]) rt.push(line(631, y, 831, y));
  rt.push(text(636, 92, 'REV'), text(654, 92, 'DATE'), text(684, 92, 'DESCRIPTION'), text(804, 92, 'BY'));
  (opts.rows ?? [['1', '2026-01-10', 'ISSUED FOR REVIEW', 'KM']]).forEach((r, i) => {
    const y = 100 + i * 8;
    rt.push(text(636, y, r[0]), text(654, y, r[1]), text(684, y, r[2]), text(804, y, r[3]));
  });
  add('titleblock', [...tb, ...rt]);
  // pipes
  add('pipes', [line(100, 300, 197, 300), line(203, 300, 297, 300), line(303, 300, 450, 300), line(300, 303, 300, 400)]);
  add('gate', symbol('PID_VALVE_GATE', { x: 200, y: 300 }));
  add('globe', symbol('PID_VALVE_GLOBE', { x: 300, y: 300 }, 90));
  const inst = symbol('PID_INST_FIELD', { x: 380, y: 360 });
  inst.push(text(380, 361, 'FT', 2.5, 'center'), text(380, 356, '101', 2.5, 'center'));
  add('inst', inst);
  add('pump', symbol('PID_EQ_PUMP_CENTRIFUGAL', { x: 500, y: 300 }));
  add('cloud', arcCloud(250, 450, 60, 30));
  const tri: Entity = { id: id(), type: 'polyline', layer: 'PDF', pts: [{ x: 290, y: 470 }, { x: 298, y: 470 }, { x: 294, y: 477 }], closed: true };
  add('delta', [tri, text(294, 471.5, '2', 2.5, 'center')]);
  add('loose', [text(120, 310, 'LINE 6"-CW-101')]);
  return { ents, ids };
}
