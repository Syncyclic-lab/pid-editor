// Pure (DOM-free) logic for the symbol library: pipe alignment, attribute layout,
// auto-numbering, explode/preview transforms, purge analysis, block creation,
// attribute sync and library (de)serialisation. Unit-tested in tests/pid-library.

import type { Drawing } from '../../core/document';
import { toCurves, transformEntity } from '../../core/entity-utils';
import {
  type BBox,
  type Mat,
  type Vec2,
  TAU,
  angleOf,
  arcPoints,
  bboxAdd,
  bboxEmpty,
  bboxIsEmpty,
  closestOnSeg,
  dist,
  matApply,
  matApplyVec,
  matInsert,
  matInvert,
  matScaleFactor,
  matTranslate,
} from '../../core/geom';
import type { AttDef, AttribVal, BlockDef, Entity, HAlign, InsertEnt, NewEntity, PidKind, PidMeta, TagStyle, TextEnt, VAlign } from '../../core/types';
import { formatTag, isAssignedTag, parseTag as parseTagEnd } from '../smart/data';
import { readableRotation } from '../../render/flatten';

// ------------------------------------------------------------------ geometry

/** Block-local bounding box of a definition's geometry (text, attributes and nested inserts ignored). */
export function geometryBBox(def: BlockDef): BBox {
  const b = bboxEmpty();
  for (const e of def.entities) addEntityBox(b, e);
  return b;
}

function addEntityBox(b: BBox, e: Entity) {
  switch (e.type) {
    case 'line':
      bboxAdd(b, e.p1);
      bboxAdd(b, e.p2);
      break;
    case 'polyline':
      for (const p of e.pts) bboxAdd(b, p);
      break;
    case 'circle':
      bboxAdd(b, { x: e.c.x - e.r, y: e.c.y - e.r });
      bboxAdd(b, { x: e.c.x + e.r, y: e.c.y + e.r });
      break;
    case 'arc':
      for (const p of arcPoints(e.c, e.r, e.a0, e.a1)) bboxAdd(b, p);
      break;
    case 'ellipse': {
      const r = Math.max(e.rx, e.ry);
      bboxAdd(b, { x: e.c.x - r, y: e.c.y - r });
      bboxAdd(b, { x: e.c.x + r, y: e.c.y + r });
      break;
    }
    case 'hatch':
      for (const l of e.loops) for (const p of l) bboxAdd(b, p);
      break;
    case 'wipeout':
      for (const p of e.pts) bboxAdd(b, p);
      break;
    case 'point':
      bboxAdd(b, e.p);
      break;
    default:
      break;
  }
}

/** Insert transform of an insert-like placement. */
export function insertMatrix(ins: { p: Vec2; sx: number; sy: number; rot: number }, def: BlockDef): Mat {
  return matInsert(ins.p, ins.sx, ins.sy, ins.rot, def.base);
}

// ------------------------------------------------------------------ alignment

/** Layers whose lines are never treated as pipes when aligning symbols. */
const NON_PIPE_LAYERS = new Set(['BORDER', 'REVISION', 'TEXT', 'LINE-TAGS', 'UNDERLAY']);

export function isPipeCandidate(e: Entity): boolean {
  if (e.type !== 'line' && e.type !== 'polyline') return false;
  if (e.type === 'polyline' && e.cloud) return false;
  return !NON_PIPE_LAYERS.has(e.layer.toUpperCase());
}

/** Flow sense of a pipe: 1 when flow arrows run first -> last vertex, 0 when unknown. */
export function flowSense(e: Entity): 0 | 1 {
  if (e.type !== 'polyline' || !e.arrows) return 0;
  return e.arrows.start || e.arrows.end || e.arrows.mid ? 1 : 0;
}

export interface PipeHit {
  /** Closest point on the pipe. */
  pt: Vec2;
  a: Vec2;
  b: Vec2;
  d: number;
  id: string;
  flow: 0 | 1;
}

/** Nearest straight pipe segment within tol of p. */
export function nearestSegment(ents: Iterable<Entity>, p: Vec2, tol: number): PipeHit | null {
  let best: PipeHit | null = null;
  for (const e of ents) {
    if (!isPipeCandidate(e)) continue;
    const flow = flowSense(e);
    for (const c of toCurves(e)) {
      if (c.k !== 'seg' || dist(c.a, c.b) < 1e-9) continue;
      const { pt } = closestOnSeg(p, c.a, c.b);
      const d = dist(p, pt);
      if (d <= tol && (!best || d < best.d - 1e-12)) best = { pt, a: c.a, b: c.b, d, id: e.id, flow };
    }
  }
  return best;
}

export interface EndHit {
  pt: Vec2;
  /** Direction pointing away from the pipe (radians). */
  ang: number;
  d: number;
  id: string;
}

/** Nearest open pipe end within tol of p. */
export function nearestEnd(ents: Iterable<Entity>, p: Vec2, tol: number): EndHit | null {
  let best: EndHit | null = null;
  const consider = (pt: Vec2, from: Vec2, id: string) => {
    const d = dist(p, pt);
    if (d <= tol && dist(pt, from) > 1e-9 && (!best || d < best.d)) best = { pt, ang: angleOf(from, pt), d, id };
  };
  for (const e of ents) {
    if (!isPipeCandidate(e)) continue;
    if (e.type === 'line') {
      consider(e.p2, e.p1, e.id);
      consider(e.p1, e.p2, e.id);
    } else if (e.type === 'polyline' && !e.closed && e.pts.length >= 2) {
      const n = e.pts.length;
      consider(e.pts[n - 1], e.pts[n - 2], e.id);
      consider(e.pts[0], e.pts[1], e.id);
    }
  }
  return best;
}

