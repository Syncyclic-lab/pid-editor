// Shared helpers for the smart P&ID tools that need the drawing / app.

import type { App } from '../../app/app';
import type { Drawing } from '../../core/document';
import { defaultLayer } from '../../core/document';
import {
  type BBox,
  type Vec2,
  bboxEmpty,
  bboxExpand,
  bboxHeight,
  bboxIsEmpty,
  bboxUnion,
  bboxWidth,
  matApply,
  matIdentity,
  matInsert,
} from '../../core/geom';
import { DEFAULT_LINETYPES } from '../../core/linetypes';
import type { AttribVal, BlockDef, Entity, InsertEnt, NewEntity, PidKind } from '../../core/types';
import { flattenEntity, primsBBox } from '../../render/flatten';
import { ensureLayer } from '../layers';
import { groupedSymbols } from '../library/logic';
import { isAssignedTag, parseTag, tagPrefixOf } from './data';
import { type LinearEnt, type Path, isLinear, pathOf } from './geo';

export const sym = (doc: Drawing): number => doc.settings.symbolScale || 1;

// ---------------------------------------------------------- classification

export const PROCESS_LAYERS = ['PROCESS', 'PROCESS-MINOR', 'UTILITY'];
export const SIGNAL_LAYER = 'SIGNAL';
/** Layers whose lines are never pipes (annotation, border, underlay...). */
const NON_PIPE_RE = /(^|[^A-Z])(TAGS?|TEXT|TXT|DIM|DIMS|BORDER|TITLE|REVISION|REV|CLOUD|HATCH|UNDERLAY|ANNO|NOTES?|DEFPOINTS|FRAME|SHEET|VIEWPORT|XREF)([^A-Z]|$)/i;
const PIPE_RE = /PIPE|PIPING|PROCESS|PROC\b|UTIL|FLOW|MAJOR|MINOR|LINES?$/i;
const SIGNAL_RE = /SIGNAL|SIG\b|INST.*(LINE|SIG|CONN)|IMPULSE|PNEU|CAPILL/i;

export function isNonPipeLayer(name: string): boolean {
  return name === 'LINE-TAGS' || NON_PIPE_RE.test(name);
}

export function isSignalEnt(e: Entity): boolean {
  if (!isLinear(e)) return false;
  if (e.layer === SIGNAL_LAYER) return true;
  if (e.linetype && /^ISA_/i.test(e.linetype)) return true;
  return SIGNAL_RE.test(e.layer) && !isNonPipeLayer(e.layer);
}

/** Process / utility pipe (not a signal line). */
export function isPipeEnt(e: Entity): boolean {
  if (!isLinear(e)) return false;
  if (e.type === 'polyline' && e.cloud) return false;
  if (isSignalEnt(e)) return false;
  if (PROCESS_LAYERS.includes(e.layer)) return true;
  if (e.data?.lineNumber || e.data?.service) return true;
  if (isNonPipeLayer(e.layer)) return false;
  return PIPE_RE.test(e.layer);
}

/** Any line that takes part in P&ID connectivity (pipes and signal lines). */
export function isFlowLine(e: Entity): boolean {
  return isPipeEnt(e) || isSignalEnt(e);
}

/** Lines/polylines that could be a pipe for inline breaks (any layer except annotation ones). */
export function isBreakable(doc: Drawing, e: Entity): e is LinearEnt {
  if (!isLinear(e)) return false;
  if (e.type === 'polyline' && e.cloud) return false;
  if (isNonPipeLayer(e.layer) || e.layer === 'REVISION' || e.layer === 'BORDER' || e.layer === 'UNDERLAY') return false;
  const l = doc.layers.get(e.layer);
  if (l && (l.locked || !l.on || l.frozen)) return false;
  return true;
}

/** Lower is better: process layers first, then other pipes, then anything else. */
export function pipeRank(e: Entity): number {
  if (PROCESS_LAYERS.includes(e.layer)) return 0;
  if (isPipeEnt(e)) return 1;
  if (isSignalEnt(e)) return 3;
  return 2;
}

// ------------------------------------------------------------------ inserts

export function blockOf(doc: Drawing, e: InsertEnt): BlockDef | undefined {
  return doc.blocks.get(e.block);
}

export function insertMat(e: InsertEnt, def?: BlockDef) {
  return matInsert(e.p, e.sx, e.sy, e.rot, def?.base);
}

