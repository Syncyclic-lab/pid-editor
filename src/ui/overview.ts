// A small map of the whole sheet while only a part of it is on screen: a frame shows where you are,
// and pressing or dragging on the map goes there.

import type { App } from '../app/app';
import type { BBox } from '../core/geom';
import { drawPrims } from '../render/canvas-draw';
import type { Prim } from '../render/flatten';
import { View } from '../render/view';
import { h } from './dom';

const LONG = 208; // px, the longer side
const TALL = 150;
const some = (b: BBox) => b.maxX >= b.minX && b.maxY >= b.minY;

export class Overview {
  private canvas = h('canvas', { 'aria-label': 'Map of the sheet. Press where you want to go' });
  el = h('div', { class: 'overview', hidden: true }, this.canvas);
  private map = new View();
  private picture: HTMLCanvasElement | null = null;
  private stale = true;
  private timer = 0;
  private held = false;

  constructor(private app: App) {
    const stale = () => {
      this.stale = true;
      app.renderer.requestOverlay();
    };
    app.doc.on('change', stale);
    app.on('settings', stale);
    app.renderer.hooks.push(() => this.update());
    this.canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.held = true;
      this.canvas.setPointerCapture(e.pointerId);
      app.view.pushHistory();
      this.goTo(e);
    });
    this.canvas.addEventListener('pointermove', (e) => this.held && this.goTo(e));
    for (const ev of ['pointerup', 'pointercancel'] as const)
      this.canvas.addEventListener(ev, () => {
        this.held = false;
        this.update();
      });
  }

  private goTo(e: PointerEvent) {
    const r = this.canvas.getBoundingClientRect();
    this.app.view.centerOn(this.map.toWorld({ x: e.clientX - r.left, y: e.clientY - r.top }), true);
  }

  private update() {
    const { app } = this;
    const all = app.scene.getExtents();
    // (it stays while a finger is on it)
    const on = this.held || (app.settings.overview && some(all) && cropped(app.view, all));
    this.el.hidden = !on || !this.picture;
    if (!on) return;
    if (this.stale && !this.timer)
      this.timer = window.setTimeout(() => {
        this.timer = 0;
        this.stale = false;
        this.paint(app.scene.getExtents());
        this.update();
      }, 80);
    this.frame();
  }

  private paint(all: BBox) {
    if (!some(all)) return;
    const dpr = this.app.renderer.dpr;
    const w = Math.max(all.maxX - all.minX, 1e-6);
    const ht = Math.max(all.maxY - all.minY, 1e-6);
    const k = Math.min(LONG / w, TALL / ht);
    this.map.width = Math.max(60, Math.round(w * k));
    this.map.height = Math.max(40, Math.round(ht * k));
    this.map.fit(all, 0.03, false);
    const pic = document.createElement('canvas');
    pic.width = this.map.width * dpr;
    pic.height = this.map.height * dpr;
    const ctx = pic.getContext('2d')!;
    const o = this.app.renderer.baseOpts();
    ctx.fillStyle = o.bg;
    ctx.fillRect(0, 0, pic.width, pic.height);
    const prims: Prim[] = [];
    for (const e of this.app.scene.queryEntities(all)) for (const p of this.app.scene.prims(e)) prims.push(p);
    drawPrims(ctx, prims, this.map, { ...o, lwDisplay: false, alpha: 0.7 });
    this.picture = pic;
    this.canvas.width = pic.width;
    this.canvas.height = pic.height;
    this.canvas.style.width = `${this.map.width}px`;
    this.canvas.style.height = `${this.map.height}px`;
  }

  /** The picture with the frame of what is on screen. */
  private frame() {
    if (!this.picture) return;
    const ctx = this.canvas.getContext('2d')!;
    const { dpr, colors } = this.app.renderer;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.picture, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const b = this.app.view.freeBBox();
    const a = this.map.toScreen({ x: b.minX, y: b.maxY });
    const z = this.map.toScreen({ x: b.maxX, y: b.minY });
    // kept inside the map, and big enough to see
    const x = Math.max(1, Math.min(this.map.width - 8, a.x));
    const y = Math.max(1, Math.min(this.map.height - 8, a.y));
    const w = Math.max(7, Math.min(this.map.width - 1, z.x) - x);
    const ht = Math.max(7, Math.min(this.map.height - 1, z.y) - y);
    ctx.fillStyle = colors.sel;
    ctx.globalAlpha = 0.16;
    ctx.fillRect(x, y, w, ht);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = colors.sel;
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, w, ht);
  }
}

/** Whether a good part of the sheet is outside the window. */
export function cropped(view: View, all: BBox): boolean {
  const v = view.freeBBox();
  const seen = (a: number, b: number, lo: number, hi: number) => (hi > lo ? Math.max(0, Math.min(b, hi) - Math.max(a, lo)) / (hi - lo) : 1);
  return seen(v.minX, v.maxX, all.minX, all.maxX) * seen(v.minY, v.maxY, all.minY, all.maxY) < 0.8;
}
