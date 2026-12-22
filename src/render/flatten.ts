// Converts entities into backend-neutral primitives in world coordinates.
// Every output backend (canvas, SVG, PDF, hit-testing, snapping) consumes these.

import type { Drawing } from '../core/document';
import {
  type BBox,
  type Mat,
  type Vec2,
  TAU,
  add,
  angleInArc,
  angleOf,
  arcPoints,
  arcSweep,
  bboxAdd,
  bboxEmpty,
  bulgePoints,
  dist,
  dot,
  ellipsePoints,
  fmt,
  lerp,
  matApply,
  matApplyVec,
  matDet,
  matIdentity,
  matInsert,
  matIsUniform,
  matMul,
  matRotation,
  matScaleFactor,
  mul,
  norm,
  perp,
  pointAtLength,
  polar,
  polylineLength,
  rotate,
  sub,
} from '../core/geom';
import { DEFAULT_FONT, textAnchorOffset, textWidth } from '../core/text-metrics';
import type { Entity, HAlign, Layer, Linetype, MTextEnt, VAlign } from '../core/types';

export interface PolyPrim {
  k: 'poly';
  pts: Vec2[];
  closed: boolean;
  color: string;
  /** Lineweight in mm. */
  lw: number;
  /** Dash array in world units (on, off, on, off...) or null for solid. */
  dash: number[] | null;
  /** Constant world width (polyline width). */
  width?: number;
  /** Fill the (closed) shape with color instead of stroking. */
  fill?: boolean;
  /** Opacity 0..1 (entity opacity); undefined = 1. */
  op?: number;
}

export interface ArcPrim {
  k: 'arc';
  c: Vec2;
  r: number;
  a0: number;
  a1: number;
  full: boolean;
  color: string;
  lw: number;
  dash: number[] | null;
  fill?: boolean;
  op?: number;
}

export interface TextPrim {
  k: 'text';
  /** Alignment point (world). */
  p: Vec2;
  text: string;
  /** Cap height (world). */
  h: number;
  rot: number;
  align: HAlign;
  valign: VAlign;
  wf: number;
  oblique: number;
  font: string;
  color: string;
}

export interface ImagePrim {
  k: 'image';
  p: Vec2;
  w: number;
  h: number;
  rot: number;
  asset: string;
  opacity: number;
}

export interface WipePrim {
  k: 'wipe';
  pts: Vec2[];
  frame: boolean;
  color: string;
  lw: number;
}

export type Prim = PolyPrim | ArcPrim | TextPrim | ImagePrim | WipePrim;

export interface ByBlock {
  color: string;
  linetype: string;
  lineweight: number;
  layer: Layer;
}

export interface FlattenCtx {
  doc: Drawing;
  m: Mat;
  depth: number;
  /** Properties inherited from the containing insert. */
  bb: ByBlock | null;
}

const DEFAULT_LW = 0.25;

function layerFor(ctx: FlattenCtx, e: Entity): Layer {
  // Entities in blocks on layer 0 inherit the insert's layer.
  if (ctx.bb && e.layer === '0') return ctx.bb.layer;
  return ctx.doc.layerOf(e);
}

export function resolveColor(ctx: FlattenCtx, e: Entity): string {
  const layer = layerFor(ctx, e);
  let c = e.color;
  if (c === undefined || c === 'BYLAYER') c = layer.color;
  if (c === 'BYBLOCK') c = ctx.bb ? ctx.bb.color : 'FG';
  return c || 'FG';
}

export function resolveLinetypeName(ctx: FlattenCtx, e: Entity): string {
  const layer = layerFor(ctx, e);
  let lt = e.linetype;
  if (!lt || lt.toUpperCase() === 'BYLAYER') lt = layer.linetype;
  if (lt.toUpperCase() === 'BYBLOCK') lt = ctx.bb ? ctx.bb.linetype : 'CONTINUOUS';
  return lt || 'CONTINUOUS';
}