/** Normalise a line direction into (-90deg, 90deg] so symbols never end up upside down. */
export function normalizeAxis(a: number): number {
  let x = a % TAU;
  const h = Math.PI / 2;
  while (x > h + 1e-9) x -= Math.PI;
  while (x <= -h + 1e-9) x += Math.PI;
  return x;
}

export type AlignMode = 'inline' | 'align' | 'end' | 'none';

export interface PlaceState {
  /** Extra user rotation (radians), relative to the pipe when aligned. */
  rot: number;
  /** Insert scale factor (drawing units per block unit). */
  scale: number;
  flipX: boolean;
  flipY: boolean;
  /** Alternate base point in block-local coordinates. */
  baseLocal: Vec2 | null;
  /** Auto-align to pipes. */
  align: boolean;
}

export interface Placement {
  p: Vec2;
  rot: number;
  sx: number;
  sy: number;
  aligned: 'pipe' | 'end' | null;
  pipeId?: string;
}

/**
 * Where and how a symbol lands for a cursor position.
 * `ents` are candidate entities near the cursor, `tol` the pick distance (world units).
 */
export function computePlacement(
  def: BlockDef,
  cursor: Vec2,
  st: PlaceState,
  ents: Iterable<Entity>,
  tol: number,
  mode: AlignMode,
  directional: boolean,
): Placement {
  let at = cursor;
  let rot = st.rot;
  let aligned: Placement['aligned'] = null;
  let pipeId: string | undefined;
  if (st.align && mode !== 'none') {
    if (mode === 'end') {
      const hit = nearestEnd(ents, cursor, tol);
      if (hit) {
        at = hit.pt;
        rot = hit.ang + st.rot;
        aligned = 'end';
        pipeId = hit.id;
      }
    } else {
      const hit = nearestSegment(ents, cursor, tol);
      if (hit) {
        at = hit.pt;
        const raw = angleOf(hit.a, hit.b);
        rot = (directional && hit.flow ? raw : normalizeAxis(raw)) + st.rot;
        aligned = 'pipe';
        pipeId = hit.id;
      }
    }
  }
  const sx = st.scale * (st.flipX ? -1 : 1);
  const sy = st.scale * (st.flipY ? -1 : 1);
  let p = at;
  if (st.baseLocal) {
    // the picked local point lands on the cursor instead of the block base
    const M = matInsert({ x: 0, y: 0 }, sx, sy, rot, def.base);
    const off = matApply(M, st.baseLocal);
    p = { x: at.x - off.x, y: at.y - off.y };
  }
  return { p, rot: cleanAngle(rot), sx, sy, aligned, pipeId };
}

/** Wrap to (-PI, PI] and drop floating noise near multiples of 90 degrees. */
export function cleanAngle(a: number): number {
  let x = a % TAU;
  if (x > Math.PI) x -= TAU;
  if (x <= -Math.PI) x += TAU;
  const q = Math.round(x / (Math.PI / 2)) * (Math.PI / 2);
  if (Math.abs(x - q) < 1e-9) x = q;
  if (Math.abs(x) < 1e-12) x = 0;
  if (x <= -Math.PI) x += TAU;
  return x;
}

// ------------------------------------------------------------------ attributes

/** Is the attribute anchored inside the symbol outline (e.g. bubble letters)? */
export function isInsideAttdef(def: BlockDef, ad: AttDef): boolean {
  const b = geometryBBox(def);
  if (bboxIsEmpty(b)) return false;
  const m = 1e-6;
  return ad.p.x > b.minX + m && ad.p.x < b.maxX - m && ad.p.y > b.minY + m && ad.p.y < b.maxY - m;
}

/**
 * Attribute value for an insert, laid out so the text reads horizontally on the sheet:
 * labels outside the symbol keep their rotated position with alignment chosen by
 * direction; labels inside the symbol keep the upright layout around the symbol centre.
 */
export function makeAttrib(def: BlockDef, ad: AttDef, value: string, ins: { p: Vec2; sx: number; sy: number; rot: number }): AttribVal {
  const out: AttribVal = { tag: ad.tag, value, p: { x: ad.p.x, y: ad.p.y }, height: ad.height, rot: ad.rot, align: ad.align, valign: ad.valign };
  if (ad.invisible) out.invisible = true;
  if (ad.color) out.color = ad.color;
  const plain = Math.abs(ins.rot) < 1e-9 && ins.sx > 0 && ins.sy > 0;
  if (plain || Math.abs(ad.rot) > 1e-9) return out;
  const M = insertMatrix(ins, def);
  const Mi = matInvert(M);
  const lx = matApplyVec(Mi, { x: 1, y: 0 });
  const r = Math.atan2(lx.y, lx.x);
  if (isInsideAttdef(def, ad)) {
    const gb = geometryBBox(def);
    const c = { x: (gb.minX + gb.maxX) / 2, y: (gb.minY + gb.maxY) / 2 };
    const wc = matApply(M, c);
    const s = Math.abs(ins.sx);
    const t = Math.abs(ins.sy);
    const W = { x: wc.x + (ad.p.x - c.x) * s, y: wc.y + (ad.p.y - c.y) * t };
    out.p = matApply(Mi, W);
    out.rot = r;
    return out;
  }
  const ex = ad.align === 'left' ? 1 : ad.align === 'right' ? -1 : 0;
  const ey = ad.valign === 'top' ? -1 : ad.valign === 'middle' ? 0 : 1;
  const w = matApplyVec(M, { x: ex, y: ey });
  const L = Math.hypot(w.x, w.y);
  let align: HAlign = 'center';
  let valign: VAlign = 'middle';
  if (L > 1e-12) {
    const ux = w.x / L;
    const uy = w.y / L;
    align = ux > 0.38 ? 'left' : ux < -0.38 ? 'right' : 'center';
    valign = uy > 0.38 ? 'bottom' : uy < -0.38 ? 'top' : 'middle';
  }
  out.rot = r;
  out.align = align;
  out.valign = valign;
  return out;
}

