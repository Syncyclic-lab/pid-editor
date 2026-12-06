import type { Linetype } from './types';

/**
 * Built-in linetypes. Patterns marked paper=true are in plotted millimetres and are
 * multiplied by settings.symbolScale so they look right in any drawing unit.
 * The ISA_* types follow ANSI/ISA-5.1 instrument line conventions.
 */
export const DEFAULT_LINETYPES: Linetype[] = [
  { name: 'CONTINUOUS', description: 'Solid line', pattern: [] },
  { name: 'DASHED', description: 'Dashed __ __ __', pattern: [6, -3], paper: true },
  { name: 'HIDDEN', description: 'Hidden _ _ _ _', pattern: [3, -1.5], paper: true },
  { name: 'CENTER', description: 'Center ____ _ ____', pattern: [12, -3, 3, -3], paper: true },
  { name: 'PHANTOM', description: 'Phantom ____ _ _ ____', pattern: [12, -3, 3, -3, 3, -3], paper: true },
  { name: 'DOT', description: 'Dot . . . .', pattern: [0, -1.5], paper: true },
  { name: 'DASHDOT', description: 'Dash dot __ . __ .', pattern: [6, -2, 0, -2], paper: true },
  { name: 'BORDER', description: 'Border __ __ . __ __', pattern: [6, -2, 6, -2, 0, -2], paper: true },
  { name: 'ISA_ELECTRIC', description: 'ISA electric signal - - - -', pattern: [3, -1.5], paper: true },
  {
    name: 'ISA_PNEUMATIC',
    description: 'ISA pneumatic signal --//--//--',
    pattern: [],
    marks: [{ shape: 'slash2', spacing: 10, size: 2.5 }],
    paper: true,
  },
  {
    name: 'ISA_HYDRAULIC',
    description: 'ISA hydraulic signal --L--L--',
    pattern: [],
    marks: [{ shape: 'L', spacing: 10, size: 2.5 }],
    paper: true,
  },
  {
    name: 'ISA_CAPILLARY',
    description: 'ISA capillary tube --X--X--',
    pattern: [],
    marks: [{ shape: 'x', spacing: 10, size: 2.5 }],
    paper: true,
  },
  {
    name: 'ISA_SOFTWARE',
    description: 'ISA software / data link --o--o--',
    pattern: [],
    marks: [{ shape: 'circle', spacing: 8, size: 1.5 }],
    paper: true,
  },
  {
    name: 'ISA_EM_GUIDED',
    description: 'ISA electromagnetic / sonic signal (guided) ~~~',
    pattern: [],
    marks: [{ shape: 'sine', spacing: 6, size: 1.5 }],
    paper: true,
  },
  {
    name: 'ISA_MECHANICAL',
    description: 'ISA mechanical link --•--•--',
    pattern: [],
    marks: [{ shape: 'dot', spacing: 10, size: 1.2 }],
    paper: true,
  },
];

export const BYLAYER = 'BYLAYER';
export const BYBLOCK = 'BYBLOCK';