export function resolveLineweight(ctx: FlattenCtx, e: Entity): number {
  const layer = layerFor(ctx, e);
  let lw = e.lineweight;
  if (lw === undefined || lw === -1) lw = layer.lineweight;
  if (lw === -2) lw = ctx.bb ? ctx.bb.lineweight : DEFAULT_LW;
  if (lw === undefined || lw < 0) lw = DEFAULT_LW;
  return lw;
}

function getLinetype(ctx: FlattenCtx, name: string): Linetype | undefined {
  const lt = ctx.doc.linetypes.get(name) ?? ctx.doc.linetypes.get(name.toUpperCase());
  return lt;
}

function ltFactor(ctx: FlattenCtx, e: Entity, lt: Linetype): number {
  const s = ctx.doc.settings;
  return (lt.paper ? s.symbolScale : 1) * (s.ltscale || 1) * (e.ltscale || 1);
}

/** Convert an AutoCAD-style pattern into an on/off dash array (world units). */
export function patternToDash(pattern: number[], factor: number): number[] | null {
  if (!pattern.length) return null;
  const out: number[] = [];
  const dot = Math.max(1e-6, factor * 0.15);
  let wantOn = true;
  for (const raw of pattern) {
    const isOn = raw >= 0;
    const val = raw === 0 ? dot : Math.abs(raw) * factor;
    if (isOn === wantOn) {
      out.push(val);
    } else {
      out.push(0, val);
      wantOn = !wantOn;
    }
    wantOn = !wantOn;
  }
  if (out.length % 2 === 1) out.push(0);
  if (out.every((x) => x <= 0)) return null;
  return out;
}

interface Stroke {
  color: string;
  lw: number;
  dash: number[] | null;
  lt: Linetype | undefined;
  ltf: number;
}

function strokeFor(ctx: FlattenCtx, e: Entity): Stroke {
  const color = resolveColor(ctx, e);
  const lw = resolveLineweight(ctx, e);
  const lt = getLinetype(ctx, resolveLinetypeName(ctx, e));
  const ltf = lt ? ltFactor(ctx, e, lt) : 1;
  const dash = lt ? patternToDash(lt.pattern, ltf) : null;
  return { color, lw, dash, lt, ltf };
}

/** Push a stroked path plus any linetype marks. */
function pushPath(out: Prim[], pts: Vec2[], closed: boolean, st: Stroke, width?: number) {
  if (pts.length < 2) return;
  const marks = st.lt?.marks;
  const hasSine = marks?.some((m) => m.shape === 'sine');
  if (!hasSine) out.push({ k: 'poly', pts, closed, color: st.color, lw: st.lw, dash: st.dash, width });
  if (marks?.length) {
    const path = closed ? [...pts, pts[0]] : pts;
    for (const mk of marks) pushMarks(out, path, mk.shape, mk.spacing * st.ltf, mk.size * st.ltf, st);
  }
}

const MAX_SINE_STEPS = 4000;
const MAX_MARKS = 2000;

function createPathWalker(path: Vec2[]) {
  let seg = 0;
  let acc = 0;
  let segLen = path.length >= 2 ? dist(path[0], path[1]) : 0;
  return (target: number): { p: Vec2; ang: number } => {
    while (seg < path.length - 2 && acc + segLen < target) {
      acc += segLen;
      seg++;
      segLen = dist(path[seg], path[seg + 1]);
    }
    const a = path[seg];
    const b = path[Math.min(seg + 1, path.length - 1)];
    const t = segLen > 1e-12 ? Math.max(0, Math.min(1, (target - acc) / segLen)) : 0;
    return { p: lerp(a, b, t), ang: angleOf(a, b) };
  };
}

