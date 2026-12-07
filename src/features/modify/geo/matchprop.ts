// MATCHPROP: copy properties from a source entity onto a destination entity.

import type { Entity } from '../../../core/types';

export interface MatchSettings {
  layer: boolean;
  color: boolean;
  linetype: boolean;
  lineweight: boolean;
  ltscale: boolean;
  /** Text height, width factor, font (text / mtext / attributes are not touched). */
  text: boolean;
  /** Hatch pattern, scale and angle. */
  hatch: boolean;
  /** Polyline width and flow arrows. */
  polyline: boolean;
  /** Dimension text height and arrow size. */
  dimension: boolean;
}

export const ALL_MATCH: MatchSettings = {
  layer: true,
  color: true,
  linetype: true,
  lineweight: true,
  ltscale: true,
  text: true,
  hatch: true,
  polyline: true,
  dimension: true,
};

function copyKey(dst: any, src: any, k: string) {
  if (src[k] === undefined) delete dst[k];
  else dst[k] = structuredClone(src[k]);
}

/** Returns the destination with matched properties (same id), or null when nothing changed. */
export function matchProps(src: Entity, dst: Entity, s: MatchSettings = ALL_MATCH): Entity | null {
  const r: any = structuredClone(dst);
  const sa = src as any;
  if (s.layer) r.layer = src.layer;
  if (s.color) copyKey(r, sa, 'color');
  if (s.linetype) copyKey(r, sa, 'linetype');
  if (s.lineweight) copyKey(r, sa, 'lineweight');
  if (s.ltscale) copyKey(r, sa, 'ltscale');
  const isText = (t: string) => t === 'text' || t === 'mtext';
  if (s.text && isText(src.type) && isText(dst.type)) {
    r.height = sa.height;
    copyKey(r, sa, 'font');
    if (dst.type === 'text') {
      if (src.type === 'text') {
        copyKey(r, sa, 'widthFactor');
        copyKey(r, sa, 'oblique');
      }
    }
  }
  if (s.hatch && src.type === 'hatch' && dst.type === 'hatch') {
    r.pattern = src.pattern;
    copyKey(r, sa, 'patternScale');
    copyKey(r, sa, 'patternAngle');
  }
  if (s.polyline && src.type === 'polyline' && dst.type === 'polyline') {
    copyKey(r, sa, 'width');
    copyKey(r, sa, 'arrows');
  }
  if (s.dimension && src.type === 'dimension' && dst.type === 'dimension') {
    copyKey(r, sa, 'textHeight');
    copyKey(r, sa, 'arrowSize');
  }
  return JSON.stringify(r) === JSON.stringify(dst) ? null : (r as Entity);
}
