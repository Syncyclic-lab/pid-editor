// Turns detections into real objects: a block definition + insert per object (attributes from its
// texts), or a native revision-cloud polyline. Each object remembers its source entities and a hash so
// PDF overlay export can still treat an untouched object as original page content.

import type { Drawing } from '../core/document';
import { transformEntity, translateEntity } from '../core/entity-utils';
import { type BBox, type Vec2, TAU, matApply, matMul, matRotate, matTranslate } from '../core/geom';
import type { AttDef, AttribVal, BlockDef, DrawingJSON, Entity, HAlign, InsertEnt, MTextEnt, PidMeta, PolylineEnt, TextEnt, VAlign } from '../core/types';
import { layoutMText } from '../render/flatten';
import { isWorkMark } from '../pha/context';
import { hashString } from '../io/pdf/util';
import { type DetKind, type DetectOpts, type DetectResult, type Detection, detect } from './detect';

export const AB_SRC = 'ab.src';
export const AB_KIND = 'ab.kind';
export const AB_HASH = 'ab.h';
export const AB_DEFHASH = 'ab.dh';
export const AB_MATCH = 'ab.match';

/** Kind of a part of a cut line that no object took: a plain line. */
const PART = 'part';

/** What an object remembers of a source: its id, or for a part of a cut line the part (`id~k/n`). */
const srcId = (e: Entity) => (e.data?.[AB_KIND] === PART && autoUnchanged(e, () => undefined) ? e.data[AB_SRC] : e.id);

/** Ids of the drawn entities an object was made from. */
export const sourcesOf = (e: Entity): string[] => (e.data?.[AB_SRC] ?? '').split(',').filter(Boolean).map((id) => id.replace(/~\d+\/\d+$/, ''));

