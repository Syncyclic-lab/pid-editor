// Sheet frame detection: border, title block and revision table, with their fields as attributes.
// A template (learned from one sheet) pins the regions and fields so every matching sheet gets the
// same attributes, including empty revision rows ready to fill in.

import type { BBox, Vec2 } from '../core/geom';
import { looksLikeDrawingNo } from '../sheets/titleblock';
import type { EmptyAttr } from './detect';
import { Grid, type Item, boxCenter, boxInside, distPointCurve, itemsTouch } from './geometry';

export interface TemplateField {
  tag: string;
  /** Relative to the inner border's lower-left corner, paper mm. */
  box: BBox;
  height: number;
}

export interface FrameTemplate {
  v: 1;
  name: string;
  /** Inner border size, paper mm. */
  w: number;
  h: number;
  regions: BBox[];
  fields: TemplateField[];
  rev?: { cols: { tag: string; x0: number; x1: number }[]; rows: { y0: number; y1: number }[]; height: number };
}

export interface FrameResult {
  ids: string[];
  box: BBox;
  inner: BBox;
  regions: BBox[];
  fields: { id: string; tag: string }[];
  empty: EmptyAttr[];
  /** Template describing this sheet (for "Set template"). */
  learned: FrameTemplate;
  /** The given template was applied. */
  usedTemplate: boolean;
}

interface Edge {
  it: Item;
  h: boolean;
  /** y of a horizontal edge, x of a vertical one. */
  c: number;
  lo: number;
  hi: number;
}