/** Build all attribute values of an insert from a value map (missing tags use the defaults). */
export function buildAttribs(def: BlockDef, values: Record<string, string>, ins: { p: Vec2; sx: number; sy: number; rot: number }): AttribVal[] {
  return def.attdefs.map((ad) => makeAttrib(def, ad, ad.constant ? ad.value : values[ad.tag] ?? ad.value, ins));
}

/** Re-lay out attributes after the definition changed, keeping existing values by tag (ATTSYNC). */
export function syncAttribs(def: BlockDef, ins: InsertEnt): AttribVal[] {
  const cur = new Map(ins.attribs.map((a) => [a.tag.toUpperCase(), a]));
  return def.attdefs.map((ad) => {
    const old = cur.get(ad.tag.toUpperCase());
    const v = ad.constant ? ad.value : old ? old.value : ad.value;
    const a = makeAttrib(def, ad, v, ins);
    if (old && !ad.constant && old.invisible !== undefined && !!old.invisible !== !!ad.invisible) {
      // keep a per-insert visibility override
      if (old.invisible) a.invisible = true;
      else delete a.invisible;
    }
    return a;
  });
}

/** Re-lay out existing attributes for a new insert placement (rotation / flip changed). */
export function relayoutAttribs(def: BlockDef, ins: InsertEnt): AttribVal[] {
  const byTag = new Map(def.attdefs.map((ad) => [ad.tag.toUpperCase(), ad]));
  return ins.attribs.map((a) => {
    const ad = byTag.get(a.tag.toUpperCase());
    if (!ad) return a;
    const n = makeAttrib(def, ad, a.value, ins);
    n.height = a.height;
    if (a.invisible) n.invisible = true;
    else delete n.invisible;
    return n;
  });
}

// ------------------------------------------------------------------ equipment in groups

/** On a symbol that was added to a group. */
export const GROUPED = 'grp.in';

/** The symbols a user put in a group, where they are on the sheet. They carry the id of the group. */
export function groupedSymbols(getBlock: (n: string) => BlockDef | undefined, e: Entity, depth = 0): InsertEnt[] {
  const def = e.type === 'insert' && depth < 8 ? getBlock(e.block) : undefined;
  if (e.type !== 'insert' || !def) return [];
  const M = insertMatrix(e, def);
  return def.entities.flatMap((x) => {
    if (x.type !== 'insert') return [];
    const w = { ...(transformEntity(x, M) as InsertEnt), id: e.id, layer: x.layer === '0' ? e.layer : x.layer };
    return [...(x.data?.[GROUPED] ? [w] : []), ...groupedSymbols(getBlock, w, depth + 1)];
  });
}

/** The next name of a kind: GROUP-1, GROUP-2. */
export function freeGroupName(doc: Pick<Drawing, 'blocks'>, stem: string): string {
  const taken = new Set([...doc.blocks.keys()].map((n) => n.toUpperCase()));
  let n = 1;
  while (taken.has(`${stem}-${n}`.toUpperCase())) n++;
  return `${stem}-${n}`;
}

/**
 * The definition this group may change: its own, or a copy under a new name when other groups look
 * like it, or when it is a symbol that will be placed again.
 */
export function ownDefinition(doc: Pick<Drawing, 'blocks' | 'entities'>, ins: InsertEnt, def: BlockDef): BlockDef {
  let uses = 0;
  const count = (e: Entity) => e.type === 'insert' && e.block === def.name && uses++;
  for (const e of doc.entities.values()) if (e.id !== ins.id) count(e);
  for (const b of doc.blocks.values()) b.entities.forEach(count);
  if (def.auto && !uses) return def;
  return { ...def, name: freeGroupName(doc, def.name.replace(/-\d+$/, '')), auto: true };
}

/** An attribute of a symbol inside a group. `key` says where it is: the ids on the way in, then the tag. */
export interface InnerAttrib {
  key: string;
  attrib: AttribVal;
  /** The symbol it belongs to. */
  of: BlockDef;
}

export function innerAttribs(getBlock: (n: string) => BlockDef | undefined, e: InsertEnt, path = '', depth = 0): InnerAttrib[] {
  return (getBlock(e.block)?.entities ?? []).flatMap((x) => {
    const of = x.type === 'insert' && x.data?.[GROUPED] && depth < 8 ? getBlock(x.block) : undefined;
    if (x.type !== 'insert' || !of) return [];
    const at = `${path}${x.id}|`;
    const own = x.attribs.filter((a) => !of.attdefs.some((d) => d.tag === a.tag && d.constant));
    return [...own.map((attrib) => ({ key: at + attrib.tag, attrib, of })), ...innerAttribs(getBlock, x, at, depth + 1)];
  });
}