/** The entities with cut lines replaced by their parts, each marked with where it comes from. */
function withParts<T extends Entity>(ents: T[], splits: DetectResult['splits']): T[] {
  if (!splits.length) return ents;
  const by = new Map(splits.map((s) => [s.id, s.parts]));
  return ents.flatMap((e) => by.get(e.id)?.map((p) => ({ ...p, z: e.z, data: { ...p.data, [AB_KIND]: PART, [AB_SRC]: p.id, [AB_HASH]: autoHash(p) } }) as unknown as T) ?? [e]);
}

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
  const shared = new Map<string, Shared>();
  for (const det of dets) {
    const src = det.ids.map((id) => byId.get(id)).filter(Boolean) as Entity[];
    if (!src.length) continue;
    const layer = majority(src.filter((e) => e.type !== 'text' && e.type !== 'mtext').map((e) => e.layer)) ?? src[0].layer;
    const data: Record<string, string> = { [AB_KIND]: det.kind, [AB_SRC]: src.map(srcId).join(',') };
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

    if (det.kind === 'line' && det.line) {
      const first = src[0];
      const pl: PolylineEnt = { id: '', type: 'polyline', layer: first.layer, pts: det.line.pts, closed: false, linetype: det.line.linetype, ltscale: det.line.ltscale };
      for (const k of ['color', 'lineweight'] as const) if (first[k] !== undefined) (pl as any)[k] = first[k];
      pl.data = data;
      pl.data[AB_HASH] = autoHash(pl);
      objects.push({ det, entity: pl });
      continue;
    }

    const q = unit * 0.01;
    const gb = det.gbox ?? det.box;
    const center = { x: (gb.minX + gb.maxX) / 2, y: (gb.minY + gb.maxY) / 2 };
    const attrIds = new Map<string, { tag: string; line?: number }[]>();
    for (const a of det.attrs) {
      let l = attrIds.get(a.id);
      if (!l) attrIds.set(a.id, (l = []));
      l.push(a);
    }
    const attrTexts: { tag: string; a: TextAttr }[] = [];
    const geom: Entity[] = [];
    for (const e of src) {
      const tags = attrIds.get(e.id);
      if (tags && (e.type === 'text' || e.type === 'mtext')) for (const { tag, line } of tags) attrTexts.push({ tag, a: textAttr(e, line) });
      else geom.push(e);
    }
    const tags = [...attrTexts.map((x) => x.tag), ...(det.empty ?? []).map((x) => x.tag)].sort().join(',');

    // the same shape again (turned by a quarter turn or not): one definition, inserted once more
    const share = det.kind !== 'frame' && geom.length > 0;
    let reuse: { sh: Shared; rot: number } | null = null;
    if (share) {
      for (let k = 0; k < 4 && !reuse; k++) {
        const sh = shared.get(shapeKey(geom, center, (-k * Math.PI) / 2, unit) + '|' + tags);
        if (sh) reuse = { sh, rot: (k * Math.PI) / 2 };
      }
    }
    // insert point and the rotation from the definition into place
    const rot = reuse?.rot ?? 0;
    const p = reuse
      ? (() => {
          const off = matApply(matRotate(rot), { x: reuse.sh.center.x - reuse.sh.base.x, y: reuse.sh.center.y - reuse.sh.base.y });
          return { x: center.x - off.x, y: center.y - off.y };
        })()
      : { x: round(center.x, q), y: round(center.y, q) };
    const toLocal = matMul(matRotate(-rot), matTranslate(-p.x, -p.y));
    const attdefs: AttDef[] = [];
    const attribs: AttribVal[] = [];
    for (const { tag, a } of attrTexts) {
      const lp = matApply(toLocal, a.p);
      attdefs.push({ tag, prompt: tag, value: a.value, p: lp, height: a.height, rot: a.rot - rot, align: a.align, valign: a.valign });
      const av: AttribVal = { tag, value: a.value, p: lp, height: a.height, rot: a.rot - rot, align: a.align, valign: a.valign };
      if (a.widthFactor && a.widthFactor !== 1) av.widthFactor = a.widthFactor;
      attribs.push(av);
    }
    for (const em of det.empty ?? []) {
      const lp = matApply(toLocal, em.p);
      attdefs.push({ tag: em.tag, prompt: em.tag, value: '', p: lp, height: em.height, rot: -rot, align: em.align, valign: 'middle' });
      attribs.push({ tag: em.tag, value: '', p: lp, height: em.height, rot: -rot, align: em.align, valign: 'middle' });
    }

    let def: BlockDef | undefined;
    let name: string;
    if (reuse) {
      name = reuse.sh.def.name;
    } else {
      const entities: Entity[] = [];
      let i = 0;
      for (const e of geom) {
        const c: any = translateEntity(e, { x: -p.x, y: -p.y });
        c.id = 'e' + ++i;
        delete c.z;
        delete c.data;
        entities.push(c);
      }
      name = nextName(det.name);
      def = { name, base: { x: 0, y: 0 }, entities, attdefs, auto: true };
      if (det.description) def.description = det.description;
      def.category = det.category ?? (det.kind === 'frame' ? 'Sheets' : `Auto: ${det.kind[0].toUpperCase()}${det.kind.slice(1)}`);
      if (det.pid) def.pid = det.pid;
      if (share) shared.set(shapeKey(geom, center, 0, unit) + '|' + tags, { def, center, base: p });
    }
    const ins: InsertEnt = { id: '', type: 'insert', layer, block: name, p, sx: 1, sy: 1, rot, attribs, data };
    // connection points of the object in the definition's own coordinates (snap, line lists, HEAL)
    const own = def ?? reuse!.sh.def;
    if (det.ports?.length) {
      const pid: PidMeta = (own.pid = { ...(own.pid ?? { kind: 'other' as const }) });
      const ports = (pid.ports = [...(pid.ports ?? [])]);
      for (const w of det.ports) {
        const lp = matApply(toLocal, w);
        if (!ports.some((o) => Math.hypot(o.x - lp.x, o.y - lp.y) <= 0.4 * unit)) ports.push(lp);
      }
    }
    data[AB_DEFHASH] = defHash(def ?? reuse!.sh.def);
    data[AB_HASH] = autoHash(ins);
    objects.push({ det, entity: ins, block: def });
  }
  return { objects, counts };
}

interface Shared {
  def: BlockDef;
  /** Centre of the first object's geometry and its insert point (world). */
  center: Vec2;
  base: Vec2;
}

