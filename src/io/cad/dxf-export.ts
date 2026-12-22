// P&ID Studio drawing -> AutoCAD DXF (R12 / AutoCAD 2000 / AutoCAD 2004).
//
// R2000/R2004 output is a complete "modern" DXF: handles, owner pointers, subclass markers,
// BLOCK_RECORD table, CLASSES and an OBJECTS section with the root dictionary, layouts,
// plot style placeholder and MLINESTYLE so that AutoCAD, BricsCAD, LibreCAD, ezdxf and
// libredwg open it without an audit. R12 output is the classic handle-less flavour.
//
// P&ID specific objects:
//  - flow arrows on polylines   -> SOLID triangles (+ XDATA so a re-import restores the arrows)
//  - ISA signal linetypes        -> simple dash pattern LTYPE + exploded mark geometry (optional)
//  - wipeouts                    -> WIPEOUT entity, white solid hatch, or skipped
//  - dimensions                  -> DIMENSION with an anonymous *D block holding the geometry
//  - images                      -> skipped (raster data is not embedded in DXF)

import { aciToColor, colorToAci, hexToTrueColor } from '../../core/colors';
import type { Drawing } from '../../core/document';
import {
  type BBox,
  type Vec2,
  TAU,
  add,
  bboxAdd,
  bboxEmpty,
  bboxIsEmpty,
  deg,
  dist,
  dot,
  ellipsePoints,
  matApply,
  matIdentity,
  matInsert,
  matScaleFactor,
  mul,
  norm,
  polygonArea,
  rotate,
  sub,
} from '../../core/geom';
import { withoutWorkMarks } from '../../pha/work-marks';
import { DEFAULT_FONT, textAnchorOffset, textWidth } from '../../core/text-metrics';
import type {
  AttDef,
  DimensionEnt,
  Entity,
  EllipseEnt,
  HAlign,
  HatchEnt,
  InsertEnt,
  Layer,
  MTextEnt,
  PolylineEnt,
  TextEnt,
  VAlign,
  WipeoutEnt,
} from '../../core/types';
import { type FlattenCtx, type Prim, flattenEntity, hatchLines, layoutMText, primBBox, readableRotation, resolveLinetypeName } from '../../render/flatten';
import { PID_APPID, hatchFamily, snapLineweight } from './cad-common';
import { chunkMText, encodeDxfText, encodeMText } from './dxf-text';
import { insunitsFromUnits } from './units';

export type DxfVersion = 'R12' | 'R2000' | 'R2004';

export interface DxfExportOptions {
  /** Default 'R2000' (AC1015). 'R2004' adds 24-bit true colours (group 420). */
  version?: DxfVersion;
  /** Wipeouts as WIPEOUT entities (default), white solid hatches, or skipped. */
  wipeouts?: 'entity' | 'hatch' | 'skip';
  /** ISA signal linetype symbols: exploded into geometry (default) or linetype only. */
  marks?: 'explode' | 'linetype';
  /** Include PHA working checkboxes and notes (on a layer that does not plot). */
  workMarks?: boolean;
}

export interface DxfExportResult {
  text: string;
  /** Written top-level objects by DXF type. */
  counts: Record<string, number>;
  /** Skipped objects by type. */
  skipped: Record<string, number>;
  warnings: string[];
}

export const ACADVER: Record<DxfVersion, string> = { R12: 'AC1009', R2000: 'AC1015', R2004: 'AC1018' };

// ------------------------------------------------------------------ low-level writer

function isIntCode(c: number): boolean {
  return (
    (c >= 60 && c <= 99) ||
    (c >= 170 && c <= 179) ||
    (c >= 270 && c <= 299) ||
    (c >= 370 && c <= 389) ||
    (c >= 400 && c <= 409) ||
    (c >= 420 && c <= 429) ||
    (c >= 440 && c <= 459) ||
    (c >= 1060 && c <= 1071)
  );
}

/** Float formatting without exponent notation (DXF readers differ in exponent support). */
export function fnum(v: number): string {
  if (!Number.isFinite(v) || Math.abs(v) < 1e-12) return '0.0';
  if (Math.abs(v) >= 1e21) return BigInt(Math.round(v)).toString() + '.0';
  let s = String(Number(v.toPrecision(15)));
  if (s.includes('e')) {
    const mag = Math.floor(Math.log10(Math.abs(v)));
    s = v.toFixed(Math.min(20, Math.max(0, 14 - mag)));
    if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '.0');
  }
  if (!s.includes('.')) s += '.0';
  return s;
}

class Out {
  b: string[] = [];
  g(c: number, v: string | number) {
    this.b.push(c < 10 ? '  ' + c : c < 100 ? ' ' + c : String(c));
    if (typeof v === 'string') this.b.push(v.indexOf('\n') >= 0 || v.indexOf('\r') >= 0 ? v.replace(/[\r\n]+/g, ' ') : v);
    else this.b.push(isIntCode(c) ? String(Math.round(v)) : fnum(v));
  }
  p(c: number, p: Vec2, z = true) {
    this.g(c, p.x);
    this.g(c + 10, p.y);
    if (z) this.g(c + 20, 0);
  }
  append(o: Out) {
    for (const s of o.b) this.b.push(s);
  }
}

interface Props {
  layer: string;
  color?: string;
  linetype?: string;
  lineweight?: number;
  ltscale?: number;
  data?: Record<string, string>;
}

const normDeg = (r: number): number => {
  let d = deg(r) % 360;
  if (d < 0) d += 360;
  if (Math.abs(d - 360) < 1e-10) d = 0;
  return d;
};

const FONT_FILES: [RegExp, string][] = [
  [/arial narrow/i, 'arialn.ttf'],
  [/arial|helvetica|sans-serif/i, 'arial.ttf'],
  [/times|serif/i, 'times.ttf'],
  [/courier|monospace/i, 'cour.ttf'],
  [/calibri/i, 'calibri.ttf'],
  [/verdana/i, 'verdana.ttf'],
  [/tahoma/i, 'tahoma.ttf'],
  [/segoe/i, 'segoeui.ttf'],
];

function fontFile(font: string): { family: string; file: string } {
  const family = (font.split(',')[0] ?? '').trim().replace(/^["']|["']$/g, '') || 'Arial';
  for (const [re, file] of FONT_FILES) if (re.test(family)) return { family, file };
  return { family, file: family.toLowerCase().replace(/\s+/g, '') + '.ttf' };
}

/** Ear clipping triangulation of a simple polygon (used for R12 solid fills). */
export function triangulate(poly: Vec2[]): Vec2[][] {
  const pts = poly.slice();
  if (pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < 1e-12) pts.pop();
  if (pts.length < 3) return [];
  if (polygonArea(pts) < 0) pts.reverse();
  const idx = pts.map((_, i) => i);
  const tris: Vec2[][] = [];
  const cross = (a: Vec2, b: Vec2, c: Vec2) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const inside = (p: Vec2, a: Vec2, b: Vec2, c: Vec2) => cross(a, b, p) >= -1e-12 && cross(b, c, p) >= -1e-12 && cross(c, a, p) >= -1e-12;
  let guard = 0;
  while (idx.length > 3 && guard++ < 10000) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const a = pts[idx[(i + idx.length - 1) % idx.length]];
      const b = pts[idx[i]];
      const c = pts[idx[(i + 1) % idx.length]];
      if (cross(a, b, c) <= 1e-15) continue; // reflex or degenerate
      let ear = true;
      for (let j = 0; j < idx.length && ear; j++) {
        const q = pts[idx[j]];
        if (q === a || q === b || q === c) continue;
        if (inside(q, a, b, c)) ear = false;
      }
      if (!ear) continue;
      tris.push([a, b, c]);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) {
      // self-intersecting or numerically degenerate polygon: fan the rest
      for (let i = 1; i + 1 < idx.length; i++) tris.push([pts[idx[0]], pts[idx[i]], pts[idx[i + 1]]]);
      return tris;
    }
  }
  if (idx.length === 3) tris.push([pts[idx[0]], pts[idx[1]], pts[idx[2]]]);
  return tris;
}

// ------------------------------------------------------------------ exporter

