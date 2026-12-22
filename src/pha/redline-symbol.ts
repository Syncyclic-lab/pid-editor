// Red versions of library symbols, for proposing valves and equipment without changing the drawing.

import type { BlockDef, Entity } from '../core/types';
import { attdefRoles } from '../pid/library/logic';
import { alignModeOf } from '../pid/library/symbols';

/** Half height (plotted mm) of the strip that hides the pipe behind an inline symbol. */
const MASK = 1;

const redName = (name: string) => `_RL_${name}`;

/**
 * Copy of a definition that takes its color from the REDLINE layer. An inline symbol also hides
 * the pipe between its ends, which looks like a cut and leaves the pipe untouched.
 * `scale` is the insert scale for a symbol of normal size (drawing units per plotted mm).
 */
export function redlineDef(def: BlockDef, scale: number, unitsPerMm: number, mask = true): BlockDef {
  const red = (e: Entity): Entity => {
    const r = { ...structuredClone(e), layer: '0' } as Entity;
    delete r.color;
    delete r.lineweight;
    if (r.type === 'insert') r.block = redName(r.block);
    return r;
  };
  const out: BlockDef = { ...structuredClone(def), name: redName(def.name), entities: def.entities.map(red) };
  delete out.auto;
  const gap = def.pid?.gap;
  if (out.pid) delete out.pid.inline; // it never breaks a pipe
  if (mask && alignModeOf(def) === 'inline' && gap) {
    const h = (MASK * unitsPerMm) / scale;
    const [a, b] = gap;
    const y = def.base.y;
    out.entities.unshift({ id: 'mask', type: 'wipeout', layer: '0', pts: [{ x: a, y: y - h }, { x: b, y: y - h }, { x: b, y: y + h }, { x: a, y: y + h }], frame: false });
  }
  return out;
}

/** Same name as a different definition (the block was edited since): take the next free name. */
export function freeName(blocks: ReadonlyMap<string, BlockDef>, def: BlockDef): BlockDef {
  const same = (b: BlockDef) => JSON.stringify([b.entities, b.attdefs]) === JSON.stringify([def.entities, def.attdefs]);
  let name = def.name;
  for (let n = 2; blocks.has(name) && !same(blocks.get(name)!); n++) name = `${def.name}-${n}`;
  return name === def.name ? def : { ...def, name };
}

/** Attribute values of a proposed symbol: the typed tag, never an invented number. */
export function tagValues(def: BlockDef, tag: string): Record<string, string> {
  const vals = Object.fromEntries(def.attdefs.map((a) => [a.tag, a.value]));
  const t = tag.trim();
  if (!t) return vals;
  const r = attdefRoles(def);
  if (r.func && r.loop) {
    // 'PT-2201', 'PT 2201A' or 'PT2201' go into the bubble as letters over number
    const m = /^([A-Za-z]+)(?:[-\s]*(\d.*))?$/.exec(t);
    if (m) vals[r.func.tag] = m[1].toUpperCase();
    vals[r.loop.tag] = m ? m[2] ?? '' : t;
  } else if (r.tag) vals[r.tag.tag] = t;
  return vals;
}

/** Every word typed is somewhere in the name, description or category. */
export function matches(def: BlockDef, query: string): boolean {
  const text = `${def.name} ${def.description ?? ''} ${def.category ?? ''} ${def.pid?.tagPrefix ?? ''}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).every((w) => text.includes(w));
}
