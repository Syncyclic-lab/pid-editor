// Floating, non-modal result palettes (check results, change lists, reports) with
// zoom-to on row click, plus a transient "focus" marker drawn on the overlay.

import type { App } from '../../app/app';
import { type BBox, bboxExpand, bboxHeight, bboxIsEmpty, bboxWidth } from '../../core/geom';
import { h } from '../../ui/dom';
import { sym, zoomToBox } from './common';

export interface PaletteRow {
  cells: (string | number)[];
  /** Entity to select / zoom to. */
  id?: string;
  /** Box to zoom to (used when the entity no longer exists). */
  box?: BBox;
  /** Extra row class (sev-error, sev-warn, sev-info, chg-added, chg-modified, chg-deleted). */
  cls?: string;
  title?: string;
}

export interface PaletteSection {
  title?: string;
  columns: string[];
  rows: PaletteRow[];
  empty?: string;
}

export interface PaletteAction {
  label: string;
  title?: string;
  primary?: boolean;
  onClick: () => void;
}

export interface PaletteOpts {
  id: string;
  title: string;
  subtitle?: string;
  sections: PaletteSection[];
  actions?: PaletteAction[];
  width?: number;
  onClose?: () => void;
}

interface Open {
  el: HTMLElement;
  opts: PaletteOpts;
}

const open = new Map<string, Open>();
let zTop = 900;

export function isPaletteOpen(id: string): boolean {
  return open.has(id);
}

export function closePalette(id: string) {
  const p = open.get(id);
  if (!p) return;
  open.delete(id);
  p.el.remove();
  p.opts.onClose?.();
}

export function paletteEl(id: string): HTMLElement | null {
  return open.get(id)?.el ?? null;
}

/** Show (or refresh) a palette. */
export function showPalette(app: App, opts: PaletteOpts): HTMLElement {
  const existing = open.get(opts.id);
  const body = h('div', { class: 'pids-pal-body' });
  for (const sec of opts.sections) body.appendChild(renderSection(app, sec));
  const actions = opts.actions?.length
    ? h(
        'div',
        { class: 'pids-pal-actions' },
        opts.actions.map((a) => h('button', { class: 'btn small' + (a.primary ? ' primary' : ''), title: a.title ?? '', onclick: () => a.onClick() }, a.label)),
      )
    : null;
  const head = h(
    'div',
    { class: 'pids-pal-head' },
    h('span', { class: 'pids-pal-title' }, opts.title),
    opts.subtitle ? h('span', { class: 'pids-pal-sub' }, opts.subtitle) : null,
    h('button', { class: 'pids-pal-x', title: 'Close', html: '&times;', onclick: () => closePalette(opts.id) }),
  );
  if (existing) {
    const el = existing.el;
    el.replaceChildren(head, ...(actions ? [actions] : []), body);
    existing.opts = opts;
    makeDraggable(el, head);
    return el;
  }
  const el = h('div', { class: 'pids-pal', 'data-palette': opts.id, style: { width: (opts.width ?? 480) + 'px', zIndex: String(++zTop) } }, head, actions, body);
  document.body.appendChild(el);
  // place at the top-right of the canvas, cascading
  const host = app.canvasHost.getBoundingClientRect();
  const w = opts.width ?? 480;
  const n = open.size;
  el.style.left = Math.max(8, host.right - w - 16 - n * 24) + 'px';
  el.style.top = Math.max(8, host.top + 16 + n * 24) + 'px';
  el.addEventListener('pointerdown', () => (el.style.zIndex = String(++zTop)));
  makeDraggable(el, head);
  open.set(opts.id, { el, opts });
  return el;
}

function renderSection(app: App, sec: PaletteSection): HTMLElement {
  const wrap = h('div', { class: 'pids-pal-sec' });
  if (sec.title) wrap.appendChild(h('div', { class: 'pids-pal-sectitle' }, sec.title));
  if (!sec.rows.length) {
    wrap.appendChild(h('div', { class: 'pids-pal-empty' }, sec.empty ?? 'Nothing found.'));
    return wrap;
  }
  const MAX = 2000;
  const rows = sec.rows.slice(0, MAX).map((r) =>
    h(
      'tr',
      {
        class: (r.cls ?? '') + (r.id || r.box ? ' pids-zoomable' : ''),
        title: r.title ?? (r.id || r.box ? 'Click to zoom to this item' : ''),
        onclick: (ev: MouseEvent) => focusRow(app, r, (ev.currentTarget as HTMLElement | null)?.closest<HTMLElement>('.pids-pal') ?? null),
      },
      r.cells.map((c) => h('td', null, String(c ?? ''))),
    ),
  );
  wrap.appendChild(
    h('table', { class: 'tbl pids-tbl' }, h('thead', null, h('tr', null, sec.columns.map((c) => h('th', null, c)))), h('tbody', null, rows)),
  );
  if (sec.rows.length > MAX) wrap.appendChild(h('div', { class: 'pids-pal-empty' }, `… ${sec.rows.length - MAX} more rows (download CSV for the full list).`));
  return wrap;
}