function pushMarks(out: Prim[], path: Vec2[], shape: string, spacing: number, size: number, st: Stroke) {
  const total = polylineLength(path);
  if (spacing <= 0 || total <= 0) return;
  const solid = (pts: Vec2[], closed = false, fill = false) =>
    out.push({ k: 'poly', pts, closed, color: st.color, lw: st.lw, dash: null, fill });
  const sampleAt = createPathWalker(path);
  if (shape === 'sine') {
    const amp = size / 2;
    const step = Math.max(spacing / 16, total / MAX_SINE_STEPS);
    const pts: Vec2[] = [];
    for (let s = 0; s <= total + 1e-9; s += step) {
      const { p, ang } = sampleAt(Math.min(s, total));
      const off = Math.sin((s / spacing) * TAU) * amp;
      pts.push(polar(p, ang + Math.PI / 2, off));
    }
    solid(pts);
    return;
  }
  let n = Math.floor(total / spacing);
  if (n < 1) return;
  if (n > MAX_MARKS) {
    spacing = total / MAX_MARKS;
    n = MAX_MARKS;
  }
  const start = (total - (n - 1) * spacing) / 2;
  for (let i = 0; i < n; i++) {
    const { p, ang } = sampleAt(start + i * spacing);
    const dir = { x: Math.cos(ang), y: Math.sin(ang) };
    const nrm = perp(dir);
    const local = (x: number, y: number): Vec2 => add(p, add(mul(dir, x), mul(nrm, y)));
    const h = size / 2;
    switch (shape) {
      case 'slash':
        solid([local(-h * 0.5, -h), local(h * 0.5, h)]);
        break;
      case 'slash2':
        solid([local(-h * 0.5 - h * 0.35, -h), local(h * 0.5 - h * 0.35, h)]);
        solid([local(-h * 0.5 + h * 0.35, -h), local(h * 0.5 + h * 0.35, h)]);
        break;
      case 'x':
        solid([local(-h * 0.7, -h * 0.7), local(h * 0.7, h * 0.7)]);
        solid([local(-h * 0.7, h * 0.7), local(h * 0.7, -h * 0.7)]);
        break;
      case 'L':
        solid([local(-h * 0.3, h * 1.6), local(-h * 0.3, h * 0.3), local(h * 0.5, h * 0.3)]);
        break;
      case 'circle':
        out.push({ k: 'arc', c: p, r: h, a0: 0, a1: TAU, full: true, color: st.color, lw: st.lw, dash: null });
        break;
      case 'dot':
        out.push({ k: 'arc', c: p, r: h, a0: 0, a1: TAU, full: true, color: st.color, lw: st.lw, dash: null, fill: true });
        break;
    }
  }
}

function arrowHead(tip: Vec2, ang: number, size: number): Vec2[] {
  const back = polar(tip, ang + Math.PI, size);
  const w = size * 0.33;
  return [tip, polar(back, ang + Math.PI / 2, w), polar(back, ang - Math.PI / 2, w)];
}

/** Text rotation that keeps text readable under a (possibly mirrored) transform. */
export function readableRotation(m: Mat, rot: number): number {
  const xd = matApplyVec(m, { x: Math.cos(rot), y: Math.sin(rot) });
  if (matDet(m) >= 0) return Math.atan2(xd.y, xd.x);
  const up = matApplyVec(m, { x: -Math.sin(rot), y: Math.cos(rot) });
  const a = Math.atan2(xd.y, xd.x);
  const b = Math.atan2(up.y, up.x) - Math.PI / 2;
  return Math.cos(a) >= Math.cos(b) ? a : b;
}

function transformArc(m: Mat, c: Vec2, r: number, a0: number, a1: number): { c: Vec2; r: number; a0: number; a1: number } {
  const c2 = matApply(m, c);
  const s = matScaleFactor(m);
  const rot = matRotation(m);
  if (matDet(m) >= 0) return { c: c2, r: r * s, a0: a0 + rot, a1: a1 + rot };
  return { c: c2, r: r * s, a0: rot - a1, a1: rot - a0 };
}

const MAX_DEPTH = 12;

