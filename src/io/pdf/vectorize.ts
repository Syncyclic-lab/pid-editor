// Walks a pdf.js operator list (page.getOperatorList()) and extracts painted
// vector paths in WORLD coordinates with their stroke/fill style.
//
// pdf.js v5/v6 encode paths as OPS.constructPath with args
//   [paintOp, [Float32Array pathData | null], minMax | null]
// where pathData is a flat list of DrawOPS codes (0 moveTo x y, 1 lineTo x y,
// 2 curveTo x1 y1 x2 y2 x y, 3 quadraticCurveTo x1 y1 x y, 4 closePath).
// Older pdf.js (<= v4) used [opsArray, coordsArray, minMax] followed by a separate
// paint operator; both forms are handled.

import { type Mat, type Vec2, matMul } from '../../core/geom';
import { rgb255ToHex, yieldToUI } from './util';

/** pdf.js OPS codes used here (values from pdf.js v6; pass the real table when available). */
export const DEFAULT_OPS = {
  setLineWidth: 2,
  setDash: 6,
  setGState: 9,
  save: 10,
  restore: 11,
  transform: 12,
  moveTo: 13,
  lineTo: 14,
  curveTo: 15,
  curveTo2: 16,
  curveTo3: 17,
  closePath: 18,
  rectangle: 19,
  stroke: 20,
  closeStroke: 21,
  fill: 22,
  eoFill: 23,
  fillStroke: 24,
  eoFillStroke: 25,
  closeFillStroke: 26,
  closeEOFillStroke: 27,
  endPath: 28,
  beginText: 31,
  setLeading: 36,
  setTextRenderingMode: 38,
  moveText: 40,
  setLeadingMoveText: 41,
  setTextMatrix: 42,
  nextLine: 43,
  showText: 44,
  showSpacedText: 45,
  nextLineShowText: 46,
  nextLineSetSpacingShowText: 47,
  setStrokeColor: 52,
  setStrokeColorN: 53,
  setFillColor: 54,
  setFillColorN: 55,
  setStrokeGray: 56,
  setFillGray: 57,
  setStrokeRGBColor: 58,
  setFillRGBColor: 59,
  setStrokeCMYKColor: 60,
  setFillCMYKColor: 61,
  shadingFill: 62,
  paintXObject: 66,
  beginMarkedContent: 69,
  beginMarkedContentProps: 70,
  endMarkedContent: 71,
  paintFormXObjectBegin: 74,
  paintFormXObjectEnd: 75,
  beginGroup: 76,
  endGroup: 77,
  beginAnnotation: 80,
  endAnnotation: 81,
  paintImageMaskXObject: 83,
  paintImageMaskXObjectGroup: 84,
  paintImageXObject: 85,
  paintInlineImageXObject: 86,
  paintInlineImageXObjectGroup: 87,
  paintImageXObjectRepeat: 88,
  paintImageMaskXObjectRepeat: 89,
  paintSolidColorImageMask: 90,
  constructPath: 91,
  setStrokeTransparent: 92,
  setFillTransparent: 93,
} as const;

export type OpsTable = { [K in keyof typeof DEFAULT_OPS]: number };

export interface OperatorListLike {
  fnArray: ArrayLike<number>;
  argsArray: any[];
}

export type Seg = { k: 0; p: Vec2 } | { k: 1; c1: Vec2; c2: Vec2; p: Vec2 };

export interface VSubpath {
  start: Vec2;
  segs: Seg[];
  closed: boolean;
}

export interface VStroke {
  color: string;
  /** Paper millimetres. */
  width: number;
  /** Dash array in paper millimetres (on, off, ...) or null. */
  dash: number[] | null;
}

export interface VFill {
  color: string;
  evenOdd: boolean;
}

export interface VPath {
  subs: VSubpath[];
  stroke: VStroke | null;
  fill: VFill | null;
  /** Optional content group id (PDF layer) or null. */
  ocg: string | null;
}

export interface TextOrigin {
  x: number;
  y: number;
  color: string;
  ocg: string | null;
}

export interface VectorizeStats {
  ops: number;
  paths: number;
  images: number;
  shadings: number;
  patternFills: number;
  clips: number;
}

export interface VectorizeResult {
  paths: VPath[];
  textOrigins: TextOrigin[];
  stats: VectorizeStats;
}