/** Set attributes of symbols inside a group (by key), in this group only. Call inside a transaction. */
export function setInnerAttribs(doc: Drawing, ins: InsertEnt, values: Record<string, string>): InsertEnt {
  const def = doc.blocks.get(ins.block);
  const keys = Object.keys(values).filter((k) => k.includes('|'));
  if (!def || !keys.length) return ins;
  const own = ownDefinition(doc, ins, def);
  doc.setBlock(own); // takes the name before the ones inside look for theirs
  const entities = def.entities.map((x) => {
    const mine = keys.filter((k) => k.startsWith(x.id + '|')).map((k) => [k.slice(x.id.length + 1), values[k]]);
    if (x.type !== 'insert' || !mine.length) return x;
    const v = Object.fromEntries(mine);
    return { ...setInnerAttribs(doc, x, v), attribs: x.attribs.map((a) => ({ ...a, value: v[a.tag] ?? a.value })) };
  });
  doc.setBlock({ ...own, entities });
  return { ...ins, block: own.name };
}

/** Has words that can be edited, itself or in the symbols that were put in it. */
export const hasAttribs = (getBlock: (n: string) => BlockDef | undefined, e: InsertEnt): boolean => e.attribs.length > 0 || innerAttribs(getBlock, e).length > 0;

// ------------------------------------------------------------------ tag numbering

const TAG_RE = /^\s*([A-Za-z]{1,8})\s*-?\s*(\d{1,7})/;

/** 'HV-101' -> {prefix:'HV', n:101}. */
export function parseTag(v: string | undefined): { prefix: string; n: number } | null {
  if (!v) return null;
  const m = TAG_RE.exec(v);
  if (!m) return null;
  return { prefix: m[1].toUpperCase(), n: parseInt(m[2], 10) };
}

/** Leading integer of a loop number ('101A' -> 101). */
export function parseLoop(v: string | undefined): number | null {
  if (!v) return null;
  const m = /^\s*(\d{1,7})/.exec(v);
  return m ? parseInt(m[1], 10) : null;
}

const attrOf = (ins: InsertEnt, tag: string) => ins.attribs.find((a) => a.tag.toUpperCase() === tag)?.value;

/** The number of a TAG under each prefix it can be counted by ('P-101-2' is P 101 and P-101 2). */
function tagNumbers(v: string | undefined): { prefix: string; n: number }[] {
  const lead = parseTag(v);
  const last = parseTagEnd(v ?? '');
  const out = lead ? [lead] : [];
  if (last && last.prefix !== lead?.prefix) out.push({ prefix: last.prefix, n: last.num });
  return out;
}

/** Tag numbers already used in the drawing, by prefix (TAG values and FUNC/LOOP pairs). */
export function usedTagNumbers(doc: Drawing): Map<string, Set<number>> {
  const used = new Map<string, Set<number>>();
  const add = (k: string, n: number) => {
    let s = used.get(k);
    if (!s) used.set(k, (s = new Set()));
    s.add(n);
  };
  for (const top of doc.entities.values()) for (const e of [top, ...groupedSymbols((n) => doc.blocks.get(n), top)]) {
    if (e.type !== 'insert' || !e.attribs?.length) continue;
    const func = attrOf(e, 'FUNC');
    const loop = parseLoop(attrOf(e, 'LOOP'));
    if (func && loop !== null) add(func.trim().toUpperCase(), loop);
    for (const t of tagNumbers(attrOf(e, 'TAG'))) add(t.prefix, t.n);
  }
  return used;
}

/** Next free number for a prefix: the document counter, skipping numbers already in use. */
export function nextTagNumber(doc: Drawing, prefix: string, used: Map<string, Set<number>>): number {
  const key = prefix.trim().toUpperCase();
  let n = doc.peekTag(key);
  const s = used.get(key);
  while (s?.has(n)) n++;
  return n;
}

export interface AttdefRoles {
  tag?: AttDef;
  func?: AttDef;
  loop?: AttDef;
}

export function attdefRoles(def: BlockDef): AttdefRoles {
  const find = (t: string) => def.attdefs.find((a) => a.tag.toUpperCase() === t);
  return { tag: find('TAG'), func: find('FUNC'), loop: find('LOOP') };
}

/** How tags of this kind of symbol were last typed: this very symbol, else one with the same usual prefix. */
function tagStyle(doc: Drawing, def: BlockDef): TagStyle | undefined {
  const s = doc.settings.tagStyles;
  return s?.[def.name] ?? (def.pid?.tagPrefix ? s?.[def.pid.tagPrefix.toUpperCase()] : undefined);
}

/** The tag that goes on from the last typed one (T-126 -> T-127), or null when none was typed for this kind. */
export function nextInStyle(doc: Drawing, def: BlockDef, used: Map<string, Set<number>>): { tag: string; prefix: string; n: number } | null {
  const t = parseTagEnd(tagStyle(doc, def)?.tag ?? '');
  if (!t) return null;
  // (a bare number has no prefix to count by)
  let n = t.prefix ? nextTagNumber(doc, t.prefix, used) : t.num + 1;
  while (used.get(t.prefix)?.has(n)) n++;
  return { tag: formatTag(t.head, n, padOf(t)), prefix: t.prefix, n };
}

/** Digits to pad to: only a number typed with leading zeros has any. */
const padOf = (t: { num: number; width: number }) => (t.width > String(t.num).length ? t.width : 0);