class DxfWriter {
  readonly r12: boolean;
  readonly r2004: boolean;
  readonly ver: DxfVersion;
  private hseq = 0x30;
  counts: Record<string, number> = {};
  skipped: Record<string, number> = {};
  warnings: string[] = [];
  private ctx: FlattenCtx;
  private used = { layer: new Set<string>(), ltype: new Set<string>(), block: new Set<string>(), style: new Set<string>() };
  private layerMap = new Map<string, string>();
  private extraLayers: Layer[] = [];
  private ltMap = new Map<string, string>();
  private extraLts: string[] = [];
  private blockMap = new Map<string, string>();
  private missingBlocks: string[] = [];
  private styles = new Map<string, { name: string; file: string }>();
  private anon: { name: string; prims: Prim[] }[] = [];
  private anonSeq = 1;
  private brHandles = new Map<string, string>();
  private blockOrder: string[] = [];
  private blockSeen = new Set<string>();
  private usesWipeout = false;
  private wipeFrame = false;
  // fixed handles
  private H: Record<string, string> = {};

  constructor(
    public doc: Drawing,
    public opts: DxfExportOptions,
  ) {
    this.ver = opts.version ?? 'R2000';
    this.r12 = this.ver === 'R12';
    this.r2004 = this.ver === 'R2004';
    this.ctx = { doc, m: matIdentity(), depth: 0, bb: null };
    for (const k of [
      'VPORT',
      'LTYPE',
      'LAYER',
      'STYLE',
      'VIEW',
      'UCS',
      'APPID',
      'DIMSTYLE',
      'BLOCK_RECORD',
      'ROOTDICT',
      'GROUPDICT',
      'LAYOUTDICT',
      'MLSDICT',
      'PLOTSETDICT',
      'PSNDICT',
      'PLACEHOLDER',
      'MLSTANDARD',
      'MSLAYOUT',
      'PSLAYOUT',
      'DIMSTD',
      'STDSTYLE',
      'WIPEVARS',
    ])
      this.H[k] = this.h();
    this.style(undefined); // Standard first
  }

  /** New handle (hex). */
  h(): string {
    return (this.hseq++).toString(16).toUpperCase();
  }

  private count(t: string) {
    this.counts[t] = (this.counts[t] ?? 0) + 1;
  }
  private skip(t: string) {
    this.skipped[t] = (this.skipped[t] ?? 0) + 1;
  }

