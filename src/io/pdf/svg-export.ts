// SVG export: vector SVG in world units (viewBox, y flipped), one <g> per layer,
// <text> elements, strokes / dashes / fills, embedded images. Pure (no DOM).

import type { Drawing } from '../../core/document';
import { type BBox, TAU, bboxIsEmpty } from '../../core/geom';
import { CAP_RATIO, textAnchorOffset, textWidth } from '../../core/text-metrics';
import type { Entity } from '../../core/types';
import type { Prim } from '../../render/flatten';
import { type PrimsOf, defaultPrimsOf, isRevisionLayer, plotEntities, plotExtents } from './layout';
import { num } from './util';

export interface SvgExportOptions {
  area: 'extents' | 'display';
  mono: boolean;
  keepRevision: boolean;
  lineweights: boolean;
  honourLayers: boolean;
  /** Include PHA working checkboxes and notes. */
  workMarks?: boolean;
  /** 'white' paints a background rectangle; 'none' is transparent. */
  background: 'white' | 'none';
  /** Margin around the area in paper mm. */
  margin: number;
  images: boolean;
}

export const DEFAULT_SVG: SvgExportOptions = { area: 'extents', mono: false, keepRevision: true, lineweights: true, honourLayers: true, background: 'white', margin: 2, images: true };

export const escXml = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);

const NO_LW_MM = 0.18;

