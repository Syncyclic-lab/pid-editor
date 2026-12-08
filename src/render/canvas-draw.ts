// Draws primitives onto a Canvas 2D context.

import { CAP_RATIO, textAnchorOffset, textWidth } from '../core/text-metrics';
import type { Prim, TextPrim } from './flatten';
import type { View } from './view';

export interface DrawOpts {
  dpr: number;
  /** Foreground color used for 'FG'. */
  fg: string;
  /** Background color (wipeouts). */
  bg: string;
  /** Show lineweights. */
  lwDisplay: boolean;
  /** Override color for highlight drawing. */
  overrideColor?: string;
  /** Extra screen pixels added to stroke widths. */
  extraWidth?: number;
  /** Screen-space dash for highlight. */
  overrideDash?: number[];
  /** Global alpha multiplier. */
  alpha?: number;
  /** Map colors (e.g. monochrome plot). */
  mapColor?: (c: string) => string;
  /** Image lookup. */
  getImage?: (asset: string) => CanvasImageSource | null;
  /** Minimum text height in px to render text glyphs. */
  minTextPx?: number;
}

export function lwToPx(lw: number, display: boolean): number {
  if (!display) return 1;
  return Math.max(1, lw * 3.78 * 0.8);
}

export function drawPrims(ctx: CanvasRenderingContext2D, prims: Prim[], view: View, o: DrawOpts) {
  const s = view.scale;
  const dpr = o.dpr;
  const worldTf = () => ctx.setTransform(dpr * s, 0, 0, -dpr * s, dpr * view.ox, dpr * view.oy);
  const color = (c: string) => {
    if (o.overrideColor) return o.overrideColor;
    const r = c === 'FG' ? o.fg : c;
    return o.mapColor ? o.mapColor(r) : r;
  };
  ctx.save();
  ctx.globalAlpha = o.alpha ?? 1;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  worldTf();

  // Batch consecutive strokes with identical style into one path.
  let lastCol = '';
  let lastW = -1;
  let lastDash: number[] = [];
  let open = false;
  const flush = () => {
    if (open) {
      ctx.stroke();
      open = false;
    }
    lastCol = '';
    lastW = -1;
    lastDash = [];
  };
  const dashSame = (a: number[], b: number[]) => {
    if (a === b) return true;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  };
  const emptyDash: number[] = [];
  const baseA = o.alpha ?? 1;
  let curA = baseA;
  const setA = (a: number) => {
    if (a !== curA) {
      flush();
      ctx.globalAlpha = a;
      curA = a;
    }
  };
  const scaledOverrideDash = o.overrideDash ? o.overrideDash.map((d) => d / s) : null;

  for (const p of prims) {
    if (p.k === 'poly' || p.k === 'arc') {
      const col = color(p.color);
      setA(o.overrideColor ? baseA : baseA * (p.op ?? 1));
      if (p.fill) {
        flush();
        ctx.beginPath();
        if (p.k === 'poly') tracePoly(ctx, p.pts, true);
        else ctx.arc(p.c.x, p.c.y, p.r, p.a0, p.a1, false);
        ctx.fillStyle = col;
        ctx.fill('evenodd');
        if (o.overrideColor) {
          ctx.lineWidth = (1 + (o.extraWidth ?? 0)) / s;
          ctx.strokeStyle = col;
          ctx.stroke();
        }
        continue;
      }
      const wpx = lwToPx(p.lw, o.lwDisplay) + (o.extraWidth ?? 0);
      const worldW = p.k === 'poly' && p.width ? p.width : 0;
      const lineWidthWorld = Math.max(wpx / s, worldW);
      let dash: number[] = emptyDash;
      if (scaledOverrideDash) dash = scaledOverrideDash;
      else if (p.dash) {
        let total = 0;
        for (let i = 0; i < p.dash.length; i++) total += p.dash[i];
        if (total * s >= 3) dash = p.dash;
      }
      if (!open || col !== lastCol || lineWidthWorld !== lastW || !dashSame(dash, lastDash)) {
        flush();
        ctx.strokeStyle = col;
        ctx.lineWidth = lineWidthWorld;
        ctx.setLineDash(dash);
        ctx.beginPath();
        open = true;
        lastCol = col;
        lastW = lineWidthWorld;
        lastDash = dash;
      }
      if (p.k === 'poly') {
        // a dashed pattern restarts at every subpath; keep each poly as one subpath
        tracePoly(ctx, p.pts, p.closed);
      } else {
        ctx.moveTo(p.c.x + p.r * Math.cos(p.a0), p.c.y + p.r * Math.sin(p.a0));
        if (p.full) ctx.arc(p.c.x, p.c.y, p.r, p.a0, p.a0 + Math.PI * 2, false);
        else ctx.arc(p.c.x, p.c.y, p.r, p.a0, p.a1, false);
      }
    } else if (p.k === 'text') {
      setA(baseA);
      flush();
      drawText(ctx, p, view, o, color(p.color));
      worldTf();
    } else if (p.k === 'wipe') {
      setA(baseA);
      flush();
      ctx.beginPath();
      tracePoly(ctx, p.pts, true);
      if (!o.overrideColor) {
        ctx.fillStyle = o.bg;
        ctx.fill();
      }
      if (p.frame || o.overrideColor) {
        ctx.setLineDash(o.overrideDash ? o.overrideDash.map((d) => d / s) : []);
        ctx.strokeStyle = color(p.color);
        ctx.lineWidth = (1 + (o.extraWidth ?? 0)) / s;
        ctx.stroke();
      }
    } else if (p.k === 'image') {
      flush();
      const img = o.getImage?.(p.asset);
      ctx.save();
      ctx.translate(p.p.x, p.p.y);
      ctx.rotate(p.rot);
      ctx.scale(1, -1);
      if (img && !o.overrideColor) {
        ctx.globalAlpha = (o.alpha ?? 1) * p.opacity;
        ctx.drawImage(img, 0, -p.h, p.w, p.h);
      } else {
        ctx.strokeStyle = color('#808080');
        ctx.lineWidth = (1 + (o.extraWidth ?? 0)) / s;
        ctx.setLineDash(o.overrideDash ? o.overrideDash.map((d) => d / s) : []);
        ctx.strokeRect(0, -p.h, p.w, p.h);
      }
      ctx.restore();
    }
  }
  flush();
  ctx.restore();
}

