// Turns detections into real objects: one block definition + insert per object (attributes from its
// texts), or a native revision-cloud polyline. Each object remembers its source entities and a hash so
// PDF overlay export can still treat an untouched object as original page content.

import type { Drawing } from '../core/document';
import { translateEntity } from '../core/entity-utils';
import type { BBox, Vec2 } from '../core/geom';
import type { AttDef, AttribVal, BlockDef, DrawingJSON, Entity, HAlign, InsertEnt, MTextEnt, PolylineEnt, TextEnt, VAlign } from '../core/types';
import { layoutMText } from '../render/flatten';
import { hashString } from '../io/pdf/util';
import { type DetKind, type Detection, detect, type DetectOpts } from './detect';

export const AB_SRC = 'ab.src';
export const AB_KIND = 'ab.kind';
export const AB_HASH = 'ab.h';
export const AB_DEFHASH = 'ab.dh';
export const AB_MATCH = 'ab.match';

interface TextAttr {
  value: string;
  p: Vec2;
  height: number;
  rot: number;
  align: HAlign;
  valign: VAlign;
  widthFactor?: number;
}

/**
 * Attribute placement for a text, or one line of it: an mtext (or a text with line breaks) is laid
 * out line by line so each line keeps its place on the sheet.
 */
export function textAttr(e: TextEnt | MTextEnt, line?: number): TextAttr {
  if (e.type === 'text') {
    const lines = e.text.split(/\r?\n/);
    if (line === undefined || lines.length < 2) return { value: line === undefined ? e.text : (lines[line] ?? '').trim(), p: e.p, height: e.height, rot: e.rot, align: e.align, valign: e.valign, widthFactor: e.widthFactor };
    // a single-line text never wraps: step down one line pitch per line below the first
    const lh = e.height * (5 / 3);
    const d = line * lh;
    const p = { x: e.p.x + d * Math.sin(e.rot), y: e.p.y - d * Math.cos(e.rot) };
    return { value: lines[line].trim(), p, height: e.height, rot: e.rot, align: e.align, valign: e.valign, widthFactor: e.widthFactor };
  }
  const laid = layoutMText(e);
  if (line === undefined) {
    // the whole mtext as one value at its first line
    const first = laid[0] ?? { p: e.p, align: 'left' as HAlign };
    return { value: e.text.replace(/\s*\r?\n\s*/g, ' ').trim(), p: first.p, height: e.height, rot: e.rot, align: first.align, valign: 'baseline' };
  }
  const l = laid[Math.min(line, laid.length - 1)] ?? { p: e.p, text: '', align: 'left' as HAlign };
  return { value: (e.text.split(/\r?\n/)[line] ?? l.text).trim(), p: l.p, height: e.height, rot: e.rot, align: l.align, valign: 'baseline' };
}

/** Hash of an entity's geometry and properties (not its id, draw order or data). */
export function autoHash(e: Entity): string {
  const { id: _i, z: _z, data: _d, ...rest } = e as any;
  void _i;
  void _z;
  void _d;
  return hashString(JSON.stringify(rest));
}

export function defHash(def: BlockDef | undefined): string {
  return def ? hashString(JSON.stringify({ e: def.entities, a: def.attdefs })) : '';
}

/** An auto object that still looks exactly as it was created (its source can stand for it). */
export function autoUnchanged(e: Entity, getBlock: (n: string) => BlockDef | undefined): boolean {
  const d = e.data;
  if (!d?.[AB_SRC] || !d[AB_HASH]) return false;
  if (d[AB_HASH] !== autoHash(e)) return false;
  return e.type !== 'insert' || d[AB_DEFHASH] === defHash(getBlock(e.block));
}

export type Counts = Partial<Record<DetKind, number>>;

export interface Built {
  /** Source id -> the object that replaces it (only the first source id maps to it). */
  objects: { det: Detection; entity: Entity; block?: BlockDef }[];
  counts: Counts;
}

const round = (n: number, q: number) => Math.round(n / q) * q;

function majority<T>(xs: T[]): T | undefined {
  const m = new Map<T, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  let best: T | undefined;
  let n = -1;
  for (const [k, v] of m) if (v > n) ((best = k), (n = v));
  return best;
}

