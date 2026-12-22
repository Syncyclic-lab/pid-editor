// Drawings without their PHA working checkboxes and notes, for exports. No DOM.

import { Drawing } from '../core/document';
import type { DrawingJSON } from '../core/types';
import { WORK_LAYER, isWorkMark } from './context';

export function hasWorkMarks(doc: Drawing): boolean {
  for (const e of doc.entities.values()) if (isWorkMark(e)) return true;
  return false;
}

export function stripWorkMarks(json: DrawingJSON): DrawingJSON {
  return { ...json, entities: json.entities.filter((e) => !isWorkMark(e)), layers: json.layers.filter((l) => l.name !== WORK_LAYER) };
}

/** The drawing without its working marks (itself when it has none). */
export function withoutWorkMarks(doc: Drawing): Drawing {
  if (!hasWorkMarks(doc)) return doc;
  const d = new Drawing();
  d.load(stripWorkMarks(doc.toJSON()));
  return d;
}
