// Red versions of library symbols, for proposing valves and equipment without changing the drawing.

import type { BlockDef, Entity } from '../core/types';
import { dist } from '../core/geom';
import { attdefRoles, cleanAngle } from '../pid/library/logic';
import { alignModeOf, builtinSymbol } from '../pid/library/symbols';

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

/** Pipes among nearby linework: long strokes when there are any, else whatever is there (lettering, short stubs). */
export function pipesAmong(near: Entity[], unitsPerMm: number): Entity[] {
  const long = near.filter((e) => {
    const pts = e.type === 'line' ? [e.p1, e.p2] : e.type === 'polyline' ? e.pts : [];
    return pts.some((p, i) => i > 0 && dist(p, pts[i - 1]) >= 5 * unitsPerMm);
  });
  return long.length ? long : near;
}

/** Plotters draw a thick pipe as several strokes, each a little askew: within 3 degrees of square is square. */
export function squareUp(rot: number): number {
  const q = Math.round(rot / (Math.PI / 2)) * (Math.PI / 2);
  return Math.abs(rot - q) <= Math.PI / 60 ? cleanAngle(q) : rot;
}

export const SIZES = [0.4, 0.5, 0.6, 0.75, 1, 1.25, 1.5, 2, 3];
/** Radius of an instrument bubble in the library (plotted mm). */
const BUBBLE = Math.max(...(builtinSymbol('PID_INST_FIELD')?.entities ?? []).map((e) => (e.type === 'circle' ? e.r : 0)));

/**
 * Size of the drawing's own symbols compared with the library, judged by its instrument bubbles:
 * the most common circle of a plausible size (radii in plotted mm). 1 when there is no clear answer.
 */
export function sizeFromCircles(radii: number[]): number {
  const bins = new Map<number, number[]>();
  for (const r of radii) {
    if (r < BUBBLE * 0.35 || r > BUBBLE * 2) continue;
    const k = Math.round(r / (BUBBLE * 0.05));
    bins.set(k, [...(bins.get(k) ?? []), r]);
  }
  const best = [...bins.values()].sort((a, b) => b.length - a.length)[0];
  if (!best || best.length < 3) return 1;
  const s = best[0] / BUBBLE;
  return SIZES.reduce((a, b) => (Math.abs(b - s) < Math.abs(a - s) ? b : a));
}

/** Every word typed is somewhere in the name, description or category. */
export function matches(def: BlockDef, query: string): boolean {
  const text = `${def.name} ${def.description ?? ''} ${def.category ?? ''} ${def.pid?.tagPrefix ?? ''}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).every((w) => text.includes(w));
}