/**
 * Key of a shape: its geometry about its own centre, turned by `rot`, rounded to 0.02 paper mm and
 * listed in a fixed order, so the same symbol drawn twice gets the same key.
 */
function shapeKey(geom: Entity[], center: Vec2, rot: number, unit: number): string {
  const m = matMul(matRotate(rot), matTranslate(-center.x, -center.y));
  const eps = 0.02 * unit;
  const ang = (v: number) => Math.round((((v % TAU) + TAU) % TAU) * 1000) % Math.round(TAU * 1000);
  const parts = geom.map((e) => {
    const t: any = transformEntity(e, m);
    delete t.id;
    delete t.z;
    delete t.data;
    return JSON.stringify(t, (k, v) => (typeof v === 'number' ? (k === 'a0' || k === 'a1' || k === 'rot' ? ang(v) : Math.round(v / eps)) : v));
  });
  return hashString(parts.sort().join(';'));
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
  line: ['dashed or signal line', 'dashed or signal lines'],
  symbol: ['other symbol', 'other symbols'],
};

export function summaryText(c: Counts): string {
  const parts = (Object.keys(LABELS) as DetKind[]).filter((k) => c[k]).map((k) => `${c[k]} ${LABELS[k][c[k] === 1 ? 0 : 1]}`);
  return parts.length ? parts.join(', ') : 'nothing found';
}

/** The offer after an upload: what would become objects, the kinds people look for first. */
export function offerLine(c: Counts): string {
  const main = (['valve', 'instrument', 'equipment'] as DetKind[]).filter((k) => c[k]);
  const named = main.map((k) => `${c[k]} ${LABELS[k][c[k] === 1 ? 0 : 1]}`);
  const what = named.length ? named.join(', ').replace(/, ([^,]*)$/, ' and $1') : summaryText(c);
  return `Turn ${what} into symbols you can pick, move and tag?`;
}

/** Drawings whose dashed and signal lines were put together already: what is loose now was taken apart on purpose. */
const LINES_DONE = 'ab.lines';

/**
 * Put the dashed and signal lines of a PDF sheet together, and nothing else, so that they can be edited as
 * lines without auto-blocking the sheet. Done once per drawing. Returns a new JSON.
 */
export function joinSheetLines(json: DrawingJSON, unit: number, res?: DetectResult): DrawingJSON {
  if (json.info?.props?.[LINES_DONE]) return json;
  // (the border, tables and clouds are looked for too: their strokes are no lines)
  const found = res ?? detect(json.entities ?? [], { unit, layers: json.layers ?? [], linesOnly: true });
  const { json: out } = applyDetections(
    json,
    { ...found, detections: found.detections.filter((d) => d.kind === 'line') },
    unit,
  );
  return { ...out, info: { ...out.info, props: { ...out.info?.props, [LINES_DONE]: '1' } } };
}

/** Auto-block a drawing JSON (on import). Returns a new JSON; the input is not modified. */
export function autoBlockJson(json: DrawingJSON, o: AutoBlockOpts): { json: DrawingJSON; summary: AutoBlockSummary } {
  const ents = (json.entities ?? []).filter((e) => !o.only || o.only.has(e.id));
  const res = detect(ents, { ...o, layers: json.layers ?? [] });
  const { json: out, counts, total } = applyDetections(json, res, o.unit);
  return { json: out, summary: { counts, total, text: summaryText(counts), learned: res.frame?.learned } };
}

function applyDetections(json: DrawingJSON, res: DetectResult, unit: number): { json: DrawingJSON; counts: Counts; total: number } {
  const all = withParts(json.entities ?? [], res.splits);
  const byId = new Map(all.map((e) => [e.id, e]));
  const names = new Set((json.blocks ?? []).map((b) => b.name));
  const built = buildObjects(res.detections, byId, names, unit);
  const total = built.objects.length;
  if (!total) return { json, counts: built.counts, total };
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
  const loose = new Set(res.splits.flatMap((s) => s.parts.map((p) => p.id)));
  for (const e of all) {
    const rep = firstOf.get(e.id);
    if (rep) entities.push(rep);
    if (!drop.has(e.id)) entities.push(loose.has(e.id) ? { ...e, id: newId() } : e);
  }
  const blocks = [...(json.blocks ?? []), ...built.objects.filter((ob) => ob.block).map((ob) => ob.block!)];
  return { json: { ...json, entities, blocks, nextId: next }, counts: built.counts, total };
}

