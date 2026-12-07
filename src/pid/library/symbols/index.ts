// Built-in P&ID symbol catalogue (ISA-5.1 / ISO 10628 style), dimensions in plotted mm.

import type { BlockDef } from '../../../core/types';
import { layerForKind } from '../../layers';
import { ALIGN_ONLY_CONN, DIRECTIONAL_CONN, END_CONN, annotationSymbols, connectorSymbols } from './connectors';
import { equipmentSymbols } from './equipment';
import { ALIGN_ONLY_INST, DIRECTIONAL_INST, instrumentSymbols } from './instruments';
import { ALIGN_ONLY_PIPING, DIRECTIONAL_PIPING, END_PIPING, pipingSymbols } from './piping';
import { sheetSymbols } from './sheets';
import { DIRECTIONAL_VALVES, valveSymbols } from './valves';

export const CATEGORY_ORDER = ['Valves', 'Piping', 'Instruments', 'Equipment', 'Lines & Connectors', 'Annotation', 'Sheets'];

let cache: BlockDef[] | null = null;
let byName: Map<string, BlockDef> | null = null;

/** All built-in symbol definitions (built once; treat as immutable). */
export function builtinSymbols(): BlockDef[] {
  if (!cache) {
    cache = [
      ...valveSymbols(),
      ...pipingSymbols(),
      ...instrumentSymbols(),
      ...equipmentSymbols(),
      ...connectorSymbols(),
      ...annotationSymbols(),
      ...sheetSymbols(),
    ];
    for (const d of cache) Object.freeze(d);
  }
  return cache;
}

export function builtinSymbol(name: string): BlockDef | undefined {
  if (!byName) byName = new Map(builtinSymbols().map((d) => [d.name, d]));
  return byName.get(name) ?? byName.get(name.toUpperCase());
}

export function isBuiltinName(name: string): boolean {
  return !!builtinSymbol(name);
}

/**
 * How a symbol reacts to a pipe under the cursor during placement.
 *  - inline:      rotate onto the pipe (the smart module cuts the gap)
 *  - align:       rotate onto the pipe, no cut
 *  - end:         snap to a pipe end, pointing away from the pipe
 *  - none:        free placement
 */
export type AlignMode = 'inline' | 'align' | 'end' | 'none';

const ALIGN_ONLY = new Set([...ALIGN_ONLY_PIPING, ...ALIGN_ONLY_INST, ...ALIGN_ONLY_CONN]);
const END = new Set([...END_PIPING, ...END_CONN]);
const DIRECTIONAL = new Set([...DIRECTIONAL_VALVES, ...DIRECTIONAL_PIPING, ...DIRECTIONAL_INST, ...DIRECTIONAL_CONN]);

export function alignModeOf(def: BlockDef | undefined): AlignMode {
  if (!def) return 'none';
  if (ALIGN_ONLY.has(def.name)) return 'align';
  if (END.has(def.name)) return 'end';
  if (def.pid?.inline) return 'inline';
  return 'none';
}

/** Directional symbols (check valves, regulators...) keep their flow sense: flip instead of turning upside down. */
export function isDirectional(def: BlockDef | undefined): boolean {
  return !!def && DIRECTIONAL.has(def.name);
}

const LAYER_OVERRIDES: Record<string, string> = {
  PID_REV_DELTA: 'REVISION',
  PID_HOLD: 'REVISION',
};

/** Layer a symbol is placed on. */
export function layerForSymbol(def: BlockDef | undefined): string {
  if (!def) return '0';
  if (LAYER_OVERRIDES[def.name]) return LAYER_OVERRIDES[def.name];
  if (def.name.startsWith('PID_SHEET_') || def.category === 'Sheets') return 'BORDER';
  return layerForKind(def.pid?.kind);
}

/** Short tile label: the description up to the first comma / parenthesis. */
export function shortLabel(def: BlockDef): string {
  const d = def.description?.trim();
  if (!d) return def.name;
  return d.split(/[,(]/)[0].trim() || def.name;
}

export { SHEETS, TITLE_FIELDS } from './sheets';