/**
 * The user typed a tag: the next symbol of that kind goes on from it, also when the number is lower
 * than the last one. Edits that leave the number as it was do nothing. Call inside a transaction.
 */
export function followTypedValues(doc: Drawing, def: BlockDef, before: Record<string, string>, after: Record<string, string>) {
  const r = attdefRoles(def);
  const was = (ad: AttDef) => (before[ad.tag] ?? '').trim();
  const now = (ad: AttDef) => (after[ad.tag] ?? '').trim();
  let style: TagStyle;
  let key: string;
  let n: number;
  if (r.func && r.loop) {
    const loop = /^(\d{1,7})\D*$/.exec(now(r.loop));
    if (!loop || !now(r.func) || (was(r.func) === now(r.func) && /^\d*/.exec(was(r.loop))![0] === loop[1])) return;
    style = { func: now(r.func), loop: loop[1] };
    key = now(r.func).toUpperCase();
    n = parseInt(loop[1], 10);
  } else if (r.tag) {
    const a = parseTagEnd(was(r.tag));
    const b = parseTagEnd(now(r.tag));
    if (!b || !isAssignedTag(now(r.tag)) || (a?.head === b.head && a.num === b.num && a.width === b.width)) return;
    style = { tag: now(r.tag) };
    key = b.prefix;
    n = b.num;
  } else return;
  const { tagStyles, tagCounters } = doc.settings;
  const usual = def.pid?.tagPrefix?.toUpperCase();
  doc.setSettings({
    tagStyles: { ...tagStyles, [def.name]: style, ...(usual ? { [usual]: style } : {}) },
    ...(key ? { tagCounters: { ...tagCounters, [key]: n + 1 } } : {}),
  });
}

/** followTypedValues for an edited symbol in the drawing. */
export function followTyped(doc: Drawing, before: InsertEnt, after: InsertEnt) {
  const def = doc.blocks.get(after.block);
  if (!def) return;
  const vals = (e: InsertEnt) => Object.fromEntries(e.attribs.map((a) => [a.tag, a.value]));
  followTypedValues(doc, def, vals(before), vals(after));
}

/** Default attribute values with the tag / loop number auto-filled. */
export function autoValues(doc: Drawing, def: BlockDef, used: Map<string, Set<number>>): Record<string, string> {
  const vals: Record<string, string> = {};
  for (const ad of def.attdefs) vals[ad.tag] = ad.value;
  const r = attdefRoles(def);
  if (r.func && r.loop) {
    if (!vals[r.loop.tag]) {
      const style = tagStyle(doc, def);
      if (style?.func) vals[r.func.tag] = style.func;
      const key = (vals[r.func.tag] || def.pid?.tagPrefix || '').trim().toUpperCase();
      if (key) {
        const n = String(nextTagNumber(doc, key, used));
        vals[r.loop.tag] = style?.loop?.startsWith('0') ? n.padStart(style.loop.length, '0') : n;
      }
    }
  } else if (r.tag && !vals[r.tag.tag]) {
    const next = nextInStyle(doc, def, used);
    const pf = def.pid?.tagPrefix?.toUpperCase();
    if (next) vals[r.tag.tag] = next.tag;
    else if (pf) vals[r.tag.tag] = `${pf}-${nextTagNumber(doc, pf, used)}`;
  }
  return vals;
}

/** Loop number to show when the function letters change in the attribute dialog. */
export function loopFor(doc: Drawing, func: string, used: Map<string, Set<number>>): string {
  const key = func.trim().toUpperCase();
  return key ? String(nextTagNumber(doc, key, used)) : '';
}

/** Advance the document counter past a number that was just used (call inside a transaction). */
export function consumeNumber(doc: Drawing, prefix: string, n: number) {
  const key = prefix.trim().toUpperCase();
  if (!key || !Number.isFinite(n)) return;
  const peek = doc.peekTag(key);
  if (n === peek) doc.bumpTag(key);
  else if (n > peek) doc.setSettings({ tagCounters: { ...(doc.settings.tagCounters ?? {}), [key]: n + 1 } });
}

/** Record the tag of a placed symbol: bump counters and remember the number as used. */
export function consumeValues(doc: Drawing, def: BlockDef, vals: Record<string, string>, used?: Map<string, Set<number>>) {
  const r = attdefRoles(def);
  const mark = (k: string, n: number) => {
    consumeNumber(doc, k, n);
    if (used) {
      let s = used.get(k);
      if (!s) used.set(k, (s = new Set()));
      s.add(n);
    }
  };
  if (r.func && r.loop) {
    const key = (vals[r.func.tag] ?? '').trim().toUpperCase();
    const n = parseLoop(vals[r.loop.tag]);
    if (key && n !== null) mark(key, n);
  } else if (r.tag) {
    for (const t of tagNumbers(vals[r.tag.tag])) mark(t.prefix, t.n);
  }
}

// ------------------------------------------------------------------ explode / preview

/**
 * Entities of an insert in world coordinates (layer-0 geometry takes the insert's layer,
 * BYBLOCK properties take the insert's). Attributes become text.
 */
