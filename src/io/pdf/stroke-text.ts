// Reads lettering that is only drawn. CAD plots write SHX (stroke font) text as loose strokes; when the plot does
// not carry the strings along either (see cad-plot.ts), nothing on the page says what the strokes spell.
//
// The strokes of one text are written one after the other, letter by letter, so the reader walks the page in
// drawing order. Every short run of strokes is compared with the shapes of the usual stroke fonts, and letters are
// chained while they share a height, a base line, a width and a sensible distance. What does not chain stays linework.
// Pure and deterministic: the overlay exporter re-runs the import and matches entities by index.

import type { Vec2 } from '../../core/geom';
import { OUTLINE_FONT, STROKE_FONTS } from './stroke-fonts';
import { CAP_FROM_EM, type TextFrag } from './text';
import { lightness } from './util';
import type { VPath } from './vectorize';

/** Cap height in font units. */
const CAP = 21;
/** Letters larger than this (mm) are not looked for. */
const MAX_LETTER = 16;

interface Shape {
  /** Bounding box. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Straight pieces: x, y, x, y, … */
  segs: number[];
  /** Corners and ends: x, y, …; none for a shape with curves. */
  pts: number[];
  /** Points along the strokes: x, y, … */
  samples: number[];
  /** Total stroke length. */
  ink: number;
}

interface Glyph extends Shape {
  ch: string;
  font: number;
  adv: number;
  /** Middle of the ink, from the middle of the box. */
  mx: number;
  my: number;
  /** Too flat or too narrow to tell its width or height from. */
  thin: boolean;
  low: boolean;
  /** Separate pieces (an i has two). */
  pieces: number;
  /** Distance to the strokes on a grid of half a font unit, reaching EDGE beyond the box; made when first needed. */
  near?: Float32Array;
  /** What a letter drawn as a filled shape covers of its box. */
  mask?: Uint8Array;
  /** Told by size and place alone. */
  mark?: boolean;
}

const EDGE = 3;

function shapeOf(strokes: number[][], step: number): Shape {
  const s: Shape = {
    x0: Infinity,
    y0: Infinity,
    x1: -Infinity,
    y1: -Infinity,
    segs: [],
    pts: [],
    samples: [],
    ink: 0,
  };
  for (const p of strokes) {
    for (let i = 0; i < p.length; i += 2) {
      const [x, y] = [p[i], p[i + 1]];
      s.x0 = Math.min(s.x0, x);
      s.x1 = Math.max(s.x1, x);
      s.y0 = Math.min(s.y0, y);
      s.y1 = Math.max(s.y1, y);
      s.pts.push(x, y);
      if (!i) continue;
      const [a, b] = [p[i - 2], p[i - 1]];
      const L = Math.hypot(x - a, y - b);
      s.ink += L;
      s.segs.push(a, b, x, y);
      const n = Math.max(1, Math.round(L / step));
      for (let k = 0; k < n; k++) s.samples.push(a + ((x - a) * (k + 0.5)) / n, b + ((y - b) * (k + 0.5)) / n);
    }
  }
  return s;
}

/** One way of looking for letters. */
interface Pass {
  fonts: string[];
  /** Most paths one letter is drawn with. */
  most: number;
  /** Space between words, in font units. */
  space: number;
  /** Letters are filled outlines, not strokes. */
  filled?: boolean;
  /** Characters left out of the comparison: too small for their shape to survive rounding (see mark). */
  marks: string;
}

/** The plain one-stroke font everybody uses, the ones with doubled strokes and serifs, and TrueType text as outlines. */
const PASSES: Pass[] = [
  { fonts: ['simplex'], most: 5, space: 16, marks: '.,:;\'"`' },
  { fonts: ['duplex', 'complex', 'triplex'], most: 14, space: 16, marks: '' },
  { fonts: ['outline'], most: 8, space: 8, filled: true, marks: ".,'`" },
];

const cache: Glyph[][] = [];

/** Contours or strokes of the characters of a font, as rows of x, y, with the advance widths. */
export function fontData(name: string): { adv: number; strokes: number[][] }[] {
  const outline = name === 'outline';
  return (outline ? OUTLINE_FONT.split('\n') : STROKE_FONTS[name].split('|')).map((g) => {
    const [adv, ...strokes] = g.split(' ');
    const num = (c: string) => (outline ? (c.charCodeAt(0) - 35) / 2 : parseInt(c, 36));
    return { adv: parseInt(adv, 36), strokes: strokes.map((s) => [...s].map((c, k) => num(c) - (k % 2 ? 8 : 0))) };
  });
}