const LABELS: [RegExp, string][] = [
  [/^(DR(AWIN)?G|DWG)\.?\s*(NO|NUMBER|#)\.?\s*:?$/i, 'DWG_NO'],
  [/^CAD\s*(DR(AWIN)?G|DWG|FILE)\.?\s*(NO|NUMBER|NAME|#)?\.?\s*:?$/i, 'CAD_NO'],
  [/^TITLE\s*:?$/i, 'TITLE'],
  [/^REV(ISION)?\.?\s*(NO\.?)?\s*:?$/i, 'REV'],
  [/^DATE\s*:?$/i, 'DATE'],
  [/^SCALE\s*:?$/i, 'SCALE'],
  [/^SHEET(\s*NO\.?)?\s*:?$/i, 'SHEET'],
  [/^(DRAWN|DRN|DR\.?)(\s*BY)?\s*:?$/i, 'DRAWN'],
  [/^(CHECKED|CHK'?D?|CHKD)\.?(\s*BY)?\s*:?$/i, 'CHECKED'],
  [/^(APPROVED|APPR?'?D?|APPD)\.?(\s*BY)?\s*:?$/i, 'APPROVED'],
  [/^(PROJECT|PROJ|JOB)(\s*NO\.?)?\s*:?$/i, 'PROJECT'],
  [/^(CLIENT|OWNER)\s*:?$/i, 'CLIENT'],
];

const REV_COLS: [RegExp, string][] = [
  [/^(REV|REV\.|REV\s*NO\.?|NO\.?|ISSUE)$/i, 'REV'],
  [/^DATE$/i, 'DATE'],
  [/^(DESCRIPTION|DESC\.?|REVISIONS?|REMARKS)$/i, 'DESC'],
  [/^(BY|DRN|DRAWN)\.?$/i, 'BY'],
  [/^(CHK'?D?|CHECKED|CHKD)\.?$/i, 'CHK'],
  [/^(APP'?D?|APPR'?D?|APPROVED|APPD)\.?$/i, 'APP'],
];
/** Captions that split another label's cell (who approved), never a value. */
const CAPTION_RE = /^(PROCESS|PROJECT|CLIENT|OWNER|ENG'?R?\.?|PROJ\.? ENG('?R)?\.?|ENGINEER(ING)?|OPERATIONS?|SAFETY|REVISIONS?|APPROVALS?|DES(IGN|IGNED)?\.?|FACILITY|LOCATION|ZONE\/AREA|SIZE|NAME|MECH(ANICAL)?\.?)\s*:?$/i;

/** What a P&ID's title says of itself; a company's address is set just as large. */
const TITLE_RE = /\bDIAGRAM\b|\bP\s?&\s?ID\b|\bSHEET \d+ OF \d+/i;

const txt = (it: Item) => ((it.e as any).text as string).trim();
const titled = (its: Item[]) => its.some((it) => TITLE_RE.test(txt(it)));
const textH = (it: Item) => (it.e as any).height as number;
const boxOf = (its: Item[]): BBox => its.slice(1).reduce((b, it) => ({ minX: Math.min(b.minX, it.box.minX), minY: Math.min(b.minY, it.box.minY), maxX: Math.max(b.maxX, it.box.maxX), maxY: Math.max(b.maxY, it.box.maxY) }), { ...its[0].box });
const rel = (b: BBox, o: Vec2, u: number): BBox => ({ minX: (b.minX - o.x) / u, minY: (b.minY - o.y) / u, maxX: (b.maxX - o.x) / u, maxY: (b.maxY - o.y) / u });
const abs = (b: BBox, o: Vec2, u: number): BBox => ({ minX: b.minX * u + o.x, minY: b.minY * u + o.y, maxX: b.maxX * u + o.x, maxY: b.maxY * u + o.y });
const inBox = (p: Vec2, b: BBox) => p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY;
const median = (a: number[]) => (a.length ? a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)] : 0);

function edgesOf(it: Item, tolAng = 0.01): Edge[] {
  const out: Edge[] = [];
  for (const c of it.curves) {
    if (c.k !== 'seg') continue;
    const dx = Math.abs(c.b.x - c.a.x);
    const dy = Math.abs(c.b.y - c.a.y);
    if (dy <= dx * tolAng && dx > 0) out.push({ it, h: true, c: (c.a.y + c.b.y) / 2, lo: Math.min(c.a.x, c.b.x), hi: Math.max(c.a.x, c.b.x) });
    else if (dx <= dy * tolAng && dy > 0) out.push({ it, h: false, c: (c.a.x + c.b.x) / 2, lo: Math.min(c.a.y, c.b.y), hi: Math.max(c.a.y, c.b.y) });
  }
  return out;
}

/** A border side drawn in pieces (PDF exports split long lines): collinear edges joined across small gaps. */
interface Run {
  h: boolean;
  c: number;
  lo: number;
  hi: number;
  its: Item[];
}

function runsOf(edges: Edge[], tol: number, gap: number): Run[] {
  const out: Run[] = [];
  for (const h of [true, false]) {
    const es = edges.filter((e) => e.h === h).sort((a, b) => a.c - b.c);
    for (let i = 0; i < es.length; ) {
      // edges on one line (within tol of the first)
      let j = i;
      while (j < es.length && es[j].c - es[i].c <= tol) j++;
      const line = es.slice(i, j).sort((a, b) => a.lo - b.lo);
      let cur: Run | null = null;
      for (const e of line) {
        if (cur && e.lo <= cur.hi + gap) {
          cur.hi = Math.max(cur.hi, e.hi);
          cur.its.push(e.it);
        } else {
          if (cur) out.push(cur);
          cur = { h, c: e.c, lo: e.lo, hi: e.hi, its: [e.it] };
        }
      }
      if (cur) out.push(cur);
      i = j;
    }
  }
  return out;
}

/**
 * The inner border: the innermost rectangle whose sides stop at its corners. The top line of a title
 * strip or a divider down the sheet is as long as a border side, but the sides it meets run on past it.
 * Sides that overshoot their corners fall back to lines within a border margin of the outermost ones.
 */
function innerBorder(bottom: Run[], top: Run[], left: Run[], right: Run[], W: number, H: number, unit: number): BBox {
  const at = (a: number, b: number) => Math.abs(a - b) <= unit;
  let best: BBox | null = null;
  for (const b of bottom)
    for (const l of left) {
      if (!at(b.lo, l.c) || !at(l.lo, b.c)) continue;
      for (const t of top) {
        if (!at(t.lo, l.c) || !at(l.hi, t.c)) continue;
        for (const r of right) {
          if (!at(b.hi, r.c) || !at(t.hi, r.c) || !at(r.lo, b.c) || !at(r.hi, t.c)) continue;
          if (!best || (r.c - l.c) * (t.c - b.c) < (best.maxX - best.minX) * (best.maxY - best.minY)) best = { minX: l.c, minY: b.c, maxX: r.c, maxY: t.c };
        }
      }
    }
  if (best) return best;
  const margin = Math.min(25 * unit, 0.05 * Math.min(W, H));
  const inmost = (rs: Run[], s: 1 | -1) => {
    const out = Math.min(...rs.map((e) => s * e.c));
    return s * Math.max(...rs.map((e) => s * e.c).filter((c) => c - out <= margin));
  };
  return { minX: inmost(left, 1), maxX: inmost(right, -1), minY: inmost(bottom, 1), maxY: inmost(top, -1) };
}

/** End points of a straight-line item (none for a closed one). */
function endsOf(it: Item): Vec2[] {
  const e = it.e;
  if (e.type === 'line') return [e.p1, e.p2];
  if (e.type === 'polyline' && !e.closed && e.pts.length >= 2) return [e.pts[0], e.pts[e.pts.length - 1]];
  return [];
}

/** The table cell around a point: nearest edges on each side (falls back to the given bounds). */
function cellAt(p: Vec2, edges: Edge[], bounds: BBox, tol: number): BBox {
  let { minX, minY, maxX, maxY } = bounds;
  for (const e of edges) {
    if (e.h) {
      if (p.x < e.lo - tol || p.x > e.hi + tol) continue;
      if (e.c <= p.y && e.c > minY) minY = e.c;
      if (e.c >= p.y && e.c < maxY) maxY = e.c;
    } else {
      if (p.y < e.lo - tol || p.y > e.hi + tol) continue;
      if (e.c <= p.x && e.c > minX) minX = e.c;
      if (e.c >= p.x && e.c < maxX) maxX = e.c;
    }
  }
  return { minX, minY, maxX, maxY };
}

export function detectFrame(items: Item[], unit: number, template: FrameTemplate | null): FrameResult | null {
  const tol = 0.3 * unit;
  const geo = items.filter((it) => it.kind !== 'text');
  if (geo.length < 4) return null;
  const ext = boxOf(geo);
  const W = ext.maxX - ext.minX;
  const H = ext.maxY - ext.minY;
  if (W < 50 * unit || H < 50 * unit) return null;
  const all = geo.flatMap((it) => edgesOf(it));

  // ---------------------------------------------------- border
  const runs = runsOf(all, tol, 1 * unit);
  const longH = runs.filter((e) => e.h && e.hi - e.lo >= 0.6 * W);
  const longV = runs.filter((e) => !e.h && e.hi - e.lo >= 0.6 * H);
  const bottom = longH.filter((e) => e.c <= ext.minY + 0.12 * H);
  const top = longH.filter((e) => e.c >= ext.maxY - 0.12 * H);
  const left = longV.filter((e) => e.c <= ext.minX + 0.12 * W);
  const right = longV.filter((e) => e.c >= ext.maxX - 0.12 * W);
  if (!bottom.length || !top.length || !left.length || !right.length) return null;
  const inner = innerBorder(bottom, top, left, right, W, H, unit);
  if (inner.maxX - inner.minX < 0.6 * W || inner.maxY - inner.minY < 0.6 * H) return null;
  const outside = (b: BBox) => b.maxX <= inner.minX + tol || b.minX >= inner.maxX - tol || b.maxY <= inner.minY + tol || b.minY >= inner.maxY - tol;
  // lines further in than the border divide the sheet (the top of a title strip): not border
  const border = new Set<Item>([
    ...bottom.filter((e) => e.c <= inner.minY + tol),
    ...top.filter((e) => e.c >= inner.maxY - tol),
    ...left.filter((e) => e.c <= inner.minX + tol),
    ...right.filter((e) => e.c >= inner.maxX - tol),
  ].flatMap((e) => e.its));
  const members = new Set<Item>(border);
  // table lines stop at the edge of a border drawn with a wide line, short of its middle
  const half = (it: Item) => ((it.e.lineweight ?? 0) / 2) * unit;
  const reach = tol + Math.max(0, ...[...border].map(half));
  for (const it of items) if (!members.has(it) && outside(it.box)) members.add(it);
  const origin = { x: inner.minX, y: inner.minY };
  const iw = (inner.maxX - inner.minX) / unit;
  const ih = (inner.maxY - inner.minY) / unit;
  const innerEdges: Edge[] = [
    { it: geo[0], h: true, c: inner.minY, lo: inner.minX, hi: inner.maxX },
    { it: geo[0], h: true, c: inner.maxY, lo: inner.minX, hi: inner.maxX },
    { it: geo[0], h: false, c: inner.minX, lo: inner.minY, hi: inner.maxY },
    { it: geo[0], h: false, c: inner.maxX, lo: inner.minY, hi: inner.maxY },
  ];

  const useTpl = !!template && Math.abs(template.w - iw) <= template.w * 0.03 && Math.abs(template.h - ih) <= template.h * 0.03;

  // ---------------------------------------------------- title block / revision regions
  let regions: BBox[];
  /** The box round each table; its regions may cover less of it (an address over the end of a title strip). */
  const wholes: BBox[] = [];
  if (useTpl) regions = template!.regions.map((r) => abs(r, origin, unit));
  else {
    regions = [];
    // a strip across the bottom of the sheet (notes, revisions, title) and a column down its right side,
    // each cut off by one line from border to border, are regions of their own
    const spans = (e: Run) => (e.h ? e.lo <= inner.minX + unit && e.hi >= inner.maxX - unit : e.lo <= stripTop + unit && e.hi >= inner.maxY - unit);
    let stripTop = inner.minY;
    const strip = longH.filter((e) => e.c > inner.minY + 5 * unit && e.c <= inner.minY + 0.25 * H && spans(e)).sort((a, b) => b.c - a.c)[0];
    if (strip) {
      stripTop = strip.c;
      regions.push({ minX: inner.minX, maxX: inner.maxX, minY: inner.minY, maxY: strip.c });
      for (const it of strip.its) members.add(it);
    }
    const column = runs.filter((e) => !e.h && e.c < inner.maxX - 5 * unit && e.c >= inner.maxX - 0.3 * W && spans(e)).sort((a, b) => a.c - b.c)[0];
    if (column) {
      const b = { minX: column.c, maxX: inner.maxX, minY: stripTop, maxY: inner.maxY };
      // lists and tables only: a column that holds process symbols is part of the drawing
      const plain = (it: Item) => it.curves.every((c) => c.k === 'seg') && edgesOf(it).length === it.curves.length;
      if (geo.every((it) => members.has(it) || !boxInside(it.box, b, tol) || plain(it))) {
        regions.push(b);
        for (const it of column.its) members.add(it);
      }
    }
    for (const it of items) if (!members.has(it) && regions.some((r) => boxInside(it.box, r, tol))) members.add(it);
    const inside = geo.filter((it) => !members.has(it) && boxInside(it.box, inner, tol));
    const tabItems = inside.filter((it) => it.e.type !== 'hatch' && it.curves.length && it.curves.every((c) => c.k === 'seg') && edgesOf(it).length === it.curves.length);
    const onBorder = (e: Edge) =>
      e.h ? Math.abs(e.lo - inner.minX) <= reach || Math.abs(e.hi - inner.maxX) <= reach : Math.abs(e.lo - inner.minY) <= reach || Math.abs(e.hi - inner.maxY) <= reach;
    const anchored = new Set(tabItems.filter((it) => edgesOf(it).some(onBorder)));
    // connected tables of axis-aligned lines that reach the border
    const wide = Math.max(0, ...tabItems.map(half));
    const tgrid = new Grid(10 * unit);
    tabItems.forEach((it, k) => tgrid.add(k, it.box));
    const comp = new Map<Item, number>();
    let n = 0;
    for (const a of anchored) {
      if (comp.has(a)) continue;
      const id = n++;
      const stack = [a];
      comp.set(a, id);
      while (stack.length) {
        const x = stack.pop()!;
        for (const k of tgrid.query(x.box, tol + wide)) {
          const y = tabItems[k];
          if (!comp.has(y) && itemsTouch(x, y, tol + Math.max(half(x), half(y)))) (comp.set(y, id), stack.push(y));
        }
      }
    }
    const groups = new Map<number, Item[]>();
    for (const [it, id] of comp) (groups.get(id) ?? groups.set(id, []).get(id)!).push(it);
    // table lines end on other table lines or the border; a process line that runs into the table
    // hangs free at its other end: prune those until none is left
    const onInner = (p: Vec2) =>
      (p.x >= inner.minX - reach && p.x <= inner.maxX + reach && (Math.abs(p.y - inner.minY) <= reach || Math.abs(p.y - inner.maxY) <= reach)) ||
      (p.y >= inner.minY - reach && p.y <= inner.maxY + reach && (Math.abs(p.x - inner.minX) <= reach || Math.abs(p.x - inner.maxX) <= reach));
    for (const [id, g] of groups) {
      const alive = new Set(g);
      const ggrid = new Grid(10 * unit);
      g.forEach((it, k) => ggrid.add(k, it.box));
      let changed = true;
      while (changed) {
        changed = false;
        for (const it of alive) {
          const held = (p: Vec2) =>
            onInner(p) || [...ggrid.query({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, tol + wide)].some((k) => g[k] !== it && alive.has(g[k]) && g[k].curves.some((c) => distPointCurve(p, c) <= tol + half(g[k])));
          if (endsOf(it).every(held)) continue;
          alive.delete(it);
          changed = true;
        }
      }
      groups.set(id, g.filter((it) => alive.has(it)));
    }
    const area = (b: BBox) => (b.maxX - b.minX) * (b.maxY - b.minY);
    for (const g of groups.values()) {
      if (!g.length) continue;
      const es = g.flatMap((it) => edgesOf(it));
      if (es.filter((e) => e.h).length < 2 || !es.some((e) => !e.h)) continue;
      const b = boxOf(g);
      if (area(b) > 0.5 * area(inner)) continue;
      const touchesBottom = Math.abs(b.minY - inner.minY) <= reach;
      const touchesRight = Math.abs(b.maxX - inner.maxX) <= reach;
      if (!touchesBottom && !touchesRight) continue;
      wholes.push(b);
      const parts = tableParts(b, [...es, ...innerEdges], unit);
      regions.push(...parts);
      // a rule that runs from one part of the table into the next is in neither alone
      const within = (x: number, y: number) => parts.some((r) => x >= r.minX - tol && x <= r.maxX + tol && y >= r.minY - tol && y <= r.maxY + tol);
      for (const it of g) {
        const { minX, minY, maxX, maxY } = it.box;
        if (within(minX, minY) && within(maxX, maxY) && within((minX + maxX) / 2, (minY + maxY) / 2)) members.add(it);
      }
    }
  }
  for (const it of items) {
    if (members.has(it)) continue;
    if (regions.some((r) => boxInside(it.box, r, tol))) members.add(it);
  }

  // ---------------------------------------------------- fields
  const regionEdges = [...innerEdges, ...geo.filter((it) => members.has(it)).flatMap((it) => edgesOf(it))];
  const texts = [...members].filter((it) => it.kind === 'text' && regions.some((r) => inBox(boxCenter(it.box), r)));
  const fields: { id: string; tag: string }[] = [];
  const empty: EmptyAttr[] = [];
  const taken = new Set<Item>();
  const learned: FrameTemplate = { v: 1, name: '', w: iw, h: ih, regions: regions.map((r) => rel(r, origin, unit)), fields: [] };
  const hMed = median(texts.map(textH)) || 2.5 * unit;
  const regionOf = (p: Vec2) => (regions.some((r) => inBox(p, r)) ? [...regions.filter((r) => !wholes.some((w) => boxInside(r, w, tol))), ...wholes].find((r) => inBox(p, r)) : undefined) ?? inner;

  if (useTpl) {
    const t = template!;
    for (const f of t.fields) {
      const b = abs(f.box, origin, unit);
      const hit = texts.find((x) => !taken.has(x) && inBox(boxCenter(x.box), b));
      if (hit) {
        taken.add(hit);
        fields.push({ id: hit.e.id, tag: f.tag });
      } else empty.push({ tag: f.tag, p: { x: b.minX + 0.8 * unit, y: (b.minY + b.maxY) / 2 }, height: f.height * unit, align: 'left' });
    }
    if (t.rev) revCells(t.rev.cols.map((c) => ({ tag: c.tag, x0: c.x0 * unit + origin.x, x1: c.x1 * unit + origin.x })), t.rev.rows.map((r) => ({ y0: r.y0 * unit + origin.y, y1: r.y1 * unit + origin.y })), t.rev.height * unit);
    learned.fields = t.fields;
    learned.rev = t.rev;
  } else {
    const isLabel = (x: Item) => LABELS.some(([re]) => re.test(txt(x))) || CAPTION_RE.test(txt(x));
    // revision table first: its header (REV, DATE, DESCRIPTION...) must not be read as title-block labels
    const rows = groupRows(texts.filter((x) => x.e.type === 'text'));
    for (const row of rows) {
      const hdr = row.map((x) => ({ x, col: REV_COLS.find(([re]) => re.test(txt(x)))?.[1] })).filter((h) => h.col);
      // a second column of the same name belongs to the table next to it (names and dates of approval)
      const main = hdr.find((h) => h.col === 'REV') ?? hdr.find((h) => h.col === 'DESC');
      const off = (h: (typeof hdr)[number]) => Math.abs(boxCenter(h.x.box).x - boxCenter(main!.x.box).x);
      if (main) for (const h of [...hdr]) if (hdr.some((o) => o !== h && o.col === h.col && off(o) < off(h))) hdr.splice(hdr.indexOf(h), 1);
      const cols = new Set(hdr.map((h) => h.col));
      if (cols.size < 3 || !(cols.has('DESC') || cols.has('DATE'))) continue;
      const hy = boxCenter(hdr[0].x.box).y;
      const bounds = regionOf(boxCenter(hdr[0].x.box));
      // headings set a little higher or lower in the same row (over a split column)
      const band = cellAt(boxCenter((hdr.find((h) => h.col === 'DESC') ?? hdr[0]).x.box), regionEdges, bounds, tol);
      for (const x of texts) {
        const col = REV_COLS.find(([re]) => re.test(txt(x)))?.[1];
        const c = boxCenter(x.box);
        if (col && !cols.has(col) && c.y > band.minY && c.y < band.maxY && band.maxY - band.minY <= 8 * hMed) (cols.add(col), hdr.push({ x, col }));
      }
      const colDefs = hdr
        .map((h) => {
          const cell = cellAt(boxCenter(h.x.box), regionEdges, bounds, tol);
          return { tag: h.col!, x0: cell.minX, x1: cell.maxX };
        })
        .sort((a, b) => a.x0 - b.x0);
      const hcell = cellAt(boxCenter(hdr[0].x.box), regionEdges, bounds, tol);
      const tx0 = colDefs[0].x0;
      const tx1 = colDefs[colDefs.length - 1].x1;
      // the table spans as far as its own column separators do
      let tLo = bounds.minY;
      let tHi = bounds.maxY;
      for (const c of colDefs.slice(0, -1)) {
        // (the longest: a short one may lie over it)
        const sep = regionEdges.filter((e) => !e.h && Math.abs(e.c - c.x1) <= tol && e.lo <= hy && e.hi >= hy).sort((a, b) => b.hi - b.lo - (a.hi - a.lo))[0];
        if (sep) {
          tLo = Math.max(tLo, sep.lo);
          tHi = Math.min(tHi, sep.hi);
        }
      }
      const spanning = regionEdges.filter((e) => e.h && e.lo <= tx0 + (tx1 - tx0) * 0.2 && e.hi >= tx1 - (tx1 - tx0) * 0.2).map((e) => e.c);
      const ys = [...new Set(spanning.map((y) => Math.round(y / tol) * tol))].filter((y) => y >= tLo - tol && y <= tHi + tol).sort((a, b) => a - b);
      const bandsFrom = (dir: 1 | -1) => {
        const out: { y0: number; y1: number }[] = [];
        let cur = dir > 0 ? hcell.maxY : hcell.minY;
        const next = dir > 0 ? ys.filter((y) => y > cur + tol) : ys.filter((y) => y < cur - tol).reverse();
        for (const y of next) {
          if (Math.abs(y - cur) < hMed * 0.8) continue;
          out.push(dir > 0 ? { y0: cur, y1: y } : { y0: y, y1: cur });
          cur = y;
          if (out.length >= 12) break;
        }
        return out;
      };
      const up = bandsFrom(1);
      const down = bandsFrom(-1);
      const filled = (bs: { y0: number; y1: number }[]) =>
        texts.filter((x) => !hdr.some((h) => h.x === x) && !isLabel(x) && boxCenter(x.box).x >= tx0 && boxCenter(x.box).x <= tx1 && bs.some((b) => boxCenter(x.box).y > b.y0 && boxCenter(x.box).y < b.y1)).length;
      const fu = filled(up);
      const fd = filled(down);
      const bands = fu > fd ? up : fd > fu ? down : up.length >= down.length ? up : down;
      for (const h of hdr) taken.add(h.x);
      revCells(colDefs, bands, hMed);
      learned.rev = {
        cols: colDefs.map((c) => ({ tag: c.tag, x0: (c.x0 - origin.x) / unit, x1: (c.x1 - origin.x) / unit })),
        rows: bands.map((b) => ({ y0: (b.y0 - origin.y) / unit, y1: (b.y1 - origin.y) / unit })),
        height: hMed / unit,
      };
      break;
    }

    // labelled fields: value in the label's cell, else the cell to the right, else below
    const blank: { tag: string; cell: BBox; lab: Item }[] = [];
    const used = (tag: string) => fields.some((f) => f.tag === tag || f.tag === tag + '1');
    for (const lab of texts.slice().sort((a, b) => a.box.minX - b.box.minX)) {
      if (taken.has(lab)) continue;
      let tag = LABELS.find(([re]) => re.test(txt(lab)))?.[1];
      // a second date belongs to the next signature
      if (tag === 'DATE' && used(tag)) tag = 'DATE2';
      if (!tag || used(tag)) continue;
      const p = boxCenter(lab.box);
      const bounds = regionOf(p);
      const own = cellAt(p, regionEdges, bounds, tol);
      let cell = own;
      const valuesIn = (c: BBox) => texts.filter((x) => x !== lab && !taken.has(x) && !isLabel(x) && inBox(boxCenter(x.box), c));
      // the value of a neighbouring cell, unless that cell has a label of its own
      const beside = (c: BBox) => (texts.some((x) => x !== lab && isLabel(x) && inBox(boxCenter(x.box), c)) ? [] : valuesIn(c));
      let vals = valuesIn(cell);
      if (!vals.length && cell.maxX < bounds.maxX - tol) {
        // the value beside it stands in the same row
        const c2 = cellAt({ x: cell.maxX + tol * 2, y: p.y }, regionEdges, bounds, tol);
        if (c2.maxY - c2.minY <= 1.5 * (own.maxY - own.minY)) vals = beside(c2);
        if (vals.length) cell = c2;
      }
      if (!vals.length && own.minY > bounds.minY + tol) {
        const c2 = cellAt({ x: p.x, y: own.minY - tol * 2 }, regionEdges, bounds, tol);
        vals = beside(c2);
        if (vals.length) cell = c2;
      }
      if (!vals.length) {
        // a label at the top of a cell with room under it: a field that is not filled in yet
        if (lab.box.minY - own.minY >= Math.max(textH(lab), own.maxY - lab.box.maxY)) blank.push({ tag, cell: own, lab });
        continue;
      }
      taken.add(lab);
      const sorted = vals.sort((a, b) => boxCenter(b.box).y - boxCenter(a.box).y);
      const multi = tag === 'TITLE' && sorted.length > 1;
      const list = multi ? sorted : sorted.slice(0, 1);
      list.forEach((x, k) => {
        taken.add(x);
        const t = multi ? `${tag}${k + 1}` : tag;
        fields.push({ id: x.e.id, tag: t });
        const fb = multi ? { minX: cell.minX, maxX: cell.maxX, minY: x.box.minY - textH(x) * 0.4, maxY: x.box.maxY + textH(x) * 0.4 } : cell;
        learned.fields.push({ tag: t, box: rel(fb, origin, unit), height: textH(x) / unit });
      });
    }
    for (const b of blank) {
      if (used(b.tag) || empty.some((e) => e.tag === b.tag)) continue;
      const h = textH(b.lab);
      taken.add(b.lab);
      empty.push({ tag: b.tag, p: { x: b.lab.box.minX, y: (b.cell.minY + b.lab.box.minY) / 2 }, height: h, align: 'left' });
      learned.fields.push({ tag: b.tag, box: rel({ ...b.cell, maxY: b.lab.box.minY }, origin, unit), height: h / unit });
    }
    // no label for the drawing number: the most prominent number-like text
    if (!fields.some((f) => f.tag === 'DWG_NO')) {
      const dn = texts
        .filter((x) => !taken.has(x) && x.e.type === 'text' && looksLikeDrawingNo(txt(x)))
        .sort((a, b) => textH(b) - textH(a))[0];
      if (dn) {
        taken.add(dn);
        fields.push({ id: dn.e.id, tag: 'DWG_NO' });
        const cell = cellAt(boxCenter(dn.box), regionEdges, regionOf(boxCenter(dn.box)), tol);
        learned.fields.push({ tag: 'DWG_NO', box: rel(cell, origin, unit), height: textH(dn) / unit });
      }
    }
    // a title without a label: the few large lines in a cell of their own, over or under the number
    const no = fields.find((f) => f.tag === 'DWG_NO');
    if (no && !used('TITLE')) {
      const nb = texts.find((x) => x.e.id === no.id)!.box;
      const at = regionOf(boxCenter(nb));
      const cells = new Map<string, { cell: BBox; its: Item[] }>();
      for (const x of texts) {
        if (regionOf(boxCenter(x.box)) !== at) continue;
        const c = cellAt(boxCenter(x.box), regionEdges, at, tol);
        const k = [c.minX, c.minY, c.maxX, c.maxY].map((v) => Math.round(v / tol)).join();
        (cells.get(k) ?? cells.set(k, { cell: c, its: [] }).get(k)!).its.push(x);
      }
      const best = [...cells.values()]
        .filter(({ cell, its }) => its.length <= 6 && its.every((x) => !taken.has(x) && !isLabel(x)) && median(its.map(textH)) >= 1.3 * hMed && cell.minX < nb.maxX && cell.maxX > nb.minX)
        .sort((a, b) => +titled(b.its) - +titled(a.its) || b.its.length - a.its.length || textH(b.its[0]) - textH(a.its[0]))[0];
      best?.its
        .sort((a, b) => boxCenter(b.box).y - boxCenter(a.box).y)
        .forEach((x, k) => {
          const tag = `TITLE${k + 1}`;
          taken.add(x);
          fields.push({ id: x.e.id, tag });
          learned.fields.push({ tag, box: rel({ minX: best.cell.minX, maxX: best.cell.maxX, minY: x.box.minY - textH(x) * 0.4, maxY: x.box.maxY + textH(x) * 0.4 }, origin, unit), height: textH(x) / unit });
        });
    }
  }

  function revCells(cols: { tag: string; x0: number; x1: number }[], bands: { y0: number; y1: number }[], height: number) {
    bands.forEach((b, r) => {
      for (const c of cols) {
        const tag = `R${r + 1}_${c.tag}`;
        const hit = texts.find((x) => !taken.has(x) && inBox(boxCenter(x.box), { minX: c.x0, maxX: c.x1, minY: b.y0, maxY: b.y1 }));
        if (hit) {
          taken.add(hit);
          fields.push({ id: hit.e.id, tag });
        } else {
          const wide = c.tag === 'DESC';
          empty.push({ tag, p: { x: wide ? c.x0 + 0.8 * unit : (c.x0 + c.x1) / 2, y: (b.y0 + b.y1) / 2 }, height: Math.min(height, (b.y1 - b.y0) * 0.6), align: wide ? 'left' : 'center' });
        }
      }
    });
  }

  const memberList = [...members];
  return {
    ids: memberList.map((it) => it.e.id),
    box: boxOf(memberList),
    inner,
    regions,
    fields,
    empty,
    learned,
    usedTemplate: useTpl,
  };
}

/**
 * The rectangles a table really covers: what of its box can be reached from outside without crossing a line is
 * drawing. All of the box when nothing is closed off.
 */
function tableParts(b: BBox, edges: Edge[], unit: number): BBox[] {
  /** Lines closer than this are one, from its first to its last. */
  const levels = (vals: number[]) => {
    const out: { lo: number; hi: number }[] = [];
    for (const v of vals.sort((p, q) => p - q)) {
      const last = out[out.length - 1];
      if (last && v - last.hi <= 0.8 * unit) last.hi = v;
      else out.push({ lo: v, hi: v });
    }
    return out;
  };
  const near = (v: number, lo: number, hi: number) => v >= lo - unit && v <= hi + unit;
  const own = edges.filter((e) => (e.h ? near(e.c, b.minY, b.maxY) : near(e.c, b.minX, b.maxX)));
  const xs = levels([b.minX, b.maxX, ...own.filter((e) => !e.h).map((e) => e.c)]);
  const ys = levels([b.minY, b.maxY, ...own.filter((e) => e.h).map((e) => e.c)]);
  const [nx, ny] = [xs.length - 1, ys.length - 1];
  if (nx < 1 || ny < 1) return [b];
  /** Is there a line on this level, across the way to a neighbouring cell with this middle? */
  const wall = (h: boolean, at: { lo: number; hi: number }, mid: number) => own.some((e) => e.h === h && e.c >= at.lo - 1e-6 && e.c <= at.hi + 1e-6 && e.lo <= mid && e.hi >= mid);
  const mx = (i: number) => (xs[i].hi + xs[i + 1].lo) / 2;
  const my = (j: number) => (ys[j].hi + ys[j + 1].lo) / 2;
  const out = new Set<number>();
  const stack: number[] = [];
  const open = (i: number, j: number) => {
    if (i < 0 || j < 0 || i >= nx || j >= ny || out.has(j * nx + i)) return;
    out.add(j * nx + i);
    stack.push(j * nx + i);
  };
  for (let i = 0; i < nx; i++) {
    if (!wall(true, ys[0], mx(i))) open(i, 0);
    if (!wall(true, ys[ny], mx(i))) open(i, ny - 1);
  }
  for (let j = 0; j < ny; j++) {
    if (!wall(false, xs[0], my(j))) open(0, j);
    if (!wall(false, xs[nx], my(j))) open(nx - 1, j);
  }
  while (stack.length) {
    const k = stack.pop()!;
    const [i, j] = [k % nx, Math.floor(k / nx)];
    if (i && !wall(false, xs[i], my(j))) open(i - 1, j);
    if (i < nx - 1 && !wall(false, xs[i + 1], my(j))) open(i + 1, j);
    if (j && !wall(true, ys[j], mx(i))) open(i, j - 1);
    if (j < ny - 1 && !wall(true, ys[j + 1], mx(i))) open(i, j + 1);
  }
  if (!out.size || out.size === nx * ny) return [b];
  const parts: BBox[] = [];
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      if (out.has(j * nx + i)) continue;
      const from = i;
      while (i + 1 < nx && !out.has(j * nx + i + 1)) i++;
      const last = parts.find((p) => p.maxY === ys[j].hi && p.minX === xs[from].lo && p.maxX === xs[i + 1].hi);
      if (last) last.maxY = ys[j + 1].hi;
      else parts.push({ minX: xs[from].lo, maxX: xs[i + 1].hi, minY: ys[j].lo, maxY: ys[j + 1].hi });
    }
  return parts;
}

/** Texts grouped into rows sharing a baseline. */
function groupRows(ts: Item[]): Item[][] {
  const sorted = ts.slice().sort((a, b) => boxCenter(b.box).y - boxCenter(a.box).y);
  const rows: Item[][] = [];
  for (const t of sorted) {
    const y = boxCenter(t.box).y;
    const row = rows.find((r) => Math.abs(boxCenter(r[0].box).y - y) <= textH(r[0]) * 0.6);
    if (row) row.push(t);
    else rows.push([t]);
  }
  return rows.map((r) => r.sort((a, b) => a.box.minX - b.box.minX));
}