export function explodeInsert(
  ins: { p: Vec2; sx: number; sy: number; rot: number; layer: string; color?: string; linetype?: string; lineweight?: number; attribs: AttribVal[] },
  def: BlockDef,
  opts: { getBlock?: (name: string) => BlockDef | undefined; recurse?: boolean; attribs?: boolean } = {},
  depth = 0,
): NewEntity[] {
  const M = insertMatrix(ins, def);
  const out: NewEntity[] = [];
  for (const be of def.entities) {
    const e = transformEntity(be, M) as any;
    delete e.id;
    delete e.z;
    if (be.layer === '0') e.layer = ins.layer;
    if (be.color === 'BYBLOCK') {
      if (ins.color) e.color = ins.color;
      else delete e.color;
    }
    if (be.linetype && be.linetype.toUpperCase() === 'BYBLOCK') {
      if (ins.linetype) e.linetype = ins.linetype;
      else delete e.linetype;
    }
    if (be.lineweight === -2) {
      if (ins.lineweight !== undefined) e.lineweight = ins.lineweight;
      else delete e.lineweight;
    }
    if (e.type === 'insert' && opts.recurse && depth < 8) {
      const nd = opts.getBlock?.(e.block);
      if (nd) {
        for (const x of explodeInsert(e, nd, opts, depth + 1)) out.push(x);
        continue;
      }
    }
    out.push(e as NewEntity);
  }
  if (opts.attribs !== false) {
    for (const a of ins.attribs) {
      if (a.invisible || !a.value) continue;
      const t: Omit<TextEnt, 'id'> = {
        type: 'text',
        layer: ins.layer,
        p: matApply(M, a.p),
        text: a.value,
        height: a.height * matScaleFactor(M),
        rot: readableRotation(M, a.rot),
        align: a.align,
        valign: a.valign,
      };
      if (a.color ?? ins.color) t.color = a.color ?? ins.color;
      if (a.widthFactor) t.widthFactor = a.widthFactor;
      out.push(t as NewEntity);
    }
  }
  return out;
}

// ------------------------------------------------------------------ purge

export interface PurgeInfo {
  blocks: string[];
  layers: string[];
}

/** Unused block definitions (nested references resolved) and layers holding no objects. */
export function purgeAnalysis(doc: Drawing, keepLayers: string[] = []): PurgeInfo {
  const used = new Set<string>();
  const visit = (ents: Iterable<Entity>) => {
    for (const e of ents) {
      if (e.type !== 'insert' || used.has(e.block)) continue;
      used.add(e.block);
      const d = doc.blocks.get(e.block);
      if (d) visit(d.entities);
    }
  };
  visit(doc.entities.values());
  const blocks = [...doc.blocks.keys()].filter((n) => !used.has(n)).sort();
  const usedLayers = new Set(['0', 'DEFPOINTS', doc.settings.currentLayer, ...keepLayers]);
  for (const e of doc.entities.values()) usedLayers.add(e.layer);
  for (const n of used) {
    const d = doc.blocks.get(n);
    if (d) for (const be of d.entities) usedLayers.add(be.layer);
  }
  const layers = [...doc.layers.keys()].filter((n) => !usedLayers.has(n) && n.toUpperCase() !== 'DEFPOINTS').sort();
  return { blocks, layers };
}

// ------------------------------------------------------------------ block creation

export const ATTDEF_TEXT_RE = /^\{([A-Za-z][A-Za-z0-9_\-]*)(?:=(.*))?\}$/s;

/** A text entity that stands for an attribute definition ({TAG} / {TAG=Default} or ATTDEF data). */
export function attdefFromText(e: Entity): AttDef | null {
  if (e.type !== 'text' && e.type !== 'mtext') return null;
  const d = e.data;
  let tag = d?.attdef;
  let value = d?.default ?? '';
  if (!tag) {
    const m = ATTDEF_TEXT_RE.exec(e.text.trim());
    if (!m) return null;
    tag = m[1];
    value = m[2] ?? '';
  }
  const ad: AttDef = {
    tag: tag.toUpperCase(),
    prompt: d?.prompt || tag.toUpperCase(),
    value,
    p: { ...e.p },
    height: e.height,
    rot: e.rot,
    align: e.type === 'text' ? e.align : 'left',
    valign: e.type === 'text' ? e.valign : 'top',
  };
  if (d?.invisible === '1') ad.invisible = true;
  if (d?.constant === '1') ad.constant = true;
  return ad;
}

