// Merging an imported drawing into the current one (INSERT of a DXF/DWG file).

import type { Drawing } from '../../core/document';
import { transformEntity } from '../../core/entity-utils';
import { type BBox, type Mat, type Vec2, bboxEmpty, bboxIsEmpty, matApply, matInsert } from '../../core/geom';
import type { BlockDef, DrawingJSON, Entity, Layer, Linetype, NewEntity } from '../../core/types';
import { mmPerUnit } from './units';

export interface MergePlan {
  layers: Layer[];
  linetypes: Linetype[];
  /** Block definitions to add (already renamed). */
  blocks: BlockDef[];
  /** Model-space entities with layer / block references rewritten (no ids). */
  entities: NewEntity[];
  /** incoming block name -> name used in the current drawing */
  renamed: Map<string, string>;
  reused: string[];
}

function stripIds(list: Entity[]): unknown[] {
  return list.map((e) => {
    const c: any = { ...e };
    delete c.id;
    delete c.z;
    return c;
  });
}

function sameBlock(a: BlockDef, b: BlockDef): boolean {
  if (Math.abs(a.base.x - b.base.x) > 1e-9 || Math.abs(a.base.y - b.base.y) > 1e-9) return false;
  if (a.entities.length !== b.entities.length || a.attdefs.length !== b.attdefs.length) return false;
  return JSON.stringify(stripIds(a.entities)) === JSON.stringify(stripIds(b.entities)) && JSON.stringify(a.attdefs) === JSON.stringify(b.attdefs);
}

function renameRefs<T extends Entity | NewEntity>(e: T, layerMap: Map<string, string>, blockMap: Map<string, string>): T {
  const l = layerMap.get(e.layer);
  const b = e.type === 'insert' ? blockMap.get(e.block) : undefined;
  if (l === undefined && b === undefined) return e;
  const c: any = { ...e };
  if (l !== undefined) c.layer = l;
  if (b !== undefined) c.block = b;
  return c;
}

/** Work out which tables to add and how to rename conflicting blocks. */
export function planMerge(doc: Drawing, json: DrawingJSON): MergePlan {
  // layers: match case-insensitively like AutoCAD
  const existingLayers = new Map<string, string>();
  for (const n of doc.layers.keys()) existingLayers.set(n.toUpperCase(), n);
  const layerMap = new Map<string, string>();
  const layers: Layer[] = [];
  for (const l of json.layers) {
    const ex = existingLayers.get(l.name.toUpperCase());
    if (ex !== undefined) {
      if (ex !== l.name) layerMap.set(l.name, ex);
    } else {
      layers.push(l);
      existingLayers.set(l.name.toUpperCase(), l.name);
    }
  }
  const lts: Linetype[] = [];
  const ltNames = new Set([...doc.linetypes.keys()].map((n) => n.toUpperCase()));
  for (const lt of json.linetypes) if (!ltNames.has(lt.name.toUpperCase())) {
    lts.push(lt);
    ltNames.add(lt.name.toUpperCase());
  }
  // blocks
  const renamed = new Map<string, string>();
  const reused: string[] = [];
  const taken = new Set(doc.blocks.keys());
  for (const b of json.blocks) taken.add(b.name);
  const toAdd: BlockDef[] = [];
  for (const b of json.blocks) {
    const cur = doc.blocks.get(b.name);
    if (!cur) {
      toAdd.push(b);
      continue;
    }
    if (sameBlock(cur, b)) {
      reused.push(b.name);
      continue;
    }
    let i = 1;
    let n = `${b.name}$${i}`;
    while (taken.has(n)) n = `${b.name}$${++i}`;
    taken.add(n);
    renamed.set(b.name, n);
    toAdd.push({ ...b, name: n });
  }
  const blocks = toAdd.map((b) => ({
    ...b,
    entities: b.entities.map((e) => renameRefs(e, layerMap, renamed)),
  }));
  const entities = json.entities.map((e) => {
    const c: any = renameRefs(e, layerMap, renamed);
    if (c === e) {
      const d: any = { ...e };
      delete d.id;
      delete d.z;
      return d as NewEntity;
    }
    delete c.id;
    delete c.z;
    return c as NewEntity;
  });
  return { layers, linetypes: lts, blocks, entities, renamed, reused };
}

/** Add the plan's tables to the document (call inside a transaction). */
export function applyTables(doc: Drawing, plan: MergePlan) {
  for (const l of plan.layers) doc.setLayer(l);
  for (const lt of plan.linetypes) doc.setLinetype(lt);
  for (const b of plan.blocks) doc.setBlock(b);
}

/** Unique block name based on a file name. */
export function uniqueBlockName(doc: Drawing, base: string): string {
  let n = base.replace(/[<>/\\":;?*|,=`]/g, '_').trim() || 'IMPORT';
  if (!doc.blocks.has(n)) return n;
  let i = 2;
  while (doc.blocks.has(`${n}_${i}`)) i++;
  n = `${n}_${i}`;
  return n;
}

/** Scale factor between the imported drawing's units and the current drawing's units. */
export function unitFactor(from: DrawingJSON['settings']['units'], to: DrawingJSON['settings']['units']): number {
  if (from === 'unitless' || to === 'unitless' || from === to) return 1;
  return mmPerUnit(from) / mmPerUnit(to);
}

/** Entities placed at p with scale / rotation (exploded insert). */
export function placeEntities(list: NewEntity[], base: Vec2, p: Vec2, scale: number, rot: number): NewEntity[] {
  const m: Mat = matInsert(p, scale, scale, rot, base);
  const identity = Math.abs(m[0] - 1) < 1e-12 && Math.abs(m[1]) < 1e-12 && Math.abs(m[2]) < 1e-12 && Math.abs(m[3] - 1) < 1e-12 && Math.abs(m[4]) < 1e-12 && Math.abs(m[5]) < 1e-12;
  return identity ? list : list.map((e) => transformEntity(e, m));
}

/** Bounding box corners transformed for a rubber-band preview. */
export function bboxOutline(b: BBox, base: Vec2, p: Vec2, scale: number, rot: number): Vec2[] {
  if (bboxIsEmpty(b)) return [];
  const m = matInsert(p, scale, scale, rot, base);
  return [
    { x: b.minX, y: b.minY },
    { x: b.maxX, y: b.minY },
    { x: b.maxX, y: b.maxY },
    { x: b.minX, y: b.maxY },
  ].map((q) => matApply(m, q));
}

export const emptyBBox = bboxEmpty;
