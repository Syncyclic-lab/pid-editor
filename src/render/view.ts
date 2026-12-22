import type { BBox, Vec2 } from '../core/geom';

/** World <-> screen transform. Screen is CSS pixels, y-down; world is y-up. */
export class View {
  /** Pixels per drawing unit. */
  scale = 2;
  ox = 0;
  oy = 0;
  width = 800;
  height = 600;
  private history: { scale: number; ox: number; oy: number }[] = [];
  onChange: (() => void) | null = null;
  /** Screen edges covered by toolbars and drawers (px): fitting keeps clear of them. */
  insets = { left: 0, right: 0, top: 0, bottom: 0 };

  toScreen(p: Vec2): Vec2 {
    return { x: p.x * this.scale + this.ox, y: -p.y * this.scale + this.oy };
  }

  toWorld(s: Vec2): Vec2 {
    return { x: (s.x - this.ox) / this.scale, y: -(s.y - this.oy) / this.scale };
  }

  /** World length for a number of screen pixels. */
  px(n: number): number {
    return n / this.scale;
  }

  visibleBBox(): BBox {
    const a = this.toWorld({ x: 0, y: this.height });
    const b = this.toWorld({ x: this.width, y: 0 });
    return { minX: a.x, minY: a.y, maxX: b.x, maxY: b.y };
  }

  private changed() {
    this.onChange?.();
  }

  pushHistory() {
    this.history.push({ scale: this.scale, ox: this.ox, oy: this.oy });
    if (this.history.length > 50) this.history.shift();
  }

  previous(): boolean {
    const h = this.history.pop();
    if (!h) return false;
    Object.assign(this, h);
    this.changed();
    return true;
  }

  zoomAt(screen: Vec2, factor: number) {
    const w = this.toWorld(screen);
    const ns = Math.min(1e7, Math.max(1e-7, this.scale * factor));
    this.scale = ns;
    this.ox = screen.x - w.x * ns;
    this.oy = screen.y + w.y * ns;
    this.changed();
  }

  panBy(dx: number, dy: number) {
    this.ox += dx;
    this.oy += dy;
    this.changed();
  }

  /** What is on screen clear of the toolbars and drawers. */
  freeBBox(): BBox {
    const { left, right, top, bottom } = this.insets;
    const a = this.toWorld({ x: left, y: Math.max(top + 1, this.height - bottom) });
    const b = this.toWorld({ x: Math.max(left + 1, this.width - right), y: top });
    return { minX: a.x, minY: a.y, maxX: b.x, maxY: b.y };
  }

  /** Center a world point on screen; `free`: in the part clear of the toolbars and drawers. */
  centerOn(p: Vec2, free = false) {
    const { left, right, top, bottom } = free ? this.insets : { left: 0, right: 0, top: 0, bottom: 0 };
    this.ox = (this.width + left - right) / 2 - p.x * this.scale;
    this.oy = (this.height + top - bottom) / 2 + p.y * this.scale;
    this.changed();
  }

  fit(b: BBox, margin = 0.06, record = true) {
    if (!(b.maxX >= b.minX && b.maxY >= b.minY) || !isFinite(b.minX)) return;
    if (record) this.pushHistory();
    let w = b.maxX - b.minX;
    let h = b.maxY - b.minY;
    if (w < 1e-9 && h < 1e-9) {
      w = h = 10;
    }
    // without a margin the box is an exact view (a zoom window, someone else's screen)
    const { left, right, top, bottom } = margin > 0 ? this.insets : { left: 0, right: 0, top: 0, bottom: 0 };
    const freeW = Math.max(this.width - left - right, 50);
    const freeH = Math.max(this.height - top - bottom, 50);
    const sx = (freeW * (1 - 2 * margin)) / Math.max(w, 1e-9);
    const sy = (freeH * (1 - 2 * margin)) / Math.max(h, 1e-9);
    this.scale = Math.min(1e7, Math.max(1e-7, Math.min(sx, sy)));
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    this.ox = left + freeW / 2 - cx * this.scale;
    this.oy = top + freeH / 2 + cy * this.scale;
    this.changed();
  }

  resize(w: number, h: number) {
    // keep the world center fixed
    const c = this.toWorld({ x: this.width / 2, y: this.height / 2 });
    this.width = w;
    this.height = h;
    this.ox = w / 2 - c.x * this.scale;
    this.oy = h / 2 + c.y * this.scale;
    this.changed();
  }
}
