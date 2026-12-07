// PDF text content (page.getTextContent()) -> TEXT entities.
// Fragments on the same baseline are merged into lines; each text item gets the
// fill color / PDF layer recorded for the nearest text-showing operator.

import { type Mat, type Vec2, matMul } from '../../core/geom';
import { DEFAULT_FONT, textWidth } from '../../core/text-metrics';
import type { TextOrigin } from './vectorize';

export interface TextItemLike {
  str?: string;
  transform?: number[];
  width?: number;
  height?: number;
  fontName?: string;
  hasEOL?: boolean;
  type?: string;
}

export interface TextFrag {
  text: string;
  /** Baseline-left origin (world). */
  p: Vec2;
  rot: number;
  /** Em size (font size) in world units. */
  fs: number;
  /** Advance width along the baseline (world). */
  width: number;
  color: string;
  ocg: string | null;
  vertical?: boolean;
}

/** Cap height as a fraction of the font size (typical Latin fonts 0.66-0.72). */
export const CAP_FROM_EM = 0.7;

// eslint-disable-next-line no-control-regex
const CTRL = /[\u0000-\u001f\u007f­�]/g;

/** Spatial lookup of text-operator origins (color / OCG). */
class OriginIndex {
  private grid = new Map<string, TextOrigin[]>();
  constructor(
    origins: TextOrigin[],
    private cell: number,
  ) {
    for (const o of origins) {
      const k = this.key(o.x, o.y);
      let a = this.grid.get(k);
      if (!a) this.grid.set(k, (a = []));
      a.push(o);
    }
  }
  private key(x: number, y: number) {
    return Math.floor(x / this.cell) + ',' + Math.floor(y / this.cell);
  }
  nearest(p: Vec2, tol: number): TextOrigin | null {
    const cx = Math.floor(p.x / this.cell);
    const cy = Math.floor(p.y / this.cell);
    const r = Math.max(1, Math.ceil(tol / this.cell));
    let best: TextOrigin | null = null;
    let bd = tol * tol;
    for (let i = -r; i <= r; i++)
      for (let j = -r; j <= r; j++) {
        const a = this.grid.get(cx + i + ',' + (cy + j));
        if (!a) continue;
        for (const o of a) {
          const d = (o.x - p.x) ** 2 + (o.y - p.y) ** 2;
          if (d <= bd) {
            bd = d;
            best = o;
          }
        }
      }
    return best;
  }
}

/** Convert pdf.js text items to fragments in world coordinates. */
export function itemsToFrags(items: TextItemLike[], W: Mat, origins: TextOrigin[], styles: Record<string, { vertical?: boolean }> = {}): TextFrag[] {
  const sW = Math.sqrt(Math.abs(W[0] * W[3] - W[1] * W[2]));
  const idx = new OriginIndex(origins, Math.max(1e-6, 2 * sW));
  const out: TextFrag[] = [];
  for (const it of items) {
    if (it.type || typeof it.str !== 'string' || !it.transform) continue;
    const text = it.str.replace(CTRL, '').replace(/\s+/g, ' ');
    if (!text.trim()) continue;
    const t = it.transform;
    const m = matMul(W, [t[0], t[1], t[2], t[3], t[4], t[5]]);
    const fs = Math.hypot(m[2], m[3]);
    if (!(fs > 1e-9)) continue;
    const rot = Math.atan2(m[1], m[0]);
    const p = { x: m[4], y: m[5] };
    const o = idx.nearest(p, Math.max(0.35 * fs, 0.3 * sW));
    out.push({
      text,
      p,
      rot,
      fs,
      width: Math.abs(it.width ?? 0) * sW,
      color: o?.color ?? '#000000',
      ocg: o?.ocg ?? null,
      vertical: !!(it.fontName && styles[it.fontName]?.vertical),
    });
  }
  return out;
}