/** Flatten one entity into primitives (appended to out). */
export function flattenEntity(ctx: FlattenCtx, e: Entity, out: Prim[] = []): Prim[] {
  const m = ctx.m;
  const T = (p: Vec2) => matApply(m, p);
  const s = ctx.doc.settings;
  switch (e.type) {
    case 'line': {
      pushPath(out, [T(e.p1), T(e.p2)], false, strokeFor(ctx, e));
      break;
    }
    case 'polyline': {
      if (e.pts.length < 1) break;
      const st = strokeFor(ctx, e);
      const pts: Vec2[] = [];
      const n = e.pts.length;
      const segs = e.closed ? n : n - 1;
      pts.push(e.pts[0]);
      for (let i = 0; i < segs; i++) {
        const a = e.pts[i];
        const b = e.pts[(i + 1) % n];
        const bu = e.bulges?.[i] ?? 0;
        if (Math.abs(bu) > 1e-9) {
          const arc = bulgePoints(a, b, bu);
          for (let j = 1; j < arc.length; j++) pts.push(arc[j]);
        } else pts.push(b);
      }
      if (e.closed && pts.length > 1) pts.pop();
      const wpts = pts.map(T);
      const width = e.width ? e.width * matScaleFactor(m) : undefined;
      if (wpts.length === 1) wpts.push(wpts[0]);
      pushPath(out, wpts, e.closed, st, width);
      if (e.arrows && (e.arrows.start || e.arrows.end || e.arrows.mid) && wpts.length >= 2) {
        const size = (e.arrows.size ?? s.arrowSize) * s.symbolScale * (ctx.bb ? matScaleFactor(m) : 1);
        const fillArrow = (tip: Vec2, ang: number) =>
          out.push({ k: 'poly', pts: arrowHead(tip, ang, size), closed: true, color: st.color, lw: st.lw, dash: null, fill: true });
        const path = e.closed ? [...wpts, wpts[0]] : wpts;
        if (e.arrows.end) {
          const a = path[path.length - 2];
          const b = path[path.length - 1];
          fillArrow(b, angleOf(a, b));
        }
        if (e.arrows.start) {
          const a = path[0];
          const b = path[1];
          const ang = angleOf(a, b);
          fillArrow(polar(a, ang, Math.min(size, dist(a, b))), ang);
        }
        if (e.arrows.mid) {
          // Arrow at the middle of each original vertex-to-vertex run that is long enough.
          const verts = e.pts.map(T);
          const vs = e.closed ? [...verts, verts[0]] : verts;
          for (let i = 1; i < vs.length; i++) {
            const a = vs[i - 1];
            const b = vs[i];
            if (dist(a, b) < size * 3) continue;
            const ang = angleOf(a, b);
            fillArrow(polar(lerp(a, b, 0.5), ang, size / 2), ang);
          }
        }
      }
      break;
    }
    case 'circle': {
      const st = strokeFor(ctx, e);
      if (matIsUniform(m)) {
        const c = T(e.c);
        const r = e.r * matScaleFactor(m);
        if (st.lt?.marks?.length || st.dash) {
          pushPath(out, arcPoints(c, r, 0, TAU, TAU / 96), true, st);
        } else out.push({ k: 'arc', c, r, a0: 0, a1: TAU, full: true, color: st.color, lw: st.lw, dash: st.dash });
      } else {
        pushPath(out, arcPoints(e.c, e.r, 0, TAU, TAU / 96).map(T), true, st);
      }
      break;
    }
    case 'arc': {
      const st = strokeFor(ctx, e);
      if (matIsUniform(m) && !st.lt?.marks?.length) {
        const a = transformArc(m, e.c, e.r, e.a0, e.a1);
        out.push({ k: 'arc', c: a.c, r: a.r, a0: a.a0, a1: a.a1, full: false, color: st.color, lw: st.lw, dash: st.dash });
      } else {
        pushPath(out, arcPoints(e.c, e.r, e.a0, e.a1).map(T), false, st);
      }
      break;
    }
    case 'ellipse': {
      const st = strokeFor(ctx, e);
      const full = Math.abs(arcSweep(e.a0, e.a1) - TAU) < 1e-9;
      const pts = ellipsePoints(e.c, e.rx, e.ry, e.rot, e.a0, full ? e.a0 + TAU : e.a1).map(T);
      if (full) pts.pop();
      pushPath(out, pts, full, st);
      break;
    }
    case 'text': {
      if (!e.text) break;
      const color = resolveColor(ctx, e);
      out.push({
        k: 'text',
        p: T(e.p),
        text: e.text,
        h: e.height * matScaleFactor(m),
        rot: readableRotation(m, e.rot),
        align: e.align,
        valign: e.valign,
        wf: e.widthFactor ?? 1,
        oblique: e.oblique ?? 0,
        font: e.font || DEFAULT_FONT,
        color,
      });
      break;
    }
    case 'mtext': {
      const color = resolveColor(ctx, e);
      for (const line of layoutMText(e)) {
        out.push({
          k: 'text',
          p: T(line.p),
          text: line.text,
          h: e.height * matScaleFactor(m),
          rot: readableRotation(m, e.rot),
          align: line.align,
          valign: 'baseline',
          wf: 1,
          oblique: 0,
          font: e.font || DEFAULT_FONT,
          color,
        });
      }
      break;
    }
    case 'insert': {
      if (ctx.depth >= MAX_DEPTH) break;
      const def = ctx.doc.blocks.get(e.block);
      const layer = layerFor(ctx, e);
      const bb: ByBlock = {
        color: resolveColor(ctx, e),
        linetype: resolveLinetypeName(ctx, e),
        lineweight: resolveLineweight(ctx, e),
        layer,
      };
      const M = matMul(m, matInsert(e.p, e.sx, e.sy, e.rot, def?.base));
      if (!def) {
        const c = T(e.p);
        const d = 2 * s.symbolScale;
        out.push({ k: 'poly', pts: [add(c, { x: -d, y: -d }), add(c, { x: d, y: d })], closed: false, color: '#ff00ff', lw: 0.25, dash: null });
        out.push({ k: 'poly', pts: [add(c, { x: -d, y: d }), add(c, { x: d, y: -d })], closed: false, color: '#ff00ff', lw: 0.25, dash: null });
        break;
      }
      const sub: FlattenCtx = { doc: ctx.doc, m: M, depth: ctx.depth + 1, bb };
      for (const be of def.entities) {
        if (!entityVisible(ctx.doc, be, layer)) continue;
        flattenEntity(sub, be, out);
      }
      // Attributes live in block-local coordinates but are positioned relative to the base point.
      const Ma = matMul(m, matInsert(e.p, e.sx, e.sy, e.rot, def.base));
      for (const at of e.attribs) {
        if (at.invisible || !at.value) continue;
        out.push({
          k: 'text',
          p: matApply(Ma, at.p),
          text: at.value,
          h: at.height * matScaleFactor(Ma),
          rot: readableRotation(Ma, at.rot),
          align: at.align,
          valign: at.valign,
          wf: at.widthFactor ?? 1,
          oblique: 0,
          font: DEFAULT_FONT,
          color: at.color ?? bb.color,
        });
      }
      break;
    }
    case 'hatch': {
      const st = strokeFor(ctx, e);
      const loops = e.loops.filter((l) => l.length >= 3).map((l) => l.map(T));
      if (!loops.length) break;
      if (e.pattern.toUpperCase() === 'SOLID') {
        // Even-odd fill: emit all loops in one poly separated by NaN breaks.
        const pts: Vec2[] = [];
        loops.forEach((l, i) => {
          if (i) pts.push({ x: NaN, y: NaN });
          pts.push(...l);
        });
        out.push({ k: 'poly', pts, closed: true, color: st.color, lw: st.lw, dash: null, fill: true });
      } else {
        const scale = (e.patternScale || 1) * (s.symbolScale || 1) * matScaleFactor(m);
        for (const seg of hatchLines(loops, e.pattern, scale, (e.patternAngle ?? 0) + matRotation(m)))
          out.push({ k: 'poly', pts: seg, closed: false, color: st.color, lw: st.lw, dash: null });
      }
      break;
    }
    case 'wipeout': {
      if (e.pts.length < 3) break;
      out.push({ k: 'wipe', pts: e.pts.map(T), frame: !!e.frame, color: resolveColor(ctx, e), lw: resolveLineweight(ctx, e) });
      break;
    }
    case 'point': {
      const st = strokeFor(ctx, e);
      const p = T(e.p);
      const d = 0.5 * s.symbolScale;
      out.push({ k: 'poly', pts: [add(p, { x: -d, y: 0 }), add(p, { x: d, y: 0 })], closed: false, color: st.color, lw: st.lw, dash: null });
      out.push({ k: 'poly', pts: [add(p, { x: 0, y: -d }), add(p, { x: 0, y: d })], closed: false, color: st.color, lw: st.lw, dash: null });
      break;
    }
    case 'dimension': {
      flattenDimension(ctx, e, out);
      break;
    }
    case 'image': {
      const p = T(e.p);
      const sc = matScaleFactor(m);
      out.push({ k: 'image', p, w: e.w * sc, h: e.h * sc, rot: e.rot + matRotation(m), asset: e.asset, opacity: e.opacity ?? 1 });
      break;
    }
  }
  return out;
}

