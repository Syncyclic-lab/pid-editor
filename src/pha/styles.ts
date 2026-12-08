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

/** A node style from a file or a peer, or undefined when it is not one we draw (colors are #hex only). */
export function validStyle(s: unknown): NodeStyle | undefined {
  if (!s || typeof s !== 'object') return undefined;
  const { color, linetype } = s as Record<string, unknown>;
  if (typeof color !== 'string' || !/^#[0-9a-fA-F]{3,8}$/.test(color)) return undefined;
  if (typeof linetype !== 'string' || !(NODE_LINETYPES as readonly string[]).includes(linetype)) return undefined;
  return { color, linetype };
}

/** Line swatch of a node style, built as DOM (never from markup). */
export function styleSwatch(st: NodeStyle, width: number): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', '10');
  const ln = document.createElementNS(NS, 'line');
  for (const [k, v] of Object.entries({ x1: '1', y1: '5', x2: String(width - 1), y2: '5', 'stroke-width': '3' })) ln.setAttribute(k, v);
  ln.setAttribute('stroke', st.color);
  const dash = cssDash(st.linetype);
  if (dash) ln.setAttribute('stroke-dasharray', dash);
  svg.append(ln);
  return svg;
}
