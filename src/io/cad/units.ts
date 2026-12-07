// Drawing units: $INSUNITS mapping and inference of the plot scale (symbolScale) from the
// drawing extents (border sheet sizes) and typical text heights.

import type { DocSettings } from '../../core/types';

export type Units = DocSettings['units'];

/** Millimetres per drawing unit for $INSUNITS codes. */
export const INSUNITS_MM: Record<number, number> = {
  1: 25.4, // inches
  2: 304.8, // feet
  3: 1609344, // miles
  4: 1, // mm
  5: 10, // cm
  6: 1000, // m
  7: 1e6, // km
  8: 25.4e-6, // microinches
  9: 0.0254, // mils
  10: 914.4, // yards
  11: 1e-7, // angstroms
  12: 1e-6, // nanometers
  13: 1e-3, // microns
  14: 100, // decimeters
  15: 10000, // decameters
  16: 100000, // hectometers
};

export function unitsFromInsunits(code: number): Units {
  switch (code) {
    case 1:
      return 'in';
    case 2:
      return 'ft';
    case 4:
      return 'mm';
    case 6:
      return 'm';
    default:
      return 'unitless';
  }
}

export function insunitsFromUnits(u: Units): number {
  return u === 'in' ? 1 : u === 'ft' ? 2 : u === 'mm' ? 4 : u === 'm' ? 6 : 0;
}

/** Millimetres per drawing unit for our unit names (unitless counts as mm). */
export function mmPerUnit(u: Units): number {
  return u === 'in' ? 25.4 : u === 'ft' ? 304.8 : u === 'm' ? 1000 : 1;
}

/** Common sheet sizes in mm (landscape). */
export const SHEETS: { name: string; w: number; h: number }[] = [
  { name: 'A0', w: 1189, h: 841 },
  { name: 'A1', w: 841, h: 594 },
  { name: 'A2', w: 594, h: 420 },
  { name: 'A3', w: 420, h: 297 },
  { name: 'A4', w: 297, h: 210 },
  { name: 'ANSI A', w: 279.4, h: 215.9 },
  { name: 'ANSI B', w: 431.8, h: 279.4 },
  { name: 'ANSI C', w: 558.8, h: 431.8 },
  { name: 'ANSI D', w: 863.6, h: 558.8 },
  { name: 'ANSI E', w: 1117.6, h: 863.6 },
  { name: 'ARCH C', w: 609.6, h: 457.2 },
  { name: 'ARCH D', w: 914.4, h: 609.6 },
  { name: 'ARCH E', w: 1219.2, h: 914.4 },
  { name: 'ARCH E1', w: 1066.8, h: 762 },
];

const STD_SCALES = [1, 2, 2.5, 4, 5, 8, 10, 12, 16, 20, 24, 25, 30, 32, 40, 48, 50, 60, 64, 75, 96, 100, 120, 125, 150, 192, 200, 250, 300, 384, 400, 500, 1000];

export interface UnitGuess {
  units: Units;
  /** mm per drawing unit. */
  mmPerUnit: number;
  /** Plot magnification (1 = drawn at sheet size). */
  plotScale: number;
  /** Drawing units per plotted mm. */
  symbolScale: number;
  /** Human-readable reason. */
  how: string;
}

interface Ext {
  w: number;
  h: number;
}

function matchSheet(ext: Ext, mmPer: number): { sheet: string; k: number; err: number } | null {
  const W = Math.max(ext.w, ext.h) * mmPer;
  const H = Math.min(ext.w, ext.h) * mmPer;
  if (!(W > 0 && H > 0)) return null;
  let best: { sheet: string; k: number; err: number } | null = null;
  for (const s of SHEETS) {
    const kx = W / s.w;
    const ky = H / s.h;
    if (Math.abs(kx / ky - 1) > 0.07) continue;
    const k = (kx + ky) / 2;
    for (const std of STD_SCALES) {
      // borders are usually drawn slightly inside the sheet: accept 0.88 .. 1.03 of the sheet
      const r = k / std;
      if (r < 0.88 || r > 1.03) continue;
      const err = Math.abs(1 - r) + Math.abs(kx / ky - 1);
      // ties (e.g. ANSI D = 2 x ANSI B) go to the smaller plot scale
      if (!best || err < best.err - 1e-6 || (Math.abs(err - best.err) <= 1e-6 && std < best.k)) best = { sheet: s.name, k: std, err };
    }
  }
  return best;
}

function nearestStdScale(k: number): number {
  let best = 1;
  for (const s of STD_SCALES) if (Math.abs(Math.log(s / k)) < Math.abs(Math.log(best / k))) best = s;
  return best;
}