export const BAD_BLOCK_NAME = /[<>/\\":;?*|,=`]/;

export function validBlockName(name: string): string | null {
  const n = name.trim();
  if (!n) return 'Enter a group name.';
  if (n.length > 255) return 'Group name is too long.';
  if (BAD_BLOCK_NAME.test(n)) return 'Group names cannot contain < > / \\ " : ; ? * | , = `';
  if (n.startsWith('*')) return 'Names starting with * are reserved for anonymous groups.';
  return null;
}

/** Does any of the entities reference block `name`, directly or through nested blocks? */
export function referencesBlock(getBlock: (n: string) => BlockDef | undefined, ents: Iterable<Entity>, name: string, seen = new Set<string>()): boolean {
  for (const e of ents) {
    if (e.type !== 'insert') continue;
    if (e.block === name) return true;
    if (seen.has(e.block)) continue;
    seen.add(e.block);
    const d = getBlock(e.block);
    if (d && referencesBlock(getBlock, d.entities, name, seen)) return true;
  }
  return false;
}

export interface MakeBlockOpts {
  name: string;
  base: Vec2;
  description?: string;
  category?: string;
  pid?: PidMeta;
  /** Move geometry to layer 0 so it inherits the insert's layer. */
  toLayer0?: boolean;
  extraAttdefs?: AttDef[];
}

/** Build a block definition from world entities (base point moves to the block origin). */
export function makeBlockDef(ents: Entity[], o: MakeBlockOpts): BlockDef {
  const T = matTranslate(-o.base.x, -o.base.y);
  const entities: Entity[] = [];
  const attdefs: AttDef[] = [];
  let i = 0;
  for (const src of ents) {
    const ad = attdefFromText(src);
    if (ad) {
      if (!attdefs.some((a) => a.tag === ad.tag)) attdefs.push({ ...ad, p: { x: ad.p.x - o.base.x, y: ad.p.y - o.base.y } });
      continue;
    }
    const e = transformEntity(src, T) as Entity;
    const c: any = structuredClone(e);
    c.id = 'e' + ++i;
    delete c.z;
    if (o.toLayer0) c.layer = '0';
    entities.push(c);
  }
  for (const ad of o.extraAttdefs ?? []) if (!attdefs.some((a) => a.tag === ad.tag.toUpperCase())) attdefs.push({ ...ad, tag: ad.tag.toUpperCase() });
  const def: BlockDef = { name: o.name.trim(), base: { x: 0, y: 0 }, entities, attdefs };
  if (o.description) def.description = o.description;
  if (o.category) def.category = o.category;
  if (o.pid) def.pid = o.pid;
  return def;
}

/** Attribute definitions after a redefinition: old ones kept (in order), same tags replaced, new tags appended. */
export function mergeAttdefs(old: AttDef[], next: AttDef[]): AttDef[] {
  const byTag = new Map(next.map((a) => [a.tag.toUpperCase(), a]));
  const out = old.map((a) => structuredClone(byTag.get(a.tag.toUpperCase()) ?? a));
  const have = new Set(out.map((a) => a.tag.toUpperCase()));
  for (const a of next) if (!have.has(a.tag.toUpperCase())) out.push(structuredClone(a));
  return out;
}

/** Inline metadata guessed from the geometry: the gap spans the symbol along local X. */
export function inlineMetaFromGeometry(def: BlockDef, kind: PidKind, tagPrefix?: string): PidMeta {
  const b = geometryBBox(def);
  const meta: PidMeta = { kind };
  if (!bboxIsEmpty(b) && b.maxX - b.minX > 1e-9) {
    meta.inline = true;
    meta.gap = [Math.min(b.minX, 0), Math.max(b.maxX, 0)];
    meta.ports = [
      { x: meta.gap[0], y: 0 },
      { x: meta.gap[1], y: 0 },
    ];
  }
  if (tagPrefix) meta.tagPrefix = tagPrefix.toUpperCase();
  return meta;
}

/** Parse "TAG|Prompt|Default" lines into attribute definitions stacked below a point. */
export function parseAttdefLines(text: string, at: Vec2, height: number): AttDef[] {
  const out: AttDef[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  lines.forEach((l, i) => {
    const [tagRaw, prompt, value] = l.split('|').map((s) => s?.trim());
    const tag = (tagRaw ?? '').toUpperCase().replace(/[^A-Z0-9_\-]/g, '_');
    if (!tag || out.some((a) => a.tag === tag)) return;
    out.push({ tag, prompt: prompt || tag, value: value ?? '', p: { x: at.x, y: at.y - i * height * 1.6 }, height, rot: 0, align: 'center', valign: 'top' });
  });
  return out;
}

// ------------------------------------------------------------------ rename helpers

/** Rename a block definition and every reference to it (call inside a transaction). Returns updated insert count. */
export function renameBlock(doc: Drawing, from: string, to: string): number {
  const def = doc.blocks.get(from);
  if (!def || from === to || doc.blocks.has(to)) return 0;
  let n = 0;
  doc.setBlock({ ...structuredClone(def), name: to });
  for (const e of [...doc.entities.values()]) {
    if (e.type === 'insert' && e.block === from) {
      doc.update({ ...e, block: to });
      n++;
    }
  }
  for (const b of [...doc.blocks.values()]) {
    if (!b.entities.some((e) => e.type === 'insert' && e.block === from)) continue;
    doc.setBlock({ ...b, entities: b.entities.map((e) => (e.type === 'insert' && e.block === from ? { ...e, block: to } : e)) });
  }
  doc.deleteBlock(from);
  return n;
}

/** Rename a layer including references inside block definitions (call inside a transaction). */
export function renameLayerEverywhere(doc: Drawing, from: string, to: string): boolean {
  if (!doc.layers.has(from) || doc.layers.has(to) || from === '0' || !to.trim()) return false;
  doc.renameLayer(from, to);
  for (const b of [...doc.blocks.values()]) {
    if (!b.entities.some((e) => e.layer === from)) continue;
    doc.setBlock({ ...b, entities: b.entities.map((e) => (e.layer === from ? { ...e, layer: to } : e)) });
  }
  return true;
}

// ------------------------------------------------------------------ library files

export interface LibEntry {
  name: string;
  def: BlockDef;
  /** Nested block definitions the symbol needs. */
  deps: BlockDef[];
  /** Drawing units per plotted mm of the drawing the symbol came from. */
  paperScale: number;
  added?: number;
}

export interface LibraryFile {
  format: 'pid-symbol-library';
  version: 1;
  exported?: string;
  symbols: LibEntry[];
}

/** Nested block definitions referenced by a definition (excluding itself). */
export function collectDeps(getBlock: (n: string) => BlockDef | undefined, def: BlockDef): BlockDef[] {
  const out = new Map<string, BlockDef>();
  const visit = (d: BlockDef) => {
    for (const e of d.entities) {
      if (e.type !== 'insert' || e.block === def.name || out.has(e.block)) continue;
      const nd = getBlock(e.block);
      if (!nd) continue;
      out.set(nd.name, nd);
      visit(nd);
    }
  };
  visit(def);
  return [...out.values()];
}

const ENTITY_TYPES = new Set(['line', 'polyline', 'circle', 'arc', 'ellipse', 'text', 'mtext', 'insert', 'hatch', 'wipeout', 'point', 'dimension', 'image']);
const isNum = (x: unknown) => typeof x === 'number' && Number.isFinite(x);
const isPt = (p: any) => p && isNum(p.x) && isNum(p.y);

/** Validate a block definition loaded from a file. Returns an error message or null. */
export function validateBlockDef(d: any): string | null {
  if (!d || typeof d !== 'object') return 'not an object';
  if (typeof d.name !== 'string' || !d.name.trim()) return 'missing name';
  if (!isPt(d.base)) return `${d.name}: invalid base point`;
  if (!Array.isArray(d.entities)) return `${d.name}: entities must be an array`;
  for (const e of d.entities) {
    if (!e || typeof e !== 'object' || !ENTITY_TYPES.has(e.type)) return `${d.name}: unsupported entity type ${e?.type}`;
    if (typeof e.layer !== 'string') return `${d.name}: entity without layer`;
  }
  if (d.attdefs !== undefined && !Array.isArray(d.attdefs)) return `${d.name}: attdefs must be an array`;
  for (const a of d.attdefs ?? []) {
    if (!a || typeof a.tag !== 'string' || !a.tag || !isPt(a.p) || !isNum(a.height)) return `${d.name}: invalid attribute definition`;
  }
  return null;
}

function normDef(d: any): BlockDef {
  const def: BlockDef = {
    name: String(d.name).trim(),
    base: { x: d.base.x, y: d.base.y },
    entities: d.entities.map((e: any, i: number) => ({ ...e, id: e.id ?? 'e' + (i + 1) })),
    attdefs: (d.attdefs ?? []).map((a: any) => ({
      tag: String(a.tag).toUpperCase(),
      prompt: String(a.prompt ?? a.tag),
      value: String(a.value ?? ''),
      p: { x: a.p.x, y: a.p.y },
      height: a.height,
      rot: isNum(a.rot) ? a.rot : 0,
      align: (['left', 'center', 'right'].includes(a.align) ? a.align : 'left') as HAlign,
      valign: (['baseline', 'bottom', 'middle', 'top'].includes(a.valign) ? a.valign : 'baseline') as VAlign,
      ...(a.invisible ? { invisible: true } : {}),
      ...(a.constant ? { constant: true } : {}),
    })),
  };
  if (typeof d.description === 'string') def.description = d.description;
  if (typeof d.category === 'string') def.category = d.category;
  if (d.pid && typeof d.pid === 'object' && typeof d.pid.kind === 'string') def.pid = structuredClone(d.pid);
  return def;
}

export function serializeLibrary(entries: LibEntry[]): string {
  const f: LibraryFile = { format: 'pid-symbol-library', version: 1, exported: new Date().toISOString(), symbols: entries.map((e) => structuredClone(e)) };
  return JSON.stringify(f, null, 1);
}

/**
 * Parse a library file. Accepts our own format, a bare array of block definitions,
 * or a drawing / project JSON (its block definitions are taken).
 */
export function parseLibrary(text: string, fallbackScale = 1): { entries: LibEntry[]; errors: string[] } {
  const errors: string[] = [];
  let j: any;
  try {
    j = JSON.parse(text);
  } catch (e) {
    return { entries: [], errors: [`Not valid JSON: ${(e as Error).message}`] };
  }
  let raw: { def: any; deps?: any[]; paperScale?: number }[] = [];
  if (j && j.format === 'pid-symbol-library' && Array.isArray(j.symbols)) {
    raw = j.symbols.map((s: any) => ({ def: s?.def, deps: s?.deps, paperScale: s?.paperScale }));
  } else if (Array.isArray(j)) {
    raw = j.map((d: any) => ({ def: d }));
  } else if (j && Array.isArray(j.blocks)) {
    const scale = isNum(j.settings?.symbolScale) ? j.settings.symbolScale : fallbackScale;
    const all = new Map<string, any>(j.blocks.filter((b: any) => b && typeof b.name === 'string').map((b: any) => [b.name, b]));
    raw = [...all.values()]
      .filter((b) => !String(b.name).startsWith('*') && Array.isArray(b.entities) && b.entities.length)
      .map((b) => ({ def: b, deps: collectDeps((n) => all.get(n), b), paperScale: scale }));
  } else {
    return { entries: [], errors: ['Unrecognised library file (expected a P&ID Studio symbol library).'] };
  }
  const entries: LibEntry[] = [];
  for (const r of raw) {
    const err = validateBlockDef(r.def);
    if (err) {
      errors.push(err);
      continue;
    }
    const deps: BlockDef[] = [];
    let bad = false;
    for (const d of r.deps ?? []) {
      const e2 = validateBlockDef(d);
      if (e2) {
        errors.push(e2);
        bad = true;
        break;
      }
      deps.push(normDef(d));
    }
    if (bad) continue;
    const def = normDef(r.def);
    entries.push({ name: def.name, def, deps, paperScale: isNum(r.paperScale) && r.paperScale! > 0 ? r.paperScale! : fallbackScale });
  }
  return { entries, errors };
}