function flattenDimension(ctx: FlattenCtx, e: Extract<Entity, { type: 'dimension' }>, out: Prim[]) {
  const s = ctx.doc.settings;
  const st = strokeFor(ctx, e);
  const T = (p: Vec2) => matApply(ctx.m, p);
  const th = (e.textHeight ?? s.textHeight) * s.symbolScale;
  const asz = (e.arrowSize ?? 2.5) * s.symbolScale;
  let dir: Vec2;
  if (e.kind === 'horizontal') dir = { x: 1, y: 0 };
  else if (e.kind === 'vertical') dir = { x: 0, y: 1 };
  else dir = norm(sub(e.p2, e.p1));
  if (Math.hypot(dir.x, dir.y) < 1e-12) dir = { x: 1, y: 0 };
  const n = perp(dir);
  // Dimension line passes through pos, parallel to dir.
  const d1 = add(e.pos, mul(dir, dot(sub(e.p1, e.pos), dir)));
  const d2 = add(e.pos, mul(dir, dot(sub(e.p2, e.pos), dir)));
  const measured = Math.abs(dot(sub(e.p2, e.p1), dir));
  const ext = (p: Vec2, d: Vec2) => {
    const v = sub(d, p);
    const l = Math.hypot(v.x, v.y);
    if (l < 1e-9) return;
    const u = mul(v, 1 / l);
    const gap = 0.6 * s.symbolScale;
    const over = 1.25 * s.symbolScale;
    out.push({ k: 'poly', pts: [T(add(p, mul(u, gap))), T(add(d, mul(u, over)))], closed: false, color: st.color, lw: st.lw, dash: null });
  };
  ext(e.p1, d1);
  ext(e.p2, d2);
  out.push({ k: 'poly', pts: [T(d1), T(d2)], closed: false, color: st.color, lw: st.lw, dash: null });
  const ang = angleOf(d1, d2);
  if (dist(d1, d2) > 1e-9) {
    out.push({ k: 'poly', pts: arrowHead(d1, ang + Math.PI, asz).map(T), closed: true, color: st.color, lw: st.lw, dash: null, fill: true });
    out.push({ k: 'poly', pts: arrowHead(d2, ang, asz).map(T), closed: true, color: st.color, lw: st.lw, dash: null, fill: true });
  }
  const value = fmt(measured, 2);
  const text = (e.text ?? '<>').replace('<>', value);
  let tang = ang;
  if (tang > Math.PI / 2 + 1e-6 || tang < -Math.PI / 2 + 1e-6) tang += Math.PI;
  const tp = add(lerp(d1, d2, 0.5), mul(n, (dot(n, { x: -Math.sin(tang), y: Math.cos(tang) }) >= 0 ? 1 : -1) * th * 0.4));
  out.push({
    k: 'text',
    p: T(tp),
    text,
    h: th * matScaleFactor(ctx.m),
    rot: readableRotation(ctx.m, tang),
    align: 'center',
    valign: 'bottom',
    wf: 1,
    oblique: 0,
    font: DEFAULT_FONT,
    color: st.color,
  });
}