function focusRow(app: App, r: PaletteRow, pal: HTMLElement | null) {
  const e = r.id ? app.doc.get(r.id) : undefined;
  let box: BBox | undefined = r.box;
  if (e) box = app.scene.bbox(e);
  if (!box || bboxIsEmpty(box)) return;
  if (!zoomBeside(app, box, pal)) zoomToBox(app, box);
  flashBox(app, box);
  if (e && !app.active && app.scene.isSelectable(e)) app.select([e.id], false);
}

/**
 * Zoom to a box inside the part of the canvas that the palette does not cover
 * (left / right of it, or above / below). Returns false when the palette is not over the canvas.
 */
export function zoomBeside(app: App, box: BBox, pal: HTMLElement | null): boolean {
  if (!pal) return false;
  const v = app.view;
  const host = app.canvasHost.getBoundingClientRect();
  const pr = pal.getBoundingClientRect();
  const p0 = { x: pr.left - host.left, y: pr.top - host.top };
  const p1 = { x: pr.right - host.left, y: pr.bottom - host.top };
  if (p1.x <= 0 || p0.x >= v.width || p1.y <= 0 || p0.y >= v.height) return false;
  const regions = [
    { x0: 0, y0: 0, x1: Math.max(0, p0.x), y1: v.height },
    { x0: Math.min(v.width, p1.x), y0: 0, x1: v.width, y1: v.height },
    { x0: 0, y0: Math.min(v.height, p1.y), x1: v.width, y1: v.height },
    { x0: 0, y0: 0, x1: v.width, y1: Math.max(0, p0.y) },
  ].filter((g) => g.x1 - g.x0 > 120 && g.y1 - g.y0 > 120);
  if (!regions.length) return false;
  const g = regions.reduce((a, b) => ((b.x1 - b.x0) * (b.y1 - b.y0) > (a.x1 - a.x0) * (a.y1 - a.y0) ? b : a));
  const s = sym(app.doc);
  const size = Math.max(bboxWidth(box), bboxHeight(box), 60 * s);
  const b = bboxExpand(box, size * 0.5);
  const scale = Math.min(((g.x1 - g.x0) * 0.92) / Math.max(bboxWidth(b), 1e-9), ((g.y1 - g.y0) * 0.92) / Math.max(bboxHeight(b), 1e-9));
  if (!(scale > 0) || !Number.isFinite(scale)) return false;
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  v.pushHistory();
  v.scale = scale;
  v.ox = (g.x0 + g.x1) / 2 - cx * scale;
  v.oy = (g.y0 + g.y1) / 2 + cy * scale;
  v.panBy(0, 0); // notify
  return true;
}

function makeDraggable(el: HTMLElement, handle: HTMLElement) {
  handle.addEventListener('pointerdown', (ev: PointerEvent) => {
    if ((ev.target as HTMLElement).closest('button')) return;
    ev.preventDefault();
    const r = el.getBoundingClientRect();
    const dx = ev.clientX - r.left;
    const dy = ev.clientY - r.top;
    handle.setPointerCapture(ev.pointerId);
    const move = (e: PointerEvent) => {
      el.style.left = Math.max(0, Math.min(window.innerWidth - 60, e.clientX - dx)) + 'px';
      el.style.top = Math.max(0, Math.min(window.innerHeight - 30, e.clientY - dy)) + 'px';
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  });
}

// ---------------------------------------------------------------- flash marker

interface Flash {
  box: BBox;
  until: number;
}
let flashes: Flash[] = [];
let flashTimer = 0;

export function flashBox(app: App, box: BBox, ms = 2200) {
  flashes.push({ box: bboxExpand(box, 2 * sym(app.doc)), until: performance.now() + ms });
  const tick = () => {
    const now = performance.now();
    flashes = flashes.filter((f) => f.until > now);
    app.renderer.requestOverlay();
    flashTimer = flashes.length ? window.setTimeout(tick, 120) : 0;
  };
  if (!flashTimer) tick();
}

/** Overlay hook that draws focus markers. */
export function installFlashHook(app: App) {
  app.renderer.hooks.push((ctx, view) => {
    if (!flashes.length) return;
    const now = performance.now();
    for (const f of flashes) {
      const a = view.toScreen({ x: f.box.minX, y: f.box.maxY });
      const b = view.toScreen({ x: f.box.maxX, y: f.box.minY });
      const pulse = 0.55 + 0.45 * Math.sin(now / 110);
      const pad = 4;
      ctx.save();
      ctx.strokeStyle = `rgba(255, 176, 0, ${pulse.toFixed(3)})`;
      ctx.lineWidth = 2.5;
      ctx.setLineDash([7, 4]);
      ctx.strokeRect(a.x - pad, a.y - pad, b.x - a.x + pad * 2, b.y - a.y + pad * 2);
      ctx.restore();
    }
  });
}

/** Trigger a CSV (or other text) download. */
export function downloadText(app: App, text: string, name: string, type = 'text/csv') {
  const blob = new Blob(['﻿' + text], { type: `${type};charset=utf-8` });
  void app.saveBlob(blob, name);
}