/**
 * Work out units and plot scale.
 * @param insunits $INSUNITS (0/undefined = unknown)
 * @param measurement $MEASUREMENT (0 imperial, 1 metric, undefined = unknown)
 * @param ext drawing extents (width/height in drawing units)
 * @param textHeights sample of text heights (drawing units)
 */
export function guessUnits(insunits: number | undefined, measurement: number | undefined, extIn: Ext | (Ext | null)[] | null, textHeights: number[]): UnitGuess {
  const known = insunits !== undefined && INSUNITS_MM[insunits] !== undefined;
  const medText = median(textHeights);
  const mk = (units: Units, mmPer: number, k: number, how: string): UnitGuess => ({ units, mmPerUnit: mmPer, plotScale: k, symbolScale: k / mmPer, how });
  const exts = (Array.isArray(extIn) ? extIn : [extIn]).filter((e): e is Ext => !!e && e.w > 0 && e.h > 0);
  const ext = exts[0] ?? null;
  /** Best sheet match over all extent candidates (computed extents, header $EXTMIN/$EXTMAX). */
  const bestSheet = (mmPer: number) => {
    let best: { sheet: string; k: number; err: number } | null = null;
    for (const e of exts) {
      const m = matchSheet(e, mmPer);
      if (m && (!best || m.err < best.err - 1e-6 || (Math.abs(m.err - best.err) <= 1e-6 && m.k < best.k))) best = m;
    }
    return best;
  };

  if (known) {
    const mmPer = INSUNITS_MM[insunits!];
    const units = unitsFromInsunits(insunits!);
    const unitName = units === 'unitless' ? `INSUNITS ${insunits}` : units;
    const m = bestSheet(mmPer);
    // with known units only trust a close border match (or a 1:1 one): random extents match some sheet at some scale
    if (m && (m.err < 0.04 || (m.k === 1 && m.err < 0.1))) return mk(units, mmPer, m.k, `${unitName}; ${m.sheet} sheet${m.k !== 1 ? ` at 1:${m.k}` : ''}`);
    if (medText > 0) {
      const plotted = medText * mmPer;
      if (plotted > 9) {
        const k = nearestStdScale(plotted / 2.5);
        return mk(units, mmPer, k, `${unitName}; scale 1:${k} from text heights`);
      }
    }
    return mk(units, mmPer, 1, unitName);
  }

  // unknown units: try inches and millimetres
  const cands: [Units, number][] = [
    ['in', 25.4],
    ['mm', 1],
  ];
  if (exts.length) {
    let best: { u: Units; mm: number; m: { sheet: string; k: number; err: number } } | null = null;
    for (const [u, mm] of cands) {
      const m = bestSheet(mm);
      if (m && (!best || m.err + (m.k === 1 ? 0 : 0.02) < best.m.err + (best.m.k === 1 ? 0 : 0.02))) best = { u, mm, m };
    }
    if (best) return mk(best.u, best.mm, best.m.k, `${best.u} (guessed from ${best.m.sheet} border${best.m.k !== 1 ? ` at 1:${best.m.k}` : ''})`);
  }
  if (medText > 0) {
    for (const [u, mm] of cands) {
      const plotted = medText * mm;
      if (plotted >= 1.2 && plotted <= 8) return mk(u, mm, 1, `${u} (guessed from text heights)`);
    }
  }
  if (measurement === 0) return mk('in', 25.4, 1, 'in ($MEASUREMENT imperial)');
  if (measurement === 1) return mk('mm', 1, 1, 'mm ($MEASUREMENT metric)');
  if (ext && Math.max(ext.w, ext.h) > 0 && Math.max(ext.w, ext.h) <= 100) return mk('in', 25.4, 1, 'in (guessed from size)');
  return mk('mm', 1, 1, 'mm (default)');
}

export function median(xs: number[]): number {
  const a = xs.filter((x) => x > 0 && Number.isFinite(x)).sort((p, q) => p - q);
  if (!a.length) return 0;
  return a[Math.floor(a.length / 2)];
}

/** A "nice" round number near x (1, 2, 2.5, 5 x 10^n). */
export function niceNumber(x: number): number {
  if (!(x > 0)) return 1;
  const e = Math.floor(Math.log10(x));
  const f = x / Math.pow(10, e);
  const nf = f < 1.5 ? 1 : f < 2.25 ? 2 : f < 3.5 ? 2.5 : f < 7.5 ? 5 : 10;
  return nf * Math.pow(10, e);
}