/** Lay out mtext into single lines (local coords, baseline points). */
export function layoutMText(e: MTextEnt): { p: Vec2; text: string; align: HAlign }[] {
  const font = e.font || DEFAULT_FONT;
  const paras = e.text.split(/\r?\n/);
  const lines: string[] = [];
  for (const para of paras) {
    if (!e.width || e.width <= 0) {
      lines.push(para);
      continue;
    }
    const words = para.split(/(\s+)/);
    let cur = '';
    for (const w of words) {
      const trial = cur + w;
      if (cur.trim() && textWidth(trial.trimEnd(), e.height, font) > e.width) {
        lines.push(cur.trimEnd());
        cur = w.trimStart();
      } else cur = trial;
    }
    lines.push(cur.trimEnd());
  }
  const lh = e.height * (5 / 3) * (e.lineSpacing ?? 1);
  const attach = e.attach || 1;
  const col = (attach - 1) % 3; // 0 left 1 center 2 right
  const row = Math.floor((attach - 1) / 3); // 0 top 1 middle 2 bottom
  const align: HAlign = col === 0 ? 'left' : col === 1 ? 'center' : 'right';
  const totalH = e.height + (lines.length - 1) * lh;
  // y of first baseline relative to insertion point (local, before rotation)
  let y0: number;
  if (row === 0) y0 = -e.height;
  else if (row === 1) y0 = -e.height + totalH / 2;
  else y0 = -e.height + totalH;
  const res: { p: Vec2; text: string; align: HAlign }[] = [];
  lines.forEach((t, i) => {
    const local = { x: 0, y: y0 - i * lh };
    res.push({ p: add(e.p, rotate(local, e.rot)), text: t, align });
  });
  return res;
}

