// AutoCAD Color Index (ACI) helpers.

const BASE: Record<number, [number, number, number]> = {
  1: [255, 0, 0],
  2: [255, 255, 0],
  3: [0, 255, 0],
  4: [0, 255, 255],
  5: [0, 0, 255],
  6: [255, 0, 255],
  7: [255, 255, 255],
  8: [128, 128, 128],
  9: [192, 192, 192],
  250: [51, 51, 51],
  251: [91, 91, 91],
  252: [132, 132, 132],
  253: [173, 173, 173],
  254: [214, 214, 214],
  255: [255, 255, 255],
};

function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

const ACI: [number, number, number][] = [];
for (let i = 0; i < 256; i++) {
  if (BASE[i]) {
    ACI[i] = BASE[i];
  } else if (i >= 10 && i <= 249) {
    const k = i - 10;
    const hue = Math.floor(k / 10) * 15;
    const variant = k % 10;
    const vals = [1, 0.8, 0.6, 0.5, 0.3];
    const val = vals[Math.floor(variant / 2)];
    const sat = variant % 2 === 0 ? 1 : 0.5;
    ACI[i] = hsvToRgb(hue, sat, val);
  } else {
    ACI[i] = [255, 255, 255];
  }
}

const hex2 = (n: number) => n.toString(16).padStart(2, '0');
export const rgbToHex = (r: number, g: number, b: number): string => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** ACI index -> color value ('FG' for 7, '#rrggbb' otherwise). */
export function aciToColor(i: number): string {
  if (i === 7) return 'FG';
  const c = ACI[Math.max(0, Math.min(255, Math.round(i)))] ?? [255, 255, 255];
  return rgbToHex(c[0], c[1], c[2]);
}

/** Nearest ACI index for a color value. */
export function colorToAci(color: string | undefined): number {
  if (color === undefined) return 256; // ByLayer
  if (color === 'BYBLOCK') return 0;
  if (color === 'FG') return 7;
  const [r, g, b] = hexToRgb(color);
  let best = 7;
  let bestD = Infinity;
  for (let i = 1; i < 256; i++) {
    if (i === 7) continue;
    const c = ACI[i];
    const d = (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
      if (d === 0) break;
    }
  }
  if ((r === 255 && g === 255 && b === 255) || (r === 0 && g === 0 && b === 0)) return 7;
  return best;
}

/** True color integer (DXF group 420) -> hex. */
export const trueColorToHex = (n: number): string => rgbToHex((n >> 16) & 255, (n >> 8) & 255, n & 255);
export const hexToTrueColor = (hex: string): number => {
  const [r, g, b] = hexToRgb(hex);
  return (r << 16) | (g << 8) | b;
};

/** Standard palette offered in color pickers. */
export const STANDARD_COLORS: { label: string; value: string | undefined }[] = [
  { label: 'ByLayer', value: undefined },
  { label: 'ByBlock', value: 'BYBLOCK' },
  { label: 'Red', value: '#ff0000' },
  { label: 'Yellow', value: '#ffff00' },
  { label: 'Green', value: '#00ff00' },
  { label: 'Cyan', value: '#00ffff' },
  { label: 'Blue', value: '#0000ff' },
  { label: 'Magenta', value: '#ff00ff' },
  { label: 'White/Black', value: 'FG' },
  { label: 'Gray', value: '#808080' },
  { label: 'Light Gray', value: '#c0c0c0' },
  { label: 'Orange', value: '#ff7f00' },
];

export const LINEWEIGHTS = [0, 0.05, 0.09, 0.13, 0.15, 0.18, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5, 0.53, 0.6, 0.7, 0.8, 0.9, 1.0, 1.06, 1.2, 1.4, 1.58, 2.0, 2.11];

const onPaper = new Map<string, string>();

/** CAD colors are made for a black screen: yellow, cyan and green get darker, in the same hue, to be read on white. */
export function inkOnPaper(color: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return color;
  let ink = onPaper.get(color);
  if (!ink) {
    const rgb = hexToRgb(color);
    const light = (rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114) / 255;
    const colorful = Math.max(...rgb) - Math.min(...rgb) > 60;
    const k = colorful && light > 0.5 ? 0.42 / light : 1;
    ink = k === 1 ? color : '#' + rgb.map((v) => Math.round(v * k).toString(16).padStart(2, '0')).join('');
    onPaper.set(color, ink);
  }
  return ink;
}

/** Readability: pick black or white text for a background color. */
export function contrastText(hex: string): string {
  const [r, g, b] = hexToRgb(hex);
  return r * 0.299 + g * 0.587 + b * 0.114 > 150 ? '#000000' : '#ffffff';
}
