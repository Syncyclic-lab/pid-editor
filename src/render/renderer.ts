// Two-layer canvas renderer: a main layer for drawing content and an overlay
// layer for cursor, selection highlight, grips, previews and snap markers.

import { inkOnPaper } from '../core/colors';
import type { Drawing } from '../core/document';
import type { Vec2 } from '../core/geom';
import type { Entity } from '../core/types';
import { drawPrims, type DrawOpts } from './canvas-draw';
import { type Prim, flattenRoot } from './flatten';
import type { Scene } from './scene';
import type { View } from './view';

export interface Grip {
  id: string;
  index: number;
  p: Vec2;
  /** Drawn this far (px) from p, so handles stay clear of a small symbol. */
  dx?: number;
  dy?: number;
  /** A round handle that turns the object. */
  turns?: boolean;
  cursor?: string;
  hint?: string;
  /** The object after the handle was dragged to p (default: moveGrip). */
  edit?: (p: Vec2) => Entity;
}

export interface OverlayState {
  /** Cursor position (screen px) or null when outside the canvas. */
  cursor: Vec2 | null;
  /** 'select' = crosshair + pickbox, 'point' = crosshair only, 'pick' = pickbox only. */
  cursorMode: 'select' | 'point' | 'pick';
  snap: { p: Vec2; kind: string } | null;
  preview: Entity[];
  /** Rubber band line in world coordinates. */
  rubber: { a: Vec2; b: Vec2 } | null;
  /** Selection window in world coordinates. */
  box: { a: Vec2; b: Vec2; crossing: boolean } | null;
  tracking: { from: Vec2; to: Vec2; label?: string } | null;
  hover: string | null;
  hotGrip: Grip | null;
  tooltip: string | null;
  /** A finger held still here: the next move draws a selection window. */
  hold: Vec2 | null;
  /** Entities highlighted in addition to the selection (e.g. "select objects" set). */
  highlight: Set<string>;
}

export type OverlayHook = (ctx: CanvasRenderingContext2D, view: View, dpr: number) => void;

export const THEMES = {
  dark: { bg: '#121a1f', fg: '#e8eaed', grid: 'rgba(255,255,255,0.07)', gridMajor: 'rgba(255,255,255,0.14)', cursor: '#ffffff', sel: '#3da5ff', hover: '#7cc4ff' },
  light: { bg: '#ffffff', fg: '#000000', grid: 'rgba(0,0,0,0.06)', gridMajor: 'rgba(0,0,0,0.12)', cursor: '#222222', sel: '#0a78d6', hover: '#4aa3e8' },
};

export class Renderer {
  main: HTMLCanvasElement;
  over: HTMLCanvasElement;
  private mctx: CanvasRenderingContext2D;
  private octx: CanvasRenderingContext2D;
  dpr = 1;
  theme: 'dark' | 'light' = 'dark';
  showGrid = false;
  lwDisplay = false;
  selection: Set<string> = new Set();
  grips: Grip[] = [];
  overlay: OverlayState = {
    cursor: null,
    cursorMode: 'select',
    snap: null,
    preview: [],
    rubber: null,
    box: null,
    tracking: null,
    hover: null,
    hotGrip: null,
    tooltip: null,
    hold: null,
    highlight: new Set(),
  };
  hooks: OverlayHook[] = [];
  /** Extra prims drawn on the main layer (e.g. temporary markers). */
  mainHooks: OverlayHook[] = [];
  /** When set (block editing), entities it rejects are drawn faded. */
  focus: ((e: Entity) => boolean) | null = null;
  /** Not drawn: being dragged, the overlay shows them. */
  hidden: Set<string> | null = null;
  private mainDirty = true;
  private overDirty = true;
  private raf = 0;
  private images = new Map<string, HTMLImageElement>();
  /** Pickbox size in px. */
  pickbox = 5;
  /** Bigger handles, for fingers. */
  coarse = false;
  lastFrameMs = 0;
  /** Duration of the last full redraw of the main layer (ms). */
  lastFullMs = 0;
  /** Full redraws slower than this use the cached frame while panning/zooming. */
  interactiveThresholdMs = 12;
  /** True when the pending main redraw was caused by something other than a view change. */
  private contentDirty = true;
  private snap: HTMLCanvasElement | null = null;
  private snapView: { scale: number; ox: number; oy: number } | null = null;
  private selSnap: HTMLCanvasElement | null = null;
  private selDirty = true;
  private selCount = 0;
  private selSig = '';
  private ro: ResizeObserver;
  private settleTimer = 0;