// ------------------------------------------------------------ hatch lines

const HATCH_PATTERNS: Record<string, { ang: number; space: number; off?: number }[]> = {
  ANSI31: [{ ang: 45, space: 3.175 }],
  ANSI32: [{ ang: 45, space: 9.525 }, { ang: 45, space: 9.525, off: 3.175 }],
  ANSI37: [{ ang: 45, space: 3.175 }, { ang: 135, space: 3.175 }],
  NET: [{ ang: 0, space: 3.175 }, { ang: 90, space: 3.175 }],
  LINE: [{ ang: 0, space: 3.175 }],
  DOTS: [{ ang: 0, space: 2 }],
  CROSS: [{ ang: 0, space: 6 }, { ang: 90, space: 6 }],
};

export function hatchLines(loops: Vec2[][], pattern: string, scale: number, angle: number): Vec2[][] {
  const fam = HATCH_PATTERNS[pattern.toUpperCase()] ?? HATCH_PATTERNS.ANSI31;
  const segs: Vec2[][] = [];
  for (const f of fam) {
    const a = (f.ang * Math.PI) / 180 + angle;
    const space = Math.max(1e-9, f.space * scale);
    // rotate loops by -a so hatch lines become horizontal
    const rl = loops.map((l) => l.map((p) => rotate(p, -a)));
    let minY = Infinity;
    let maxY = -Infinity;
    for (const l of rl) for (const p of l) {
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    if ((maxY - minY) / space > 5000) continue;
    const off = (f.off ?? 0) * scale;
    for (let y = Math.ceil((minY - off) / space) * space + off; y <= maxY; y += space) {
      const xs: number[] = [];
      for (const l of rl) {
        for (let i = 0; i < l.length; i++) {
          const p = l[i];
          const q = l[(i + 1) % l.length];
          if (p.y > y !== q.y > y) xs.push(p.x + ((y - p.y) * (q.x - p.x)) / (q.y - p.y));
        }
      }
      xs.sort((x1, x2) => x1 - x2);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        segs.push([rotate({ x: xs[i], y }, a), rotate({ x: xs[i + 1], y }, a)]);
      }
    }
  }
  return segs;
}