function glyphs(pass: number): Glyph[] {
  if (cache[pass]) return cache[pass];
  const out: Glyph[] = [];
  PASSES[pass].fonts.forEach((name, font) =>
    fontData(name).forEach(({ adv, strokes }, i) => {
      const ch = String.fromCharCode(33 + i);
      if (!strokes.length || PASSES[pass].marks.includes(ch)) return;
      const v = shapeOf(strokes, 2);
      out.push({
        ...v,
        ...middle(v, 1, 1),
        ch,
        font,
        adv,
        thin: v.x1 - v.x0 < 4 || v.y1 - v.y0 < 8,
        low: /[a-z]/.test(ch),
        pieces: pieces(v, 1.2),
        ...(PASSES[pass].filled ? { mask: maskOf([strokes], v) } : {}),
      });
    }),
  );
  return (cache[pass] = out);
}

/** Stroke length and middle of the ink (from the middle of the box) after scaling. */
function middle(s: Shape, kx: number, ky: number): { ink: number; mx: number; my: number } {
  const [cx, cy] = [(s.x0 + s.x1) / 2, (s.y0 + s.y1) / 2];
  let [ink, mx, my] = [0, 0, 0];
  for (let j = 0; j < s.segs.length; j += 4) {
    const dx = (s.segs[j + 2] - s.segs[j]) * kx;
    const dy = (s.segs[j + 3] - s.segs[j + 1]) * ky;
    const L = Math.sqrt(dx * dx + dy * dy);
    ink += L;
    mx += L * ((s.segs[j] - cx) * kx + dx / 2);
    my += L * ((s.segs[j + 1] - cy) * ky + dy / 2);
  }
  return ink ? { ink, mx: mx / ink, my: my / ink } : { ink, mx: 0, my: 0 };
}

/** Distance (root mean square) from points to the nearest of some straight pieces, given up on past a limit. */
function away(pts: number[], segs: number[], limit: number): number {
  let sum = 0;
  const stop = (limit * limit * pts.length) / 2;
  for (let i = 0; i < pts.length; i += 2) {
    const [x, y] = [pts[i], pts[i + 1]];
    let best = Infinity;
    for (let k = 0; k < segs.length; k += 4) {
      const [a, b] = [segs[k], segs[k + 1]];
      const [dx, dy] = [segs[k + 2] - a, segs[k + 3] - b];
      const l2 = dx * dx + dy * dy;
      const t = l2 ? Math.min(1, Math.max(0, ((x - a) * dx + (y - b) * dy) / l2)) : 0;
      const ex = a + dx * t - x;
      const ey = b + dy * t - y;
      const d = ex * ex + ey * ey;
      if (d < best) best = d;
    }
    sum += best;
    if (sum > stop) return Infinity;
  }
  return Math.sqrt((2 * sum) / pts.length);
}

/** Cells of the distance grid along one side of a box. */
const cells = (lo: number, hi: number) => 2 * (hi - lo + 2 * EDGE) + 1;

/** Distances to the strokes of a shape on a grid around its box. */
function field(s: Shape): Float32Array {
  const [nx, ny] = [cells(s.x0, s.x1), cells(s.y0, s.y1)];
  const out = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) out[j * nx + i] = away([s.x0 - EDGE + i / 2, s.y0 - EDGE + j / 2], s.segs, Infinity);
  return out;
}

/** Number of separate pieces of a shape; strokes ending within a gap of each other hang together. */
function pieces(s: Shape, gap: number): number {
  const n = s.segs.length / 4;
  const of = Array.from({ length: n }, (_, i) => i);
  const root = (i: number): number => (of[i] === i ? i : (of[i] = root(of[i])));
  for (let i = 0; i < n; i++)
    for (let k = 0; k < i; k++) {
      if (root(i) === root(k)) continue;
      const [a, b] = [s.segs.slice(4 * i, 4 * i + 4), s.segs.slice(4 * k, 4 * k + 4)];
      const meet = Math.min(away(a.slice(0, 2), b, Infinity), away(a.slice(2), b, Infinity), away(b.slice(0, 2), a, Infinity), away(b.slice(2), a, Infinity));
      if (meet <= gap || cross(a, b)) of[root(i)] = root(k);
    }
  return of.filter((v, i) => v === i).length;
}

/** Do two straight pieces cross? */
function cross(a: number[], b: number[]): boolean {
  const side = (p: number[], x: number, y: number) => (p[2] - p[0]) * (y - p[1]) - (p[3] - p[1]) * (x - p[0]);
  return side(a, b[0], b[1]) * side(a, b[2], b[3]) < 0 && side(b, a[0], a[1]) * side(b, a[2], a[3]) < 0;
}

