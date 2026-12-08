// SVG thumbnails of block definitions, rendered from the same primitives as the canvas.

import { Drawing } from '../../core/document';
import { type BBox, bboxIsEmpty } from '../../core/geom';
import { CAP_RATIO, DEFAULT_FONT, textAnchorOffset, textWidth } from '../../core/text-metrics';
import type { BlockDef, InsertEnt } from '../../core/types';
import { type Prim, flattenRoot, primsBBox } from '../../render/flatten';
import { buildAttribs, isInsideAttdef } from './logic';

const cache = new WeakMap<BlockDef, Map<string, string>>();
const f = (n: number) => (Math.abs(n) < 1e-9 ? '0' : Number(n.toFixed(3)).toString());

export type ThumbLabels = 'all' | 'inside' | 'none';

/**
 * Primitives of a definition inserted at the origin (attributes show their default values).
 * labels: 'inside' keeps only attributes drawn inside the outline (bubble letters...), so
 * small tiles show the symbol rather than its tag text.
 */
let sharedDoc: Drawing | null = null;

export function defPrims(def: BlockDef, deps: BlockDef[] = [], values?: Record<string, string>, labels: ThumbLabels = 'all'): Prim[] {
  if (!sharedDoc) sharedDoc = new Drawing();
  const tmp = sharedDoc;
  tmp.blocks.clear();
  for (const d of deps) tmp.blocks.set(d.name, d);
  tmp.blocks.set(def.name, def);
  const ins: InsertEnt = { id: 'T', type: 'insert', layer: '0', block: def.name, p: { x: def.base.x, y: def.base.y }, sx: 1, sy: 1, rot: 0, attribs: [] };
  const vals: Record<string, string> = {};
  for (const a of def.attdefs) {
    const show = labels === 'all' || (labels === 'inside' && isInsideAttdef(def, a));
    vals[a.tag] = !show ? '' : a.value || (a.tag === 'TAG' && def.pid?.tagPrefix ? `${def.pid.tagPrefix}-101` : '');
  }
  ins.attribs = buildAttribs(def, { ...vals, ...(values ?? {}) }, ins);
  try {
    return flattenRoot(tmp, ins);
  } catch {
    return [];
  }
}

/** SVG markup for prims inside a square viewBox. Strokes use currentColor. */
export function primsToSvg(prims: Prim[], size = 56, opts: { pad?: number; box?: BBox; strokeWidth?: number } = {}): string {
  const b = opts.box ?? primsBBox(prims);
  if (bboxIsEmpty(b)) return `<svg width="${size}" height="${size}" viewBox="0 0 10 10"></svg>`;
  let w = b.maxX - b.minX;
  let h = b.maxY - b.minY;
  const span = Math.max(w, h, 1e-6);
  const pad = span * (opts.pad ?? 0.08);
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  w = h = span + pad * 2;
  const vb = `${f(cx - w / 2)} ${f(-cy - h / 2)} ${f(w)} ${f(h)}`;
  const sw = opts.strokeWidth ?? 1.15;
  const geo: string[] = [];
  const txt: string[] = [];
  for (const p of prims) {
    switch (p.k) {
      case 'poly': {
        if (p.pts.length < 2 && !p.fill) break;
        let d = '';
        let start = true;
        for (const q of p.pts) {
          if (Number.isNaN(q.x)) {
            if (p.closed) d += 'Z';
            start = true;
            continue;
          }
          d += `${start ? 'M' : 'L'}${f(q.x)} ${f(-q.y)}`;
          start = false;
        }
        if (p.closed) d += 'Z';
        if (p.fill) geo.push(`<path d="${d}" fill="currentColor" fill-rule="evenodd" stroke="none"/>`);
        else geo.push(`<path d="${d}" fill="none"/>`);
        break;
      }
      case 'arc': {
        if (p.full) {
          geo.push(`<circle cx="${f(p.c.x)}" cy="${f(-p.c.y)}" r="${f(p.r)}"${p.fill ? ' fill="currentColor"' : ' fill="none"'}/>`);
          break;
        }
        let sweep = p.a1 - p.a0;
        while (sweep <= 0) sweep += Math.PI * 2;
        while (sweep > Math.PI * 2) sweep -= Math.PI * 2;
        const x0 = p.c.x + p.r * Math.cos(p.a0);
        const y0 = p.c.y + p.r * Math.sin(p.a0);
        const x1 = p.c.x + p.r * Math.cos(p.a0 + sweep);
        const y1 = p.c.y + p.r * Math.sin(p.a0 + sweep);
        // y is negated, so a CCW world arc runs in SVG's negative-angle direction: sweep-flag 0
        geo.push(`<path d="M${f(x0)} ${f(-y0)}A${f(p.r)} ${f(p.r)} 0 ${sweep > Math.PI ? 1 : 0} 0 ${f(x1)} ${f(-y1)}" fill="none"/>`);
        break;
      }
      case 'text': {
        const wdt = textWidth(p.text, p.h, p.font, p.wf);
        const { dx, dy } = textAnchorOffset(wdt, p.h, p.align, p.valign);
        const c = Math.cos(p.rot);
        const s = Math.sin(p.rot);
        const bx = p.p.x + dx * c - dy * s;
        const by = p.p.y + dx * s + dy * c;
        const fs = p.h / CAP_RATIO;
        const rot = Math.abs(p.rot) > 1e-9 ? ` transform="rotate(${f((-p.rot * 180) / Math.PI)} ${f(bx)} ${f(-by)})"` : '';
        const esc = p.text.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);
        txt.push(
          `<text x="${f(bx)}" y="${f(-by)}" font-size="${f(fs)}" font-family="${DEFAULT_FONT}" fill="currentColor" stroke="none"${p.wf !== 1 ? ` textLength="${f(wdt)}"` : ''}${rot}>${esc}</text>`,
        );
        break;
      }
      default:
        break;
    }
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${vb}">` +
    `<g stroke="currentColor" stroke-width="${sw}" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round" style="vector-effect:non-scaling-stroke">` +
    geo.map((g) => g.replace('<path ', '<path vector-effect="non-scaling-stroke" ').replace('<circle ', '<circle vector-effect="non-scaling-stroke" ')).join('') +
    txt.join('') +
    `</g></svg>`
  );
}

/**
 * Cached thumbnail SVG of a block definition. Small sizes show the outline with inside labels only;
 * large previews (>= 100 px) include tag labels.
 */
export function thumbSvg(def: BlockDef, deps: BlockDef[] = [], size = 56, labels?: ThumbLabels): string {
  const mode: ThumbLabels = labels ?? (size >= 100 ? 'all' : 'inside');
  let m = cache.get(def);
  if (!m) cache.set(def, (m = new Map()));
  let svg = m.get(mode);
  if (!svg) {
    let prims = defPrims(def, deps, undefined, mode);
    // a block made only of attribute text would render empty: fall back to all labels
    if (mode !== 'all' && !prims.length) prims = defPrims(def, deps, undefined, 'all');
    svg = primsToSvg(prims, 56);
    m.set(mode, svg);
  }
  return size === 56 ? svg : svg.replace(/width="56" height="56"/, `width="${size}" height="${size}"`);
}