// ----------------------------------------------------------- visibility

export function entityVisible(doc: Drawing, e: Entity, parentLayer?: Layer): boolean {
  const l = parentLayer && e.layer === '0' ? parentLayer : doc.layers.get(e.layer);
  if (!l) return true;
  return l.on && !l.frozen;
}

// ------------------------------------------------------------- bboxes

export function primsBBox(prims: Prim[]): BBox {
  const b = bboxEmpty();
  for (const p of prims) primBBox(p, b);
  return b;
}

export function textCorners(t: TextPrim): Vec2[] {
  const w = textWidth(t.text, t.h, t.font, t.wf);
  const { dx, dy } = textAnchorOffset(w, t.h, t.align, t.valign);
  const desc = t.h * 0.3;
  const corners = [
    { x: dx, y: dy - desc },
    { x: dx + w, y: dy - desc },
    { x: dx + w, y: dy + t.h * 1.05 },
    { x: dx, y: dy + t.h * 1.05 },
  ];
  return corners.map((c) => add(t.p, rotate(c, t.rot)));
}

export function imageCorners(im: { p: Vec2; w: number; h: number; rot: number }): Vec2[] {
  return [
    im.p,
    add(im.p, rotate({ x: im.w, y: 0 }, im.rot)),
    add(im.p, rotate({ x: im.w, y: im.h }, im.rot)),
    add(im.p, rotate({ x: 0, y: im.h }, im.rot)),
  ];
}

export function primBBox(p: Prim, b: BBox = bboxEmpty()): BBox {
  switch (p.k) {
    case 'poly': {
      const hw = (p.width ?? 0) / 2;
      for (const q of p.pts) {
        if (Number.isNaN(q.x)) continue;
        bboxAdd(b, { x: q.x - hw, y: q.y - hw });
        bboxAdd(b, { x: q.x + hw, y: q.y + hw });
      }
      break;
    }
    case 'arc': {
      if (p.full) {
        bboxAdd(b, { x: p.c.x - p.r, y: p.c.y - p.r });
        bboxAdd(b, { x: p.c.x + p.r, y: p.c.y + p.r });
      } else {
        bboxAdd(b, polar(p.c, p.a0, p.r));
        bboxAdd(b, polar(p.c, p.a1, p.r));
        for (let k = 0; k < 4; k++) {
          const a = (k * Math.PI) / 2;
          if (angleInArc(a, p.a0, p.a1)) bboxAdd(b, polar(p.c, a, p.r));
        }
      }
      break;
    }
    case 'text':
      for (const c of textCorners(p)) bboxAdd(b, c);
      break;
    case 'image':
      for (const c of imageCorners(p)) bboxAdd(b, c);
      break;
    case 'wipe':
      for (const q of p.pts) bboxAdd(b, q);
      break;
  }
  return b;
}

export function flattenRoot(doc: Drawing, e: Entity): Prim[] {
  const out = flattenEntity({ doc, m: matIdentity(), depth: 0, bb: null }, e, []);
  const op = e.opacity;
  if (op !== undefined && op < 1) for (const p of out) if (p.k === 'poly' || p.k === 'arc') p.op = Math.max(0, op);
  return out;
}