/** Mean distance from corners to the nearest corner. */
function corners(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i += 2) {
    let best = Infinity;
    for (let k = 0; k < b.length; k += 2) best = Math.min(best, (a[i] - b[k]) ** 2 + (a[i + 1] - b[k + 1]) ** 2);
    sum += Math.sqrt(best);
  }
  return (2 * sum) / a.length;
}

/**
 * How far a drawn shape is from a letter once both fill the same box (font units, 0 = the same); Infinity past the
 * limit. kx and ky scale the drawing to font units.
 */
function misfit(d: Shape, g: Glyph, kx: number, ky: number, limit: number): number {
  const [cx, cy] = [(d.x0 + d.x1) / 2, (d.y0 + d.y1) / 2];
  const [gx, gy] = [(g.x0 + g.x1) / 2, (g.y0 + g.y1) / 2];
  const fit = (l: number[]) => {
    const out = new Array<number>(l.length);
    for (let i = 0; i < l.length; i += 2) {
      out[i] = (l[i] - cx) * kx + gx;
      out[i + 1] = (l[i + 1] - cy) * ky + gy;
    }
    return out;
  };
  const [nx, ny] = [cells(g.x0, g.x1), cells(g.y0, g.y1)];
  const n = d.samples.length;
  const near = (g.near ??= field(g));
  let p = 0;
  for (let i = 0; i < n; i += 2) {
    const x = Math.min(nx - 1, Math.max(0, Math.round(2 * ((d.samples[i] - cx) * kx + gx - g.x0 + EDGE))));
    const y = Math.min(ny - 1, Math.max(0, Math.round(2 * ((d.samples[i + 1] - cy) * ky + gy - g.y0 + EDGE))));
    p += near[y * nx + x] ** 2;
  }
  p = Math.sqrt((2 * p) / n);
  if (p > limit) return Infinity;
  const q = away(g.samples, fit(d.segs), limit);
  if (q === Infinity) return q;
  const pts = fit(d.pts);
  return Math.max(p, q) + 0.25 * Math.min(4, corners(pts, g.pts) + corners(g.pts, pts));
}

/** Columns and rows a filled letter is compared on. */
const [COLS, ROWS] = [16, 24];

/** Cells of a box covered by filled paths, each a list of contours. Holes work whichever way they run. */
function maskOf(paths: number[][][], b: { x0: number; y0: number; x1: number; y1: number }): Uint8Array {
  const out = new Uint8Array(COLS * ROWS);
  const [cw, ch] = [(b.x1 - b.x0) / COLS, (b.y1 - b.y0) / ROWS];
  for (const contours of paths)
    for (let j = 0; j < ROWS; j++) {
      const y = b.y0 + (j + 0.5) * ch;
      const xs: number[] = [];
      for (const c of contours)
        for (let i = 0; i < c.length; i += 2) {
          const [ax, ay] = [c[i], c[i + 1]];
          const [bx, by] = i + 2 < c.length ? [c[i + 2], c[i + 3]] : [c[0], c[1]];
          if (ay > y !== by > y) xs.push(ax + ((y - ay) * (bx - ax)) / (by - ay));
        }
      xs.sort((p, q) => p - q);
      for (let i = 0; i + 1 < xs.length; i += 2) for (let k = Math.max(0, Math.ceil((xs[i] - b.x0) / cw - 0.5)); k < COLS && b.x0 + (k + 0.5) * cw <= xs[i + 1]; k++) out[j * COLS + k] = 1;
    }
  return out;
}

/**
 * How far two masks are apart, Infinity past the limit. Cells away from any edge count most, since edges shift with
 * rounding.
 */
function unlike(a: Uint8Array, b: Uint8Array, limit: number): number {
  let size = 0;
  const off: number[] = [];
  for (let k = 0; k < a.length; k++) {
    size += b[k];
    if (a[k] !== b[k]) off.push(k);
  }
  const most = (limit * size) / 1.2;
  if (off.length > most) return Infinity;
  let sum = off.length;
  for (const k of off) {
    const m = a[k] ? b : a;
    const [i, j] = [k % COLS, Math.floor(k / COLS)];
    let alone = true;
    for (let y = Math.max(0, j - 1); alone && y <= Math.min(ROWS - 1, j + 1); y++) for (let x = Math.max(0, i - 1); alone && x <= Math.min(COLS - 1, i + 1); x++) alone = !m[y * COLS + x];
    if (alone && (sum += 7) > most) return Infinity;
  }
  return (1.2 * sum) / Math.max(1, size);
}

