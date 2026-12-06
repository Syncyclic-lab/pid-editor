// Text measurement shared by renderer, bbox and hit-testing.

export const DEFAULT_FONT = 'Arial, Helvetica, sans-serif';
/** CAD text height is cap height; CSS font size is the em box. Arial cap height ~0.716 em. */
export const CAP_RATIO = 0.716;

let ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null | undefined;
const cache = new Map<string, number>();

function getCtx() {
  if (ctx !== undefined) return ctx;
  try {
    if (typeof OffscreenCanvas !== 'undefined') ctx = new OffscreenCanvas(4, 4).getContext('2d');
    else if (typeof document !== 'undefined') ctx = document.createElement('canvas').getContext('2d');
    else ctx = null;
  } catch {
    ctx = null;
  }
  return ctx;
}

/** Width of a single line of text in drawing units for a given cap height. */
export function textWidth(str: string, height: number, font = DEFAULT_FONT, widthFactor = 1): number {
  if (!str) return 0;
  const key = font + '\u0000' + str;
  let w100 = cache.get(key);
  if (w100 === undefined) {
    const c = getCtx();
    if (c) {
      c.font = `100px ${font}`;
      w100 = c.measureText(str).width;
    } else {
      w100 = str.length * 55; // Arial average advance ~0.55em
    }
    if (cache.size > 20000) cache.clear();
    cache.set(key, w100);
  }
  return (w100 / 100) * (height / CAP_RATIO) * widthFactor;
}

/** Offset from the text's alignment point to its baseline-left start, in local (unrotated) text space. */
export function textAnchorOffset(
  width: number,
  height: number,
  align: 'left' | 'center' | 'right',
  valign: 'baseline' | 'bottom' | 'middle' | 'top',
): { dx: number; dy: number } {
  const dx = align === 'left' ? 0 : align === 'center' ? -width / 2 : -width;
  const descent = height * 0.3;
  const dy = valign === 'baseline' ? 0 : valign === 'bottom' ? descent : valign === 'middle' ? -height / 2 : -height;
  return { dx, dy };
}
