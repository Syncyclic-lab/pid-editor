// Node styles: 15 distinct colors x 4 line types = 60 unique node styles.
// Neighbouring node numbers get strongly contrasting colors; red is left out (it means redline).

export const NODE_MAX = 60;

export const NODE_COLORS = [
  '#2563eb', // blue
  '#f97316', // orange
  '#16a34a', // green
  '#d946ef', // magenta
  '#06b6d4', // cyan
  '#eab308', // yellow
  '#7c3aed', // purple
  '#84cc16', // lime
  '#ec4899', // pink
  '#0f766e', // dark teal
  '#a16207', // brown
  '#38bdf8', // sky
  '#4338ca', // indigo
  '#fdba74', // peach
  '#4d7c0f', // olive
] as const;

export const NODE_LINETYPES = ['CONTINUOUS', 'DASHED', 'DOT', 'DASHDOT'] as const;
export type NodeLinetype = (typeof NODE_LINETYPES)[number];

export interface NodeStyle {
  color: string;
  linetype: string;
}

/** Default style of node number n (1-based): colors cycle, the line type changes every 15 nodes. */
export function nodeStyle(n: number): NodeStyle {
  const i = (((Math.max(1, Math.floor(n)) - 1) % NODE_MAX) + NODE_MAX) % NODE_MAX;
  return { color: NODE_COLORS[i % NODE_COLORS.length], linetype: NODE_LINETYPES[Math.floor(i / NODE_COLORS.length)] };
}

/** CSS dash pattern (px at 2px line width) for swatches. */
export function cssDash(linetype: string): string {
  switch (linetype) {
    case 'DASHED':
      return '8 4';
    case 'DOT':
      return '1 4';
    case 'DASHDOT':
      return '8 3 1 3';
    default:
      return '';
  }
}