export interface VectorizeOptions {
  /** World-from-PDF-user-space matrix (viewport, y flip, scale). */
  W: Mat;
  /** Paper millimetres per PDF user unit (identity CTM). */
  mmPerUser: number;
  ops?: OpsTable;
  /** Report progress (fraction 0..1). */
  progress?: (f: number) => void;
}

interface GState {
  ctm: Mat;
  stroke: string | null;
  fill: string | null;
  /** True when the fill is a pattern / shading (not representable as a solid color). */
  fillPattern: boolean;
  lw: number;
  dash: number[];
  ca: number;
  CA: number;
}

const defaultState = (ctm: Mat): GState => ({ ctm, stroke: '#000000', fill: '#000000', fillPattern: false, lw: 1, dash: [], ca: 1, CA: 1 });

function colorFromArgs(args: any[] | null | undefined): string | null {
  if (!args || !args.length) return null;
  const a0 = args[0];
  if (typeof a0 === 'string') return /^#[0-9a-f]{6}$/i.test(a0) ? a0.toLowerCase() : null;
  const nums = (Array.isArray(a0) || ArrayBuffer.isView(a0) ? Array.from(a0 as ArrayLike<number>) : args).filter((x: any) => typeof x === 'number') as number[];
  if (!nums.length) return null;
  const big = nums.some((x) => x > 1);
  const s = big ? 1 : 255;
  if (nums.length === 1) return rgb255ToHex(nums[0] * s, nums[0] * s, nums[0] * s);
  if (nums.length === 3) return rgb255ToHex(nums[0] * s, nums[1] * s, nums[2] * s);
  if (nums.length >= 4) {
    // naive CMYK -> RGB
    const [c, m, y, k] = nums.map((x) => (big ? x / 255 : x));
    return rgb255ToHex(255 * (1 - c) * (1 - k), 255 * (1 - m) * (1 - k), 255 * (1 - y) * (1 - k));
  }
  return null;
}

const cmykToHex = (args: any[]): string | null => {
  const n = (Array.isArray(args[0]) ? args[0] : args) as number[];
  if (n.length < 4) return colorFromArgs(args);
  const [c, m, y, k] = n;
  return rgb255ToHex(255 * (1 - c) * (1 - k), 255 * (1 - m) * (1 - k), 255 * (1 - y) * (1 - k));
};