/** Merge fragments that continue each other on the same baseline. */
export function mergeFrags(frags: TextFrag[]): TextFrag[] {
  const buckets = new Map<string, TextFrag[]>();
  frags.forEach((f) => {
    const k = Math.round(f.rot / 0.01) + '|' + f.color + '|' + (f.ocg ?? '') + '|' + (f.vertical ? 'v' : 'h');
    let a = buckets.get(k);
    if (!a) buckets.set(k, (a = []));
    a.push(f);
  });
  const out: { f: TextFrag; order: number }[] = [];
  const order = new Map<TextFrag, number>();
  frags.forEach((f, i) => order.set(f, i));
  for (const list of buckets.values()) {
    if (list[0].vertical) {
      for (const f of list) out.push({ f, order: order.get(f)! });
      continue;
    }
    const rot = list[0].rot;
    const d = { x: Math.cos(rot), y: Math.sin(rot) };
    const nrm = { x: -d.y, y: d.x };
    const rows = list.map((f) => ({ f, s: f.p.x * d.x + f.p.y * d.y, t: f.p.x * nrm.x + f.p.y * nrm.y }));
    rows.sort((a, b) => a.t - b.t || a.s - b.s);
    // group into baselines
    let i = 0;
    while (i < rows.length) {
      const line = [rows[i]];
      let j = i + 1;
      while (j < rows.length && Math.abs(rows[j].t - rows[i].t) <= 0.2 * rows[i].f.fs && Math.abs(rows[j].f.fs - rows[i].f.fs) <= 0.2 * rows[i].f.fs) {
        line.push(rows[j]);
        j++;
      }
      i = j;
      line.sort((a, b) => a.s - b.s);
      let cur = { ...line[0].f };
      let curS = line[0].s;
      let curEnd = curS + cur.width;
      let curOrder = order.get(line[0].f)!;
      for (let k = 1; k < line.length; k++) {
        const r = line[k];
        const fs = Math.max(cur.fs, r.f.fs);
        const gap = r.s - curEnd;
        // fake-bold / duplicated text drawn twice at (nearly) the same place
        if (r.f.text === cur.text && Math.abs(r.s - curS) < 0.2 * fs) continue;
        if (gap <= 0.75 * fs && gap >= -0.3 * fs) {
          const space = gap > 0.15 * fs && !cur.text.endsWith(' ') && !r.f.text.startsWith(' ') ? ' ' : '';
          cur.text = cur.text + space + r.f.text;
          curEnd = Math.max(curEnd, r.s + r.f.width);
          cur.width = curEnd - curS;
          cur.fs = fs;
          curOrder = Math.min(curOrder, order.get(r.f)!);
        } else {
          out.push({ f: cur, order: curOrder });
          cur = { ...r.f };
          curS = r.s;
          curEnd = r.s + r.f.width;
          curOrder = order.get(r.f)!;
        }
      }
      out.push({ f: cur, order: curOrder });
    }
  }
  out.sort((a, b) => a.order - b.order);
  return out.map((o) => ({ ...o.f, text: o.f.text.trim() })).filter((f) => f.text);
}

export interface TextEntSpec {
  p: Vec2;
  text: string;
  height: number;
  rot: number;
  widthFactor?: number;
}

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

/** Text entity geometry for a fragment (cap height, rotation, width factor fitted to the PDF advance). */
export function fragToText(f: TextFrag): TextEntSpec {
  const h = f.fs * CAP_FROM_EM;
  let rot = f.rot;
  if (Math.abs(rot) < 1e-5) rot = 0;
  const spec: TextEntSpec = { p: { x: r4(f.p.x), y: r4(f.p.y) }, text: f.text, height: r4(h), rot: r4(rot) };
  if (f.width > 0) {
    const w = textWidth(f.text, h, DEFAULT_FONT, 1);
    if (w > 1e-9) {
      let wf = f.width / w;
      if (Number.isFinite(wf)) {
        wf = Math.min(3, Math.max(0.3, wf));
        if (Math.abs(wf - 1) > 0.06) spec.widthFactor = Math.round(wf * 100) / 100;
      }
    }
  }
  return spec;
}