/** P&ID kind of an insert (block metadata, else a guess from the layer / block name). */
export function pidKindOf(doc: Drawing, e: Entity): PidKind | undefined {
  if (e.type !== 'insert') return undefined;
  const def = blockOf(doc, e);
  if (def?.pid?.kind) return def.pid.kind;
  const s = `${e.layer} ${e.block} ${def?.category ?? ''}`.toUpperCase();
  if (/INSTR|INST\b|BUBBLE|ISA/.test(s)) return 'instrument';
  if (/PUMP|COMPRESS|BLOWER/.test(s)) return 'pump';
  if (/EQUIP|TANK|VESSEL|EXCH|DRUM|TOWER|COLUMN|FILTER|REACTOR/.test(s)) return 'equipment';
  if (/VALVE|VLV|VALV/.test(s)) return 'valve';
  return undefined;
}

/** A symbol proposed as a redline markup: not part of the drawing (yet), so lists and checks skip it. */
export const isProposed = (e: Entity): boolean => !!e.data?.['rl.id'];

export function isRevisionDelta(e: Entity): boolean {
  return e.type === 'insert' && /^(PID_REV_DELTA|PIDS_REVDELTA)$/i.test(e.block);
}

/** Every symbol on the sheet, also those that were added to a group (with the id of the group). */
export function* allInserts(doc: Drawing): Generator<InsertEnt> {
  for (const e of doc.entities.values()) {
    if (e.type !== 'insert') continue;
    yield e;
    yield* groupedSymbols((n) => doc.blocks.get(n), e);
  }
}

/** Port points of an insert in world coordinates. */
export function portsOf(doc: Drawing, e: Entity): Vec2[] {
  if (e.type !== 'insert') return [];
  const def = blockOf(doc, e);
  const ports = def?.pid?.ports;
  if (!def || !ports?.length) return [];
  const M = insertMat(e, def);
  return ports.map((p) => matApply(M, p));
}

const extentCache = new WeakMap<BlockDef, BBox>();

/** Geometric extents of a block definition in block-local coordinates (text ignored). */
export function blockExtents(doc: Drawing, def: BlockDef): BBox {
  const c = extentCache.get(def);
  if (c) return c;
  let b = bboxEmpty();
  const bb = { color: 'FG', linetype: 'CONTINUOUS', lineweight: 0.25, layer: defaultLayer('0') };
  for (const be of def.entities) {
    try {
      const prims = flattenEntity({ doc, m: matIdentity(), depth: 1, bb }, be, []).filter((p) => p.k !== 'text');
      b = bboxUnion(b, primsBBox(prims));
    } catch {
      /* ignore */
    }
  }
  extentCache.set(def, b);
  return b;
}

/** Local x-extent of the pipe gap for a symbol (pid.gap, else its geometric x-extent). */
export function gapExtent(doc: Drawing, def: BlockDef): [number, number] | null {
  const g = def.pid?.gap;
  if (g && Number.isFinite(g[0]) && Number.isFinite(g[1]) && Math.abs(g[1] - g[0]) > 1e-12) return [Math.min(g[0], g[1]), Math.max(g[0], g[1])];
  const b = blockExtents(doc, def);
  if (bboxIsEmpty(b) || bboxWidth(b) < 1e-12) return null;
  return [b.minX, b.maxX];
}

/** World points where the pipe gap of an inline symbol starts and ends. */
export function gapPointsOf(doc: Drawing, e: InsertEnt, def?: BlockDef): [Vec2, Vec2] | null {
  const d = def ?? blockOf(doc, e);
  if (!d) return null;
  const g = gapExtent(doc, d);
  if (!g) return null;
  const M = insertMat(e, d);
  return [matApply(M, { x: g[0], y: d.base.y }), matApply(M, { x: g[1], y: d.base.y })];
}

// --------------------------------------------------------------------- tags

const TAG_KEYS = ['TAG', 'TAGNO', 'TAG_NO', 'TAGNUMBER', 'TAG_NUMBER', 'ITEM', 'ITEMNO', 'ITEM_NO', 'EQUIPNO', 'EQUIP_NO', 'EQUIPMENT_NO', 'NUMBER'];
const LOOP_KEYS = ['LOOP', 'LOOPNO', 'LOOP_NO', 'LOOPNUMBER', 'LOOP_NUMBER'];
const FUNC_KEYS = ['TAG', 'FUNC', 'FUNCTION', 'LETTERS', 'IDENT', 'ID', 'INST'];

export interface TagInfo {
  /** The block expects a tag (has a tag/loop attribute definition or value). */
  expects: boolean;
  /** Full tag text, e.g. 'FV-101' or 'FIC-101'. */
  full: string;
  /** Normalised prefix letters ('FV', 'FIC', 'P'). */
  prefix: string;
  num: number | null;
  assigned: boolean;
  /** 'loop' = function letters + separate LOOP attribute; 'tag' = single TAG attribute. */
  mode: 'loop' | 'tag' | 'none';
  tagAttr?: string;
  loopAttr?: string;
}