function tracePoly(ctx: CanvasRenderingContext2D, pts: { x: number; y: number }[], closed: boolean) {
  let start = true;
  let first: { x: number; y: number } | null = null;
  for (const q of pts) {
    if (Number.isNaN(q.x)) {
      if (closed && first) ctx.closePath();
      start = true;
      continue;
    }
    if (start) {
      ctx.moveTo(q.x, q.y);
      first = q;
      start = false;
    } else ctx.lineTo(q.x, q.y);
  }
  if (closed && first) ctx.closePath();
}

function drawText(ctx: CanvasRenderingContext2D, t: TextPrim, view: View, o: DrawOpts, col: string) {
  const hpx = t.h * view.scale;
  const minPx = o.minTextPx ?? 1.5;
  const dpr = o.dpr;
  const sp = view.toScreen(t.p);
  const w = textWidth(t.text, t.h, t.font, t.wf);
  const { dx, dy } = textAnchorOffset(w, t.h, t.align, t.valign);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.translate(sp.x, sp.y);
  ctx.rotate(-t.rot);
  if (hpx < minPx) {
    // Greek tiny text as a line
    if (hpx * Math.max(1, t.text.length) < 0.5) return;
    ctx.strokeStyle = col;
    ctx.globalAlpha = (o.alpha ?? 1) * 0.5;
    ctx.lineWidth = Math.max(0.5, hpx * 0.6);
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(dx * view.scale, -(dy + t.h / 2) * view.scale);
    ctx.lineTo((dx + w) * view.scale, -(dy + t.h / 2) * view.scale);
    ctx.stroke();
    ctx.globalAlpha = o.alpha ?? 1;
    return;
  }
  if (t.oblique) ctx.transform(1, 0, -Math.tan(t.oblique), 1, 0, 0);
  ctx.translate(dx * view.scale, -dy * view.scale);
  ctx.scale(t.wf || 1, 1);
  ctx.font = `${hpx / CAP_RATIO}px ${t.font}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = col;
  ctx.fillText(t.text, 0, 0);
  if (o.overrideColor && (o.extraWidth ?? 0) > 0) {
    ctx.strokeStyle = col;
    ctx.lineWidth = 0.6;
    ctx.strokeText(t.text, 0, 0);
  }
}
