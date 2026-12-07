// Small shared helpers for the PDF / SVG / PNG module (no DOM requirements unless noted).

/** Paper millimetres per PDF point. */
export const MM_PER_PT = 25.4 / 72;
export const PT_PER_MM = 72 / 25.4;

/** 32-bit FNV-1a hash of a string. */
export function fnv1a(s: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Compact 64-bit-ish hash (two FNV variants) as a base-36 string. */
export function hashString(s: string): string {
  return fnv1a(s).toString(36) + '.' + fnv1a(s, 0x9747b28c).toString(36);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH) as unknown as number[]);
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  return `data:${mime};base64,${bytesToBase64(bytes)}`;
}

/** Decode a data URL (base64 or percent-encoded) into bytes. */
export function dataUrlToBytes(url: string): { mime: string; bytes: Uint8Array } {
  const m = /^data:([^;,]*)((?:;[^;,]*)*),/.exec(url);
  if (!m) throw new Error('Not a data URL');
  const body = url.slice(m[0].length);
  const mime = m[1] || 'application/octet-stream';
  if (/;base64/i.test(m[2])) return { mime, bytes: base64ToBytes(body) };
  return { mime, bytes: new TextEncoder().encode(decodeURIComponent(body)) };
}

export function textToDataUrl(text: string, mime = 'application/json'): string {
  return bytesToDataUrl(new TextEncoder().encode(text), mime);
}

export function dataUrlToText(url: string): string {
  return new TextDecoder().decode(dataUrlToBytes(url).bytes);
}

export async function readFileBytes(file: Blob): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

/** Let the browser paint (progress text) between heavy steps. */
export function yieldToUI(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

/** '#rrggbb' -> [r,g,b] in 0..1. */
export function hexToRgb01(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '0');
  const n = parseInt(full.slice(0, 6), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
export const rgb255ToHex = (r: number, g: number, b: number) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

/** Relative luminance-ish lightness 0..1 of a hex color. */
export function lightness(hex: string): number {
  const [r, g, b] = hexToRgb01(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/** Layer-name safe string (no characters CAD formats choke on). */
export function sanitizeLayerName(s: string): string {
  const t = s
    .replace(/[<>/\\":;?*|=,`]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
  return t || 'PDF_LAYER';
}

/** Compact number formatting for PDF / SVG output. */
export function num(v: number, digits = 3): string {
  if (!Number.isFinite(v)) return '0';
  const p = 10 ** digits;
  const r = Math.round(v * p) / p;
  return Object.is(r, -0) ? '0' : String(r);
}

export function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

/** Trigger a browser download for a blob (DOM). */
export function downloadBlob(blob: Blob, name: string) {
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** localStorage-backed option memory. */
export function loadPrefs<T extends object>(key: string, defaults: T): T {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    if (raw) return { ...defaults, ...JSON.parse(raw) };
  } catch {
    /* ignore */
  }
  return { ...defaults };
}

export function savePrefs(key: string, v: object) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* ignore */
  }
}