function attr(e: InsertEnt, keys: string[]): AttribVal | undefined {
  for (const k of keys) {
    const a = e.attribs.find((x) => x.tag.toUpperCase() === k);
    if (a) return a;
  }
  return undefined;
}

function hasDef(def: BlockDef | undefined, keys: string[]): string | undefined {
  if (!def) return undefined;
  for (const k of keys) {
    const a = def.attdefs.find((x) => x.tag.toUpperCase() === k && !x.constant);
    if (a) return a.tag;
  }
  return undefined;
}

export function readTag(doc: Drawing, e: InsertEnt): TagInfo {
  const def = blockOf(doc, e);
  const loopA = attr(e, LOOP_KEYS);
  const loopDef = loopA?.tag ?? hasDef(def, LOOP_KEYS);
  if (loopDef) {
    const funcA = attr(e, FUNC_KEYS.filter((k) => k !== loopDef.toUpperCase()));
    const funcTag = funcA?.tag ?? hasDef(def, FUNC_KEYS);
    const letters = (funcA?.value ?? '').trim() || def?.pid?.tagPrefix || '';
    const loop = (loopA?.value ?? '').trim();
    const p = parseTag(loop);
    const full = letters && loop ? `${letters}-${loop}` : loop || '';
    return { expects: true, full, prefix: letters.toUpperCase(), num: p ? p.num : null, assigned: isAssignedTag(loop), mode: 'loop', tagAttr: funcTag, loopAttr: loopDef };
  }
  const tagA = attr(e, TAG_KEYS);
  const tagDef = tagA?.tag ?? hasDef(def, TAG_KEYS);
  if (tagDef) {
    const v = (tagA?.value ?? '').trim();
    const p = parseTag(v);
    const prefix = p ? p.prefix : tagPrefixOf(v.replace(/[?#]+/g, '')) || (def?.pid?.tagPrefix ?? '').toUpperCase();
    return { expects: true, full: v, prefix: prefix || (def?.pid?.tagPrefix ?? '').toUpperCase(), num: p ? p.num : null, assigned: isAssignedTag(v), mode: 'tag', tagAttr: tagDef };
  }
  return { expects: false, full: '', prefix: (def?.pid?.tagPrefix ?? '').toUpperCase(), num: null, assigned: false, mode: 'none' };
}

/** Set (or create from the attribute definition) an attribute value on an insert copy. */
export function setAttrib(doc: Drawing, e: InsertEnt, tag: string, value: string): InsertEnt {
  const r: InsertEnt = { ...e, attribs: e.attribs.map((a) => ({ ...a })) };
  const a = r.attribs.find((x) => x.tag.toUpperCase() === tag.toUpperCase());
  if (a) {
    a.value = value;
    return r;
  }
  const def = blockOf(doc, e);
  const ad = def?.attdefs.find((x) => x.tag.toUpperCase() === tag.toUpperCase());
  const h = (doc.settings.textHeight || 2.5);
  r.attribs.push(
    ad
      ? { tag: ad.tag, value, p: { ...ad.p }, height: ad.height, rot: ad.rot, align: ad.align, valign: ad.valign, invisible: ad.invisible }
      : { tag, value, p: { x: 0, y: -h * 2 }, height: h, rot: 0, align: 'center', valign: 'top' },
  );
  return r;
}

/** Zero-padded width of a parsed number ('0042' -> 4), 0 when it was not padded ('201'). */
function padWidth(p: { num: number; width: number } | null): number {
  return p && p.width > String(p.num).length ? p.width : 0;
}

/** Write a new tag number into an insert (keeps the existing prefix / separator / suffix / zero padding). */
export function writeTagNumber(doc: Drawing, e: InsertEnt, info: TagInfo, prefix: string, num: number): InsertEnt {
  if (info.mode === 'loop' && info.loopAttr) {
    const cur = e.attribs.find((a) => a.tag === info.loopAttr)?.value ?? '';
    const p = parseTag(cur);
    let r = setAttrib(doc, e, info.loopAttr, p ? p.head + String(num).padStart(padWidth(p), '0') + p.suffix : String(num));
    if (info.tagAttr && !(r.attribs.find((a) => a.tag === info.tagAttr)?.value ?? '').trim() && prefix) r = setAttrib(doc, r, info.tagAttr, prefix);
    return r;
  }
  const tagAttr = info.tagAttr ?? 'TAG';
  const cur = e.attribs.find((a) => a.tag === tagAttr)?.value ?? '';
  const p = parseTag(cur);
  const value = p && p.prefix ? p.head + String(num).padStart(padWidth(p), '0') + p.suffix : `${prefix}${prefix ? '-' : ''}${num}`;
  return setAttrib(doc, e, tagAttr, value);
}

export function attribValue(e: InsertEnt, keys: string[]): string {
  return (attr(e, keys)?.value ?? '').trim();
}

// ----------------------------------------------------------------- layers

export function ensureLinetype(doc: Drawing, name: string) {
  if (doc.linetypes.has(name)) return;
  const lt = DEFAULT_LINETYPES.find((l) => l.name === name);
  if (lt) doc.setLinetype(structuredClone(lt));
}

export { ensureLayer };

// --------------------------------------------------------- entity rebuild

/** Build a line or polyline entity from a path, copying the style/data of the original. */
export function entityFromPath(orig: LinearEnt, path: Path, opts: { keepId: boolean; arrows?: { start?: boolean; end?: boolean; mid?: boolean; size?: number } | null }): Entity | NewEntity {
  const base: any = { type: orig.type, layer: orig.layer };
  if (opts.keepId) {
    base.id = orig.id;
    if (orig.z !== undefined) base.z = orig.z;
  }
  for (const k of ['color', 'linetype', 'lineweight', 'ltscale'] as const) if ((orig as any)[k] !== undefined) base[k] = (orig as any)[k];
  if (orig.data) base.data = { ...orig.data };
  const straight = path.bulges.every((b) => Math.abs(b) < 1e-9);
  const arrows = opts.arrows === undefined ? (orig.type === 'polyline' ? orig.arrows : undefined) : opts.arrows ?? undefined;
  const hasArrows = !!arrows && !!(arrows.start || arrows.end || arrows.mid);
  if (orig.type === 'line' && !path.closed && path.pts.length === 2 && straight && !hasArrows) {
    return { ...base, type: 'line', p1: { ...path.pts[0] }, p2: { ...path.pts[1] } };
  }
  const pl: any = { ...base, type: 'polyline', pts: path.pts.map((p) => ({ ...p })), closed: path.closed };
  if (!straight) pl.bulges = path.bulges.slice(0, path.pts.length);
  if (orig.type === 'polyline' && orig.width) pl.width = orig.width;
  if (hasArrows) pl.arrows = { ...arrows };
  return pl;
}

/** Replace an entity with path pieces (first keeps the id, the rest are added). Inside a tx. */
export function replaceWithPieces(doc: Drawing, orig: LinearEnt, pieces: Path[]): string[] {
  const arrows = orig.type === 'polyline' ? orig.arrows : undefined;
  const ids: string[] = [];
  pieces.forEach((p, i) => {
    let a: typeof arrows | null = null;
    if (arrows) {
      a = { ...arrows };
      if (orig.type === 'polyline' && orig.closed) {
        a.start = false;
        a.end = false;
      } else {
        if (i > 0) a.start = false;
        if (i < pieces.length - 1) a.end = false;
      }
      if (!a.start && !a.end && !a.mid) a = null;
    }
    const ent = entityFromPath(orig, p, { keepId: i === 0, arrows: a });
    if (i === 0) {
      doc.update(ent as Entity);
      ids.push(orig.id);
    } else ids.push(doc.add(ent as NewEntity).id);
  });
  return ids;
}

// -------------------------------------------------------------------- misc

export function entityBox(app: App, e: Entity): BBox {
  return app.scene.bbox(e);
}

export function boxesOf(app: App, ids: string[]): BBox {
  let b = bboxEmpty();
  for (const id of ids) {
    const e = app.doc.get(id);
    if (e) b = bboxUnion(b, app.scene.bbox(e));
  }
  return b;
}

/** Zoom to a box with some context around it. */
export function zoomToBox(app: App, b: BBox) {
  if (bboxIsEmpty(b)) return;
  const s = sym(app.doc);
  const size = Math.max(bboxWidth(b), bboxHeight(b), 60 * s);
  app.view.fit(bboxExpand(b, size * 0.5), 0.04);
}

/** Pipes (linear entities) whose path is near a point. */
export function linearNear(app: App, p: Vec2, tol: number, filter: (e: Entity) => boolean): LinearEnt[] {
  const ids = app.scene.query({ minX: p.x - tol, minY: p.y - tol, maxX: p.x + tol, maxY: p.y + tol });
  const res: LinearEnt[] = [];
  for (const id of ids) {
    const e = app.doc.get(id);
    if (e && isLinear(e) && filter(e)) res.push(e);
  }
  return res;
}

export function pathsOf(ents: LinearEnt[]): { item: LinearEnt; path: Path; rank: number }[] {
  return ents.map((e) => ({ item: e, path: pathOf(e), rank: pipeRank(e) }));
}

export function fmtNum(n: number, d = 2): string {
  if (!Number.isFinite(n)) return '';
  return String(Number(n.toFixed(d)));
}

export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
