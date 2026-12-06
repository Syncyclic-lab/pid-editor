// Standard P&ID layer set shared by the symbol library and smart P&ID tools.

import type { Drawing } from '../core/document';
import type { Layer, PidKind } from '../core/types';

export const PID_LAYERS: Layer[] = [
  { name: 'PROCESS', color: 'FG', linetype: 'CONTINUOUS', lineweight: 0.5, on: true, frozen: false, locked: false, plot: true, description: 'Major process lines' },
  { name: 'PROCESS-MINOR', color: 'FG', linetype: 'CONTINUOUS', lineweight: 0.35, on: true, frozen: false, locked: false, plot: true, description: 'Minor process lines' },
  { name: 'UTILITY', color: '#00ffff', linetype: 'CONTINUOUS', lineweight: 0.35, on: true, frozen: false, locked: false, plot: true, description: 'Utility lines' },
  { name: 'EQUIPMENT', color: 'FG', linetype: 'CONTINUOUS', lineweight: 0.5, on: true, frozen: false, locked: false, plot: true, description: 'Equipment' },
  { name: 'VALVES', color: 'FG', linetype: 'CONTINUOUS', lineweight: 0.35, on: true, frozen: false, locked: false, plot: true, description: 'Valves and piping components' },
  { name: 'INSTRUMENT', color: '#00ff00', linetype: 'CONTINUOUS', lineweight: 0.25, on: true, frozen: false, locked: false, plot: true, description: 'Instruments' },
  { name: 'SIGNAL', color: '#00ff00', linetype: 'ISA_ELECTRIC', lineweight: 0.18, on: true, frozen: false, locked: false, plot: true, description: 'Instrument signal lines' },
  { name: 'TEXT', color: 'FG', linetype: 'CONTINUOUS', lineweight: 0.25, on: true, frozen: false, locked: false, plot: true, description: 'Notes and labels' },
  { name: 'LINE-TAGS', color: '#ffff00', linetype: 'CONTINUOUS', lineweight: 0.25, on: true, frozen: false, locked: false, plot: true, description: 'Line numbers' },
  { name: 'REVISION', color: '#ff0000', linetype: 'CONTINUOUS', lineweight: 0.35, on: true, frozen: false, locked: false, plot: true, description: 'Revision clouds and triangles' },
  { name: 'BORDER', color: 'FG', linetype: 'CONTINUOUS', lineweight: 0.5, on: true, frozen: false, locked: false, plot: true, description: 'Sheet border and title block' },
  { name: 'UNDERLAY', color: '#808080', linetype: 'CONTINUOUS', lineweight: 0.18, on: true, frozen: false, locked: true, plot: true, description: 'Imported PDF / raster underlay' },
];

/** Default layer for a symbol kind. */
export function layerForKind(kind: PidKind | undefined): string {
  switch (kind) {
    case 'valve':
    case 'fitting':
      return 'VALVES';
    case 'instrument':
      return 'INSTRUMENT';
    case 'equipment':
    case 'pump':
      return 'EQUIPMENT';
    case 'line':
      return 'PROCESS';
    case 'annotation':
      return 'TEXT';
    default:
      return 'VALVES';
  }
}

/** Create any missing standard P&ID layers (inside the caller's transaction). */
export function ensurePidLayers(doc: Drawing) {
  for (const l of PID_LAYERS) if (!doc.layers.has(l.name)) doc.setLayer(structuredClone(l));
}

/** Ensure a single named layer exists (standard definition when known). */
export function ensureLayer(doc: Drawing, name: string) {
  if (doc.layers.has(name)) return;
  const std = PID_LAYERS.find((l) => l.name === name);
  doc.setLayer(std ? structuredClone(std) : { name, color: 'FG', linetype: 'CONTINUOUS', lineweight: 0.25, on: true, frozen: false, locked: false, plot: true });
}