  constructor(
    private container: HTMLElement,
    public doc: Drawing,
    public scene: Scene,
    public view: View,
  ) {
    this.main = document.createElement('canvas');
    this.over = document.createElement('canvas');
    this.main.className = 'cv-main';
    this.over.className = 'cv-over';
    container.append(this.main, this.over);
    this.mctx = this.main.getContext('2d')!;
    this.octx = this.over.getContext('2d')!;
    view.onChange = () => this.requestViewRender();
    doc.on('change', (ch) => {
      if (ch.assets || ch.full) this.images.clear();
      this.requestRender();
    });
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    this.resize();
  }

  get colors() {
    return THEMES[this.theme];
  }

  resize() {
    const r = this.container.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.floor(r.width));
    const h = Math.max(1, Math.floor(r.height));
    for (const c of [this.main, this.over]) {
      c.width = Math.floor(w * this.dpr);
      c.height = Math.floor(h * this.dpr);
      c.style.width = w + 'px';
      c.style.height = h + 'px';
    }
    this.snapView = null;
    this.selDirty = true;
    if (this.view.width !== w || this.view.height !== h) this.view.resize(w, h);
    this.requestRender();
  }

  requestRender() {
    this.contentDirty = true;
    this.mainDirty = true;
    this.selDirty = true;
    this.overDirty = true;
    this.schedule();
  }

  /** Redraw after a pure view change (pan / zoom). */
  requestViewRender() {
    this.mainDirty = true;
    this.selDirty = true;
    this.overDirty = true;
    this.schedule();
  }

  invalidateSelection() {
    this.selDirty = true;
    this.requestOverlay();
  }

  destroy() {
    if (this.raf) cancelAnimationFrame(this.raf);
    clearTimeout(this.settleTimer);
    this.ro.disconnect();
  }

  requestOverlay() {
    this.overDirty = true;
    this.schedule();
  }

  private schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      const t0 = performance.now();
      if (this.mainDirty) {
        if (!this.contentDirty && this.canDrawFast()) this.drawFast();
        else this.drawMain();
      }
      if (this.overDirty) this.drawOverlay();
      this.lastFrameMs = performance.now() - t0;
    });
  }

  /** Force a synchronous redraw (tests / export). */
  flush() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.drawMain();
    this.drawOverlay();
  }

  getImage = (asset: string): CanvasImageSource | null => {
    let img = this.images.get(asset);
    if (!img) {
      const src = this.doc.assets.get(asset);
      if (!src) return null;
      img = new Image();
      img.onload = () => this.requestRender();
      img.src = src;
      this.images.set(asset, img);
    }
    return img.complete && img.naturalWidth ? img : null;
  };

  baseOpts(): DrawOpts {
    const c = this.colors;
    return { dpr: this.dpr, fg: c.fg, bg: c.bg, lwDisplay: this.lwDisplay, getImage: this.getImage, ...(this.theme === 'light' && { mapColor: inkOnPaper }) };
  }

  private canDrawFast(): boolean {
    return !!this.snap && !!this.snapView && this.lastFullMs > this.interactiveThresholdMs;
  }

  /** Show the last full frame transformed to the new view, then schedule a full redraw once the view settles. */
  private drawFast() {
    this.mainDirty = false;
    const s0 = this.snapView!;
    const v = this.view;
    const k = v.scale / s0.scale;
    const ctx = this.mctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.colors.bg;
    ctx.fillRect(0, 0, this.main.width, this.main.height);
    ctx.setTransform(k, 0, 0, k, (v.ox - s0.ox * k) * this.dpr, (v.oy - s0.oy * k) * this.dpr);
    ctx.drawImage(this.snap!, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    clearTimeout(this.settleTimer);
    this.settleTimer = window.setTimeout(() => this.requestRender(), 120);
  }

  private saveSnap() {
    if (!this.snap) this.snap = document.createElement('canvas');
    if (this.snap.width !== this.main.width || this.snap.height !== this.main.height) {
      this.snap.width = this.main.width;
      this.snap.height = this.main.height;
    }
    const sc = this.snap.getContext('2d')!;
    sc.setTransform(1, 0, 0, 1, 0, 0);
    sc.drawImage(this.main, 0, 0);
    this.snapView = { scale: this.view.scale, ox: this.view.ox, oy: this.view.oy };
  }

  private drawMain() {
    const t0 = performance.now();
    this.mainDirty = false;
    this.contentDirty = false;
    clearTimeout(this.settleTimer);
    const ctx = this.mctx;
    const c = this.colors;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, this.main.width, this.main.height);
    if (this.showGrid) this.drawGrid(ctx);
    const vis = this.view.visibleBBox();
    const ents = this.scene.queryEntities(vis);
    const prims: Prim[] = [];
    const faded: Prim[] = [];
    const focus = this.focus;
    for (const e of ents) {
      if (this.hidden?.has(e.id)) continue;
      const ps = this.scene.prims(e);
      const into = focus && !focus(e) ? faded : prims;
      for (let i = 0; i < ps.length; i++) into.push(ps[i]);
    }
    if (faded.length) {
      drawPrims(ctx, faded, this.view, { ...this.baseOpts(), alpha: 0.22 });
    }
    drawPrims(ctx, prims, this.view, this.baseOpts());
    for (const h of this.mainHooks) {
      ctx.save();
      h(ctx, this.view, this.dpr);
      ctx.restore();
    }
    this.lastFullMs = performance.now() - t0;
    if (this.lastFullMs > this.interactiveThresholdMs) this.saveSnap();
    else this.snapView = null;
  }

  private drawGrid(ctx: CanvasRenderingContext2D) {
    const v = this.view;
    let sp = this.doc.settings.gridSpacing || 10;
    while (sp * v.scale < 8) sp *= 5;
    while (sp * v.scale > 200) sp /= 5;
    const b = v.visibleBBox();
    const x0 = Math.floor(b.minX / sp) * sp;
    const y0 = Math.floor(b.minY / sp) * sp;
    const dpr = this.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineWidth = 1;
    const major = sp * 5;
    ctx.beginPath();
    ctx.strokeStyle = this.colors.grid;
    for (let x = x0; x <= b.maxX; x += sp) {
      if (Math.abs(x / major - Math.round(x / major)) < 1e-6) continue;
      const sx = Math.round(v.toScreen({ x, y: 0 }).x) + 0.5;
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, v.height);
    }
    for (let y = y0; y <= b.maxY; y += sp) {
      if (Math.abs(y / major - Math.round(y / major)) < 1e-6) continue;
      const sy = Math.round(v.toScreen({ x: 0, y }).y) + 0.5;
      ctx.moveTo(0, sy);
      ctx.lineTo(v.width, sy);
    }
    ctx.stroke();
    ctx.beginPath();
    ctx.strokeStyle = this.colors.gridMajor;
    for (let x = Math.floor(b.minX / major) * major; x <= b.maxX; x += major) {
      const sx = Math.round(v.toScreen({ x, y: 0 }).x) + 0.5;
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, v.height);
    }
    for (let y = Math.floor(b.minY / major) * major; y <= b.maxY; y += major) {
      const sy = Math.round(v.toScreen({ x: 0, y }).y) + 0.5;
      ctx.moveTo(0, sy);
      ctx.lineTo(v.width, sy);
    }
    ctx.stroke();
  }

  private drawOverlay() {
    this.overDirty = false;
    const ctx = this.octx;
    const o = this.overlay;
    const c = this.colors;
    const dpr = this.dpr;
    const v = this.view;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.over.width, this.over.height);

    // Selection / highlight (cached on an offscreen canvas so pointermove does not re-render up to 5000 entities twice)
    const hl = new Set<string>([...this.selection, ...o.highlight].filter((id) => !this.hidden?.has(id)));
    if (hl.size) {
      let sig = String(hl.size);
      if (hl.size <= 32) {
        for (const id of hl) sig += ',' + id;
      } else {
        const it = hl.values();
        sig += ':' + (it.next().value ?? '') + ':' + this.doc.revision;
      }
      if (this.selDirty || sig !== this.selSig || hl.size !== this.selCount || !this.selSnap || this.selSnap.width !== this.over.width || this.selSnap.height !== this.over.height) {
        if (!this.selSnap) this.selSnap = document.createElement('canvas');
        if (this.selSnap.width !== this.over.width || this.selSnap.height !== this.over.height) {
          this.selSnap.width = this.over.width;
          this.selSnap.height = this.over.height;
        }
        const sctx = this.selSnap.getContext('2d')!;
        sctx.setTransform(1, 0, 0, 1, 0, 0);
        sctx.clearRect(0, 0, this.selSnap.width, this.selSnap.height);
        const prims: Prim[] = [];
        let count = 0;
        for (const id of hl) {
          const e = this.doc.entities.get(id);
          if (!e) continue;
          if (++count > 5000) break;
          const ps = this.scene.prims(e);
          for (let i = 0; i < ps.length; i++) prims.push(ps[i]);
        }
        drawPrims(sctx, prims, v, { ...this.baseOpts(), overrideColor: c.sel, extraWidth: 2, alpha: 0.35 });
        drawPrims(sctx, prims, v, { ...this.baseOpts(), overrideColor: c.sel, overrideDash: [6, 4], extraWidth: 0.5 });
        this.selDirty = false;
        this.selSig = sig;
        this.selCount = hl.size;
      }
      ctx.drawImage(this.selSnap, 0, 0);
    } else {
      this.selCount = 0;
      this.selSig = '';
    }
    if (o.hover && !hl.has(o.hover)) {
      const e = this.doc.entities.get(o.hover);
      if (e) drawPrims(ctx, this.scene.prims(e), v, { ...this.baseOpts(), overrideColor: c.hover, extraWidth: 1.5, alpha: 0.9 });
    }

    // Preview (transient) entities
    if (o.preview.length) {
      const prims: Prim[] = [];
      for (const e of o.preview) {
        try {
          for (const p of flattenRoot(this.doc, e)) prims.push(p);
        } catch {
          /* ignore */
        }
      }
      drawPrims(ctx, prims, v, { ...this.baseOpts(), alpha: 0.9 });
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Rubber band
    if (o.rubber) {
      const a = v.toScreen(o.rubber.a);
      const b = v.toScreen(o.rubber.b);
      ctx.strokeStyle = c.fg;
      ctx.globalAlpha = 0.6;
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }

    // Tracking line (ortho / polar)
    if (o.tracking) {
      const a = v.toScreen(o.tracking.from);
      const b = v.toScreen(o.tracking.to);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const l = Math.hypot(dx, dy) || 1;
      ctx.strokeStyle = '#2ecc71';
      ctx.setLineDash([3, 5]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(a.x + (dx / l) * 4000, a.y + (dy / l) * 4000);
      ctx.stroke();
      ctx.setLineDash([]);
      
    }

    // Handles
    if (this.grips.length && this.grips.length < 4000) {
      const r = this.coarse ? 8 : 5;
      ctx.lineWidth = this.coarse ? 2 : 1.5;
      for (const g of this.grips) {
        const at = v.toScreen(g.p);
        const x = at.x + (g.dx ?? 0);
        const y = at.y + (g.dy ?? 0);
        const hot = o.hotGrip && o.hotGrip.id === g.id && o.hotGrip.index === g.index;
        ctx.strokeStyle = c.sel;
        ctx.fillStyle = hot ? c.sel : c.bg;
        if (g.turns) {
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(at.x, at.y - 8);
          ctx.stroke();
        }
        ctx.beginPath();
        if (g.edit && !g.turns) ctx.rect(x - r + 1, y - r + 1, r * 2 - 2, r * 2 - 2);
        else ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    // A finger held still
    if (o.hold) {
      ctx.strokeStyle = c.sel;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(o.hold.x, o.hold.y, 34, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Selection window
    if (o.box) {
      const a = v.toScreen(o.box.a);
      const b = v.toScreen(o.box.b);
      const x = Math.min(a.x, b.x);
      const y = Math.min(a.y, b.y);
      const w = Math.abs(a.x - b.x);
      const h = Math.abs(a.y - b.y);
      ctx.fillStyle = o.box.crossing ? 'rgba(24,160,100,0.12)' : 'rgba(10,120,214,0.12)';
      ctx.strokeStyle = o.box.crossing ? '#18a064' : c.sel;
      ctx.setLineDash(o.box.crossing ? [5, 4] : []);
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x + 0.5, y + 0.5, w, h);
      ctx.setLineDash([]);
    }

    for (const hk of this.hooks) {
      ctx.save();
      hk(ctx, v, dpr);
      ctx.restore();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    // Snap marker
    if (o.snap) {
      const p = v.toScreen(o.snap.p);
      drawSnapMarker(ctx, p, o.snap.kind);
    }

    // Cross where a point will go (otherwise the ordinary mouse pointer shows)
    if (o.cursor) {
      const p = o.cursor;
      if (o.cursorMode === 'point') {
        const x = Math.round(p.x) + 0.5;
        const y = Math.round(p.y) + 0.5;
        for (const [color, width] of [[c.bg, 4], [c.cursor, 1.5]] as const) {
          ctx.strokeStyle = color;
          ctx.lineWidth = width;
          ctx.beginPath();
          ctx.moveTo(x - 13, y);
          ctx.lineTo(x - 4, y);
          ctx.moveTo(x + 4, y);
          ctx.lineTo(x + 13, y);
          ctx.moveTo(x, y - 13);
          ctx.lineTo(x, y - 4);
          ctx.moveTo(x, y + 4);
          ctx.lineTo(x, y + 13);
          ctx.stroke();
        }
      }
      if (o.tooltip) this.label(ctx, p.x + 16, p.y - 12, o.tooltip);
    }
  }

  private label(ctx: CanvasRenderingContext2D, x: number, y: number, text: string) {
    ctx.font = '11px system-ui, sans-serif';
    const w = ctx.measureText(text).width + 8;
    ctx.fillStyle = this.theme === 'dark' ? 'rgba(20,24,30,0.92)' : 'rgba(255,255,255,0.95)';
    ctx.strokeStyle = this.theme === 'dark' ? '#3a4452' : '#c7ccd4';
    ctx.fillRect(x, y - 13, w, 17);
    ctx.strokeRect(x + 0.5, y - 12.5, w, 17);
    ctx.fillStyle = this.theme === 'dark' ? '#e8eaed' : '#111';
    ctx.fillText(text, x + 4, y);
  }
}

export function drawSnapMarker(ctx: CanvasRenderingContext2D, p: Vec2, kind: string) {
  const s = 6;
  ctx.save();
  ctx.strokeStyle = '#ffb000';
  ctx.lineWidth = 2;
  ctx.beginPath();
  switch (kind) {
    case 'endpoint':
      ctx.rect(p.x - s, p.y - s, s * 2, s * 2);
      break;
    case 'midpoint':
      ctx.moveTo(p.x, p.y - s - 1);
      ctx.lineTo(p.x + s + 1, p.y + s);
      ctx.lineTo(p.x - s - 1, p.y + s);
      ctx.closePath();
      break;
    case 'center':
      ctx.arc(p.x, p.y, s, 0, Math.PI * 2);
      break;
    case 'quadrant':
      ctx.moveTo(p.x, p.y - s);
      ctx.lineTo(p.x + s, p.y);
      ctx.lineTo(p.x, p.y + s);
      ctx.lineTo(p.x - s, p.y);
      ctx.closePath();
      break;
    case 'intersection':
      ctx.moveTo(p.x - s, p.y - s);
      ctx.lineTo(p.x + s, p.y + s);
      ctx.moveTo(p.x + s, p.y - s);
      ctx.lineTo(p.x - s, p.y + s);
      break;
    case 'perpendicular':
      ctx.moveTo(p.x - s, p.y - s);
      ctx.lineTo(p.x - s, p.y + s);
      ctx.lineTo(p.x + s, p.y + s);
      ctx.moveTo(p.x - s, p.y);
      ctx.lineTo(p.x, p.y);
      ctx.lineTo(p.x, p.y + s);
      break;
    case 'nearest':
      ctx.moveTo(p.x - s, p.y - s);
      ctx.lineTo(p.x + s, p.y - s);
      ctx.lineTo(p.x - s, p.y + s);
      ctx.lineTo(p.x + s, p.y + s);
      ctx.closePath();
      break;
    case 'insertion':
      ctx.rect(p.x - s, p.y - s, s, s);
      ctx.rect(p.x, p.y, s, s);
      break;
    case 'port':
      ctx.arc(p.x, p.y, s, 0, Math.PI * 2);
      ctx.moveTo(p.x - s, p.y);
      ctx.lineTo(p.x + s, p.y);
      ctx.moveTo(p.x, p.y - s);
      ctx.lineTo(p.x, p.y + s);
      break;
    case 'node':
      ctx.arc(p.x, p.y, s, 0, Math.PI * 2);
      ctx.moveTo(p.x - s, p.y - s);
      ctx.lineTo(p.x + s, p.y + s);
      ctx.moveTo(p.x + s, p.y - s);
      ctx.lineTo(p.x - s, p.y + s);
      break;
    default:
      ctx.rect(p.x - s / 2, p.y - s / 2, s, s);
  }
  ctx.stroke();
  ctx.restore();
}