/** Build the objects for detections (no ids assigned yet). */
export function buildObjects(dets: Detection[], byId: Map<string, Entity>, usedNames: Set<string>, unit: number): Built {
  const objects: Built['objects'] = [];
  const counts: Counts = {};
  const up = new Set([...usedNames].map((s) => s.toUpperCase()));
  const nextName = (stem: string) => {
    const base = stem.replace(/[<>/\\":;?*|,=`]/g, ' ').replace(/\s+/g, ' ').trim() || 'OBJECT';
    let n = 1;
    while (up.has(`${base}-${n}`.toUpperCase())) n++;
    const name = `${base}-${n}`;
    usedNames.add(name);
    up.add(name.toUpperCase());
    return name;
  };
  for (const det of dets) {
    const src = det.ids.map((id) => byId.get(id)).filter(Boolean) as Entity[];
    if (!src.length) continue;
    const layer = majority(src.filter((e) => e.type !== 'text' && e.type !== 'mtext').map((e) => e.layer)) ?? src[0].layer;
    const data: Record<string, string> = { [AB_KIND]: det.kind, [AB_SRC]: src.map((e) => e.id).join(',') };
    if (det.match) data[AB_MATCH] = det.match;
    counts[det.kind] = (counts[det.kind] ?? 0) + 1;

    if (det.kind === 'cloud' && det.cloud) {
      const first = src[0];
      const pl: PolylineEnt = { id: '', type: 'polyline', layer: first.layer, pts: det.cloud.pts, bulges: det.cloud.bulges, closed: true, cloud: true };
      for (const k of ['color', 'linetype', 'lineweight', 'ltscale'] as const) if (first[k] !== undefined) (pl as any)[k] = first[k];
      pl.data = data;
      pl.data[AB_HASH] = autoHash(pl);
      objects.push({ det, entity: pl });
      continue;
    }

    const q = unit * 0.01;
    const base = { x: round((det.box.minX + det.box.maxX) / 2, q), y: round((det.box.minY + det.box.maxY) / 2, q) };
    const attrIds = new Map<string, { tag: string; line?: number }[]>();
    for (const a of det.attrs) {
      let l = attrIds.get(a.id);
      if (!l) attrIds.set(a.id, (l = []));
      l.push(a);
    }
    const entities: Entity[] = [];
    const attdefs: AttDef[] = [];
    const attribs: AttribVal[] = [];
    let i = 0;
    for (const e of src) {
      const tags = attrIds.get(e.id);
      if (tags && (e.type === 'text' || e.type === 'mtext')) {
        for (const { tag, line } of tags) {
          const a = textAttr(e, line);
          const p = { x: a.p.x - base.x, y: a.p.y - base.y };
          attdefs.push({ tag, prompt: tag, value: a.value, p, height: a.height, rot: a.rot, align: a.align, valign: a.valign });
          const av: AttribVal = { tag, value: a.value, p, height: a.height, rot: a.rot, align: a.align, valign: a.valign };
          if (a.widthFactor && a.widthFactor !== 1) av.widthFactor = a.widthFactor;
          attribs.push(av);
        }
        continue;
      }
      const c: any = translateEntity(e, { x: -base.x, y: -base.y });
      c.id = 'e' + ++i;
      delete c.z;
      delete c.data;
      entities.push(c);
    }
    for (const em of det.empty ?? []) {
      const p = { x: em.p.x - base.x, y: em.p.y - base.y };
      attdefs.push({ tag: em.tag, prompt: em.tag, value: '', p, height: em.height, rot: 0, align: em.align, valign: 'middle' });
      attribs.push({ tag: em.tag, value: '', p, height: em.height, rot: 0, align: em.align, valign: 'middle' });
    }
    const name = nextName(det.name);
    const def: BlockDef = { name, base: { x: 0, y: 0 }, entities, attdefs, auto: true };
    if (det.description) def.description = det.description;
    def.category = det.category ?? (det.kind === 'frame' ? 'Sheets' : `Auto: ${det.kind[0].toUpperCase()}${det.kind.slice(1)}`);
    if (det.pid) def.pid = det.pid;
    const ins: InsertEnt = { id: '', type: 'insert', layer, block: name, p: base, sx: 1, sy: 1, rot: 0, attribs, data };
    data[AB_DEFHASH] = defHash(def);
    data[AB_HASH] = autoHash(ins);
    objects.push({ det, entity: ins, block: def });
  }
  return { objects, counts };
}

export interface AutoBlockOpts extends Omit<DetectOpts, 'layers'> {
  /** Only these entity ids are considered (a selection). */
  only?: Set<string>;
}

export interface AutoBlockSummary {
  counts: Counts;
  total: number;
  text: string;
  /** Template learned from this drawing's frame, if one was found. */
  learned?: import('./frame').FrameTemplate;
}

const LABELS: Record<DetKind, [string, string]> = {
  frame: ['title block', 'title blocks'],
  cloud: ['revision cloud', 'revision clouds'],
  delta: ['revision delta', 'revision deltas'],
  equipment: ['equipment item', 'equipment items'],
  valve: ['valve', 'valves'],
  instrument: ['instrument', 'instruments'],
  symbol: ['other symbol', 'other symbols'],
};

export function summaryText(c: Counts): string {
  const parts = (Object.keys(LABELS) as DetKind[]).filter((k) => c[k]).map((k) => `${c[k]} ${LABELS[k][c[k] === 1 ? 0 : 1]}`);
  return parts.length ? parts.join(', ') : 'nothing found';
}

/** Auto-block a drawing JSON (on import). Returns a new JSON; the input is not modified. */
export function autoBlockJson(json: DrawingJSON, o: AutoBlockOpts): { json: DrawingJSON; summary: AutoBlockSummary } {
  const ents = (json.entities ?? []).filter((e) => !o.only || o.only.has(e.id));
  const res = detect(ents, { ...o, layers: json.layers ?? [] });
  const byId = new Map((json.entities ?? []).map((e) => [e.id, e]));
  const names = new Set((json.blocks ?? []).map((b) => b.name));
  const built = buildObjects(res.detections, byId, names, o.unit);
  const total = built.objects.length;
  const summary: AutoBlockSummary = { counts: built.counts, total, text: summaryText(built.counts), learned: res.frame?.learned };
  if (!total) return { json, summary };
  const ids = new Set((json.entities ?? []).map((e) => e.id));
  let next = json.nextId ?? 1;
  const newId = () => {
    let id: string;
    do id = (next++).toString(36).toUpperCase();
    while (ids.has(id));
    ids.add(id);
    return id;
  };
  const firstOf = new Map<string, Entity>();
  const drop = new Set<string>();
  for (const ob of built.objects) {
    ob.entity.id = newId();
    const src = ob.det.ids.filter((id) => byId.has(id));
    firstOf.set(src[0], ob.entity);
    for (const id of src) drop.add(id);
  }
  const entities: Entity[] = [];
  for (const e of json.entities ?? []) {
    const rep = firstOf.get(e.id);
    if (rep) entities.push(rep);
    if (!drop.has(e.id)) entities.push(e);
  }
  const blocks = [...(json.blocks ?? []), ...built.objects.filter((ob) => ob.block).map((ob) => ob.block!)];
  return { json: { ...json, entities, blocks, nextId: next }, summary };
}

/** Auto-block the live drawing as one undoable step. */
export function autoBlockDoc(doc: Drawing, o: AutoBlockOpts): AutoBlockSummary {
  const ents = doc.sorted().filter((e) => !o.only || o.only.has(e.id));
  const res = detect(ents, { ...o, layers: doc.layers });
  const byId = new Map(ents.map((e) => [e.id, e]));
  const built = buildObjects(res.detections, byId, new Set(doc.blocks.keys()), o.unit);
  const summary: AutoBlockSummary = { counts: built.counts, total: built.objects.length, text: summaryText(built.counts), learned: res.frame?.learned };
  if (!built.objects.length) return summary;
  doc.tx('Auto-block', () => {
    for (const ob of built.objects) {
      const src = ob.det.ids.map((id) => byId.get(id)).filter(Boolean) as Entity[];
      if (!src.length) continue;
      // the object keeps the drawing order of its lowest source
      const z = Math.min(...src.map((e) => e.z ?? 0));
      if (ob.block) doc.setBlock(ob.block);
      doc.removeMany(src.map((e) => e.id));
      doc.add({ ...(ob.entity as any), id: undefined, z });
    }
  });
  return summary;
}

/** Units per paper millimetre for a drawing: PDF imports know it; CAD files are judged by text height. */
export function estimateUnit(json: Pick<DrawingJSON, 'entities' | 'settings' | 'info'>): number {
  const f = json.settings?.symbolScale || 1;
  if (json.info?.source === 'pdf') return f;
  const hs = (json.entities ?? []).filter((e) => e.type === 'text' || e.type === 'mtext').map((e) => (e as TextEnt).height).filter((h) => h > 0);
  if (hs.length < 5) return f;
  hs.sort((a, b) => a - b);
  return hs[Math.floor(hs.length / 2)] / 2.5;
}

export type { BBox };
