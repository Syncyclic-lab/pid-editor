// Constants shared by the DXF reader and writer.

/** P&ID Studio application id used in XDATA for round-trip metadata. */
export const PID_APPID = 'PIDSTUDIO';

export const ACAD_VERSIONS: Record<string, string> = {
  AC1006: 'R10',
  AC1009: 'R11/R12',
  AC1012: 'R13',
  AC1014: 'R14',
  AC1015: '2000',
  AC1018: '2004',
  AC1021: '2007',
  AC1024: '2010',
  AC1027: '2013',
  AC1032: '2018',
};

/**
 * Hatch line families (paper mm, before patternScale * symbolScale). Mirrors the renderer's
 * table in render/flatten.ts so exported definition lines match what is drawn on screen.
 */
export const HATCH_FAMILIES: Record<string, { ang: number; space: number; off?: number }[]> = {
  ANSI31: [{ ang: 45, space: 3.175 }],
  ANSI32: [
    { ang: 45, space: 9.525 },
    { ang: 45, space: 9.525, off: 3.175 },
  ],
  ANSI37: [
    { ang: 45, space: 3.175 },
    { ang: 135, space: 3.175 },
  ],
  NET: [
    { ang: 0, space: 3.175 },
    { ang: 90, space: 3.175 },
  ],
  LINE: [{ ang: 0, space: 3.175 }],
  DOTS: [{ ang: 0, space: 2 }],
  CROSS: [
    { ang: 0, space: 6 },
    { ang: 90, space: 6 },
  ],
};

export function hatchFamily(pattern: string) {
  return HATCH_FAMILIES[pattern.toUpperCase()] ?? HATCH_FAMILIES.ANSI31;
}

/** Standard DXF lineweights (1/100 mm). */
export const DXF_LINEWEIGHTS = [0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211];

/** Nearest valid DXF lineweight (1/100 mm) for a value in mm. */
export function snapLineweight(mm: number): number {
  const v = mm * 100;
  let best = 25;
  let bd = Infinity;
  for (const w of DXF_LINEWEIGHTS) {
    const d = Math.abs(w - v);
    if (d < bd) {
      bd = d;
      best = w;
    }
  }
  return best;
}