/** Build the SVG document text. */
export function buildSvg(doc: Drawing, o: SvgExportOptions, deps: { primsOf?: PrimsOf; displayArea?: BBox } = {}): { svg: string; area: BBox; widthMm: number; heightMm: number } {
  const primsOf = deps.primsOf ?? defaultPrimsOf(doc);
  const s = doc.settings.symbolScale || 1; // drawing units per paper mm
  let area = o.area === 'display' && deps.displayArea ? { ...deps.displayArea } : plotExtents(doc, primsOf, o.honourLayers, o.workMarks);
  if (bboxIsEmpty(area)) area = { minX: 0, minY: 0, maxX: 420 * s, maxY: 297 * s };
  const m = Math.max(0, o.margin || 0) * s;
  area = { minX: area.minX - m, minY: area.minY - m, maxX: area.maxX + m, maxY: area.maxY + m };
  const W = area.maxX - area.minX;
  const H = area.maxY - area.minY;
  const X = (x: number) => num(x, 4);
  const Y = (y: number) => num(-y, 4);
  const col = (c: string, e: Entity) => {
    if (o.mono && !(o.keepRevision && isRevisionLayer(e.layer))) return '#000000';
    return c === 'FG' || !c.startsWith('#') ? '#000000' : c;
  };
  const sw = (lwMm: number, width = 0) => num(Math.max((o.lineweights ? lwMm : NO_LW_MM) * s, width, 0.05 * s), 4);
  const dashAttr = (d: number[] | null) => {
    if (!d || !d.length) return '';
    const total = d.reduce((a, b) => a + b, 0);
    if (total < 0.3 * s) return '';
    return ` stroke-dasharray="${d.map((x) => num(Math.max(x, 0.001 * s), 4)).join(' ')}"`;
  };
  const pathD = (pts: { x: number; y: number }[], closed: boolean) => {
    let d = '';
    let start = true;
    for (const q of pts) {
      if (Number.isNaN(q.x)) {
        if (closed && !start) d += 'Z';
        start = true;
        continue;
      }
      d += (start ? 'M' : 'L') + X(q.x) + ' ' + Y(q.y);
      start = false;
    }
    if (closed && !start) d += 'Z';
    return d;
  };

  const primSvg = (p: Prim, e: Entity, out: string[]) => {
    switch (p.k) {
      case 'poly': {
        if (p.pts.length < 2) return;
        const c = col(p.color, e);
        if (p.fill) out.push(`<path d="${pathD(p.pts, true)}" fill="${c}" fill-rule="evenodd" stroke="none"/>`);
        else out.push(`<path d="${pathD(p.pts, p.closed)}" fill="none" stroke="${c}" stroke-width="${sw(p.lw, p.width ?? 0)}"${dashAttr(p.dash)}/>`);
        return;
      }
      case 'arc': {
        const c = col(p.color, e);
        const paint = p.fill ? `fill="${c}" stroke="none"` : `fill="none" stroke="${c}" stroke-width="${sw(p.lw)}"${dashAttr(p.dash)}`;
        let sweep = p.full ? TAU : (p.a1 - p.a0) % TAU;
        if (sweep <= 1e-12) sweep += TAU;
        if (p.full || sweep >= TAU - 1e-9) {
          out.push(`<circle cx="${X(p.c.x)}" cy="${Y(p.c.y)}" r="${num(p.r, 4)}" ${paint}/>`);
          return;
        }
        const x0 = p.c.x + p.r * Math.cos(p.a0);
        const y0 = p.c.y + p.r * Math.sin(p.a0);
        const x1 = p.c.x + p.r * Math.cos(p.a0 + sweep);
        const y1 = p.c.y + p.r * Math.sin(p.a0 + sweep);
        // CCW in world (y-up) is clockwise in SVG (y-down): sweep-flag 0
        out.push(`<path d="M${X(x0)} ${Y(y0)}A${num(p.r, 4)} ${num(p.r, 4)} 0 ${sweep > Math.PI ? 1 : 0} 0 ${X(x1)} ${Y(y1)}" ${paint}/>`);
        return;
      }
      case 'wipe':
        out.push(`<path d="${pathD(p.pts, true)}" fill="#ffffff" stroke="${p.frame ? col(p.color, e) : 'none'}"${p.frame ? ` stroke-width="${sw(p.lw)}"` : ''}/>`);
        return;
      case 'text': {
        if (!p.text || !(p.h > 0)) return;
        const wf = p.wf || 1;
        const w = textWidth(p.text, p.h, p.font, wf);
        const { dx, dy } = textAnchorOffset(w, p.h, p.align, p.valign);
        const c = Math.cos(p.rot);
        const sn = Math.sin(p.rot);
        const sx = p.p.x + dx * c - dy * sn;
        const sy = p.p.y + dx * sn + dy * c;
        const ob = Math.tan(p.oblique || 0);
        // text-local (u right, v down) -> svg user space
        const a = wf * c;
        const b = -wf * sn;
        const cc = sn - ob * c;
        const d = c + ob * sn;
        out.push(
          `<text transform="matrix(${[a, b, cc, d].map((v) => num(v, 5)).join(' ')} ${X(sx)} ${Y(sy)})" font-size="${num(p.h / CAP_RATIO, 4)}" fill="${col(p.color, e)}">${escXml(p.text)}</text>`,
        );
        return;
      }
      case 'image': {
        if (!o.images) return;
        const href = doc.assets.get(p.asset);
        const c = Math.cos(p.rot);
        const sn = Math.sin(p.rot);
        const e2 = p.p.x - sn * p.h;
        const f2 = -p.p.y - c * p.h;
        const tf = `matrix(${num(c, 6)} ${num(-sn, 6)} ${num(sn, 6)} ${num(c, 6)} ${num(e2, 4)} ${num(f2, 4)})`;
        if (!href) {
          out.push(`<rect transform="${tf}" width="${num(p.w, 4)}" height="${num(p.h, 4)}" fill="none" stroke="#808080" stroke-width="${num(0.25 * s, 4)}"/>`);
          return;
        }
        const op = p.opacity < 0.995 ? ` opacity="${num(p.opacity, 3)}"` : '';
        out.push(`<image transform="${tf}" width="${num(p.w, 4)}" height="${num(p.h, 4)}" preserveAspectRatio="none"${op} href="${escXml(href)}"/>`);
        return;
      }
    }
  };

  // group by layer, layers ordered by their lowest draw order
  const ents = plotEntities(doc, o.honourLayers, o.workMarks);
  const groups = new Map<string, Entity[]>();
  for (const e of ents) {
    let g = groups.get(e.layer);
    if (!g) groups.set(e.layer, (g = []));
    g.push(e);
  }
  const widthMm = W / s;
  const heightMm = H / s;
  const out: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="${num(widthMm, 3)}mm" height="${num(heightMm, 3)}mm" viewBox="${X(area.minX)} ${Y(area.maxY)} ${num(W, 4)} ${num(H, 4)}">`,
    `<title>${escXml(doc.info.title || 'Drawing')}</title>`,
    `<desc>Exported by P&amp;ID Studio. Units: ${escXml(doc.settings.units)}; 1 paper mm = ${num(s, 6)} drawing units.</desc>`,
  ];
  if (o.background === 'white') out.push(`<rect x="${X(area.minX)}" y="${Y(area.maxY)}" width="${num(W, 4)}" height="${num(H, 4)}" fill="#ffffff"/>`);
  out.push('<g stroke-linecap="round" stroke-linejoin="round" font-family="Arial, Helvetica, sans-serif">');
  let gi = 0;
  for (const [layer, list] of groups) {
    const id = 'layer-' + (layer.replace(/[^A-Za-z0-9_-]/g, '_') || 'L') + '-' + gi++;
    out.push(`<g id="${escXml(id)}" inkscape:groupmode="layer" inkscape:label="${escXml(layer)}">`);
    for (const e of list) for (const p of primsOf(e)) primSvg(p, e, out);
    out.push('</g>');
  }
  out.push('</g>', '</svg>');
  return { svg: out.join('\n'), area, widthMm, heightMm };
}