  // ---------------------------------------------------------- names
  private sanitize(name: string, kind: 'layer' | 'ltype' | 'block' | 'style'): string {
    let n = name.trim();
    const anonymous = kind === 'block' && n.startsWith('*');
    if (this.r12) n = n.toUpperCase().replace(/[^A-Z0-9_$\-*]/g, '_');
    else n = n.replace(/[<>/\\":;?|,=`]/g, '_');
    n = anonymous ? '*' + n.slice(1).replace(/\*/g, '_') : n.replace(/\*/g, '_');
    if (this.r12 && n.length > 31) n = n.slice(0, 31);
    if (n.length > 255) n = n.slice(0, 255);
    if (!n || n === '*') n = kind.toUpperCase();
    const used = this.used[kind];
    let cand = n;
    let i = 2;
    while (used.has(cand.toUpperCase())) cand = (this.r12 ? n.slice(0, 27) : n) + '_' + i++;
    used.add(cand.toUpperCase());
    return cand;
  }

  layerName(name: string): string {
    const m = this.layerMap.get(name);
    if (m) return m;
    if (name === '0') {
      this.layerMap.set('0', '0');
      this.used.layer.add('0');
      return '0';
    }
    const n = this.sanitize(name, 'layer');
    this.layerMap.set(name, n);
    if (!this.doc.layers.has(name)) {
      this.extraLayers.push({ name, color: 'FG', linetype: 'CONTINUOUS', lineweight: 0.25, on: true, frozen: false, locked: false, plot: true });
    }
    return n;
  }

  /** Group-6 value for an entity linetype (undefined = ByLayer, not written). */
  ltRef(name: string | undefined): string | undefined {
    if (!name) return undefined;
    const up = name.toUpperCase();
    if (up === 'BYLAYER') return undefined;
    if (up === 'BYBLOCK') return this.r12 ? 'BYBLOCK' : 'ByBlock';
    if (up === 'CONTINUOUS') return this.r12 ? 'CONTINUOUS' : 'Continuous';
    const m = this.ltMap.get(up);
    if (m) return m;
    const n = this.sanitize(name, 'ltype');
    this.ltMap.set(up, n);
    if (!this.doc.linetypes.has(name) && !this.doc.linetypes.has(up)) this.extraLts.push(n);
    return n;
  }

  blockRef(name: string): string {
    const m = this.blockMap.get(name);
    if (m) return m;
    const n = this.sanitize(name.startsWith('*') ? '*U' + this.anonSeq++ : name, 'block');
    this.blockMap.set(name, n);
    if (!this.doc.blocks.has(name)) {
      this.missingBlocks.push(name);
      this.warnings.push(`Block "${name}" is referenced but not defined; an empty definition was written.`);
    }
    return n;
  }

  style(font: string | undefined): string {
    const key = !font || font === DEFAULT_FONT ? '' : font;
    const s = this.styles.get(key);
    if (s) return s.name;
    let name: string;
    let file: string;
    if (!key) {
      name = this.r12 ? 'STANDARD' : 'Standard';
      file = this.r12 ? 'txt' : 'arial.ttf';
      this.used.style.add(name.toUpperCase());
    } else {
      const f = fontFile(key);
      name = this.sanitize(f.family, 'style');
      file = this.r12 ? 'txt' : f.file;
    }
    this.styles.set(key, { name, file });
    return name;
  }

  brHandle(dxfName: string): string {
    let h = this.brHandles.get(dxfName);
    if (!h) {
      h = this.h();
      this.brHandles.set(dxfName, h);
    }
    return h;
  }

  // ---------------------------------------------------------- entity helpers
  private color(o: Out, c: string | undefined) {
    if (c === undefined || c === 'BYLAYER') return;
    if (c === 'BYBLOCK') return o.g(62, 0);
    if (c === 'FG') return o.g(62, 7);
    if (!/^#[0-9a-f]{3,6}$/i.test(c)) return;
    const aci = colorToAci(c);
    o.g(62, aci);
    if (this.r2004 && aci !== 7 && aciToColor(aci).toLowerCase() !== c.toLowerCase()) o.g(420, hexToTrueColor(c));
  }

  private head(o: Out, type: string, p: Props, owner: string): string {
    o.g(0, type);
    let h = '';
    if (!this.r12) {
      h = this.h();
      o.g(5, h);
      o.g(330, owner);
      o.g(100, 'AcDbEntity');
    }
    o.g(8, this.layerName(p.layer || '0'));
    const lt = this.ltRef(p.linetype);
    if (lt) o.g(6, lt);
    this.color(o, p.color);
    if (!this.r12 && p.lineweight !== undefined && p.lineweight !== -1) {
      o.g(370, p.lineweight === -2 ? -2 : p.lineweight === -3 ? -3 : snapLineweight(p.lineweight));
    }
    if (p.ltscale && p.ltscale > 0 && Math.abs(p.ltscale - 1) > 1e-9) o.g(48, p.ltscale);
    return h;
  }

  /** XDATA with entity data and round-trip flags. */
  private xdata(o: Out, data: Record<string, string> | undefined, extra?: Record<string, string>) {
    const all: [string, string][] = [];
    if (data) for (const [k, v] of Object.entries(data)) if (k && !k.startsWith('$')) all.push([k, String(v ?? '')]);
    if (extra) for (const [k, v] of Object.entries(extra)) all.push([k, v]);
    if (!all.length) return;
    o.g(1001, PID_APPID);
    for (const [k, v] of all) {
      const key = encodeDxfText(k.replace(/[=+]/g, '_'), this.r12);
      const parts: string[] = [];
      for (let i = 0; i < v.length || i === 0; i += 180) parts.push(v.slice(i, i + 180));
      parts.forEach((part, i) => o.g(1000, `${key}${i ? '+' : ''}=${encodeDxfText(part, this.r12)}`));
    }
  }

  private propsOf(e: Entity): Props {
    return { layer: e.layer, color: e.color, linetype: e.linetype, lineweight: e.lineweight, ltscale: e.ltscale, data: e.data };
  }

  // ---------------------------------------------------------- entities
  entity(o: Out, e: Entity, owner: string) {
    try {
      this.entityInner(o, e, owner);
    } catch (err) {
      this.skip(e.type);
      if (this.warnings.length < 50) this.warnings.push(`${e.type} ${e.id}: ${(err as Error).message}`);
    }
  }

  private entityInner(o: Out, e: Entity, owner: string) {
    const P = this.propsOf(e);
    switch (e.type) {
      case 'line':
        this.head(o, 'LINE', P, owner);
        if (!this.r12) o.g(100, 'AcDbLine');
        o.p(10, e.p1);
        o.p(11, e.p2);
        this.xdata(o, e.data);
        this.count('LINE');
        break;
      case 'point':
        this.head(o, 'POINT', P, owner);
        if (!this.r12) o.g(100, 'AcDbPoint');
        o.p(10, e.p);
        this.xdata(o, e.data);
        this.count('POINT');
        break;
      case 'circle':
        if (!(e.r > 0)) return this.skip('circle');
        this.head(o, 'CIRCLE', P, owner);
        if (!this.r12) o.g(100, 'AcDbCircle');
        o.p(10, e.c);
        o.g(40, e.r);
        this.xdata(o, e.data);
        this.count('CIRCLE');
        break;
      case 'arc':
        if (!(e.r > 0)) return this.skip('arc');
        this.head(o, 'ARC', P, owner);
        if (!this.r12) o.g(100, 'AcDbCircle');
        o.p(10, e.c);
        o.g(40, e.r);
        if (!this.r12) o.g(100, 'AcDbArc');
        o.g(50, normDeg(e.a0));
        o.g(51, normDeg(e.a1));
        this.xdata(o, e.data);
        this.count('ARC');
        break;
      case 'ellipse':
        this.ellipse(o, e, P, owner);
        break;
      case 'polyline':
        this.polyline(o, e, P, owner);
        break;
      case 'text':
        this.text(o, e, P, owner);
        break;
      case 'mtext':
        this.mtext(o, e, P, owner);
        break;
      case 'insert':
        this.insert(o, e, P, owner);
        break;
      case 'hatch':
        this.hatch(o, e, P, owner);
        break;
      case 'wipeout':
        this.wipeout(o, e, P, owner);
        break;
      case 'dimension':
        this.dimension(o, e, P, owner);
        break;
      case 'image':
        this.skip('image');
        return;
      default:
        this.skip((e as Entity).type);
        return;
    }
    this.marks(o, e, owner);
  }

  /** Exploded symbols of ISA signal linetypes (written after the base entity). */
  private marks(o: Out, e: Entity, owner: string) {
    if (this.opts.marks === 'linetype') return;
    if (e.type !== 'line' && e.type !== 'polyline' && e.type !== 'circle' && e.type !== 'arc' && e.type !== 'ellipse') return;
    const ltName = resolveLinetypeName(this.ctx, e);
    const lt = this.doc.linetypes.get(ltName) ?? this.doc.linetypes.get(ltName.toUpperCase());
    if (!lt?.marks?.length) return;
    const src = (e.type === 'polyline' ? { ...e, arrows: undefined } : e) as Entity;
    const prims = flattenEntity(this.ctx, src, []);
    const sine = lt.marks.some((m) => m.shape === 'sine');
    const markPrims = sine ? prims : prims.slice(1);
    const props: Props = { layer: e.layer, color: e.color, lineweight: e.lineweight, linetype: 'CONTINUOUS' };
    for (const p of markPrims) this.prim(o, p, props, owner, 'mark');
  }

  private ellipse(o: Out, e: EllipseEnt, P: Props, owner: string) {
    if (!(e.rx > 0 && e.ry > 0)) return this.skip('ellipse');
    const sweep = e.a1 - e.a0;
    const full = Math.abs(sweep) < 1e-12 || Math.abs(Math.abs(sweep) - TAU) < 1e-9;
    if (this.r12) {
      const pts = ellipsePoints(e.c, e.rx, e.ry, e.rot, e.a0, full ? e.a0 + TAU : e.a1);
      if (full) pts.pop();
      this.r12Poly(o, pts, null, full, P, owner, undefined, e.data);
      this.count('ELLIPSE');
      return;
    }
    let major = rotate({ x: e.rx, y: 0 }, e.rot);
    let ratio = e.ry / e.rx;
    let a0 = full ? 0 : e.a0;
    let a1 = full ? TAU : e.a1;
    if (ratio > 1) {
      major = rotate({ x: 0, y: e.ry }, e.rot);
      ratio = e.rx / e.ry;
      if (!full) {
        a0 -= Math.PI / 2;
        a1 -= Math.PI / 2;
      }
    }
    if (!full) {
      a0 = ((a0 % TAU) + TAU) % TAU;
      a1 = ((a1 % TAU) + TAU) % TAU;
    }
    this.head(o, 'ELLIPSE', P, owner);
    o.g(100, 'AcDbEllipse');
    o.p(10, e.c);
    o.p(11, major);
    o.g(210, 0);
    o.g(220, 0);
    o.g(230, 1);
    o.g(40, Math.min(1, ratio));
    o.g(41, a0);
    o.g(42, a1);
    this.xdata(o, e.data);
    this.count('ELLIPSE');
  }

  private r12Poly(o: Out, pts: Vec2[], bulges: number[] | null, closed: boolean, P: Props, owner: string, width?: number, data?: Record<string, string>, extra?: Record<string, string>) {
    this.head(o, 'POLYLINE', P, owner);
    o.g(66, 1);
    o.p(10, { x: 0, y: 0 });
    o.g(70, (closed ? 1 : 0) | 128);
    if (width) {
      o.g(40, width);
      o.g(41, width);
    }
    this.xdata(o, data, extra);
    const layer = this.layerName(P.layer || '0');
    for (let i = 0; i < pts.length; i++) {
      o.g(0, 'VERTEX');
      o.g(8, layer);
      o.p(10, pts[i]);
      const b = bulges?.[i] ?? 0;
      if (Math.abs(b) > 1e-12) o.g(42, b);
    }
    o.g(0, 'SEQEND');
    o.g(8, layer);
  }

  private lwPoly(o: Out, pts: Vec2[], bulges: number[] | null | undefined, closed: boolean, P: Props, owner: string, width?: number, extra?: Record<string, string>) {
    if (this.r12) return this.r12Poly(o, pts, bulges ?? null, closed, P, owner, width, P.data, extra);
    this.head(o, 'LWPOLYLINE', P, owner);
    o.g(100, 'AcDbPolyline');
    o.g(90, pts.length);
    o.g(70, (closed ? 1 : 0) | 128);
    if (width) o.g(43, width);
    for (let i = 0; i < pts.length; i++) {
      o.g(10, pts[i].x);
      o.g(20, pts[i].y);
      const b = bulges?.[i] ?? 0;
      if (Math.abs(b) > 1e-12) o.g(42, b);
    }
    this.xdata(o, P.data, extra);
  }

  private polyline(o: Out, e: PolylineEnt, P: Props, owner: string) {
    if (e.pts.length < 2) {
      if (e.pts.length === 1) {
        this.head(o, 'POINT', P, owner);
        if (!this.r12) o.g(100, 'AcDbPoint');
        o.p(10, e.pts[0]);
        this.count('POINT');
      } else this.skip('polyline');
      return;
    }
    const extra: Record<string, string> = {};
    const ar = e.arrows;
    const hasArrows = !!ar && (!!ar.start || !!ar.end || !!ar.mid);
    if (hasArrows) {
      extra.$arrows = [ar!.start && 'start', ar!.end && 'end', ar!.mid && 'mid'].filter(Boolean).join(',');
      if (ar!.size) extra.$arrowsize = String(ar!.size);
    }
    if (e.cloud) extra.$cloud = '1';
    this.lwPoly(o, e.pts, e.bulges, e.closed, P, owner, e.width, extra);
    this.count(this.r12 ? 'POLYLINE' : 'LWPOLYLINE');
    if (hasArrows) {
      const prims = flattenEntity(this.ctx, { ...e, linetype: 'CONTINUOUS' } as Entity, []);
      const props: Props = { layer: e.layer, color: e.color, lineweight: e.lineweight };
      for (const p of prims) {
        if (p.k === 'poly' && p.fill && p.closed && p.pts.length === 3) {
          this.solid(o, p.pts, props, owner, 'arrow');
          this.count('arrowhead (SOLID)');
        }
      }
    }
  }

  private solid(o: Out, pts: Vec2[], P: Props, owner: string, gen?: string, aci?: number) {
    this.head(o, 'SOLID', P, owner);
    if (aci !== undefined) o.g(62, aci);
    if (!this.r12) o.g(100, 'AcDbTrace');
    const q = pts.length === 3 ? [pts[0], pts[1], pts[2], pts[2]] : [pts[0], pts[1], pts[3], pts[2]];
    o.p(10, q[0]);
    o.p(11, q[1]);
    o.p(12, q[2]);
    o.p(13, q[3]);
    if (gen) this.xdata(o, undefined, { $gen: gen });
  }

  /** TEXT / ATTRIB / ATTDEF common geometry groups (10 .. 11). */
  private textGeom(o: Out, t: { p: Vec2; text: string; h: number; rot: number; align: HAlign; valign: VAlign; wf?: number; oblique?: number; font?: string }) {
    const h = t.h > 0 ? t.h : 1;
    const wf = t.wf && t.wf > 0 ? t.wf : 1;
    const h72 = t.align === 'center' ? 1 : t.align === 'right' ? 2 : 0;
    const v73 = t.valign === 'bottom' ? 1 : t.valign === 'middle' ? 2 : t.valign === 'top' ? 3 : 0;
    let first = t.p;
    if (h72 || v73) {
      const w = textWidth(t.text, h, t.font || DEFAULT_FONT, wf);
      const off = textAnchorOffset(w, h, t.align, t.valign);
      first = add(t.p, rotate({ x: off.dx, y: off.dy }, t.rot));
    }
    o.p(10, first);
    o.g(40, h);
    o.g(1, encodeDxfText(t.text, this.r12));
    if (Math.abs(t.rot) > 1e-12) o.g(50, normDeg(t.rot));
    if (Math.abs(wf - 1) > 1e-9) o.g(41, wf);
    if (t.oblique && Math.abs(t.oblique) > 1e-9) o.g(51, deg(t.oblique));
    o.g(7, this.style(t.font));
    if (h72) o.g(72, h72);
    if (h72 || v73) o.p(11, t.p);
    return v73;
  }

  private text(o: Out, e: TextEnt, P: Props, owner: string) {
    if (!e.text) return this.skip('text (empty)');
    this.head(o, 'TEXT', P, owner);
    if (!this.r12) o.g(100, 'AcDbText');
    const v73 = this.textGeom(o, { p: e.p, text: e.text, h: e.height, rot: e.rot, align: e.align, valign: e.valign, wf: e.widthFactor, oblique: e.oblique, font: e.font });
    if (!this.r12) o.g(100, 'AcDbText');
    if (v73) o.g(73, v73);
    this.xdata(o, e.data);
    this.count('TEXT');
  }

  private mtext(o: Out, e: MTextEnt, P: Props, owner: string) {
    if (!e.text.trim()) return this.skip('mtext (empty)');
    if (this.r12) {
      // R12 has no MTEXT: one TEXT per laid-out line
      for (const line of layoutMText(e)) {
        if (!line.text) continue;
        this.head(o, 'TEXT', P, owner);
        this.textGeom(o, { p: line.p, text: line.text, h: e.height, rot: e.rot, align: line.align, valign: 'baseline', font: e.font });
        this.xdata(o, e.data);
      }
      this.count('MTEXT (as TEXT)');
      return;
    }
    this.head(o, 'MTEXT', P, owner);
    o.g(100, 'AcDbMText');
    o.p(10, e.p);
    o.g(40, e.height > 0 ? e.height : 1);
    o.g(41, Math.max(0, e.width || 0));
    o.g(71, Math.min(9, Math.max(1, Math.round(e.attach || 1))));
    o.g(72, 1);
    const chunks = chunkMText(encodeMText(e.text), 250);
    for (let i = 0; i < chunks.length - 1; i++) o.g(3, chunks[i]);
    o.g(1, chunks[chunks.length - 1]);
    o.g(7, this.style(e.font));
    o.p(11, { x: Math.cos(e.rot), y: Math.sin(e.rot) });
    if (e.lineSpacing && Math.abs(e.lineSpacing - 1) > 1e-9) {
      o.g(73, 1);
      o.g(44, e.lineSpacing);
    }
    this.xdata(o, e.data);
    this.count('MTEXT');
  }

  private insert(o: Out, e: InsertEnt, P: Props, owner: string) {
    const name = this.blockRef(e.block);
    const def = this.doc.blocks.get(e.block);
    const attribs = e.attribs.filter((a) => a.tag || a.value);
    const h = this.head(o, 'INSERT', P, owner);
    if (!this.r12) o.g(100, 'AcDbBlockReference');
    if (attribs.length) o.g(66, 1);
    o.g(2, name);
    o.p(10, e.p);
    if (Math.abs(e.sx - 1) > 1e-12) o.g(41, e.sx);
    if (Math.abs(e.sy - 1) > 1e-12) o.g(42, e.sy);
    if (Math.abs(e.rot) > 1e-12) o.g(50, normDeg(e.rot));
    this.xdata(o, e.data);
    this.count('INSERT');
    if (!attribs.length) return;
    const Ma = matInsert(e.p, e.sx, e.sy, e.rot, def?.base ?? { x: 0, y: 0 });
    const sf = matScaleFactor(Ma) || 1;
    const aprops: Props = { layer: e.layer, color: e.color, lineweight: e.lineweight };
    for (const at of attribs) {
      // world placement; rotation kept readable for mirrored inserts like the renderer does
      const p = matApply(Ma, at.p);
      const rot = readableRotation(Ma, at.rot);
      this.head(o, 'ATTRIB', at.color ? { ...aprops, color: at.color } : aprops, h || owner);
      if (!this.r12) o.g(100, 'AcDbText');
      this.textGeom(o, { p, text: at.value, h: at.height * sf, rot, align: at.align, valign: at.valign, wf: at.widthFactor });
      if (!this.r12) o.g(100, 'AcDbAttribute');
      o.g(2, this.tag(at.tag));
      o.g(70, at.invisible ? 1 : 0);
      o.g(73, 0);
      const v = at.valign === 'bottom' ? 1 : at.valign === 'middle' ? 2 : at.valign === 'top' ? 3 : 0;
      if (v) o.g(74, v);
    }
    o.g(0, 'SEQEND');
    if (!this.r12) {
      o.g(5, this.h());
      o.g(330, h);
      o.g(100, 'AcDbEntity');
    }
    o.g(8, this.layerName(e.layer || '0'));
  }

  private tag(t: string): string {
    const s = (t || 'TAG').trim().replace(/\s+/g, '_').replace(/[^\x21-\x7e]/g, '_');
    return s.toUpperCase() === s || this.r12 ? s.toUpperCase() : s;
  }

  private attdef(o: Out, a: AttDef, owner: string) {
    const P: Props = { layer: '0' };
    this.head(o, 'ATTDEF', P, owner);
    if (!this.r12) o.g(100, 'AcDbText');
    this.textGeom(o, { p: a.p, text: a.value ?? '', h: a.height, rot: a.rot, align: a.align, valign: a.valign });
    if (!this.r12) o.g(100, 'AcDbAttributeDefinition');
    o.g(3, encodeDxfText(a.prompt || a.tag, this.r12));
    o.g(2, this.tag(a.tag));
    o.g(70, (a.invisible ? 1 : 0) | (a.constant ? 2 : 0));
    o.g(73, 0);
    const v = a.valign === 'bottom' ? 1 : a.valign === 'middle' ? 2 : a.valign === 'top' ? 3 : 0;
    if (v) o.g(74, v);
  }

  private hatch(o: Out, e: HatchEnt, P: Props, owner: string) {
    const loops = e.loops
      .map((l) => {
        const q = l.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
        if (q.length > 2 && dist(q[0], q[q.length - 1]) < 1e-12) q.pop();
        return q;
      })
      .filter((l) => l.length >= 3);
    if (!loops.length) return this.skip('hatch (no boundary)');
    // DXF has no see-through fill here: it would cover the pipe and the node number (the outline stays)
    if (e.data?.['pha.id'] && (e.opacity ?? 1) < 1) return this.skip('PHA highlight fill');
    const solid = e.pattern.toUpperCase() === 'SOLID';
    const s = this.doc.settings;
    const scale = (e.patternScale || 1) * (s.symbolScale || 1);
    const angle = e.patternAngle ?? 0;
    if (this.r12) {
      if (solid) {
        if (loops.length > 1) this.warnings.push('R12: solid hatch islands were filled (R12 has no HATCH entity).');
        for (const l of loops) for (const t of triangulate(l)) this.solid(o, t, P, owner);
      } else {
        for (const seg of hatchLines(loops, e.pattern, scale, angle)) {
          this.head(o, 'LINE', P, owner);
          o.p(10, seg[0]);
          o.p(11, seg[1]);
        }
      }
      this.count('HATCH (exploded)');
      return;
    }
    this.writeHatch(o, loops, solid ? 'SOLID' : e.pattern, P, owner, solid ? null : { scale, angle });
    this.xdata(o, e.data);
    this.count('HATCH');
  }

  private writeHatch(o: Out, loops: Vec2[][], pattern: string, P: Props, owner: string, pat: { scale: number; angle: number } | null, aci?: number, tc?: number) {
    this.head(o, 'HATCH', P, owner);
    if (aci !== undefined) o.g(62, aci);
    if (tc !== undefined && this.r2004) o.g(420, tc);
    o.g(100, 'AcDbHatch');
    o.p(10, { x: 0, y: 0 });
    o.g(210, 0);
    o.g(220, 0);
    o.g(230, 1);
    const name = pattern.toUpperCase().replace(/[^A-Z0-9_$-]/g, '_') || 'ANSI31';
    o.g(2, pat ? name : 'SOLID');
    o.g(70, pat ? 0 : 1);
    o.g(71, 0);
    o.g(91, loops.length);
    loops.forEach((l, i) => {
      o.g(92, i === 0 ? 3 : 2);
      o.g(72, 0);
      o.g(73, 1);
      o.g(93, l.length);
      for (const p of l) {
        o.g(10, p.x);
        o.g(20, p.y);
      }
      o.g(97, 0);
    });
    o.g(75, 0);
    o.g(76, 1);
    if (pat) {
      const imperial = this.doc.settings.units === 'in' || this.doc.settings.units === 'ft';
      o.g(52, normDeg(pat.angle));
      // acad.pat (imperial) patterns are defined in inches, acadiso.pat in mm
      o.g(41, pat.scale * (imperial ? 25.4 : 1));
      o.g(77, 0);
      const fam = hatchFamily(pattern);
      o.g(78, fam.length);
      for (const f of fam) {
        const a = f.ang * (Math.PI / 180) + pat.angle;
        const base = rotate({ x: 0, y: (f.off ?? 0) * pat.scale }, a);
        const off = rotate({ x: 0, y: f.space * pat.scale }, a);
        o.g(53, normDeg(a));
        o.g(43, base.x);
        o.g(44, base.y);
        o.g(45, off.x);
        o.g(46, off.y);
        o.g(79, 0);
      }
    }
    o.g(98, 0);
  }

  private wipeout(o: Out, e: WipeoutEnt, P: Props, owner: string) {
    const mode = this.opts.wipeouts ?? 'entity';
    const pts = e.pts.filter((p) => Number.isFinite(p.x));
    if (pts.length < 3 || mode === 'skip') return this.skip('wipeout');
    const props: Props = { ...P, linetype: undefined };
    if (mode === 'hatch' || this.r12) {
      // background mask approximated by a white (ACI 255) solid fill
      const fill: Props = { ...props, color: undefined, data: undefined };
      if (this.r12) for (const t of triangulate(pts)) this.solid(o, t, fill, owner, undefined, 255);
      else this.writeHatch(o, [pts], 'SOLID', fill, owner, null, 255, 0xffffff);
      this.count('WIPEOUT (as solid fill)');
    } else {
      const b = bboxEmpty();
      for (const p of pts) bboxAdd(b, p);
      const W = b.maxX - b.minX;
      const H = b.maxY - b.minY;
      if (!(W > 1e-12 && H > 1e-12)) return this.skip('wipeout (degenerate)');
      this.usesWipeout = true;
      this.head(o, 'WIPEOUT', props, owner);
      o.g(100, 'AcDbWipeout');
      o.g(90, 0);
      o.p(10, { x: b.minX, y: b.minY });
      o.p(11, { x: W, y: 0 });
      o.p(12, { x: 0, y: H });
      o.g(13, 1);
      o.g(23, 1);
      o.g(340, '0');
      o.g(70, 7);
      o.g(280, 1);
      o.g(281, 50);
      o.g(282, 50);
      o.g(283, 0);
      o.g(360, '0');
      o.g(71, 2);
      o.g(91, pts.length + 1);
      for (const p of [...pts, pts[0]]) {
        o.g(14, (p.x - b.minX) / W - 0.5);
        o.g(24, 0.5 - (p.y - b.minY) / H);
      }
      this.xdata(o, e.data, e.frame ? { $frame: '1' } : undefined);
      this.count('WIPEOUT');
    }
    if (e.frame) {
      this.wipeFrame = true;
      this.lwPoly(o, pts, null, true, { layer: e.layer, color: e.color, lineweight: e.lineweight }, owner, undefined, { $gen: 'frame' });
    }
  }

  private dimension(o: Out, e: DimensionEnt, P: Props, owner: string) {
    const prims = flattenEntity(this.ctx, e, []);
    if (this.r12) {
      const props: Props = { layer: e.layer, color: e.color, lineweight: e.lineweight };
      for (const p of prims) this.prim(o, p, props, owner);
      this.count('DIMENSION (exploded)');
      return;
    }
    const name = this.sanitize('*D' + this.anonSeq++, 'block');
    this.anon.push({ name, prims });
    let dir: Vec2;
    if (e.kind === 'horizontal') dir = { x: 1, y: 0 };
    else if (e.kind === 'vertical') dir = { x: 0, y: 1 };
    else dir = norm(sub(e.p2, e.p1));
    if (Math.hypot(dir.x, dir.y) < 1e-12) dir = { x: 1, y: 0 };
    const d2 = add(e.pos, mul(dir, dot(sub(e.p2, e.pos), dir)));
    const tp = prims.find((p) => p.k === 'text');
    const textPt = tp && tp.k === 'text' ? tp.p : d2;
    const aligned = e.kind === 'aligned';
    this.head(o, 'DIMENSION', P, owner);
    o.g(100, 'AcDbDimension');
    o.g(2, name);
    o.p(10, d2);
    o.p(11, textPt);
    o.g(70, (aligned ? 1 : 0) | 32);
    if (e.text !== undefined && e.text !== '<>') o.g(1, encodeDxfText(e.text, false));
    o.g(3, 'Standard');
    o.g(100, 'AcDbAlignedDimension');
    o.p(13, e.p1);
    o.p(14, e.p2);
    if (!aligned) {
      o.g(50, e.kind === 'vertical' ? 90 : 0);
      o.g(100, 'AcDbRotatedDimension');
    }
    const extra: Record<string, string> = { $kind: e.kind };
    if (e.text !== undefined) extra.$text = e.text;
    if (e.textHeight !== undefined) extra.$th = String(e.textHeight);
    if (e.arrowSize !== undefined) extra.$as = String(e.arrowSize);
    this.xdata(o, e.data, extra);
    this.count('DIMENSION');
  }

  /** Write a render primitive as plain DXF geometry. */
  private prim(o: Out, p: Prim, P: Props, owner: string, gen?: string) {
    const ex = gen ? { $gen: gen } : undefined;
    switch (p.k) {
      case 'poly': {
        // NaN entries separate loops (even-odd solid fills)
        const loops: Vec2[][] = [[]];
        for (const q of p.pts) {
          if (Number.isNaN(q.x)) loops.push([]);
          else loops[loops.length - 1].push(q);
        }
        if (p.fill && p.closed) {
          const ls = loops.filter((l) => l.length >= 3);
          if (ls.length === 1 && ls[0].length <= 4) {
            this.solid(o, ls[0], P, owner, gen);
          } else if (!this.r12) {
            this.writeHatch(o, ls, 'SOLID', P, owner, null);
            if (ex) this.xdata(o, undefined, ex);
          } else for (const l of ls) for (const t of triangulate(l)) this.solid(o, t, P, owner, gen);
          return;
        }
        for (const l of loops) {
          if (l.length < 2) continue;
          if (l.length === 2 && !p.closed) {
            this.head(o, 'LINE', P, owner);
            if (!this.r12) o.g(100, 'AcDbLine');
            o.p(10, l[0]);
            o.p(11, l[1]);
            if (ex) this.xdata(o, undefined, ex);
          } else this.lwPoly(o, l, null, p.closed, { ...P, data: undefined }, owner, p.width, ex);
        }
        return;
      }
      case 'arc': {
        if (p.full && p.fill) {
          // filled disc: closed 2-vertex polyline of width r around radius r/2
          const r = p.r;
          this.lwPoly(o, [{ x: p.c.x - r / 2, y: p.c.y }, { x: p.c.x + r / 2, y: p.c.y }], [1, 1], true, { ...P, data: undefined }, owner, r, ex);
          return;
        }
        this.head(o, p.full ? 'CIRCLE' : 'ARC', P, owner);
        if (!this.r12) o.g(100, 'AcDbCircle');
        o.p(10, p.c);
        o.g(40, p.r);
        if (!p.full) {
          if (!this.r12) o.g(100, 'AcDbArc');
          o.g(50, normDeg(p.a0));
          o.g(51, normDeg(p.a1));
        }
        if (ex) this.xdata(o, undefined, ex);
        return;
      }
      case 'text': {
        this.head(o, 'TEXT', P, owner);
        if (!this.r12) o.g(100, 'AcDbText');
        const v = this.textGeom(o, { p: p.p, text: p.text, h: p.h, rot: p.rot, align: p.align, valign: p.valign, wf: p.wf, oblique: p.oblique, font: p.font });
        if (!this.r12) o.g(100, 'AcDbText');
        if (v) o.g(73, v);
        if (ex) this.xdata(o, undefined, ex);
        return;
      }
      default:
        return;
    }
  }

  // ---------------------------------------------------------- sections
  private blockBegin(o: Out, name: string, base: Vec2, flags: number, paper = false) {
    const br = this.r12 ? '' : this.brHandle(name);
    if (!this.blockSeen.has(name)) {
      this.blockSeen.add(name);
      this.blockOrder.push(name);
    }
    o.g(0, 'BLOCK');
    if (!this.r12) {
      o.g(5, this.h());
      o.g(330, br);
      o.g(100, 'AcDbEntity');
      if (paper) o.g(67, 1);
    }
    o.g(8, '0');
    if (!this.r12) o.g(100, 'AcDbBlockBegin');
    o.g(2, name);
    o.g(70, flags);
    o.p(10, base);
    o.g(3, name);
    o.g(1, '');
    return br;
  }

  private blockEnd(o: Out, name: string, paper = false) {
    o.g(0, 'ENDBLK');
    if (!this.r12) {
      o.g(5, this.h());
      o.g(330, this.brHandle(name));
      o.g(100, 'AcDbEntity');
      if (paper) o.g(67, 1);
    }
    o.g(8, '0');
    if (!this.r12) o.g(100, 'AcDbBlockEnd');
  }

  private writeEntities(): Out {
    const o = new Out();
    const owner = this.r12 ? '' : this.brHandle('*Model_Space');
    for (const e of this.doc.sorted()) this.entity(o, e, owner);
    return o;
  }

  private writeBlocks(): Out {
    const o = new Out();
    if (!this.r12) {
      this.blockBegin(o, '*Model_Space', { x: 0, y: 0 }, 0);
      this.blockEnd(o, '*Model_Space');
      this.blockBegin(o, '*Paper_Space', { x: 0, y: 0 }, 0, true);
      this.blockEnd(o, '*Paper_Space', true);
    }
    for (const def of this.doc.blocks.values()) {
      const name = this.blockRef(def.name);
      const flags = (name.startsWith('*') ? 1 : 0) | (def.attdefs.length ? 2 : 0);
      const br = this.blockBegin(o, name, def.base, flags);
      for (const e of def.entities) this.entity(o, e, br);
      for (const a of def.attdefs) this.attdef(o, a, br);
      this.blockEnd(o, name);
    }
    for (let i = 0; i < this.missingBlocks.length; i++) {
      const name = this.blockMap.get(this.missingBlocks[i])!;
      this.blockBegin(o, name, { x: 0, y: 0 }, 0);
      this.blockEnd(o, name);
    }
    for (let i = 0; i < this.anon.length; i++) {
      const ab = this.anon[i];
      const br = this.blockBegin(o, ab.name, { x: 0, y: 0 }, 1);
      const props: Props = { layer: '0', color: 'BYBLOCK', lineweight: -2 };
      for (const p of ab.prims) this.prim(o, p, props, br);
      this.blockEnd(o, ab.name);
    }
    return o;
  }

  private tableStart(o: Out, name: string, handle: string, count: number) {
    o.g(0, 'TABLE');
    o.g(2, name);
    if (!this.r12) {
      o.g(5, handle);
      o.g(330, '0');
      o.g(100, 'AcDbSymbolTable');
    }
    o.g(70, count);
  }

  private rec(o: Out, type: string, table: string, subclass: string, handle?: string, handleCode = 5): string {
    o.g(0, type);
    const h = handle ?? (this.r12 ? '' : this.h());
    if (!this.r12) {
      o.g(handleCode, h);
      o.g(330, this.H[table]);
      o.g(100, 'AcDbSymbolTableRecord');
      o.g(100, subclass);
    }
    return h;
  }

  private writeTables(ext: BBox): Out {
    const o = new Out();
    const s = this.doc.settings;
    const r12 = this.r12;
    o.g(0, 'SECTION');
    o.g(2, 'TABLES');
    // VPORT
    this.tableStart(o, 'VPORT', this.H.VPORT, 1);
    this.rec(o, 'VPORT', 'VPORT', 'AcDbViewportTableRecord');
    o.g(2, r12 ? '*ACTIVE' : '*Active');
    o.g(70, 0);
    o.g(10, 0);
    o.g(20, 0);
    o.g(11, 1);
    o.g(21, 1);
    const w = Math.max(1e-6, ext.maxX - ext.minX);
    const hgt = Math.max(1e-6, ext.maxY - ext.minY);
    o.g(12, (ext.minX + ext.maxX) / 2);
    o.g(22, (ext.minY + ext.maxY) / 2);
    o.g(13, 0);
    o.g(23, 0);
    o.g(14, s.snapSpacing || 1);
    o.g(24, s.snapSpacing || 1);
    o.g(15, s.gridSpacing || 10);
    o.g(25, s.gridSpacing || 10);
    o.p(16, { x: 0, y: 0 }, false);
    o.g(36, 1);
    o.p(17, { x: 0, y: 0 });
    o.g(40, hgt * 1.1);
    o.g(41, Math.max(0.2, Math.min(5, w / hgt)));
    o.g(42, 50);
    o.g(43, 0);
    o.g(44, 0);
    o.g(50, 0);
    o.g(51, 0);
    o.g(71, 0);
    o.g(72, 1000);
    o.g(73, 1);
    o.g(74, 3);
    o.g(75, 0);
    o.g(76, 0);
    o.g(77, 0);
    o.g(78, 0);
    if (!r12) {
      o.g(281, 0);
      o.g(65, 1);
      o.p(110, { x: 0, y: 0 });
      o.p(111, { x: 1, y: 0 });
      o.p(112, { x: 0, y: 1 });
      o.g(79, 0);
      o.g(146, 0);
    }
    o.g(0, 'ENDTAB');

    // LTYPE
    const lts: { name: string; desc: string; pattern: number[]; pid?: boolean }[] = [];
    if (!r12) {
      lts.push({ name: 'ByBlock', desc: '', pattern: [] });
      lts.push({ name: 'ByLayer', desc: '', pattern: [] });
    }
    lts.push({ name: r12 ? 'CONTINUOUS' : 'Continuous', desc: 'Solid line', pattern: [] });
    for (const lt of this.doc.linetypes.values()) {
      const up = lt.name.toUpperCase();
      if (up === 'CONTINUOUS' || up === 'BYLAYER' || up === 'BYBLOCK') continue;
      const name = this.ltRef(lt.name)!;
      const k = (lt.paper ? s.symbolScale || 1 : 1) as number;
      lts.push({ name, desc: lt.description || lt.name, pattern: lt.pattern.map((x) => x * k), pid: !!lt.marks?.length });
    }
    for (const n of this.extraLts) lts.push({ name: n, desc: n, pattern: [] });
    this.tableStart(o, 'LTYPE', this.H.LTYPE, lts.length);
    for (const lt of lts) {
      this.rec(o, 'LTYPE', 'LTYPE', 'AcDbLinetypeTableRecord');
      o.g(2, lt.name);
      o.g(70, 0);
      o.g(3, encodeDxfText(lt.desc, r12).slice(0, 47));
      o.g(72, 65);
      o.g(73, lt.pattern.length);
      o.g(40, lt.pattern.reduce((a, b) => a + Math.abs(b), 0));
      for (const d of lt.pattern) {
        o.g(49, d);
        if (!r12) o.g(74, 0);
      }
      if (lt.pid && !r12) this.xdata(o, undefined, { $marks: '1' });
    }
    o.g(0, 'ENDTAB');

    // LAYER
    const layers: Layer[] = [];
    const seen = new Set<string>();
    const zero = this.doc.layers.get('0');
    layers.push(zero ?? { name: '0', color: 'FG', linetype: 'CONTINUOUS', lineweight: 0.25, on: true, frozen: false, locked: false, plot: true });
    seen.add('0');
    for (const l of this.doc.layers.values()) if (!seen.has(l.name)) {
      seen.add(l.name);
      layers.push(l);
    }
    for (const l of this.extraLayers) if (!seen.has(l.name)) {
      seen.add(l.name);
      layers.push(l);
    }
    this.tableStart(o, 'LAYER', this.H.LAYER, layers.length);
    for (const l of layers) {
      this.rec(o, 'LAYER', 'LAYER', 'AcDbLayerTableRecord');
      o.g(2, this.layerName(l.name));
      o.g(70, (l.frozen ? 1 : 0) | (l.locked ? 4 : 0));
      let aci = colorToAci(l.color === 'BYBLOCK' || !l.color ? 'FG' : l.color);
      if (aci < 1 || aci > 255) aci = 7;
      o.g(62, l.on ? aci : -aci);
      if (this.r2004 && l.color && l.color.startsWith('#') && aci !== 7 && aciToColor(aci).toLowerCase() !== l.color.toLowerCase()) o.g(420, hexToTrueColor(l.color));
      const lt = this.ltRef(l.linetype);
      o.g(6, lt && lt.toUpperCase() !== 'BYBLOCK' ? lt : r12 ? 'CONTINUOUS' : 'Continuous');
      if (!r12) {
        if (!l.plot) o.g(290, 0);
        o.g(370, snapLineweight(l.lineweight ?? 0.25));
        o.g(390, this.H.PLACEHOLDER);
        if (l.description) this.xdata(o, undefined, { $desc: l.description });
      }
    }
    o.g(0, 'ENDTAB');

    // STYLE
    this.tableStart(o, 'STYLE', this.H.STYLE, this.styles.size);
    for (const [key, st] of this.styles) {
      this.rec(o, 'STYLE', 'STYLE', 'AcDbTextStyleTableRecord', key === '' && !r12 ? this.H.STDSTYLE : undefined);
      o.g(2, st.name);
      o.g(70, 0);
      o.g(40, 0);
      o.g(41, 1);
      o.g(50, 0);
      o.g(71, 0);
      o.g(42, (s.textHeight || 2.5) * (s.symbolScale || 1));
      o.g(3, st.file);
      o.g(4, '');
    }
    o.g(0, 'ENDTAB');

    // VIEW, UCS
    this.tableStart(o, 'VIEW', this.H.VIEW, 0);
    o.g(0, 'ENDTAB');
    this.tableStart(o, 'UCS', this.H.UCS, 0);
    o.g(0, 'ENDTAB');

    // APPID
    this.tableStart(o, 'APPID', this.H.APPID, 2);
    for (const app of ['ACAD', PID_APPID]) {
      this.rec(o, 'APPID', 'APPID', 'AcDbRegAppTableRecord');
      o.g(2, app);
      o.g(70, 0);
    }
    o.g(0, 'ENDTAB');

    // DIMSTYLE
    this.tableStart(o, 'DIMSTYLE', this.H.DIMSTYLE, 1);
    if (!r12) {
      o.g(100, 'AcDbDimStyleTable');
      o.g(71, 1);
      o.g(340, this.H.DIMSTD);
    }
    this.rec(o, 'DIMSTYLE', 'DIMSTYLE', 'AcDbDimStyleTableRecord', r12 ? undefined : this.H.DIMSTD, 105);
    o.g(2, r12 ? 'STANDARD' : 'Standard');
    o.g(70, 0);
    o.g(40, s.symbolScale || 1); // DIMSCALE
    o.g(41, 2.5); // DIMASZ
    o.g(42, 0.6); // DIMEXO
    o.g(44, 1.25); // DIMEXE
    o.g(140, s.textHeight || 2.5); // DIMTXT
    o.g(147, 0.625); // DIMGAP
    o.g(271, 2); // DIMDEC
    if (!r12) o.g(340, this.H.STDSTYLE);
    o.g(0, 'ENDTAB');

    // BLOCK_RECORD
    if (!r12) {
      this.tableStart(o, 'BLOCK_RECORD', this.H.BLOCK_RECORD, this.blockOrder.length);
      const srcName = new Map<string, string>();
      for (const [k, v] of this.blockMap) srcName.set(v, k);
      for (const name of this.blockOrder) {
        this.rec(o, 'BLOCK_RECORD', 'BLOCK_RECORD', 'AcDbBlockTableRecord', this.brHandle(name));
        o.g(2, name);
        if (name === '*Model_Space') o.g(340, this.H.MSLAYOUT);
        else if (name === '*Paper_Space') o.g(340, this.H.PSLAYOUT);
        const src = srcName.get(name);
        const def = src ? this.doc.blocks.get(src) : undefined;
        if (def && (def.pid || def.description || def.category)) {
          const x: Record<string, string> = {};
          if (def.description) x.$desc = def.description;
          if (def.category) x.$cat = def.category;
          if (def.pid) x.$pid = JSON.stringify(def.pid);
          this.xdata(o, undefined, x);
        }
      }
      o.g(0, 'ENDTAB');
    }
    o.g(0, 'ENDSEC');
    return o;
  }

  private writeClasses(): Out {
    const o = new Out();
    o.g(0, 'SECTION');
    o.g(2, 'CLASSES');
    const cls = (name: string, cpp: string, app: string, flags: number, entity: boolean) => {
      o.g(0, 'CLASS');
      o.g(1, name);
      o.g(2, cpp);
      o.g(3, app);
      o.g(90, flags);
      if (this.r2004) o.g(91, 0);
      o.g(280, 0);
      o.g(281, entity ? 1 : 0);
    };
    cls('ACDBDICTIONARYWDFLT', 'AcDbDictionaryWithDefault', 'ObjectDBX Classes', 0, false);
    cls('ACDBPLACEHOLDER', 'AcDbPlaceHolder', 'ObjectDBX Classes', 0, false);
    cls('LAYOUT', 'AcDbLayout', 'ObjectDBX Classes', 0, false);
    if (this.usesWipeout) {
      cls('WIPEOUTVARIABLES', 'AcDbWipeoutVariables', 'WipeOut|AutoCAD Express Tool|expresstools@autodesk.com', 0, false);
      cls('WIPEOUT', 'AcDbWipeout', 'WipeOut|AutoCAD Express Tool|expresstools@autodesk.com', 127, true);
    }
    o.g(0, 'ENDSEC');
    return o;
  }

  private writeObjects(ext: BBox): Out {
    const o = new Out();
    const H = this.H;
    o.g(0, 'SECTION');
    o.g(2, 'OBJECTS');
    const dict = (h: string, owner: string, entries: [string, string][]) => {
      o.g(0, 'DICTIONARY');
      o.g(5, h);
      o.g(330, owner);
      o.g(100, 'AcDbDictionary');
      o.g(281, 1);
      for (const [k, v] of entries) {
        o.g(3, k);
        o.g(350, v);
      }
    };
    const root: [string, string][] = [
      ['ACAD_GROUP', H.GROUPDICT],
      ['ACAD_LAYOUT', H.LAYOUTDICT],
      ['ACAD_MLINESTYLE', H.MLSDICT],
      ['ACAD_PLOTSETTINGS', H.PLOTSETDICT],
      ['ACAD_PLOTSTYLENAME', H.PSNDICT],
    ];
    if (this.usesWipeout) root.push(['ACAD_WIPEOUT_VARS', H.WIPEVARS]);
    dict(H.ROOTDICT, '0', root);
    dict(H.GROUPDICT, H.ROOTDICT, []);
    dict(H.LAYOUTDICT, H.ROOTDICT, [
      ['Layout1', H.PSLAYOUT],
      ['Model', H.MSLAYOUT],
    ]);
    dict(H.MLSDICT, H.ROOTDICT, [['Standard', H.MLSTANDARD]]);
    dict(H.PLOTSETDICT, H.ROOTDICT, []);
    // plot style name dictionary with default
    o.g(0, 'ACDBDICTIONARYWDFLT');
    o.g(5, H.PSNDICT);
    o.g(330, H.ROOTDICT);
    o.g(100, 'AcDbDictionary');
    o.g(281, 1);
    o.g(3, 'Normal');
    o.g(350, H.PLACEHOLDER);
    o.g(100, 'AcDbDictionaryWithDefault');
    o.g(340, H.PLACEHOLDER);
    o.g(0, 'ACDBPLACEHOLDER');
    o.g(5, H.PLACEHOLDER);
    o.g(330, H.PSNDICT);
    // MLINESTYLE Standard
    o.g(0, 'MLINESTYLE');
    o.g(5, H.MLSTANDARD);
    o.g(330, H.MLSDICT);
    o.g(100, 'AcDbMlineStyle');
    o.g(2, 'Standard');
    o.g(70, 0);
    o.g(3, '');
    o.g(62, 256);
    o.g(51, 90);
    o.g(52, 90);
    o.g(71, 2);
    o.g(49, 0.5);
    o.g(62, 256);
    o.g(6, 'BYLAYER');
    o.g(49, -0.5);
    o.g(62, 256);
    o.g(6, 'BYLAYER');
    // layouts
    const layout = (h: string, name: string, tab: number, br: string, model: boolean) => {
      o.g(0, 'LAYOUT');
      o.g(5, h);
      o.g(330, H.LAYOUTDICT);
      o.g(100, 'AcDbPlotSettings');
      o.g(1, '');
      o.g(2, 'none_device');
      o.g(4, '');
      o.g(6, '');
      for (const c of [40, 41, 42, 43]) o.g(c, 0);
      o.g(44, model ? 0 : 420);
      o.g(45, model ? 0 : 297);
      for (const c of [46, 47, 48, 49, 140, 141]) o.g(c, 0);
      o.g(142, 1);
      o.g(143, 1);
      o.g(70, model ? 1712 : 688);
      o.g(72, 1);
      o.g(73, 0);
      o.g(74, model ? 0 : 5);
      o.g(7, '');
      o.g(75, 0);
      o.g(147, 1);
      o.g(148, 0);
      o.g(149, 0);
      if (this.r2004) {
        o.g(76, 0);
        o.g(77, 2);
        o.g(78, 300);
      }
      o.g(100, 'AcDbLayout');
      o.g(1, name);
      o.g(70, 1);
      o.g(71, tab);
      o.g(10, 0);
      o.g(20, 0);
      o.g(11, model ? 420 * (this.doc.settings.symbolScale || 1) : 420);
      o.g(21, model ? 297 * (this.doc.settings.symbolScale || 1) : 297);
      o.p(12, { x: 0, y: 0 });
      o.p(14, model ? { x: ext.minX, y: ext.minY } : { x: 0, y: 0 });
      o.p(15, model ? { x: ext.maxX, y: ext.maxY } : { x: 0, y: 0 });
      o.g(146, 0);
      o.p(13, { x: 0, y: 0 });
      o.p(16, { x: 1, y: 0 });
      o.p(17, { x: 0, y: 1 });
      o.g(76, 0);
      o.g(330, br);
    };
    layout(H.PSLAYOUT, 'Layout1', 1, this.brHandle('*Paper_Space'), false);
    layout(H.MSLAYOUT, 'Model', 0, this.brHandle('*Model_Space'), true);
    if (this.usesWipeout) {
      o.g(0, 'WIPEOUTVARIABLES');
      o.g(5, H.WIPEVARS);
      o.g(330, H.ROOTDICT);
      o.g(100, 'AcDbWipeoutVariables');
      o.g(70, this.wipeFrame ? 1 : 0);
    }
    o.g(0, 'ENDSEC');
    return o;
  }

  private writeHeader(ext: BBox): Out {
    const o = new Out();
    const s = this.doc.settings;
    const v = (name: string) => o.g(9, name);
    o.g(0, 'SECTION');
    o.g(2, 'HEADER');
    v('$ACADVER');
    o.g(1, ACADVER[this.ver]);
    if (!this.r12) {
      v('$ACADMAINTVER');
      o.g(70, 6);
    }
    v('$DWGCODEPAGE');
    o.g(3, 'ANSI_1252');
    v('$INSBASE');
    o.p(10, { x: 0, y: 0 });
    v('$EXTMIN');
    o.p(10, { x: ext.minX, y: ext.minY });
    v('$EXTMAX');
    o.p(10, { x: ext.maxX, y: ext.maxY });
    v('$LIMMIN');
    o.p(10, { x: ext.minX, y: ext.minY }, false);
    v('$LIMMAX');
    o.p(10, { x: ext.maxX, y: ext.maxY }, false);
    v('$LTSCALE');
    o.g(40, s.ltscale || 1);
    v('$TEXTSIZE');
    o.g(40, (s.textHeight || 2.5) * (s.symbolScale || 1));
    v('$TEXTSTYLE');
    o.g(7, this.r12 ? 'STANDARD' : 'Standard');
    v('$CLAYER');
    o.g(8, this.layerName(this.doc.layers.has(s.currentLayer) ? s.currentLayer : '0'));
    v('$CELTYPE');
    o.g(6, this.r12 ? 'BYLAYER' : 'ByLayer');
    v('$CECOLOR');
    o.g(62, 256);
    v('$DIMSCALE');
    o.g(40, s.symbolScale || 1);
    v('$DIMSTYLE');
    o.g(2, this.r12 ? 'STANDARD' : 'Standard');
    v('$PDMODE');
    o.g(70, 2);
    v('$PDSIZE');
    o.g(40, s.symbolScale || 1);
    v('$LUNITS');
    o.g(70, 2);
    v('$LUPREC');
    o.g(70, 4);
    if (!this.r12) {
      v('$CELTSCALE');
      o.g(40, 1);
      v('$PSLTSCALE');
      o.g(70, 1);
      v('$INSUNITS');
      o.g(70, insunitsFromUnits(s.units));
      v('$MEASUREMENT');
      o.g(70, s.units === 'in' || s.units === 'ft' ? 0 : 1);
      v('$LWDISPLAY');
      o.g(290, 1);
      v('$HANDSEED');
      o.g(5, (this.hseq + 16).toString(16).toUpperCase());
    } else {
      v('$HANDLING');
      o.g(70, 0);
    }
    o.g(0, 'ENDSEC');
    return o;
  }

  extents(): BBox {
    const b = bboxEmpty();
    for (const e of this.doc.entities.values()) {
      if (e.type === 'hatch') {
        for (const l of e.loops) for (const p of l) if (Number.isFinite(p.x)) bboxAdd(b, p);
        continue;
      }
      try {
        for (const p of flattenEntity(this.ctx, e, [])) primBBox(p, b);
      } catch {
        /* ignore unrenderable */
      }
    }
    if (bboxIsEmpty(b)) {
      const k = this.doc.settings.symbolScale || 1;
      return { minX: 0, minY: 0, maxX: 420 * k, maxY: 297 * k };
    }
    return b;
  }

  run(): DxfExportResult {
    const ext = this.extents();
    // order matters: entities and blocks register names, styles and anonymous blocks used by the tables
    if (!this.r12) {
      this.brHandle('*Model_Space');
      this.brHandle('*Paper_Space');
    }
    this.layerName('0');
    for (const l of this.doc.layers.values()) this.layerName(l.name);
    for (const lt of this.doc.linetypes.values()) this.ltRef(lt.name);
    for (const l of this.doc.layers.values()) this.ltRef(l.linetype);
    for (const def of this.doc.blocks.values()) this.blockRef(def.name);
    const ents = this.writeEntities();
    const blocks = this.writeBlocks();
    const tables = this.writeTables(ext);
    const classes = this.r12 ? null : this.writeClasses();
    const objects = this.r12 ? null : this.writeObjects(ext);
    const header = this.writeHeader(ext);
    const all = new Out();
    all.append(header);
    if (classes) all.append(classes);
    all.append(tables);
    all.g(0, 'SECTION');
    all.g(2, 'BLOCKS');
    all.append(blocks);
    all.g(0, 'ENDSEC');
    all.g(0, 'SECTION');
    all.g(2, 'ENTITIES');
    all.append(ents);
    all.g(0, 'ENDSEC');
    if (objects) all.append(objects);
    all.g(0, 'EOF');
    if (this.skipped.image) this.warnings.push(`${this.skipped.image} raster image(s) skipped (images are not embedded in DXF).`);
    return { text: all.b.join('\r\n') + '\r\n', counts: this.counts, skipped: this.skipped, warnings: this.warnings };
  }
}

/** Export a drawing as DXF text. */
export function exportDxf(doc: Drawing, opts: DxfExportOptions = {}): DxfExportResult {
  return new DxfWriter(opts.workMarks ? doc : withoutWorkMarks(doc), opts).run();
}

/** One-line summary of an export for the command line. */
export function exportSummary(r: DxfExportResult, version: DxfVersion): string {
  const total = Object.values(r.counts).reduce((a, b) => a + b, 0);
  const top = Object.entries(r.counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([k, n]) => `${n} ${k}`)
    .join(', ');
  const sk = Object.entries(r.skipped)
    .map(([k, n]) => `${n} ${k}`)
    .join(', ');
  return `DXF ${version} (${ACADVER[version]}): ${total} objects written (${top || 'none'})${sk ? `. Skipped: ${sk}` : ''}.`;
}