/** Auto-block the live drawing as one undoable step. */
export function autoBlockDoc(doc: Drawing, o: AutoBlockOpts): AutoBlockSummary {
  const ents = doc.sorted().filter((e) => !isWorkMark(e) && (!o.only || o.only.has(e.id)));
  const res = detect(ents, { ...o, layers: doc.layers });
  const byId = new Map(withParts(ents, res.splits).map((e) => [e.id, e]));
  const built = buildObjects(res.detections, byId, new Set(doc.blocks.keys()), o.unit);
  const summary: AutoBlockSummary = { counts: built.counts, total: built.objects.length, text: summaryText(built.counts), learned: res.frame?.learned };
  if (!built.objects.length) return summary;
  const whole = new Set(ents.map((e) => e.id));
  doc.tx('Auto-group', () => {
    doc.removeMany(res.splits.map((s) => s.id));
    const taken = new Set(built.objects.flatMap((ob) => ob.det.ids));
    for (const p of res.splits.flatMap((s) => s.parts)) if (!taken.has(p.id)) doc.add({ ...(byId.get(p.id) as any), id: undefined });
    for (const ob of built.objects) {
      const src = ob.det.ids.map((id) => byId.get(id)).filter(Boolean) as Entity[];
      if (!src.length) continue;
      // the object keeps the drawing order of its lowest source
      const z = Math.min(...src.map((e) => e.z ?? 0));
      if (ob.block) doc.setBlock(ob.block);
      doc.removeMany(src.map((e) => e.id).filter((id) => whole.has(id)));
      doc.add({ ...(ob.entity as any), id: undefined, z });
    }
  });
  return summary;
}

/** Units per paper millimetre for a drawing: PDF imports know it; CAD files are judged by text height. */
export function estimateUnit(json: Pick<DrawingJSON, 'entities' | 'settings' | 'info'>): number {
  const f = json.settings?.symbolScale || 1;
  // (a saved project no longer says source 'pdf', but keeps the page it came from)
  if (json.info?.source === 'pdf' || json.info?.props?.['pdf.page']) return f;
  const ents = json.entities ?? [];
  const hs = ents.filter((e) => e.type === 'text' || e.type === 'mtext').map((e) => (e as TextEnt).height).filter((h) => h > 0);
  // the sheet's size: a P&ID sheet is A4..A0 / ANSI A..E, roughly 200..1200 mm across
  let ext = 0;
  {
    const xs: number[] = [];
    const ys: number[] = [];
    for (const e of ents) {
      const ps = e.type === 'line' ? [e.p1, e.p2] : e.type === 'polyline' ? e.pts : e.type === 'circle' || e.type === 'arc' ? [e.c] : e.type === 'text' || e.type === 'mtext' ? [e.p] : [];
      for (const p of ps) (xs.push(p.x), ys.push(p.y));
    }
    if (xs.length >= 10) {
      // ignore far-off strays: the 1st..99th percentile extent
      const span = (a: number[]) => {
        a.sort((x, y) => x - y);
        return a[Math.floor(a.length * 0.99)] - a[Math.floor(a.length * 0.01)];
      };
      ext = Math.max(span(xs), span(ys));
    }
  }
  const fits = (u: number) => !ext || (ext / u >= 150 && ext / u <= 1300);
  if (hs.length >= 5) {
    hs.sort((a, b) => a - b);
    const med = hs[Math.floor(hs.length / 2)];
    // text is 1.8..3.5 mm on paper: the guess that also gives a sheet-sized drawing
    for (const mm of [2.5, 3, 2, 3.5, 1.8]) if (fits(med / mm)) return med / mm;
    // far off any sheet size (odd text heights, a stray scale): judge by the extents as an A1 sheet
    const s = ext / (med / 2.5);
    if (ext && (s < 75 || s > 2600)) return ext / 841;
    return med / 2.5;
  }
  return f;
}

export type { BBox };
