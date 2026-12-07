// Shared helpers for the draw & annotation commands.

import type { App } from '../../app/app';
import type { CommandContext, PointOpts, PointResult } from '../../app/commands';
import { evalNumber } from '../../app/input';
import type { Drawing } from '../../core/document';
import { type Vec2, bboxIsEmpty, bboxUnion, dist } from '../../core/geom';
import type { Entity, EntityBase, NewEntity } from '../../core/types';

/** Session state remembered between command runs (like AutoCAD system variables). */
export const state = {
  /** Last text height in drawing units (undefined = settings.textHeight x symbolScale). */
  textHeight: undefined as number | undefined,
  textRot: 0,
  textJustify: 'Left',
  mtextAttach: 1,
  plineWidth: 0,
  rectWidth: 0,
  rectFillet: 0,
  polygonSides: 4,
  polygonMode: 'Inscribed in circle',
  circleRadius: undefined as number | undefined,
  hatchPattern: 'ANSI31',
  hatchScale: 1,
  /** Degrees. */
  hatchAngle: 0,
  wipeoutFrames: true,
  /** Cloud arc length in drawing units (undefined = 8 plotted mm). */
  cloudArc: undefined as number | undefined,
  cloudMode: 'Rectangular',
  lastPoint: null as Vec2 | null,
  /** Direction (radians) of the last line / polyline segment drawn. */
  lastDir: 0,
};

/** Forget drawing-dependent defaults (new drawing / drawing replaced). */
export function resetDrawingState() {
  state.textHeight = undefined;
  state.circleRadius = undefined;
  state.cloudArc = undefined;
  state.lastPoint = null;
}

/** Layer and current color / linetype / lineweight for new entities. */
export function curProps(doc: Drawing, layer?: string): Pick<EntityBase, 'layer' | 'color' | 'linetype' | 'lineweight'> {
  const s = doc.settings;
  const o: Pick<EntityBase, 'layer' | 'color' | 'linetype' | 'lineweight'> = { layer: layer ?? (s.currentLayer || '0') };
  if (s.currentColor && s.currentColor.toUpperCase() !== 'BYLAYER') o.color = s.currentColor;
  if (s.currentLinetype && s.currentLinetype.toUpperCase() !== 'BYLAYER') o.linetype = s.currentLinetype;
  if (s.currentLineweight !== undefined && s.currentLineweight !== null && s.currentLineweight !== -1) o.lineweight = s.currentLineweight;
  return o;
}

let prevSeq = 0;
/** Give a transient (preview) entity an id. */
export function asPreview(e: NewEntity): Entity {
  return { ...(e as any), id: '_draw_prev_' + ++prevSeq } as Entity;
}

/** Default text height in drawing units. */
export function textHeightDefault(doc: Drawing): number {
  if (state.textHeight && state.textHeight > 0) return state.textHeight;
  const s = doc.settings;
  return (s.textHeight || 2.5) * (s.symbolScale || 1);
}

/** Plotted millimetres -> drawing units. */
export function mm(doc: Drawing, v: number): number {
  return v * (doc.settings.symbolScale || 1);
}

export function fmtNum(n: number, digits = 4): string {
  const r = Number(n.toFixed(digits));
  return String(Object.is(r, -0) ? 0 : r);
}

/**
 * getPoint that also reports a plain typed number (e.g. a radius typed at "Specify radius")
 * instead of turning it into a direct-distance point along the cursor direction.
 */
export async function getPointOrDistance(ctx: CommandContext, opts: PointOpts): Promise<PointResult | { kind: 'distance'; d: number }> {
  const input = ctx.app.input as any;
  const hadOwn = Object.prototype.hasOwnProperty.call(input, 'submitText');
  const prevOwn = input.submitText;
  const proto = Object.getPrototypeOf(input).submitText as (raw: string) => boolean;
  let typedSettled: number | null = null;
  input.submitText = function (this: any, raw: string) {
    const t = String(raw ?? '').trim();
    const n = t && !/[,<@;]/.test(t) ? evalNumber(t) : null;
    const before = this.pending;
    const r = proto.call(this, raw);
    if (n !== null && before && this.pending !== before) typedSettled = n;
    return r;
  };
  try {
    const r = await ctx.getPoint(opts);
    if (r.kind === 'point' && typedSettled !== null) return { kind: 'distance', d: typedSettled };
    return r;
  } finally {
    if (hadOwn) input.submitText = prevOwn;
    else delete input.submitText;
  }
}

/** Length used for construction lines (XLINE / RAY): well beyond the drawing and the view. */
export function constructionLength(app: App, through: Vec2): number {
  let b = app.scene.getExtents();
  const v = app.view.visibleBBox();
  b = bboxIsEmpty(b) ? v : bboxUnion(b, v);
  const diag = Math.hypot(b.maxX - b.minX, b.maxY - b.minY);
  const far = Math.max(dist(through, { x: b.minX, y: b.minY }), dist(through, { x: b.maxX, y: b.maxY }), dist(through, { x: b.minX, y: b.maxY }), dist(through, { x: b.maxX, y: b.minY }));
  return Math.max(diag * 2, far * 2, 1000 * (app.doc.settings.symbolScale || 1));
}

/** CSS color for an entity drawn on the canvas (resolves ByLayer / foreground). */
export function cssColor(app: App, e: { color?: string; layer: string }): string {
  let c = e.color;
  if (!c || c.toUpperCase() === 'BYLAYER') c = app.doc.layers.get(e.layer)?.color ?? 'FG';
  if (!c || c === 'FG' || c.toUpperCase() === 'BYBLOCK') return app.renderer.colors.fg;
  return c;
}

/** Simple closed rectangle preview (dashed box) from two corners in a rotated frame. */
export function boxPts(a: Vec2, b: Vec2, rot = 0): Vec2[] {
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lx = dx * c + dy * s;
  const ly = -dx * s + dy * c;
  const P = (x: number, y: number): Vec2 => ({ x: a.x + x * c - y * s, y: a.y + x * s + y * c });
  return [P(0, 0), P(lx, 0), P(lx, ly), P(0, ly)];
}

/** True for entities whose text can be edited in place. */
export function isAnnotation(e: Entity): boolean {
  return e.type === 'text' || e.type === 'mtext' || e.type === 'dimension';
}
