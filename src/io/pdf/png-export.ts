// PNG export (browser): renders the plot primitives onto an offscreen canvas with the
// core canvas backend (render/canvas-draw.ts) and a temporary View.

import type { App } from '../../app/app';
import { type BBox, bboxIsEmpty } from '../../core/geom';
import type { Entity } from '../../core/types';
import { drawPrims } from '../../render/canvas-draw';
import type { Prim } from '../../render/flatten';
import { View } from '../../render/view';
import { isRevisionLayer, plotEntities, plotExtents } from './layout';

export interface PngExportOptions {
  area: 'extents' | 'display';
  dpi: number;
  background: 'white' | 'transparent';
  mono: boolean;
  keepRevision: boolean;
  lineweights: boolean;
  honourLayers: boolean;
  /** Include PHA working checkboxes and notes. */
  workMarks?: boolean;
  /** Margin in paper mm. */
  margin: number;
}

export const DEFAULT_PNG: PngExportOptions = { area: 'extents', dpi: 150, background: 'white', mono: false, keepRevision: true, lineweights: true, honourLayers: true, margin: 2 };

const MAX_SIDE = 16384;
const MAX_AREA = 120e6;

/** Pixel size the export will have (after clamping). */
export function pngSize(area: BBox, dpi: number, symbolScale: number): { w: number; h: number; dpi: number } {
  const s = symbolScale || 1;
  let d = Math.max(10, dpi || 150);
  const wmm = (area.maxX - area.minX) / s;
  const hmm = (area.maxY - area.minY) / s;
  const px = (dd: number) => ({ w: Math.max(1, Math.ceil((wmm * dd) / 25.4)), h: Math.max(1, Math.ceil((hmm * dd) / 25.4)) });
  let r = px(d);
  while ((r.w > MAX_SIDE || r.h > MAX_SIDE || r.w * r.h > MAX_AREA) && d > 1) {
    d *= 0.9;
    r = px(d);
  }
  return { ...r, dpi: d };
}

async function loadImages(app: App, keys: Set<string>): Promise<Map<string, HTMLImageElement>> {
  const map = new Map<string, HTMLImageElement>();
  await Promise.all(
    [...keys].map(async (k) => {
      const src = app.doc.assets.get(k);
      if (!src) return;
      const img = new Image();
      img.src = src;
      try {
        await img.decode();
        map.set(k, img);
      } catch {
        /* skip broken image */
      }
    }),
  );
  return map;
}

export async function buildPng(app: App, o: PngExportOptions): Promise<{ blob: Blob; w: number; h: number; dpi: number }> {
  const doc = app.doc;
  const primsOf = (e: Entity) => app.scene.prims(e);
  const s = doc.settings.symbolScale || 1;
  let area = o.area === 'display' ? app.view.visibleBBox() : plotExtents(doc, primsOf, o.honourLayers, o.workMarks);
  if (bboxIsEmpty(area)) area = { minX: 0, minY: 0, maxX: 420 * s, maxY: 297 * s };
  const m = Math.max(0, o.margin || 0) * s;
  area = { minX: area.minX - m, minY: area.minY - m, maxX: area.maxX + m, maxY: area.maxY + m };
  const size = pngSize(area, o.dpi, s);
  const canvas = document.createElement('canvas');
  canvas.width = size.w;
  canvas.height = size.h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is not available');
  if (o.background === 'white') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size.w, size.h);
  }
  const dpr = size.dpi / 96;
  const view = new View();
  const ppu = size.dpi / 25.4 / s; // device px per drawing unit
  view.scale = ppu / dpr;
  view.width = size.w / dpr;
  view.height = size.h / dpr;
  view.ox = -area.minX * view.scale;
  view.oy = area.maxY * view.scale;
  const ents = plotEntities(doc, o.honourLayers, o.workMarks);
  const keys = new Set<string>();
  for (const e of ents) for (const p of primsOf(e)) if (p.k === 'image') keys.add(p.asset);
  const images = await loadImages(app, keys);
  const base = { dpr, fg: '#000000', bg: '#ffffff', lwDisplay: o.lineweights, getImage: (k: string) => images.get(k) ?? null, minTextPx: 0.4 };
  const mono = (c: string) => (c.toLowerCase() === '#ffffff' ? c : '#000000');
  // draw runs of entities that share the same colour treatment
  let run: Prim[] = [];
  let runMono = false;
  const flush = () => {
    if (run.length) drawPrims(ctx, run, view, runMono ? { ...base, mapColor: mono } : base);
    run = [];
  };
  for (const e of ents) {
    const em = o.mono && !(o.keepRevision && isRevisionLayer(e.layer));
    if (em !== runMono) {
      flush();
      runMono = em;
    }
    for (const p of primsOf(e)) run.push(p);
    if (run.length > 50000) flush();
  }
  flush();
  const blob = await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('PNG encoding failed'))), 'image/png'));
  canvas.width = canvas.height = 1;
  return { blob, w: size.w, h: size.h, dpi: size.dpi };
}
