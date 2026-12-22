// Shared state and helpers of the PHA module.

import type { App } from '../app/app';
import type { Drawing } from '../core/document';
import type { BBox, Vec2 } from '../core/geom';
import type { Entity, Layer } from '../core/types';
import type { SheetManager } from '../sheets/manager';
import type { Shell } from '../ui/shell';
import type { PhaStore } from './register';

export const NODE_LAYER = 'PHA-NODES';
export const WORK_LAYER = 'PHA-WORK';
export const REDLINE_LAYER = 'REDLINE';
export const REDLINE_COLOR = '#e0201b';

export interface PhaCtx {
  app: App;
  shell: Shell;
  store: PhaStore;
  sheets(): SheetManager | undefined;
}

/** Paper millimetres -> drawing units. */
export const paper = (doc: Drawing, v: number) => v * (doc.settings.symbolScale || 1);

let seq = 0;
export const newGroupId = (p: string) => `${p}${Date.now().toString(36)}${(++seq).toString(36)}`;

/** Create the PHA layers when missing (call inside a transaction). */
export function ensureLayer(doc: Drawing, name: string) {
  if (doc.layers.has(name)) return;
  const base: Layer = { name, color: 'FG', linetype: 'CONTINUOUS', lineweight: 0.25, on: true, frozen: false, locked: false, plot: true };
  if (name === REDLINE_LAYER) doc.setLayer({ ...base, color: REDLINE_COLOR, lineweight: 0.5, description: 'PHA redlines' });
  else if (name === WORK_LAYER) doc.setLayer({ ...base, plot: false, description: 'PHA working checkboxes and notes (not printed)' });
  else doc.setLayer({ ...base, description: 'PHA node highlights' });
}

export const isNodeGraphic = (e: Entity) => !!e.data?.['pha.id'] && e.layer === NODE_LAYER;
/** Working checkbox or note: a help while preparing, left out of prints and exports (work.ts). */
export const isWorkMark = (e: Entity) => !!e.data?.['pha.id'] && (e.data['pha.kind'] === 'check' || e.data['pha.kind'] === 'memo');
export const isCheck = (e: Entity) => isWorkMark(e) && e.data!['pha.kind'] === 'check';
export const isMemo = (e: Entity) => isWorkMark(e) && e.data!['pha.kind'] === 'memo';
/** Everything PHA Prep puts on a sheet. */
export const isPrepGraphic = (e: Entity) => isNodeGraphic(e) || isWorkMark(e);
export const isRedline = (e: Entity) => !!e.data?.['rl.id'];

/** Part of a proposed valve, instrument or piece of equipment (the symbol and its bubble). */
export const isRedlineSymbol = (e: Entity) => isRedline(e) && e.data!['rl.kind'] === 'symbol';

/** Entities of one markup / node graphic group. */
export function groupEntities(doc: Drawing, key: 'pha.id' | 'rl.id', id: string): Entity[] {
  const out: Entity[] = [];
  for (const e of doc.entities.values()) if (e.data?.[key] === id) out.push(e);
  return out;
}

export function bboxOfPts(pts: Vec2[]): BBox {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const p of pts) {
    b.minX = Math.min(b.minX, p.x);
    b.minY = Math.min(b.minY, p.y);
    b.maxX = Math.max(b.maxX, p.x);
    b.maxY = Math.max(b.maxY, p.y);
  }
  return b;
}

export function rectPts(a: Vec2, b: Vec2): Vec2[] {
  return [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
}