/** Extract painted paths from an operator list. */
export async function vectorizeOperatorList(ol: OperatorListLike, o: VectorizeOptions): Promise<VectorizeResult> {
  const OPS = o.ops ?? DEFAULT_OPS;
  const W = o.W;
  const fnArray = ol.fnArray;
  const argsArray = ol.argsArray;
  const n = fnArray.length;
  const paths: VPath[] = [];
  const textOrigins: TextOrigin[] = [];
  const stats: VectorizeStats = { ops: n, paths: 0, images: 0, shadings: 0, patternFills: 0, clips: 0 };

  let st = defaultState([1, 0, 0, 1, 0, 0]);
  const stack: GState[] = [];
  const ocgStack: (string | null)[] = [];
  let curOcg: string | null = null;
  const refreshOcg = () => {
    curOcg = null;
    for (let i = ocgStack.length - 1; i >= 0; i--)
      if (ocgStack[i]) {
        curOcg = ocgStack[i];
        break;
      }
  };

  // text position tracking (for attaching color / layer to text content items)
  let tm: Mat = [1, 0, 0, 1, 0, 0];
  let lm: Mat = [1, 0, 0, 1, 0, 0];
  let leading = 0;

  // legacy (pdf.js <= v4) current path
  let legacy: VSubpath[] = [];

  let M: Mat = matMul(W, st.ctm);
  const updM = () => {
    M = matMul(W, st.ctm);
  };
  const tp = (x: number, y: number): Vec2 => ({ x: M[0] * x + M[2] * y + M[4], y: M[1] * x + M[3] * y + M[5] });
  const ctmScale = () => Math.sqrt(Math.abs(st.ctm[0] * st.ctm[3] - st.ctm[1] * st.ctm[2]));

  const paint = (subs: VSubpath[], op: number) => {
    if (op === OPS.endPath) {
      stats.clips++;
      return;
    }
    const doStroke = op === OPS.stroke || op === OPS.closeStroke || op === OPS.fillStroke || op === OPS.eoFillStroke || op === OPS.closeFillStroke || op === OPS.closeEOFillStroke;
    const doFill = op === OPS.fill || op === OPS.eoFill || op === OPS.fillStroke || op === OPS.eoFillStroke || op === OPS.closeFillStroke || op === OPS.closeEOFillStroke;
    if (!doStroke && !doFill) return;
    if (!subs.length) return;
    if (op === OPS.closeStroke || op === OPS.closeFillStroke || op === OPS.closeEOFillStroke) for (const s of subs) s.closed = true;
    let stroke: VStroke | null = null;
    let fill: VFill | null = null;
    if (doStroke && st.stroke && st.CA > 0.02) {
      const k = ctmScale() * o.mmPerUser;
      const dash = st.dash.length && st.dash.some((d) => d > 0) ? st.dash.map((d) => Math.abs(d) * k) : null;
      stroke = { color: st.stroke, width: st.lw * k, dash };
    }
    if (doFill) {
      if (st.fillPattern) stats.patternFills++;
      else if (st.fill && st.ca > 0.02) fill = { color: st.fill, evenOdd: op === OPS.eoFill || op === OPS.eoFillStroke || op === OPS.closeEOFillStroke };
    }
    if (!stroke && !fill) return;
    paths.push({ subs, stroke, fill, ocg: curOcg });
  };

  /** Decode pdf.js v5+ DrawOPS path data into subpaths (world coords). */
  const decode = (data: ArrayLike<number>): VSubpath[] => {
    const subs: VSubpath[] = [];
    let cur: VSubpath | null = null;
    let last: Vec2 = { x: 0, y: 0 };
    let startPt: Vec2 | null = null;
    const ensure = () => {
      if (!cur) {
        const s = startPt ?? last;
        cur = { start: s, segs: [], closed: false };
        subs.push(cur);
      }
      return cur;
    };
    for (let i = 0, len = data.length; i < len; ) {
      const code = data[i++];
      switch (code) {
        case 0: {
          const p = tp(data[i++], data[i++]);
          cur = { start: p, segs: [], closed: false };
          subs.push(cur);
          last = p;
          startPt = p;
          break;
        }
        case 1: {
          const p = tp(data[i++], data[i++]);
          ensure().segs.push({ k: 0, p });
          last = p;
          break;
        }
        case 2: {
          const c1 = tp(data[i++], data[i++]);
          const c2 = tp(data[i++], data[i++]);
          const p = tp(data[i++], data[i++]);
          ensure().segs.push({ k: 1, c1, c2, p });
          last = p;
          break;
        }
        case 3: {
          // quadratic -> cubic
          const q = tp(data[i++], data[i++]);
          const p = tp(data[i++], data[i++]);
          const s = last;
          const c1 = { x: s.x + (2 / 3) * (q.x - s.x), y: s.y + (2 / 3) * (q.y - s.y) };
          const c2 = { x: p.x + (2 / 3) * (q.x - p.x), y: p.y + (2 / 3) * (q.y - p.y) };
          ensure().segs.push({ k: 1, c1, c2, p });
          last = p;
          break;
        }
        case 4: {
          if (cur) {
            (cur as VSubpath).closed = true;
            last = (cur as VSubpath).start;
          }
          cur = null;
          break;
        }
        default:
          // unknown code: bail out of this path to avoid misreading coordinates
          return subs.filter((s) => s.segs.length);
      }
    }
    return subs.filter((s) => s.segs.length || s.closed);
  };

  /** Legacy pdf.js (<= v4) constructPath: [ops[], coords[], minMax]. */
  const decodeLegacy = (opsArr: ArrayLike<number>, coords: ArrayLike<number>) => {
    let j = 0;
    let cur: VSubpath | null = legacy.length ? legacy[legacy.length - 1] : null;
    let last: Vec2 = cur ? (cur.segs.length ? cur.segs[cur.segs.length - 1].p : cur.start) : { x: 0, y: 0 };
    const ensure = () => {
      if (!cur || cur.closed) {
        cur = { start: cur?.closed ? cur.start : last, segs: [], closed: false };
        legacy.push(cur);
      }
      return cur;
    };
    for (let i = 0; i < opsArr.length; i++) {
      const op = opsArr[i];
      if (op === OPS.moveTo) {
        const p = tp(coords[j++], coords[j++]);
        cur = { start: p, segs: [], closed: false };
        legacy.push(cur);
        last = p;
      } else if (op === OPS.lineTo) {
        const p = tp(coords[j++], coords[j++]);
        ensure().segs.push({ k: 0, p });
        last = p;
      } else if (op === OPS.curveTo) {
        const c1 = tp(coords[j++], coords[j++]);
        const c2 = tp(coords[j++], coords[j++]);
        const p = tp(coords[j++], coords[j++]);
        ensure().segs.push({ k: 1, c1, c2, p });
        last = p;
      } else if (op === OPS.curveTo2) {
        const c2 = tp(coords[j++], coords[j++]);
        const p = tp(coords[j++], coords[j++]);
        ensure().segs.push({ k: 1, c1: last, c2, p });
        last = p;
      } else if (op === OPS.curveTo3) {
        const c1 = tp(coords[j++], coords[j++]);
        const p = tp(coords[j++], coords[j++]);
        ensure().segs.push({ k: 1, c1, c2: p, p });
        last = p;
      } else if (op === OPS.rectangle) {
        const x = coords[j++];
        const y = coords[j++];
        const w = coords[j++];
        const h = coords[j++];
        const a = tp(x, y);
        cur = { start: a, segs: [{ k: 0, p: tp(x + w, y) }, { k: 0, p: tp(x + w, y + h) }, { k: 0, p: tp(x, y + h) }], closed: true };
        legacy.push(cur);
        last = a;
      } else if (op === OPS.closePath) {
        if (cur) {
          cur.closed = true;
          last = cur.start;
        }
      }
    }
  };

  const recordText = () => {
    if (!st.fill && !st.stroke) return;
    const m = matMul(M, tm);
    textOrigins.push({ x: m[4], y: m[5], color: st.fill ?? st.stroke ?? '#000000', ocg: curOcg });
  };

  const CHUNK = 25000;
  for (let i = 0; i < n; i++) {
    if (i && i % CHUNK === 0) {
      o.progress?.(i / n);
      await yieldToUI();
    }
    const fn = fnArray[i];
    const args = argsArray[i];
    switch (fn) {
      case OPS.save:
        stack.push({ ...st, dash: st.dash });
        break;
      case OPS.restore:
        if (stack.length) {
          st = stack.pop()!;
          updM();
        }
        break;
      case OPS.transform:
        if (args && args.length >= 6) {
          st.ctm = matMul(st.ctm, [args[0], args[1], args[2], args[3], args[4], args[5]]);
          updM();
        }
        break;
      case OPS.setLineWidth:
        if (typeof args?.[0] === 'number') st.lw = Math.abs(args[0]);
        break;
      case OPS.setDash:
        if (args && (Array.isArray(args[0]) || ArrayBuffer.isView(args[0]))) st.dash = Array.from(args[0] as ArrayLike<number>).filter((x) => typeof x === 'number');
        break;
      case OPS.setGState:
        for (const pair of (args?.[0] ?? []) as [string, any][]) {
          const [k, v] = pair;
          if (k === 'LW' && typeof v === 'number') st.lw = Math.abs(v);
          else if (k === 'D' && Array.isArray(v) && Array.isArray(v[0])) st.dash = v[0].filter((x: any) => typeof x === 'number');
          else if (k === 'CA' && typeof v === 'number') st.CA = v;
          else if (k === 'ca' && typeof v === 'number') st.ca = v;
        }
        break;
      case OPS.setStrokeRGBColor:
      case OPS.setStrokeColor:
      case OPS.setStrokeGray:
        st.stroke = colorFromArgs(args) ?? st.stroke;
        break;
      case OPS.setFillRGBColor:
      case OPS.setFillColor:
      case OPS.setFillGray:
        st.fill = colorFromArgs(args) ?? st.fill;
        st.fillPattern = false;
        break;
      case OPS.setStrokeCMYKColor:
        st.stroke = cmykToHex(args) ?? st.stroke;
        break;
      case OPS.setFillCMYKColor:
        st.fill = cmykToHex(args) ?? st.fill;
        st.fillPattern = false;
        break;
      case OPS.setStrokeColorN: {
        const c = colorFromArgs(args);
        if (c) st.stroke = c;
        else st.stroke = '#808080'; // pattern stroke: approximate
        break;
      }
      case OPS.setFillColorN: {
        const c = typeof args?.[0] === 'string' && args[0].startsWith('#') ? colorFromArgs(args) : null;
        if (c) {
          st.fill = c;
          st.fillPattern = false;
        } else st.fillPattern = true;
        break;
      }
      case OPS.setStrokeTransparent:
        st.stroke = null;
        break;
      case OPS.setFillTransparent:
        st.fill = null;
        st.fillPattern = false;
        break;
      case OPS.constructPath: {
        if (!args) break;
        if (typeof args[0] === 'number') {
          // v5+: [paintOp, [data], minMax]
          const data = args[1]?.[0];
          const subs = data ? decode(data) : [];
          paint(subs, args[0]);
        } else if (Array.isArray(args[0]) || ArrayBuffer.isView(args[0])) {
          decodeLegacy(args[0] as ArrayLike<number>, args[1] ?? []);
        }
        break;
      }
      case OPS.stroke:
      case OPS.closeStroke:
      case OPS.fill:
      case OPS.eoFill:
      case OPS.fillStroke:
      case OPS.eoFillStroke:
      case OPS.closeFillStroke:
      case OPS.closeEOFillStroke:
      case OPS.endPath: {
        // legacy separate paint operators
        const subs = legacy.filter((s) => s.segs.length || s.closed);
        legacy = [];
        paint(subs, fn);
        break;
      }
      case OPS.paintFormXObjectBegin: {
        stack.push({ ...st });
        const m = args?.[0];
        if (m && m.length >= 6) {
          st.ctm = matMul(st.ctm, [m[0], m[1], m[2], m[3], m[4], m[5]]);
          updM();
        }
        break;
      }
      case OPS.paintFormXObjectEnd:
      case OPS.endGroup:
        if (stack.length) {
          st = stack.pop()!;
          updM();
        }
        break;
      case OPS.beginGroup:
        stack.push({ ...st });
        break;
      case OPS.beginAnnotation: {
        stack.push({ ...st });
        const t = args?.[2] ?? [1, 0, 0, 1, 0, 0];
        const mm = args?.[3] ?? [1, 0, 0, 1, 0, 0];
        st = defaultState(matMul([t[0], t[1], t[2], t[3], t[4], t[5]], [mm[0], mm[1], mm[2], mm[3], mm[4], mm[5]]));
        updM();
        break;
      }
      case OPS.endAnnotation:
        if (stack.length) {
          st = stack.pop()!;
          updM();
        }
        break;
      case OPS.beginMarkedContent:
        ocgStack.push(null);
        break;
      case OPS.beginMarkedContentProps: {
        const props = args?.[1];
        let id: string | null = null;
        if (args?.[0] === 'OC' && props && typeof props === 'object') id = props.id ?? props.ids?.[0] ?? null;
        ocgStack.push(id);
        refreshOcg();
        break;
      }
      case OPS.endMarkedContent:
        ocgStack.pop();
        refreshOcg();
        break;
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageMaskXObject:
      case OPS.paintImageXObjectRepeat:
      case OPS.paintImageMaskXObjectRepeat:
      case OPS.paintSolidColorImageMask:
      case OPS.paintInlineImageXObjectGroup:
      case OPS.paintImageMaskXObjectGroup:
        stats.images++;
        break;
      case OPS.shadingFill:
        stats.shadings++;
        break;
      // ---- text position tracking
      case OPS.beginText:
        tm = [1, 0, 0, 1, 0, 0];
        lm = [1, 0, 0, 1, 0, 0];
        break;
      case OPS.setTextMatrix: {
        const m = args?.[0]?.length >= 6 ? args[0] : args;
        if (m && m.length >= 6) {
          tm = [m[0], m[1], m[2], m[3], m[4], m[5]];
          lm = tm;
        }
        break;
      }
      case OPS.setLeading:
        if (typeof args?.[0] === 'number') leading = args[0];
        break;
      case OPS.setLeadingMoveText:
      case OPS.moveText:
        if (args && args.length >= 2) {
          if (fn === OPS.setLeadingMoveText) leading = -args[1];
          lm = matMul(lm, [1, 0, 0, 1, args[0], args[1]]);
          tm = lm;
        }
        break;
      case OPS.nextLine:
        lm = matMul(lm, [1, 0, 0, 1, 0, -leading]);
        tm = lm;
        break;
      case OPS.nextLineShowText:
      case OPS.nextLineSetSpacingShowText:
        lm = matMul(lm, [1, 0, 0, 1, 0, -leading]);
        tm = lm;
        recordText();
        break;
      case OPS.showText:
      case OPS.showSpacedText:
        recordText();
        break;
    }
  }
  stats.paths = paths.length;
  o.progress?.(1);
  return { paths, textOrigins, stats };
}