/** A letter that some strokes may be. */
interface Reading {
  g: Glyph;
  /** Strokes used. */
  n: number;
  box: Shape;
  cost: number;
}

/** A row of letters. Lengths are page units, along the reading direction. */
interface Chain {
  prev: Chain | null;
  /** Spaces before this letter. */
  gap: number;
  r: Reading;
  from: number;
  /** Page units per font unit, up and along. */
  sy: number;
  sx: number;
  /** The width is known, not taken from the height. */
  wide: boolean;
  base: number;
  /** Where the letter starts and where the next one would. */
  start: number;
  pen: number;
  score: number;
  /** Evidence: corners matched. */
  proof: number;
  count: number;
  /** Best total before this chain began. */
  before: number;
}

interface Best {
  score: number;
  from: number;
  chain: Chain | null;
}

const turn = (q: Vec2, rot: number): [number, number] => (rot === 0 ? [q.x, q.y] : rot === 1 ? [q.y, -q.x] : [-q.y, q.x]);

/** Letters read along one direction (0 = across, 1 = up, 2 = down the page). */
function readRuns(strokes: (number[][] | null)[], unit: number, pass: number): Chain[] {
  const all = glyphs(pass);
  const { most, space, filled } = PASSES[pass];
  const n = strokes.length;
  const slack = 0.06 * unit;
  const marks = new Map<string, Glyph>();
  const best: Best[] = [{ score: 0, from: 0, chain: null }];
  const open: Chain[][] = Array.from({ length: n + 1 }, () => []);
  const seen = new Map<string, { g: Glyph; cost: number }[]>();
  const single = strokes.map((s) => (s ? shapeOf(s, Infinity) : null));

  // how much stroke the letters of these fonts have for their size
  const share = all.map((g) => g.ink / Math.max(g.x1 - g.x0, g.y1 - g.y0));
  const [least, dense] = [0.8 * Math.min(...share), 1.4 * Math.max(...share)];

  /** Letters that strokes i … i+k-1 may be, for each k. */
  const readings = (i: number): Reading[] => {
    const out: Reading[] = [];
    const parts: number[][] = [];
    let ink = 0;
    const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (let k = 0; k < most && i + k < n; k++) {
      const s = single[i + k];
      if (!s) break;
      if (k) {
        // the strokes of a letter keep close together (the ends of an outlined S less so)
        const reach = Math.max(b.x1 - b.x0, b.y1 - b.y0, s.x1 - s.x0, s.y1 - s.y0) * (filled ? 1.5 : 1);
        if (s.x0 > b.x1 + reach || s.x1 < b.x0 - reach || s.y0 > b.y1 + reach || s.y1 < b.y0 - reach) break;
      }
      b.x0 = Math.min(b.x0, s.x0);
      b.x1 = Math.max(b.x1, s.x1);
      b.y0 = Math.min(b.y0, s.y0);
      b.y1 = Math.max(b.y1, s.y1);
      const [w, h] = [b.x1 - b.x0, b.y1 - b.y0];
      const big = Math.max(w, h);
      if (big > MAX_LETTER * unit) break;
      parts.push(...strokes[i + k]!);
      ink += s.ink;
      if (big < 0.1 * unit) continue;
      if (!filled && (ink < least * big || ink > dense * big)) continue;
      const d = shapeOf(parts, big / 12);
      const key = d.pts.map((v, j) => Math.round((v - (j % 2 ? d.y0 : d.x0)) / (0.02 * unit))).join(',') + '|' + parts.map((p) => p.length).join();
      let fits = seen.get(key);
      if (!fits) {
        fits = [];
        const mask = filled ? maskOf(strokes.slice(i, i + k + 1) as number[][][], b) : null;
        const jit = slack / Math.max(h, w, 1e-9);
        for (const g of all) {
          const [gw, gh] = [g.x1 - g.x0, g.y1 - g.y0];
          // font units per page unit, from the side that says most
          const tall = gh >= 8;
          const u = tall ? h / gh : w / Math.max(gw, 1);
          if (u < 0.033 * unit || u * CAP > MAX_LETTER * unit) continue;
          if (tall && gw >= 4) {
            const r = w / gw / u;
            if (r < 0.4 || r > 1.9) continue;
          } else if (tall ? w > (gw + 1.5) * u + slack : h > (gh + 1.5) * u + slack) continue;
          // total stroke length once the box is the same
          const kx = gw < 4 ? 1 / u : gw / Math.max(w, 1e-9);
          const ky = gh < 8 ? 1 / u : gh / Math.max(h, 1e-9);
          const room = 2 + 0.12 * g.ink + jit * CAP * 2;
          if (!filled && (ink * Math.max(kx, ky) < g.ink - room || ink * Math.min(kx, ky) > g.ink + room)) continue;
          const limit = (filled ? 1.15 : 0.8) + 0.5 * Math.min(1.4, slack / Math.min(u, 1 / kx));
          let cost = mask ? unlike(mask, g.mask!, limit) : 0;
          if (!mask) {
            const m = middle(d, kx, ky);
            if (Math.abs(m.ink - g.ink) > room || Math.abs(m.mx - g.mx) > 1.6 || Math.abs(m.my - g.my) > 1.6) continue;
            // small lettering is rounded so coarsely that O, 0 and G differ mostly in their number of corners
            cost = misfit(d, g, kx, ky, limit) + 0.04 * Math.min(8, Math.abs(d.pts.length - g.pts.length) / 2);
            if (cost < limit && k + g.pieces > 1 && pieces(d, 1.2 * u + slack) !== g.pieces) continue;
          }
          if (cost < limit) fits.push({ g, cost });
        }
        fits.sort((p, q) => p.cost - q.cost);
        fits = fits.slice(0, 8);
        seen.set(key, fits);
      }
      for (const f of fits) out.push({ g: f.g, n: k + 1, box: d, cost: f.cost });
    }
    return out;
  };

  /** Dots, commas and feet marks after a letter. */
  const mark = (i: number, c: Chain): Reading | null => {
    const a = single[i]!;
    const small = (s: Shape, h: number) => s.x1 - s.x0 <= 3.4 * c.sy + slack && s.y1 - s.y0 <= h * c.sy + slack && s.pts.length > 4;
    // plain upright ticks after a digit: feet and inches
    const tick = (s: Shape) => s.x1 - s.x0 <= 1.2 * c.sy + slack && s.y1 - s.y0 >= 3 * c.sy && s.y1 - s.y0 <= 9 * c.sy + slack && Math.abs(s.y1 - c.base - 21 * c.sy) <= 2 * c.sy + slack && s.pts.length <= 4;
    const ticks = /[0-9]/.test(c.r.g.ch) && tick(a);
    if (!ticks && !small(a, 7)) return null;
    const at = (y: number, want: number) => Math.abs(y - c.base - want * c.sy) <= 1.4 * c.sy + slack;
    const dot = (s: Shape, y: number) => small(s, 2.6) && at(s.y0, y) && at(s.y1, y + 2);
    const comma = (s: Shape) => at(s.y0, -4) && at(s.y1, 2);
    const b = single[i + 1];
    let ch = '';
    let box = a;
    if (ticks) {
      const pair = b && tick(b) && b.x0 - a.x1 > 2 * c.sx && b.x0 - a.x1 < 11 * c.sx;
      ch = pair ? '"' : "'";
      if (pair) box = { ...a, x1: b.x1 };
    } else if (dot(a, 12) && b && Math.abs(b.x0 + b.x1 - a.x0 - a.x1) < 4 * c.sy && (dot(b, 0) || comma(b))) {
      ch = dot(b, 0) ? ':' : ';';
      box = { ...a, y0: b.y0 };
    } else if (dot(a, 0)) ch = '.';
    else if (comma(a)) ch = ',';
    else if (a.y0 > c.base + 14 * c.sy && a.y1 > c.base + 19 * c.sy && a.y1 < c.base + 28 * c.sy) ch = "'";
    if (!ch) return null;
    let g = marks.get(ch);
    if (!g) {
      const [y0, y1] = (
        {
          '.': [0, 2],
          ',': [-4, 2],
          ':': [0, 14],
          ';': [-4, 14],
          "'": [19, 25],
          '"': [14, 21],
        } as Record<string, number[]>
      )[ch];
      marks.set(
        ch,
        (g = {
          x0: 4,
          x1: ch === '"' ? 12 : 6,
          y0,
          y1,
          segs: [],
          pts: [],
          samples: [],
          ink: 0,
          mx: 0,
          my: 0,
          ch,
          font: 0,
          adv: ch === '"' ? 16 : 10,
          thin: true,
          low: false,
          pieces: 1,
          mark: true,
        }),
      );
    }
    return { g, n: /[:;"]/.test(ch) ? 2 : 1, box, cost: 0.3 };
  };

  const worth = (r: Reading) => 1.5 * r.n - 0.3 - 0.4 * r.cost - (r.g.low ? 0.25 : 0) - 0.02 * r.g.font - (r.g.ch === '!' ? 1 : 0);

  for (let i = 0; i < n; i++) {
    const skip = best[i];
    if (!best[i + 1] || best[i + 1].score < skip.score) best[i + 1] = { score: skip.score, from: i, chain: null };
    if (!single[i]) continue;
    const rs = readings(i);
    const add = (c: Chain) => {
      const e = c.from + c.r.n;
      open[e].push(c);
      const firm = convincing(c, pass);
      if (firm || (!pass && plausible(c))) {
        const total = c.before + c.score - (firm ? 0.7 : 0.8);
        if (!best[e] || total > best[e].score) best[e] = { score: total, from: -1, chain: c };
      }
    };
    /** Read r as the next letter of a chain if it lines up. */
    const follow = (c: Chain, r: Reading) => {
      const { g, box } = r;
      if (c.r.g.font !== g.font) return;
      const gw = g.x1 - g.x0;
      const { sy } = c;
      const place = Math.abs(box.y0 - c.base - g.y0 * sy) + Math.abs(box.y1 - c.base - g.y1 * sy);
      const tol = 1.2 * sy + slack;
      const isMark = !!r.g.mark;
      if (!isMark && (Math.abs(box.y0 - c.base - g.y0 * sy) > tol || Math.abs(box.y1 - c.base - g.y1 * sy) > tol)) return;
      const w = box.x1 - box.x0;
      const known = gw >= 8;
      let sx = c.wide ? c.sx : known ? w / gw : sy;
      if (!isMark && c.wide && Math.abs(w - gw * sx) > 1.2 * sx + 0.08 * gw * sx + slack) return;
      if (known && c.wide) sx = (c.sx * Math.min(8, c.count) + w / gw) / (Math.min(8, c.count) + 1);
      const start = (box.x0 + box.x1) / 2 - ((g.x0 + g.x1) / 2) * sx;
      const gap = (start - c.pen) / sx;
      if (gap < (c.wide ? -4 : -12) - slack / sx || gap > 2.4 * space) return;
      const spaces = Math.max(0, Math.round(gap / space));
      const off = Math.abs(gap - spaces * space);
      const score = c.score + worth(r) - 0.05 * Math.min(6, Math.max(0, off - 1)) - 0.2 * spaces - (known && c.wide ? 0.12 * Math.abs(w / c.sx - gw) : 0) - (isMark ? 0 : (place * 0.1) / tol);
      add({
        prev: c,
        gap: spaces,
        r,
        from: i,
        sy,
        sx,
        wide: c.wide || known,
        base: c.base,
        start,
        pen: start + g.adv * sx,
        score,
        proof: c.proof + (/['"]/.test(g.ch) && g.mark ? 2 : proofOf(g)),
        count: c.count + 1,
        before: c.before,
      });
    };
    const chains = open[i].sort((p, q) => q.before + q.score - p.before - p.score).slice(0, 10);
    open[i] = [];
    for (const c of chains) {
      const m = mark(i, c);
      if (m) follow(c, m);
      for (const r of rs) follow(c, r);
    }
    for (const r of rs) {
      const { g, box } = r;
      const [gw, gh] = [g.x1 - g.x0, g.y1 - g.y0];
      if (g.thin && gh < 14) continue;
      const sy = (box.y1 - box.y0) / gh;
      const known = gw >= 8;
      const sx = known ? (box.x1 - box.x0) / gw : sy;
      const start = (box.x0 + box.x1) / 2 - ((g.x0 + g.x1) / 2) * sx;
      add({
        prev: null,
        gap: 0,
        r,
        from: i,
        sy,
        sx,
        wide: known,
        base: box.y0 - g.y0 * sy,
        start,
        pen: start + g.adv * sx,
        score: worth(r),
        proof: proofOf(g),
        count: 1,
        before: skip.score,
      });
    }
  }
  const out: Chain[] = [];
  for (let e = n; e > 0; ) {
    const b = best[e];
    if (!b.chain) {
      e = b.from;
      continue;
    }
    out.push(b.chain);
    let c = b.chain;
    while (c.prev) c = c.prev;
    e = c.from;
  }
  return out.reverse();
}

/** Corners beyond those any symbol has: a tick or a cross proves nothing, an S or an 8 does. */
const proofOf = (g: Glyph) => Math.max(0, g.pts.length / 2 - 3);

/**
 * Could be lettering, but so could other linework: TI in a bubble, a lone T. It counts when it is as high as the
 * other lettering on the sheet.
 */
function plausible(c: Chain): boolean {
  const l = letters(c);
  if (c.r.cost > 1.1 || l.some((k) => k.gap)) return false;
  return c.count > 1 ? c.count < 5 && l.some((k) => !/[-_I1l/|.,:']/.test(k.r.g.ch)) && l.every((k) => /[A-Z0-9"]/.test(k.r.g.ch)) : /[A-Z2-9]/.test(c.r.g.ch) && !/[VLXIO]/.test(c.r.g.ch);
}

/** Enough of a match to call it lettering. */
function convincing(c: Chain, pass: number): boolean {
  // circles and ovals of symbols pass for an o, and scraps of linework for punctuation
  if (c.count === 1 && /[Oo0]/.test(c.r.g.ch)) return false;
  if (c.count > 1) {
    const l = letters(c).map((k) => k.r.g.ch);
    // rows of circles and ticks
    if (/^([oO0]+|[iIl!|.]+)$/.test(l.join(''))) return false;
    const read = l.filter((ch) => /[A-Za-z0-9]/.test(ch)).length;
    if (!read || l.filter((ch) => /[^A-Za-z0-9.,:;' ]/.test(ch)).length > read) return false;
  }
  if (pass) return c.count > 1 && c.proof >= 20;
  // a size: digits with the inch mark beside them
  if (c.r.g.ch === '"' && c.r.cost < 1 && letters(c).some((k) => /[2-9]/.test(k.r.g.ch))) return true;
  return c.count > 1 ? c.proof >= 5 : c.proof >= 6 && c.r.cost < 0.7 && !c.r.g.thin;
}

const letters = (c: Chain): Chain[] => {
  const l: Chain[] = [];
  for (let k: Chain | null = c; k; k = k.prev) l.unshift(k);
  return l;
};

/** The string of a row of letters: feet marks in pairs are inches, and I, l and O, 0 go by their neighbours. */
function spell(l: Chain[]): string {
  let s = '';
  l.forEach((k, i) => {
    if (i) s += ' '.repeat(k.gap);
    const ch = k.r.g.ch;
    if (ch === "'" && l[i - 1]?.r.g.ch === "'" && s.endsWith("'")) s = s.slice(0, -1) + '"';
    else s += ch;
  });
  s = s.replace(/(^|[^a-z])l(?![a-z])/g, '$1I').replace(/(?<=[a-z])I/g, 'l');
  return s
    .replace(/[A-Za-z0-9]+/g, (w) => {
      if (/^[A-Za-z0]*$/.test(w) && w.length > 1 && !/^0+$/.test(w)) return w.replace(/0/g, 'O');
      return /[1-9]/.test(w) ? w.replace(/(?<![A-Za-z])O(?![A-Za-z])/g, '0').replace(/^O(?=\d)/, '0') : w;
    })
    .replace(/^0(?=\.[A-Z])/, 'O');
}

export function bezier(c: Vec2[], t: number): Vec2 {
  const u = 1 - t;
  const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return { x: c.reduce((s, p, i) => s + w[i] * p.x, 0), y: c.reduce((s, p, i) => s + w[i] * p.y, 0) };
}

/** Strokes (or contours) of a path as rows of points; null when the path cannot be part of a letter. */
function strokesOf(p: VPath, unit: number, filled: boolean): Vec2[][] | null {
  if (filled ? !p.fill || lightness(p.fill.color) >= 0.9 : !p.stroke || p.fill || p.stroke.dash) return null;
  const out: Vec2[][] = [];
  for (const s of p.subs) {
    const l = [s.start];
    for (const g of s.segs) {
      // some drivers write the round letters as curves
      if (g.k !== 0) for (const t of [0.25, 0.5, 0.75]) l.push(bezier([l[l.length - 1], g.c1, g.c2, g.p], t));
      l.push(g.p);
    }
    if (s.closed) l.push(s.start);
    out.push(l);
  }
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const q of out.flat()) {
    x0 = Math.min(x0, q.x);
    x1 = Math.max(x1, q.x);
    y0 = Math.min(y0, q.y);
    y1 = Math.max(y1, q.y);
  }
  return Math.max(x1 - x0, y1 - y0) <= MAX_LETTER * unit && out.length ? out : null;
}

/** Straight upright rules as seen along each reading direction: [x, y0, y1], by x. */
function rulesOf(paths: VPath[], unit: number): number[][][] {
  const out: number[][][] = [[], [], []];
  for (const p of paths) {
    if (!p.stroke) continue;
    for (const s of p.subs) {
      const l = [s.start, ...s.segs.map((g) => g.p), ...(s.closed ? [s.start] : [])];
      for (let i = 1; i < l.length; i++) {
        if (i <= s.segs.length && s.segs[i - 1].k !== 0) continue;
        const [w, h] = [Math.abs(l[i].x - l[i - 1].x), Math.abs(l[i].y - l[i - 1].y)];
        if (Math.max(w, h) < 2 * unit || Math.min(w, h) > 0.05 * unit) continue;
        for (const rot of h > w ? [0] : [1, 2]) {
          const [a, b] = [turn(l[i - 1], rot), turn(l[i], rot)];
          out[rot].push([a[0], Math.min(a[1], b[1]), Math.max(a[1], b[1])]);
        }
      }
    }
  }
  for (const r of out) r.sort((a, b) => a[0] - b[0]);
  return out;
}

/** Split a row of letters where a rule stands between two words: the next cell of a table. */
function cellsOf(l: Chain[], rules: number[][]): Chain[][] {
  const out: Chain[][] = [[l[0]]];
  for (let i = 1; i < l.length; i++) {
    const [x0, x1] = [l[i - 1].r.box.x1, l[i].r.box.x0];
    let crossed = false;
    if (l[i].gap && x1 > x0) {
      let [a, b] = [0, rules.length];
      while (a < b) {
        const m = (a + b) >> 1;
        if (rules[m][0] < x0) a = m + 1;
        else b = m;
      }
      const top = l[i].base + CAP * l[i].sy;
      for (; !crossed && a < rules.length && rules[a][0] <= x1; a++) crossed = rules[a][1] < l[i].base && rules[a][2] > top;
    }
    if (crossed) out.push([l[i]]);
    else out[out.length - 1].push(l[i]);
  }
  return out;
}

/** Find the texts drawn with a stroke font and take their strokes out of the paths. unit = world units per paper mm. */
export function readStrokeText(paths: VPath[], unit: number): { paths: VPath[]; frags: TextFrag[] } {
  const gone = new Set<number>();
  const found: { i: number; f: TextFrag }[] = [];
  const all: { rot: number; pass: number; c: Chain; rank: number; firm: boolean }[] = [];
  // rows that leave no doubt are not tried sideways or in another font as well
  const sure = new Set<number>();
  const heights: number[] = [];
  PASSES.forEach(({ filled }, pass) => {
    const drawn = paths.map((p, i) => (sure.has(i) ? null : strokesOf(p, unit, !!filled)));
    for (const rot of filled ? [0, 1] : [0, 1, 2]) {
      // serif and doubled fonts are rare: a sheet without a row of them across has none up the page either
      if (pass === 1 && rot && !all.some((a) => a.pass === 1)) break;
      const left = drawn.map((d, i) => (d && !sure.has(i) ? d.map((s) => s.flatMap((q) => turn(q, rot))) : null));
      for (const c of readRuns(left, unit, pass)) {
        const firm = convincing(c, pass);
        if (!firm && (rot === 2 || (rot && c.count === 1))) continue;
        all.push({ rot, pass, c, rank: c.score - (rot === 2 ? 0.5 : 0), firm });
        const long = c.count > 3 && c.proof > 20;
        if (long) heights.push(c.sy);
        if (long || (c.count > 1 && c.proof > 8 && letters(c).every((k) => k.r.cost < 0.6))) for (let i = letters(c)[0].from; i < c.from + c.r.n; i++) sure.add(i);
      }
    }
  });
  const rules = rulesOf(paths, unit);
  const usual = (sy: number) => heights.filter((h) => Math.abs(h - sy) < 0.06 * h).length >= Math.max(3, 0.05 * heights.length);
  // the same strokes can pass for something else read sideways: the better reading wins
  all.sort((a, b) => b.rank - a.rank || a.c.from - b.c.from);
  for (const { rot, c, firm } of all) {
    if (!firm && !usual(c.sy)) continue;
    const l = letters(c);
    const [a, b] = [l[0].from, c.from + c.r.n];
    let free = true;
    for (let i = a; free && i < b; i++) free = !gone.has(i);
    if (!free) continue;
    for (let i = a; i < b; i++) gone.add(i);
    for (const cell of cellsOf(l, rules[rot])) {
      const x = cell[0].r.box.x0;
      found.push({
        i: cell[0].from,
        f: {
          text: spell(cell),
          p: rot === 0 ? { x, y: c.base } : rot === 1 ? { x: -c.base, y: x } : { x: c.base, y: -x },
          rot: rot === 0 ? 0 : rot === 1 ? Math.PI / 2 : -Math.PI / 2,
          fs: (CAP * c.sy) / CAP_FROM_EM,
          width: cell[cell.length - 1].r.box.x1 - x,
          color: (paths[a].stroke ?? paths[a].fill)!.color,
          ocg: paths[a].ocg,
        },
      });
    }
  }
  found.sort((a, b) => a.i - b.i);
  return {
    paths: paths.filter((_, i) => !gone.has(i)),
    frags: found.map((t) => t.f),
  };
}
