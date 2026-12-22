// DXF -> P&ID Studio drawing conversion (R12 .. 2018+, ASCII and binary).
// Pure module: builds a DrawingJSON that the caller loads with doc.load().

import { aciToColor, trueColorToHex } from '../../core/colors';
import { DEFAULT_SETTINGS, Drawing, defaultLayer } from '../../core/document';
import { transformEntity } from '../../core/entity-utils';
import {
  type BBox,
  type Mat,
  type Vec2,
  TAU,
  bboxAdd,
  bboxEmpty,
  bboxIsEmpty,
  bulgePoints,
  dist,
  matApply,
  matApplyVec,
  matInsert,
  matInvert,
  matMul,
  matRotate,
  matScale,
  matScaleFactor,
  matTranslate,
  rad,
} from '../../core/geom';
import { DEFAULT_LINETYPES } from '../../core/linetypes';
import { textWidth } from '../../core/text-metrics';
import type {
  AttDef,
  AttribVal,
  BlockDef,
  DrawingJSON,
  Entity,
  HAlign,
  HatchEnt,
  InsertEnt,
  Layer,
  Linetype,
  NewEntity,
  VAlign,
} from '../../core/types';
import { ACAD_VERSIONS, HATCH_FAMILIES, PID_APPID } from './cad-common';
import { type DxfRecord, type DxfValue, RecordReader, createScanner, rAll, rHas, rIdx, rInt, rNum, rStr, vNum } from './dxf-reader';
import { decodeDxfText, mtextToPlain } from './dxf-text';
import { catmullRom, dedupe, evalBSpline } from './nurbs';
import { type UnitGuess, guessUnits, median, niceNumber } from './units';

export type ImportSpace = 'auto' | 'model' | 'paper' | 'both';

export interface DxfImportOptions {
  /** Which space to import (default 'auto': model space, or the layout when model space is empty). */
  space?: ImportSpace;
  fileName?: string;
  source?: 'dxf' | 'dwg';
}

export interface DxfImportResult {
  json: DrawingJSON;
  /** $ACADVER, e.g. 'AC1015'. */
  version: string;
  versionName: string;
  /** Imported top-level entity counts by DXF type. */
  imported: Record<string, number>;
  /** Skipped / unsupported entity counts by DXF type. */
  skipped: Record<string, number>;
  warnings: string[];
  units: UnitGuess;
  modelCount: number;
  paperCount: number;
  space: 'model' | 'paper' | 'both';
  insbase: Vec2;
  extents: BBox | null;
  blockCount: number;
}

export { ACAD_VERSIONS, PID_APPID };

const SKIP_TYPES = new Set([
  'IMAGE',
  'OLE2FRAME',
  'OLEFRAME',
  'REGION',
  '3DSOLID',
  'BODY',
  'SURFACE',
  'PLANESURFACE',
  'EXTRUDEDSURFACE',
  'LOFTEDSURFACE',
  'REVOLVEDSURFACE',
  'SWEPTSURFACE',
  'MESH',
  'PDFUNDERLAY',
  'DWFUNDERLAY',
  'DGNUNDERLAY',
  'ACAD_PROXY_ENTITY',
  'SHAPE',
  'TOLERANCE',
  'HELIX',
  'LIGHT',
  'SUN',
  'SECTIONOBJECT',
  'GEOPOSITIONMARKER',
  'CAMERA',
  'RTEXT',
  'ARCALIGNEDTEXT',
]);

interface RawBlock {
  name: string;
  base: Vec2;
  flags: number;
  recs: [DxfRecord, DxfRecord[]][];
}

interface StyleInfo {
  wf: number;
  oblique: number;
  font?: string;
  height: number;
}

interface Placed {
  p: Vec2;
  rot: number;
  height: number;
  align: HAlign;
  valign: VAlign;
  wf: number;
  oblique: number;
  font?: string;
  text: string;
}

type Sink = { list: NewEntity[]; where: 'model' | 'paper' | 'block'; attdefs?: AttDef[] };

interface PendingAttribs {
  ins: InsertEnt;
  attribs: { rec: DxfRecord }[];
}

interface Deferred {
  sink: Sink;
  kind: 'xline' | 'ray';
  p: Vec2;
  d: Vec2;
  props: Partial<Entity>;
  index: number;
}

const FONT_MAP: [RegExp, string][] = [
  [/^arialn/i, 'Arial Narrow, Arial, sans-serif'],
  [/^arial/i, ''], // = DEFAULT_FONT
  [/^times/i, '"Times New Roman", Times, serif'],
  [/^cour/i, '"Courier New", Courier, monospace'],
  [/^calibri/i, 'Calibri, Arial, sans-serif'],
  [/^verdana/i, 'Verdana, Arial, sans-serif'],
  [/^tahoma/i, 'Tahoma, Arial, sans-serif'],
  [/^segoe/i, '"Segoe UI", Arial, sans-serif'],
  [/^isocp|^iso|^romans|^simplex|^txt|^monotxt|^romand/i, ''],
];

function mapFont(file: string): string | undefined {
  const base = file.replace(/^.*[\\/]/, '').replace(/\.(ttf|ttc|otf|shx)$/i, '');
  if (!base) return undefined;
  for (const [re, fam] of FONT_MAP) if (re.test(base)) return fam || undefined;
  if (/\.(ttf|ttc|otf)$/i.test(file)) return `"${base}", Arial, sans-serif`;
  return undefined;
}

// ------------------------------------------------------------------ small helpers

function inc(m: Record<string, number>, k: string, n = 1) {
  m[k] = (m[k] ?? 0) + n;
}

function mergeCounts(a: Record<string, number>, b: Record<string, number>): Record<string, number> {
  const out = { ...a };
  for (const [k, n] of Object.entries(b)) inc(out, k, n);
  return out;
}

function pt(r: DxfRecord, cx: number, def?: Vec2): Vec2 | undefined {
  const i = rIdx(r, cx);
  if (i < 0) return def;
  const x = vNum(r.v[i]);
  // the matching Y group normally follows directly
  let y = 0;
  if (r.c[i + 1] === cx + 10) y = vNum(r.v[i + 1]);
  else y = rNum(r, cx + 10, 0);
  return { x, y };
}

/** Cursor for sequential parsing of records with repeated groups (HATCH, MLEADER, ...). */
class Cursor {
  i = 0;
  constructor(public r: DxfRecord) {}
  get code(): number {
    return this.r.c[this.i];
  }
  get end(): boolean {
    return this.i >= this.r.c.length;
  }
  /** Advance to the next occurrence of `code` (not crossing any code in `stop`) and return its value. */
  seek(code: number, stop?: Set<number>): DxfValue | undefined {
    const c = this.r.c;
    for (let j = this.i; j < c.length; j++) {
      if (c[j] === code) {
        this.i = j + 1;
        return this.r.v[j];
      }
      if (stop && stop.has(c[j])) return undefined;
    }
    return undefined;
  }
  num(code: number, def = 0, stop?: Set<number>): number {
    const v = this.seek(code, stop);
    return v === undefined ? def : vNum(v, def);
  }
  /** Value of the current pair if it has `code` (then advance). */
  opt(code: number): DxfValue | undefined {
    if (this.r.c[this.i] === code) return this.r.v[this.i++];
    return undefined;
  }
  pt(cx: number, stop?: Set<number>): Vec2 {
    const x = this.num(cx, 0, stop);
    const y = this.r.c[this.i] === cx + 10 ? vNum(this.r.v[this.i++]) : this.num(cx + 10, 0, stop);
    if (this.r.c[this.i] === cx + 20) this.i++;
    return { x, y };
  }
}

/** Arbitrary Axis Algorithm: OCS -> WCS as a 2D affine matrix (null for the default +Z). */
export function ocsMatrix(nx: number, ny: number, nz: number, elevation = 0): Mat | null {
  const l = Math.hypot(nx, ny, nz);
  if (!(l > 0)) return null;
  nx /= l;
  ny /= l;
  nz /= l;
  if (Math.abs(nx) < 1e-12 && Math.abs(ny) < 1e-12 && nz > 0) return null;
  let ax: [number, number, number];
  if (Math.abs(nx) < 1 / 64 && Math.abs(ny) < 1 / 64) ax = [nz, 0, -nx]; // Wy x N
  else ax = [-ny, nx, 0]; // Wz x N
  const al = Math.hypot(ax[0], ax[1], ax[2]);
  ax = [ax[0] / al, ax[1] / al, ax[2] / al];
  // Ay = N x Ax
  const ay = [ny * ax[2] - nz * ax[1], nz * ax[0] - nx * ax[2], nx * ax[1] - ny * ax[0]];
  return [ax[0], ax[1], ay[0], ay[1], nx * elevation, ny * elevation];
}

function recOcs(r: DxfRecord): Mat | null {
  if (!rHas(r, 230) && !rHas(r, 210)) return null;
  return ocsMatrix(rNum(r, 210, 0), rNum(r, 220, 0), rNum(r, 230, 1));
}

function arcPts(c: Vec2, r: number, a0: number, sweep: number, segPerRad = 10): Vec2[] {
  const n = Math.max(2, Math.ceil(Math.abs(sweep) * segPerRad));
  const out: Vec2[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (sweep * i) / n;
    out.push({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) });
  }
  return out;
}

function ellipsePts(c: Vec2, major: Vec2, ratio: number, t0: number, sweep: number): Vec2[] {
  const n = Math.max(8, Math.ceil(Math.abs(sweep) * 10));
  const minor = { x: -major.y * ratio, y: major.x * ratio };
  const out: Vec2[] = [];
  for (let i = 0; i <= n; i++) {
    const t = t0 + (sweep * i) / n;
    const ct = Math.cos(t);
    const st = Math.sin(t);
    out.push({ x: c.x + major.x * ct + minor.x * st, y: c.y + major.y * ct + minor.y * st });
  }
  return out;
}

function normDeg(a: number): number {
  a %= 360;
  return a < 0 ? a + 360 : a;
}

// ------------------------------------------------------------------ importer

class DxfImporter {
  header = new Map<string, DxfRecord>();
  layers = new Map<string, Layer>(); // key: upper-case name
  linetypes = new Map<string, Linetype>(); // key: upper-case name
  styles = new Map<string, StyleInfo>();
  rawBlocks = new Map<string, RawBlock>();
  blocks = new Map<string, BlockDef>();
  blockUpper = new Map<string, string>();
  model: NewEntity[] = [];
  paper: NewEntity[] = [];
  viewports: DxfRecord[] = [];
  /** Imported / skipped entity counts per space (only the imported space is reported). */
  counts = {
    model: { imported: {} as Record<string, number>, skipped: {} as Record<string, number> },
    paper: { imported: {} as Record<string, number>, skipped: {} as Record<string, number> },
  };
  warnings: string[] = [];
  textHeights: number[] = [];
  hatchFix: { e: HatchEnt; spacing: number; dxfScale: number }[] = [];
  pendingAttribs: PendingAttribs[] = [];
  deferred: Deferred[] = [];
  blockModelRecs: [DxfRecord, DxfRecord[]][] = [];
  blockPaperRecs: [DxfRecord, DxfRecord[]][] = [];
  seenEntities = false;
  layerOrder: string[] = [];
  blockMeta = new Map<string, Record<string, string>>();
  private missingBlocks = new Set<string>();
  private xrefs = new Set<string>();

  constructor(public opts: DxfImportOptions) {}

  // ---------------------------------------------------------- sections
  run(input: string | Uint8Array | ArrayBuffer) {
    const rr = new RecordReader(createScanner(input));
    for (;;) {
      const r = rr.read();
      if (!r) break;
      if (r.type === 'EOF') break;
      if (r.type !== 'SECTION') continue;
      const name = rStr(r, 2).trim().toUpperCase();
      if (name === 'HEADER') this.readHeader(r);
      else if (name === 'TABLES') this.readTables(rr);
      else if (name === 'BLOCKS') this.readBlocks(rr);
      else if (name === 'ENTITIES') this.readEntities(rr);
      else this.skipSection(rr);
    }
    if (!this.header.size && !this.seenEntities && !this.rawBlocks.size) throw new Error('This file does not look like a DXF drawing (no HEADER or ENTITIES section found).');
  }

  private skipSection(rr: RecordReader) {
    for (;;) {
      const r = rr.read();
      if (!r || r.type === 'ENDSEC' || r.type === 'EOF') return;
    }
  }

  private readHeader(r: DxfRecord) {
    let cur: DxfRecord | null = null;
    for (let i = 0; i < r.c.length; i++) {
      if (r.c[i] === 9) {
        cur = { type: String(r.v[i]).trim().toUpperCase(), c: [], v: [] };
        this.header.set(cur.type, cur);
      } else if (cur) {
        cur.c.push(r.c[i]);
        cur.v.push(r.v[i]);
      }
    }
  }

  hStr(name: string, code: number, def = ''): string {
    const h = this.header.get(name);
    return h ? rStr(h, code, def).trim() : def;
  }
  hNum(name: string, code: number): number | undefined {
    const h = this.header.get(name);
    if (!h || !rHas(h, code)) return undefined;
    return rNum(h, code, 0);
  }

  private readTables(rr: RecordReader) {
    for (;;) {
      const r = rr.read();
      if (!r || r.type === 'ENDSEC' || r.type === 'EOF') return;
      switch (r.type) {
        case 'LAYER':
          this.addLayerRec(r);
          break;
        case 'LTYPE':
          this.addLtypeRec(r);
          break;
        case 'STYLE':
          this.addStyleRec(r);
          break;
        case 'BLOCK_RECORD': {
          const x = pidXdata(r);
          if (x) this.blockMeta.set(rStr(r, 2).trim(), x);
          break;
        }
      }
    }
  }

  private addLayerRec(r: DxfRecord) {
    const name = rStr(r, 2).trim();
    if (!name) return;
    const flags = rInt(r, 70);
    const aci = rInt(r, 62, 7);
    const tc = rIdx(r, 420);
    let color = tc >= 0 ? trueColorToHex(vNum(r.v[tc])) : aciToColor(Math.abs(aci) || 7);
    if (tc < 0 && Math.abs(aci) === 7) color = 'FG';
    const lwRaw = rHas(r, 370) ? rInt(r, 370) : -3;
    const lineweight = lwRaw >= 0 ? lwRaw / 100 : 0.25;
    const ltName = rStr(r, 6, 'CONTINUOUS').trim() || 'CONTINUOUS';
    const layer: Layer = {
      name,
      color,
      linetype: ltName,
      lineweight,
      on: aci >= 0,
      frozen: (flags & 1) !== 0,
      locked: (flags & 4) !== 0,
      plot: rHas(r, 290) ? rInt(r, 290) !== 0 : name.toUpperCase() !== 'DEFPOINTS',
    };
    const x = pidXdata(r);
    if (x?.$desc) layer.description = x.$desc;
    if (!this.layers.has(name.toUpperCase())) this.layerOrder.push(name.toUpperCase());
    this.layers.set(name.toUpperCase(), layer);
  }

  private addLtypeRec(r: DxfRecord) {
    const name = rStr(r, 2).trim();
    const up = name.toUpperCase();
    if (!name || up === 'BYLAYER' || up === 'BYBLOCK') return;
    const description = rStr(r, 3).trim();
    const pattern = rAll(r, 49).map((x) => vNum(x));
    const builtin = DEFAULT_LINETYPES.find((l) => l.name === up);
    if (up === 'CONTINUOUS') return; // use the built-in continuous type
    // Our own ISA signal linetypes exported as plain patterns: keep the built-in symbol definitions.
    if (builtin?.marks && (description === builtin.description || this.isPidLinetype(r))) return;
    this.linetypes.set(up, { name: builtin ? builtin.name : name, description, pattern });
  }

  private isPidLinetype(r: DxfRecord): boolean {
    const i = rIdx(r, 1001);
    return i >= 0 && String(r.v[i]).trim() === PID_APPID;
  }

  private addStyleRec(r: DxfRecord) {
    const name = rStr(r, 2).trim();
    if (!name) return;
    if (rInt(r, 70) & 1) return; // shape file
    this.styles.set(name.toUpperCase(), {
      wf: rNum(r, 41, 1) || 1,
      oblique: rad(rNum(r, 50, 0)),
      font: mapFont(rStr(r, 3).trim()),
      height: rNum(r, 40, 0),
    });
  }

  private readBlocks(rr: RecordReader) {
    let rec = rr.read();
    while (rec && rec.type !== 'ENDSEC' && rec.type !== 'EOF') {
      if (rec.type !== 'BLOCK') {
        rec = rr.read();
        continue;
      }
      const name = rStr(rec, 2).trim() || rStr(rec, 3).trim();
      const base = pt(rec, 10, { x: 0, y: 0 })!;
      const flags = rInt(rec, 70);
      const recs: [DxfRecord, DxfRecord[]][] = [];
      const end = this.readEntityList(rr, new Set(['ENDBLK', 'ENDSEC', 'EOF']), (r, kids) => recs.push([r, kids]));
      const up = name.toUpperCase();
      // no spread: a layout can hold more records than a call takes arguments
      if (up === '*MODEL_SPACE' || up === '$MODEL_SPACE') for (const r of recs) this.blockModelRecs.push(r);
      else if (up === '*PAPER_SPACE' || up === '$PAPER_SPACE') for (const r of recs) this.blockPaperRecs.push(r);
      else if (/^\*PAPER_SPACE\d+$/.test(up)) {
        /* other layouts: not imported */
      } else if (name) {
        this.rawBlocks.set(name, { name, base, flags, recs });
        this.blockUpper.set(up, name);
      }
      rec = end && end.type === 'ENDBLK' ? rr.read() : end;
    }
    // Convert block definitions now that all names are known.
    for (const rb of this.rawBlocks.values()) this.convertBlock(rb);
  }

  private convertBlock(rb: RawBlock) {
    const def: BlockDef = { name: rb.name, base: rb.base, entities: [], attdefs: [] };
    const meta = this.blockMeta.get(rb.name);
    if (meta) {
      if (meta.$desc) def.description = meta.$desc;
      if (meta.$cat) def.category = meta.$cat;
      if (meta.$pid) {
        try {
          def.pid = JSON.parse(meta.$pid);
        } catch {
          /* ignore malformed metadata */
        }
      }
    }
    if (rb.flags & 4) {
      this.xrefs.add(rb.name);
      this.blocks.set(rb.name, def);
      return;
    }
    const sink: Sink = { list: def.entities as NewEntity[], where: 'block', attdefs: def.attdefs };
    // register first so nested/self references resolve
    this.blocks.set(rb.name, def);
    for (const [r, kids] of rb.recs) this.convert(r, kids, sink);
    if (rb.flags & 2 || def.attdefs.length) def.attdefs = def.attdefs.filter((a) => !!a.tag);
  }

  /** Read entity records (grouping POLYLINE/VERTEX and INSERT/ATTRIB sequences) until an end type. */
  private readEntityList(rr: RecordReader, endTypes: Set<string>, sink: (r: DxfRecord, kids: DxfRecord[]) => void): DxfRecord | null {
    let rec = rr.read();
    while (rec) {
      if (endTypes.has(rec.type)) return rec;
      if (rec.type === 'POLYLINE' || rec.type === 'INSERT') {
        const childType = rec.type === 'POLYLINE' ? 'VERTEX' : 'ATTRIB';
        const kids: DxfRecord[] = [];
        let k = rr.read();
        while (k && k.type === childType) {
          kids.push(k);
          k = rr.read();
        }
        sink(rec, kids);
        if (k && k.type === 'SEQEND') k = rr.read();
        rec = k;
        continue;
      }
      if (rec.type === 'SEQEND' || rec.type === 'VERTEX' || rec.type === 'ATTRIB') {
        rec = rr.read();
        continue;
      }
      sink(rec, []);
      rec = rr.read();
    }
    return null;
  }

  private readEntities(rr: RecordReader) {
    this.seenEntities = true;
    const mSink: Sink = { list: this.model, where: 'model' };
    const pSink: Sink = { list: this.paper, where: 'paper' };
    this.readEntityList(rr, new Set(['ENDSEC', 'EOF']), (r, kids) => {
      const paper = rInt(r, 67) === 1;
      if (paper && r.type === 'VIEWPORT') {
        this.viewports.push(r);
        return;
      }
      this.convert(r, kids, paper ? pSink : mSink);
    });
  }

  // ---------------------------------------------------------- resolution
  layerName(raw: string): string {
    const name = raw.trim() || '0';
    const up = name.toUpperCase();
    const l = this.layers.get(up);
    if (l) return l.name;
    if (up === '0') return '0';
    const nl = defaultLayer(name);
    this.layers.set(up, nl);
    this.layerOrder.push(up);
    return name;
  }

  linetypeName(raw: string): string | undefined {
    const up = raw.trim().toUpperCase();
    if (!up || up === 'BYLAYER') return undefined;
    if (up === 'BYBLOCK') return 'BYBLOCK';
    const lt = this.linetypes.get(up);
    if (lt) return lt.name;
    const b = DEFAULT_LINETYPES.find((x) => x.name === up);
    if (b) return b.name;
    return raw.trim();
  }

  blockName(raw: string): string | undefined {
    if (this.blocks.has(raw) || this.rawBlocks.has(raw)) return raw;
    return this.blockUpper.get(raw.toUpperCase());
  }

  style(r: DxfRecord): StyleInfo {
    return this.styles.get(rStr(r, 7, 'STANDARD').trim().toUpperCase()) ?? { wf: 1, oblique: 0, height: 0 };
  }

  /** Common entity properties. */
  props(r: DxfRecord): Partial<Entity> & { layer: string } {
    const p: Partial<Entity> & { layer: string } = { layer: this.layerName(rStr(r, 8, '0')) };
    const ci = rIdx(r, 62);
    const ti = rIdx(r, 420);
    const aci = ci >= 0 ? Math.trunc(vNum(r.v[ci])) : 256;
    if (aci === 0) p.color = 'BYBLOCK';
    else if (ti >= 0) p.color = trueColorToHex(vNum(r.v[ti]));
    else if (aci !== 256 && aci !== 257) p.color = Math.abs(aci) === 7 ? 'FG' : aciToColor(Math.abs(aci));
    const li = rIdx(r, 6);
    if (li >= 0) {
      const lt = this.linetypeName(String(r.v[li]));
      if (lt) p.linetype = lt;
    }
    const wi = rIdx(r, 370);
    if (wi >= 0) {
      const w = Math.trunc(vNum(r.v[wi]));
      if (w === -2) p.lineweight = -2;
      else if (w === -3) p.lineweight = 0.25;
      else if (w >= 0) p.lineweight = w / 100;
    }
    const si = rIdx(r, 48);
    if (si >= 0) {
      const s = vNum(r.v[si], 1);
      if (s > 0 && Math.abs(s - 1) > 1e-9) p.ltscale = s;
    }
    const x = pidXdata(r);
    if (x) {
      const data: Record<string, string> = {};
      for (const [k, val] of Object.entries(x)) if (!k.startsWith('$')) data[k] = val;
      if (Object.keys(data).length) p.data = data;
    }
    return p;
  }

  private push(sink: Sink, e: NewEntity, type: string) {
    sink.list.push(e);
    this.countImp(sink, type);
  }

  private skip(sink: Sink, type: string) {
    this.countSkip(sink, type);
  }

  private countImp(sink: Sink, type: string) {
    if (sink.where !== 'block') inc(this.counts[sink.where].imported, type);
  }

  /** Count a skipped object; returns the new count for its type. */
  private countSkip(sink: Sink, type: string): number {
    if (sink.where === 'block') return 0;
    const m = this.counts[sink.where].skipped;
    inc(m, type);
    return m[type];
  }

  // ---------------------------------------------------------- entity conversion
  convert(r: DxfRecord, kids: DxfRecord[], sink: Sink) {
    const type = r.type.toUpperCase();
    if (rInt(r, 60) === 1) {
      this.skip(sink, 'invisible');
      return;
    }
    const x = pidXdata(r);
    if (x?.$gen) return; // helper geometry generated by our own exporter (arrowheads, marks)
    try {
      this.convertInner(type, r, kids, sink, x);
    } catch (err) {
      this.skip(sink, type);
      if (this.warnings.length < 50) this.warnings.push(`${type}: ${(err as Error).message}`);
    }
  }

  private convertInner(type: string, r: DxfRecord, kids: DxfRecord[], sink: Sink, x: Record<string, string> | null) {
    const base = this.props(r);
    const ocs = recOcs(r);
    const fin = (e: NewEntity, ocsApply = true): NewEntity => (ocsApply && ocs ? transformEntity(e, ocs) : e);
    switch (type) {
      case 'LINE': {
        const p1 = pt(r, 10, { x: 0, y: 0 })!;
        const p2 = pt(r, 11, { x: 0, y: 0 })!;
        this.push(sink, { ...base, type: 'line', p1, p2 } as NewEntity, type);
        return;
      }
      case 'POINT': {
        this.push(sink, { ...base, type: 'point', p: pt(r, 10, { x: 0, y: 0 })! } as NewEntity, type);
        return;
      }
      case 'CIRCLE': {
        const rr = rNum(r, 40);
        if (!(rr > 0)) return this.skip(sink, type);
        this.push(sink, fin({ ...base, type: 'circle', c: pt(r, 10)!, r: rr } as NewEntity), type);
        return;
      }
      case 'ARC': {
        const rr = rNum(r, 40);
        if (!(rr > 0)) return this.skip(sink, type);
        this.push(sink, fin({ ...base, type: 'arc', c: pt(r, 10)!, r: rr, a0: rad(rNum(r, 50)), a1: rad(rNum(r, 51)) } as NewEntity), type);
        return;
      }
      case 'ELLIPSE':
        return this.ellipse(r, base, sink);
      case 'LWPOLYLINE':
        return this.lwpolyline(r, base, ocs, sink, x);
      case 'POLYLINE':
        return this.polyline(r, kids, base, ocs, sink, x);
      case 'SPLINE':
        return this.spline(r, base, sink);
      case 'TEXT':
        return this.text(r, base, ocs, sink, type);
      case 'ATTDEF':
        return this.attdef(r, base, ocs, sink);
      case 'MTEXT':
        return this.mtext(r, base, sink);
      case 'INSERT':
        return this.insert(r, kids, base, ocs, sink);
      case 'HATCH':
        return this.hatch(r, base, ocs, sink);
      case 'SOLID':
      case 'TRACE': {
        const p = [pt(r, 10)!, pt(r, 11)!, pt(r, 13) ?? pt(r, 12)!, pt(r, 12)!];
        const loop = dedupe([p[0], p[1], p[2], p[3]]);
        if (loop.length < 3) return this.skip(sink, type);
        this.push(sink, fin({ ...base, type: 'hatch', loops: [loop], pattern: 'SOLID' } as NewEntity), type);
        return;
      }
      case '3DFACE': {
        const p = [pt(r, 10)!, pt(r, 11)!, pt(r, 12)!, pt(r, 13) ?? pt(r, 12)!];
        const flags = rInt(r, 70);
        if (!flags) {
          const loop = dedupe(p);
          if (loop.length > 1 && dist(loop[0], loop[loop.length - 1]) < 1e-9) loop.pop();
          this.push(sink, { ...base, type: 'polyline', pts: loop, closed: true } as NewEntity, type);
        } else {
          for (let i = 0; i < 4; i++) if (!(flags & (1 << i))) this.push(sink, { ...base, type: 'line', p1: p[i], p2: p[(i + 1) % 4] } as NewEntity, type);
        }
        return;
      }
      case 'DIMENSION':
      case 'ARC_DIMENSION':
      case 'LARGE_RADIAL_DIMENSION':
        return this.dimension(r, base, sink, type);
      case 'LEADER': {
        const xs = rAll(r, 10);
        const ys = rAll(r, 20);
        const pts: Vec2[] = xs.map((xv, i) => ({ x: vNum(xv), y: vNum(ys[i]) }));
        if (pts.length < 2) return this.skip(sink, type);
        const arrow = rInt(r, 71, 1) === 1;
        this.push(sink, { ...base, type: 'polyline', pts, closed: false, arrows: arrow ? { start: true } : undefined } as NewEntity, type);
        return;
      }
      case 'MULTILEADER':
      case 'MLEADER':
        return this.mleader(r, base, sink, type);
      case 'WIPEOUT':
        return this.wipeout(r, base, sink, type);
      case 'XLINE':
      case 'RAY': {
        const p = pt(r, 10, { x: 0, y: 0 })!;
        const d = pt(r, 11, { x: 1, y: 0 })!;
        if (Math.hypot(d.x, d.y) < 1e-12) return this.skip(sink, type);
        this.deferred.push({ sink, kind: type === 'XLINE' ? 'xline' : 'ray', p, d, props: base, index: sink.list.length });
        sink.list.push(null as any); // placeholder keeps draw order
        this.countImp(sink, type);
        return;
      }
      case 'MLINE':
        return this.mline(r, base, sink, type);
      case 'ACAD_TABLE': {
        const bn = this.blockName(rStr(r, 2).trim());
        if (!bn) return this.skip(sink, type);
        const p = pt(r, 10, { x: 0, y: 0 })!;
        const d = pt(r, 11, { x: 1, y: 0 })!;
        this.push(sink, fin({ ...base, type: 'insert', block: bn, p, sx: 1, sy: 1, rot: Math.atan2(d.y, d.x), attribs: [] } as NewEntity), type);
        return;
      }
      case 'VIEWPORT':
        return;
      default:
        if (this.countSkip(sink, type) === 1 && !SKIP_TYPES.has(type) && sink.where === 'model') this.warnings.push(`Unsupported entity type ${type} skipped.`);
    }
  }

  private ellipse(r: DxfRecord, base: Partial<Entity>, sink: Sink) {
    const c = pt(r, 10, { x: 0, y: 0 })!;
    const m = pt(r, 11, { x: 1, y: 0 })!;
    const ratio = rNum(r, 40, 1);
    const rx = Math.hypot(m.x, m.y);
    if (!(rx > 0) || !(ratio > 0)) return this.skip(sink, 'ELLIPSE');
    let a0 = rNum(r, 41, 0);
    let a1 = rNum(r, 42, TAU);
    const rot = Math.atan2(m.y, m.x);
    const nz = rNum(r, 230, 1);
    if (nz < 0) {
      const t0 = -a1;
      const t1 = -a0;
      a0 = t0;
      a1 = t1;
    }
    const full = Math.abs(Math.abs(a1 - a0) - TAU) < 1e-6 || Math.abs(a1 - a0) < 1e-9;
    if (full) {
      a0 = 0;
      a1 = TAU;
    } else {
      a0 = ((a0 % TAU) + TAU) % TAU;
      a1 = ((a1 % TAU) + TAU) % TAU;
    }
    this.push(sink, { ...base, type: 'ellipse', c, rx, ry: rx * ratio, rot, a0, a1 } as NewEntity, 'ELLIPSE');
  }

  /** Emit a polyline; tapered / varying width segments become filled hatches (arrowheads). */
  private emitPoly(sink: Sink, base: Partial<Entity>, pts: Vec2[], bulges: number[], closed: boolean, sw: number[], ew: number[], ocs: Mat | null, type: string, x: Record<string, string> | null) {
    if (pts.length < 2) {
      if (pts.length === 1) this.push(sink, { ...base, type: 'point', p: pts[0] } as NewEntity, type);
      else this.skip(sink, type);
      return;
    }
    const n = pts.length;
    const segs = closed ? n : n - 1;
    let constant = true;
    const w0 = sw[0] ?? 0;
    for (let i = 0; i < segs; i++) if (Math.abs((sw[i] ?? 0) - w0) > 1e-12 || Math.abs((ew[i] ?? 0) - w0) > 1e-12) constant = false;
    const hasBulge = bulges.some((b) => Math.abs(b) > 1e-12);
    const e: any = { ...base, type: 'polyline', pts, closed };
    if (hasBulge) e.bulges = bulges.slice(0, n).map((b) => b || 0);
    if (constant && w0 > 0) e.width = w0;
    if (x?.$arrows) {
      const a = x.$arrows.split(',');
      e.arrows = { start: a.includes('start') || undefined, end: a.includes('end') || undefined, mid: a.includes('mid') || undefined };
      if (x.$arrowsize) e.arrows.size = parseFloat(x.$arrowsize);
    }
    if (x?.$cloud === '1') e.cloud = true;
    const out = ocs ? transformEntity(e as NewEntity, ocs) : (e as NewEntity);
    this.push(sink, out, type);
    if (!constant) {
      // filled outline for each segment with width
      for (let i = 0; i < segs; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % n];
        const s = sw[i] ?? 0;
        const t = ew[i] ?? 0;
        if (s <= 0 && t <= 0) continue;
        const bu = bulges[i] ?? 0;
        const path = Math.abs(bu) > 1e-12 ? bulgePoints(a, b, bu) : [a, b];
        const left: Vec2[] = [];
        const right: Vec2[] = [];
        let total = 0;
        const lens = [0];
        for (let j = 1; j < path.length; j++) lens.push((total += dist(path[j - 1], path[j])));
        for (let j = 0; j < path.length; j++) {
          const p0 = path[Math.max(0, j - 1)];
          const p1 = path[Math.min(path.length - 1, j + 1)];
          const dx = p1.x - p0.x;
          const dy = p1.y - p0.y;
          const l = Math.hypot(dx, dy) || 1;
          const w = (s + ((t - s) * lens[j]) / (total || 1)) / 2;
          left.push({ x: path[j].x - (dy / l) * w, y: path[j].y + (dx / l) * w });
          right.push({ x: path[j].x + (dy / l) * w, y: path[j].y - (dx / l) * w });
        }
        const loop = dedupe([...left, ...right.reverse()]);
        if (loop.length < 3) continue;
        const h: NewEntity = { ...(base as any), type: 'hatch', loops: [loop], pattern: 'SOLID' };
        delete (h as any).data;
        sink.list.push(ocs ? transformEntity(h, ocs) : h);
      }
    }
  }

  private lwpolyline(r: DxfRecord, base: Partial<Entity>, ocs: Mat | null, sink: Sink, x: Record<string, string> | null) {
    const flags = rInt(r, 70);
    const cw = rNum(r, 43, 0);
    const pts: Vec2[] = [];
    const bulges: number[] = [];
    const sw: number[] = [];
    const ew: number[] = [];
    let anyWidth = false;
    for (let i = 0; i < r.c.length; i++) {
      const c = r.c[i];
      if (c === 10) {
        pts.push({ x: vNum(r.v[i]), y: r.c[i + 1] === 20 ? vNum(r.v[i + 1]) : 0 });
        bulges.push(0);
        sw.push(cw);
        ew.push(cw);
      } else if (pts.length) {
        const k = pts.length - 1;
        if (c === 42) bulges[k] = vNum(r.v[i]);
        else if (c === 40) {
          sw[k] = vNum(r.v[i]);
          anyWidth = true;
        } else if (c === 41) {
          ew[k] = vNum(r.v[i]);
          anyWidth = true;
        }
      }
    }
    void anyWidth;
    const elev = rNum(r, 38, 0);
    void elev;
    this.emitPoly(sink, base, pts, bulges, (flags & 1) !== 0, sw, ew, ocs, 'LWPOLYLINE', x);
  }

  private polyline(r: DxfRecord, kids: DxfRecord[], base: Partial<Entity>, ocs: Mat | null, sink: Sink, x: Record<string, string> | null) {
    const flags = rInt(r, 70);
    const type = 'POLYLINE';
    if (flags & 64) {
      // polyface mesh: draw visible face edges
      const verts: Vec2[] = [];
      const edges = new Set<string>();
      for (const k of kids) {
        const vf = rInt(k, 70);
        if (vf & 64) verts.push(pt(k, 10, { x: 0, y: 0 })!);
        else if (vf & 128) {
          const idx = [71, 72, 73, 74].map((c) => rInt(k, c, 0)).filter((i) => i !== 0);
          for (let i = 0; i < idx.length; i++) {
            const a = idx[i];
            const b = idx[(i + 1) % idx.length];
            if (a < 0) continue;
            const ia = Math.abs(a) - 1;
            const ib = Math.abs(b) - 1;
            const key = ia < ib ? ia + '_' + ib : ib + '_' + ia;
            if (edges.has(key) || !verts[ia] || !verts[ib]) continue;
            edges.add(key);
            sink.list.push({ ...(base as any), type: 'line', p1: verts[ia], p2: verts[ib] });
          }
        }
      }
      this.countImp(sink, 'POLYFACE');
      return;
    }
    if (flags & 16) {
      // polygon mesh M x N
      const m = Math.max(1, rInt(r, 71, 1));
      const n = Math.max(1, rInt(r, 72, 1));
      const verts = kids.map((k) => pt(k, 10, { x: 0, y: 0 })!);
      for (let i = 0; i < m; i++) {
        const row = verts.slice(i * n, i * n + n);
        if (row.length > 1) sink.list.push({ ...(base as any), type: 'polyline', pts: row, closed: (flags & 32) !== 0 });
      }
      for (let j = 0; j < n; j++) {
        const col: Vec2[] = [];
        for (let i = 0; i < m; i++) if (verts[i * n + j]) col.push(verts[i * n + j]);
        if (col.length > 1) sink.list.push({ ...(base as any), type: 'polyline', pts: col, closed: (flags & 1) !== 0 });
      }
      this.countImp(sink, 'POLYMESH');
      return;
    }
    const is3d = (flags & 8) !== 0;
    const dsw = rNum(r, 40, 0);
    const dew = rNum(r, 41, 0);
    const pts: Vec2[] = [];
    const bulges: number[] = [];
    const sw: number[] = [];
    const ew: number[] = [];
    const splineFit = (flags & 4) !== 0;
    for (const k of kids) {
      const vf = rInt(k, 70);
      if (splineFit && vf & 16) continue; // spline frame control point
      if (!splineFit && vf & 8 && !(flags & 2)) {
        /* spline vertex without spline-fit flag: keep */
      }
      pts.push(pt(k, 10, { x: 0, y: 0 })!);
      bulges.push(is3d ? 0 : rNum(k, 42, 0));
      sw.push(rHas(k, 40) ? rNum(k, 40) : dsw);
      ew.push(rHas(k, 41) ? rNum(k, 41) : dew);
    }
    this.emitPoly(sink, base, pts, bulges, (flags & 1) !== 0, sw, ew, is3d ? null : ocs, type, x);
  }

  private spline(r: DxfRecord, base: Partial<Entity>, sink: Sink) {
    const flags = rInt(r, 70);
    const degree = rInt(r, 71, 3);
    const knots = rAll(r, 40).map((v) => vNum(v));
    const weights = rAll(r, 41).map((v) => vNum(v));
    const cx = rAll(r, 10);
    const cy = rAll(r, 20);
    const ctrl = cx.map((v, i) => ({ x: vNum(v), y: vNum(cy[i]) }));
    const fx = rAll(r, 11);
    const fy = rAll(r, 21);
    const fit = fx.map((v, i) => ({ x: vNum(v), y: vNum(fy[i]) }));
    const closed = (flags & 1) !== 0;
    let pts: Vec2[];
    if (ctrl.length >= 2) pts = evalBSpline(degree, knots, ctrl, flags & 4 ? weights : undefined, Math.max(6, Math.min(24, Math.ceil(400 / ctrl.length))));
    else if (fit.length >= 2) pts = catmullRom(fit, closed);
    else return this.skip(sink, 'SPLINE');
    pts = dedupe(pts);
    let isClosed = false;
    if (pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < 1e-9) {
      pts.pop();
      isClosed = true;
    }
    if (pts.length < 2) return this.skip(sink, 'SPLINE');
    this.push(sink, { ...base, type: 'polyline', pts, closed: isClosed } as NewEntity, 'SPLINE');
  }

  /** TEXT-like placement (TEXT / ATTRIB / ATTDEF). vCode = 73 for TEXT, 74 for ATTRIB/ATTDEF. */
  private placeText(r: DxfRecord, vCode: number): Placed | null {
    const st = this.style(r);
    const text = decodeDxfText(rStr(r, 1));
    let height = rNum(r, 40, 0) || st.height || 2.5;
    let rot = rad(rNum(r, 50, 0));
    let wf = rHas(r, 41) ? rNum(r, 41, 1) || 1 : st.wf;
    const oblique = rHas(r, 51) ? rad(rNum(r, 51, 0)) : st.oblique;
    const h72 = rInt(r, 72, 0);
    const v = rInt(r, vCode, 0);
    const p10 = pt(r, 10, { x: 0, y: 0 })!;
    const p11 = pt(r, 11);
    let p = p10;
    let align: HAlign = 'left';
    let valign: VAlign = 'baseline';
    if ((h72 === 3 || h72 === 5) && p11 && dist(p10, p11) > 1e-9) {
      rot = Math.atan2(p11.y - p10.y, p11.x - p10.x);
      const d = dist(p10, p11);
      const w = textWidth(text, height, st.font, wf);
      if (w > 0) {
        if (h72 === 5) wf *= d / w;
        else height *= d / w;
      }
    } else if (h72 !== 0 || v !== 0) {
      p = p11 ?? p10;
      align = h72 === 1 || h72 === 4 ? 'center' : h72 === 2 ? 'right' : 'left';
      valign = h72 === 4 ? 'middle' : v === 1 ? 'bottom' : v === 2 ? 'middle' : v === 3 ? 'top' : 'baseline';
    }
    return { p, rot, height, align, valign, wf, oblique, font: st.font, text };
  }

  private text(r: DxfRecord, base: Partial<Entity>, ocs: Mat | null, sink: Sink, type: string) {
    const t = this.placeText(r, 73);
    if (!t || !t.text.trim()) return this.skip(sink, 'TEXT (empty)');
    const e: any = { ...base, type: 'text', p: t.p, text: t.text, height: t.height, rot: t.rot, align: t.align, valign: t.valign };
    if (Math.abs(t.wf - 1) > 1e-9) e.widthFactor = t.wf;
    if (Math.abs(t.oblique) > 1e-9) e.oblique = t.oblique;
    if (t.font) e.font = t.font;
    const out = ocs ? transformEntity(e as NewEntity, ocs) : (e as NewEntity);
    if (sink.where !== 'block') this.textHeights.push(t.height);
    this.push(sink, out, type);
  }

  private attdef(r: DxfRecord, base: Partial<Entity>, ocs: Mat | null, sink: Sink) {
    const t = this.placeText(r, 74);
    if (!t) return;
    const tag = rStr(r, 2).trim();
    const flags = rInt(r, 70);
    let p = t.p;
    let rot = t.rot;
    let height = t.height;
    if (ocs) {
      p = matApply(ocs, p);
      const d = matApplyVec(ocs, { x: Math.cos(rot), y: Math.sin(rot) });
      rot = Math.atan2(d.y, d.x);
      height *= matScaleFactor(ocs);
    }
    if (sink.where === 'block' && sink.attdefs && !(flags & 2)) {
      sink.attdefs.push({
        tag,
        prompt: decodeDxfText(rStr(r, 3)),
        value: t.text,
        p,
        height,
        rot,
        align: t.align,
        valign: t.valign,
        invisible: (flags & 1) !== 0 || undefined,
      });
      return;
    }
    // constant attribute (always displayed) or ATTDEF outside a block (AutoCAD shows the tag)
    const text = sink.where === 'block' ? t.text : tag;
    if (!text || (flags & 1 && sink.where === 'block')) return;
    const e: any = { ...base, type: 'text', p, text, height, rot, align: t.align, valign: t.valign };
    if (Math.abs(t.wf - 1) > 1e-9) e.widthFactor = t.wf;
    this.push(sink, e as NewEntity, 'ATTDEF');
  }

  private mtext(r: DxfRecord, base: Partial<Entity>, sink: Sink) {
    const st = this.style(r);
    const raw = rAll(r, 3).map(String).join('') + rStr(r, 1);
    const text = mtextToPlain(raw);
    if (!text.trim()) return this.skip(sink, 'MTEXT (empty)');
    const p = pt(r, 10, { x: 0, y: 0 })!;
    const height = rNum(r, 40, 0) || st.height || 2.5;
    let rot = 0;
    const d = pt(r, 11);
    if (d && Math.hypot(d.x, d.y) > 1e-12) rot = Math.atan2(d.y, d.x);
    else rot = rad(rNum(r, 50, 0));
    const ocs = recOcs(r);
    if (ocs && !d) {
      const v = matApplyVec(ocs, { x: Math.cos(rot), y: Math.sin(rot) });
      rot = Math.atan2(v.y, v.x);
    }
    const attach = Math.min(9, Math.max(1, rInt(r, 71, 1)));
    const width = Math.max(0, rNum(r, 41, 0));
    const e: any = { ...base, type: 'mtext', p, text, height, rot, width, attach };
    const ls = rNum(r, 44, 1);
    if (ls > 0 && Math.abs(ls - 1) > 1e-6) e.lineSpacing = ls;
    if (st.font) e.font = st.font;
    // background mask
    const bg = rInt(r, 90, 0);
    if (bg & 3) {
      const lines = text.split('\n');
      const lh = height * (5 / 3) * (e.lineSpacing ?? 1);
      const w = width > 0 ? width : Math.max(...lines.map((l) => textWidth(l, height, st.font)));
      const hTot = height + (lines.length - 1) * lh + height * 0.35;
      const margin = (Math.max(1, rNum(r, 45, 1.5)) - 1) * height;
      const col = (attach - 1) % 3;
      const row = Math.floor((attach - 1) / 3);
      const x0 = col === 0 ? 0 : col === 1 ? -w / 2 : -w;
      const yTop = row === 0 ? 0 : row === 1 ? hTot / 2 : hTot;
      const local = [
        { x: x0 - margin, y: yTop - hTot - margin },
        { x: x0 + w + margin, y: yTop - hTot - margin },
        { x: x0 + w + margin, y: yTop + margin },
        { x: x0 - margin, y: yTop + margin },
      ];
      const c = Math.cos(rot);
      const s = Math.sin(rot);
      const loop = local.map((q) => ({ x: p.x + q.x * c - q.y * s, y: p.y + q.x * s + q.y * c }));
      const bgProps: any = { layer: base.layer };
      if (bg & 2 || !rHas(r, 63)) sink.list.push({ ...bgProps, type: 'wipeout', pts: loop, frame: false });
      else {
        const ti = rIdx(r, 421);
        const color = ti >= 0 ? trueColorToHex(vNum(r.v[ti])) : aciToColor(rInt(r, 63, 7));
        sink.list.push({ ...bgProps, type: 'hatch', loops: [loop], pattern: 'SOLID', color });
      }
    }
    if (sink.where !== 'block') this.textHeights.push(height);
    this.push(sink, e as NewEntity, 'MTEXT');
  }

  private insert(r: DxfRecord, kids: DxfRecord[], base: Partial<Entity>, ocs: Mat | null, sink: Sink) {
    const rawName = rStr(r, 2).trim();
    const name = this.blockName(rawName) ?? rawName;
    if (!this.blocks.has(name) && !this.rawBlocks.has(name)) {
      if (!this.missingBlocks.has(name)) {
        this.missingBlocks.add(name);
        this.warnings.push(`Block "${name}" is not defined in the file.`);
      }
    } else if (this.xrefs.has(name) && !this.missingBlocks.has(name)) {
      this.missingBlocks.add(name);
      this.warnings.push(`External reference "${name}" is not loaded (xref content is not in this file).`);
    }
    const p = pt(r, 10, { x: 0, y: 0 })!;
    const sx = rNum(r, 41, 1);
    const sy = rNum(r, 42, 1);
    if (sx === 0 || sy === 0) return this.skip(sink, 'INSERT (zero scale)');
    const rot = rad(rNum(r, 50, 0));
    const cols = Math.max(1, rInt(r, 70, 1));
    const rows = Math.max(1, rInt(r, 71, 1));
    const cs = rNum(r, 44, 0);
    const rs = rNum(r, 45, 0);
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const type = cols * rows > 1 ? 'MINSERT' : 'INSERT';
    for (let i = 0; i < rows; i++) {
      for (let j = 0; j < cols; j++) {
        const dx = j * cs;
        const dy = i * rs;
        const q = { x: p.x + dx * c - dy * s, y: p.y + dx * s + dy * c };
        let ins = { ...base, type: 'insert', block: name, p: q, sx, sy, rot, attribs: [] } as unknown as InsertEnt;
        if (ocs) ins = transformEntity(ins, ocs);
        if (i === 0 && j === 0 && kids.length) this.attachAttribs(ins, kids);
        this.push(sink, ins as unknown as NewEntity, type);
      }
    }
  }

  private attachAttribs(ins: InsertEnt, kids: DxfRecord[]) {
    const def = this.blocks.get(ins.block);
    const baseRaw = this.rawBlocks.get(ins.block)?.base;
    const bp = def?.base ?? baseRaw;
    if (!bp) {
      this.pendingAttribs.push({ ins, attribs: kids.map((rec) => ({ rec })) });
      return;
    }
    this.resolveAttribs(ins, kids, bp);
  }

  private resolveAttribs(ins: InsertEnt, kids: DxfRecord[], bp: Vec2) {
    const M = matInsert(ins.p, ins.sx, ins.sy, ins.rot, bp);
    const inv = matInvert(M);
    const sf = matScaleFactor(M) || 1;
    for (const k of kids) {
      if (rInt(k, 60) === 1) continue;
      const t = this.placeText(k, 74);
      if (!t) continue;
      const ocs = recOcs(k);
      let p = t.p;
      let dir = { x: Math.cos(t.rot), y: Math.sin(t.rot) };
      let h = t.height;
      if (ocs) {
        p = matApply(ocs, p);
        dir = matApplyVec(ocs, dir);
        h *= matScaleFactor(ocs);
      }
      const lp = matApply(inv, p);
      const ld = matApplyVec(inv, dir);
      const flags = rInt(k, 70);
      const at: AttribVal = {
        tag: rStr(k, 2).trim(),
        value: t.text,
        p: lp,
        height: h / sf,
        rot: Math.atan2(ld.y, ld.x),
        align: t.align,
        valign: t.valign,
      };
      if (flags & 1) at.invisible = true;
      if (Math.abs(t.wf - 1) > 1e-9) at.widthFactor = t.wf;
      ins.attribs.push(at);
      this.textHeights.push(h);
    }
  }

  private hatch(r: DxfRecord, base: Partial<Entity>, ocs: Mat | null, sink: Sink) {
    const cur = new Cursor(r);
    const ia = rIdx(r, 100) >= 0 ? r.v.findIndex((v, i) => r.c[i] === 100 && String(v).trim() === 'AcDbHatch') : -1;
    if (ia >= 0) cur.i = ia + 1;
    const pattern = String(cur.seek(2) ?? 'SOLID').trim() || 'SOLID';
    const solid = cur.num(70, 0) === 1;
    const nLoops = cur.num(91, 0);
    const loops: Vec2[][] = [];
    const LOOP_STOP = new Set([92, 75, 76]);
    for (let k = 0; k < nLoops; k++) {
      const flags = vNum(cur.seek(92));
      if (cur.end) break;
      let pts: Vec2[] = [];
      if (flags & 2) {
        const hasBulge = vNum(cur.seek(72, LOOP_STOP)) !== 0;
        const closed = cur.num(73, 1, LOOP_STOP) !== 0;
        void closed;
        const n = cur.num(93, 0, LOOP_STOP);
        const vs: Vec2[] = [];
        const bs: number[] = [];
        for (let j = 0; j < n; j++) {
          vs.push(cur.pt(10, LOOP_STOP));
          const b = hasBulge ? cur.opt(42) : undefined;
          bs.push(b === undefined ? 0 : vNum(b));
        }
        for (let j = 0; j < vs.length; j++) {
          const a = vs[j];
          const b = vs[(j + 1) % vs.length];
          if (Math.abs(bs[j]) > 1e-12) {
            const arc = bulgePoints(a, b, bs[j]);
            arc.pop();
            pts.push(...arc);
          } else pts.push(a);
        }
      } else {
        const n = cur.num(93, 0, LOOP_STOP);
        for (let j = 0; j < n; j++) {
          const et = cur.num(72, 0, LOOP_STOP);
          let seg: Vec2[] = [];
          if (et === 1) {
            seg = [cur.pt(10, LOOP_STOP), cur.pt(11, LOOP_STOP)];
          } else if (et === 2) {
            const c = cur.pt(10, LOOP_STOP);
            const rr = cur.num(40, 0, LOOP_STOP);
            const s = cur.num(50, 0, LOOP_STOP);
            const e = cur.num(51, 360, LOOP_STOP);
            const ccw = cur.opt(73);
            const isCcw = ccw === undefined ? true : vNum(ccw) !== 0;
            let sweep = normDeg(e - s);
            if (sweep < 1e-9 || Math.abs(e - s) >= 360 - 1e-9) sweep = 360;
            seg = isCcw ? arcPts(c, rr, rad(s), rad(sweep)) : arcPts(c, rr, rad(-s), -rad(sweep));
          } else if (et === 3) {
            const c = cur.pt(10, LOOP_STOP);
            const m = cur.pt(11, LOOP_STOP);
            const ratio = cur.num(40, 1, LOOP_STOP);
            const s = cur.num(50, 0, LOOP_STOP);
            const e = cur.num(51, 360, LOOP_STOP);
            const ccw = cur.opt(73);
            const isCcw = ccw === undefined ? true : vNum(ccw) !== 0;
            let sweep = normDeg(e - s);
            if (sweep < 1e-9 || Math.abs(e - s) >= 360 - 1e-9) sweep = 360;
            seg = isCcw ? ellipsePts(c, m, ratio, rad(s), rad(sweep)) : ellipsePts(c, m, ratio, rad(-s), -rad(sweep));
          } else if (et === 4) {
            const degree = cur.num(94, 3, LOOP_STOP);
            const rational = vNum(cur.seek(73, LOOP_STOP)) !== 0;
            cur.opt(74);
            const nk = cur.num(95, 0, LOOP_STOP);
            const nc = cur.num(96, 0, LOOP_STOP);
            const knots: number[] = [];
            for (let q = 0; q < nk; q++) knots.push(cur.num(40, 0, LOOP_STOP));
            const ctrl: Vec2[] = [];
            const w: number[] = [];
            for (let q = 0; q < nc; q++) {
              ctrl.push(cur.pt(10, LOOP_STOP));
              if (rational) {
                const wv = cur.opt(42);
                w.push(wv === undefined ? 1 : vNum(wv, 1));
              }
            }
            let nf = 0;
            if (cur.code === 97) nf = vNum(cur.opt(97));
            const fit: Vec2[] = [];
            for (let q = 0; q < nf; q++) fit.push(cur.pt(11, LOOP_STOP));
            if (nf > 0) {
              if (cur.code === 12) cur.pt(12, LOOP_STOP);
              if (cur.code === 13) cur.pt(13, LOOP_STOP);
            }
            seg = ctrl.length >= 2 ? evalBSpline(degree, knots, ctrl, rational ? w : undefined) : catmullRom(fit);
          } else {
            continue;
          }
          if (!seg.length) continue;
          const last = pts[pts.length - 1];
          if (last && seg.length > 1) {
            const dFirst = dist(last, seg[0]);
            const dLast = dist(last, seg[seg.length - 1]);
            if (dLast < dFirst * 0.5 && dLast < 1e-6 + dFirst) seg = seg.reverse();
          }
          if (last && dist(last, seg[0]) < 1e-9) seg = seg.slice(1);
          pts.push(...seg);
        }
      }
      // source boundary objects
      if (cur.code === 97) {
        const ns = vNum(cur.opt(97));
        for (let q = 0; q < ns && r.c[cur.i] === 330; q++) cur.i++;
      }
      pts = dedupe(pts);
      if (pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < 1e-9) pts.pop();
      if (pts.length >= 3) loops.push(pts);
    }
    if (!loops.length) return this.skip(sink, 'HATCH (no boundary)');
    // pattern properties
    let angle = 0;
    let dxfScale = 1;
    let spacing = 0;
    if (!solid) {
      const ai = cur.seek(52);
      if (ai !== undefined) angle = rad(vNum(ai));
      dxfScale = cur.num(41, 1) || 1;
      const nDef = cur.num(78, 0);
      if (nDef > 0) {
        const la = rad(cur.num(53, 0));
        cur.num(43, 0);
        cur.num(44, 0);
        const ox = cur.num(45, 0);
        const oy = cur.num(46, 0);
        // perpendicular distance between successive pattern lines
        spacing = Math.abs(-Math.sin(la) * ox + Math.cos(la) * oy);
      }
    }
    const isGradient = rInt(r, 450, 0) === 1;
    const e: any = { ...base, type: 'hatch', loops, pattern: solid || isGradient ? 'SOLID' : pattern.toUpperCase() };
    if (!solid && !isGradient) {
      if (Math.abs(angle) > 1e-12) e.patternAngle = angle;
      e.patternScale = dxfScale;
    }
    if (isGradient && !e.color) {
      const gi = rIdx(r, 421);
      if (gi >= 0) e.color = trueColorToHex(vNum(r.v[gi]));
    }
    const out = (ocs ? transformEntity(e as NewEntity, ocs) : e) as HatchEnt;
    if (!solid && !isGradient) this.hatchFix.push({ e: out, spacing: spacing * (ocs ? matScaleFactor(ocs) : 1), dxfScale });
    this.push(sink, out as unknown as NewEntity, 'HATCH');
  }

  private dimension(r: DxfRecord, base: Partial<Entity>, sink: Sink, type: string) {
    const x = pidXdata(r);
    if (x?.$kind === 'aligned' || x?.$kind === 'horizontal' || x?.$kind === 'vertical') {
      // dimension written by P&ID Studio: rebuild the native (associative-looking) dimension
      const e: any = { ...base, type: 'dimension', kind: x.$kind, p1: pt(r, 13, { x: 0, y: 0 })!, p2: pt(r, 14, { x: 0, y: 0 })!, pos: pt(r, 10, { x: 0, y: 0 })! };
      if (x.$text !== undefined) e.text = x.$text;
      if (x.$th) e.textHeight = parseFloat(x.$th);
      if (x.$as) e.arrowSize = parseFloat(x.$as);
      this.push(sink, e as NewEntity, type);
      return;
    }
    const bn = this.blockName(rStr(r, 2).trim());
    if (bn && this.blocks.has(bn) && (this.blocks.get(bn)!.entities.length || this.rawBlocks.get(bn)?.recs.length)) {
      const p = pt(r, 12, { x: 0, y: 0 })!;
      this.push(sink, { ...base, type: 'insert', block: bn, p, sx: 1, sy: 1, rot: 0, attribs: [] } as NewEntity, type);
      return;
    }
    const dt = rInt(r, 70) & 7;
    if (dt === 0 || dt === 1) {
      const p1 = pt(r, 13, { x: 0, y: 0 })!;
      const p2 = pt(r, 14, { x: 0, y: 0 })!;
      const pos = pt(r, 10, { x: 0, y: 0 })!;
      let kind: 'aligned' | 'horizontal' | 'vertical' = 'aligned';
      if (dt === 0) {
        const a = normDeg(rNum(r, 50, 0));
        if (a < 1e-6 || Math.abs(a - 180) < 1e-6 || Math.abs(a - 360) < 1e-6) kind = 'horizontal';
        else if (Math.abs(a - 90) < 1e-6 || Math.abs(a - 270) < 1e-6) kind = 'vertical';
      }
      const txt = decodeDxfText(rStr(r, 1));
      const e: any = { ...base, type: 'dimension', kind, p1, p2, pos };
      if (txt && txt !== '<>') e.text = txt;
      this.push(sink, e as NewEntity, type);
      return;
    }
    this.skip(sink, type + ' (no block)');
  }

  private mleader(r: DxfRecord, base: Partial<Entity>, sink: Sink, type: string) {
    // Context data: leader lines, text content and location.
    const cur = new Cursor(r);
    const ctxStart = r.v.findIndex((v, i) => r.c[i] === 300 && String(v).includes('CONTEXT_DATA'));
    if (ctxStart < 0) return this.skip(sink, type);
    cur.i = ctxStart + 1;
    let textHeight = 0;
    let text = '';
    let textPos: Vec2 | null = null;
    let textRot = 0;
    let textWidth = 0;
    let attach = 1;
    const leaders: Vec2[][] = [];
    let inLeader = false;
    let lastLeaderPt: Vec2 | null = null;
    let dogleg: Vec2 | null = null;
    let doglegLen = 0;
    let curLine: Vec2[] | null = null;
    let branchLines: Vec2[][] = [];
    const c = r.c;
    const v = r.v;
    let i = cur.i;
    for (; i < c.length; i++) {
      const code = c[i];
      const val = v[i];
      if (code === 301) break; // end of context
      if (code === 302) {
        inLeader = true;
        lastLeaderPt = null;
        dogleg = null;
        doglegLen = 0;
        branchLines = [];
        continue;
      }
      if (code === 303) {
        // end of leader branch: connect each leader line to the landing point
        for (const ln of branchLines) {
          const pts = ln.slice();
          if (lastLeaderPt) pts.push(lastLeaderPt);
          if (lastLeaderPt && dogleg && doglegLen > 0) pts.push({ x: lastLeaderPt.x + dogleg.x * doglegLen, y: lastLeaderPt.y + dogleg.y * doglegLen });
          if (pts.length >= 2) leaders.push(pts);
        }
        inLeader = false;
        continue;
      }
      if (code === 304 && inLeader && String(val).includes('LEADER_LINE')) {
        curLine = [];
        continue;
      }
      if (code === 305) {
        if (curLine) branchLines.push(curLine);
        curLine = null;
        continue;
      }
      if (curLine) {
        if (code === 10) curLine.push({ x: vNum(val), y: vNum(v[i + 1]) });
        continue;
      }
      if (inLeader) {
        if (code === 10) lastLeaderPt = { x: vNum(val), y: vNum(v[i + 1]) };
        else if (code === 11) dogleg = { x: vNum(val), y: vNum(v[i + 1]) };
        else if (code === 40) doglegLen = vNum(val);
        continue;
      }
      if (code === 41) textHeight = vNum(val);
      else if (code === 304) text = String(val);
      else if (code === 12) textPos = { x: vNum(val), y: vNum(v[i + 1]) };
      else if (code === 13) textRot = Math.atan2(vNum(v[i + 1]), vNum(val));
      else if (code === 43) textWidth = vNum(val);
      else if (code === 171) attach = vNum(val) || 1;
    }
    for (const ln of leaders) {
      if (ln.length < 2) continue;
      this.push(sink, { ...base, type: 'polyline', pts: dedupe(ln), closed: false, arrows: { start: true } } as NewEntity, type);
    }
    const plain = mtextToPlain(text);
    if (plain.trim() && textPos) {
      const h = textHeight || 2.5;
      this.push(sink, { ...base, type: 'mtext', p: textPos, text: plain, height: h, rot: textRot, width: textWidth > 0 ? textWidth : 0, attach: Math.min(9, Math.max(1, attach)) } as NewEntity, type);
      if (sink.where !== 'block') this.textHeights.push(h);
    }
    if (!leaders.length && !plain.trim()) this.skip(sink, type);
  }

  private wipeout(r: DxfRecord, base: Partial<Entity>, sink: Sink, type: string) {
    const ins = pt(r, 10, { x: 0, y: 0 })!;
    const u = pt(r, 11, { x: 1, y: 0 })!;
    const vv = pt(r, 12, { x: 0, y: 1 })!;
    const size = pt(r, 13, { x: 1, y: 1 })!;
    const xs = rAll(r, 14).map((q) => vNum(q));
    const ys = rAll(r, 24).map((q) => vNum(q));
    const W = size.x || 1;
    const H = size.y || 1;
    const toW = (bx: number, by: number): Vec2 => ({
      x: ins.x + u.x * (bx + 0.5) + vv.x * (H - by - 0.5),
      y: ins.y + u.y * (bx + 0.5) + vv.y * (H - by - 0.5),
    });
    let pts: Vec2[] = [];
    const clipType = rInt(r, 71, 1);
    if (xs.length >= 2) {
      if (clipType === 1 && xs.length === 2) {
        const [x0, x1] = xs;
        const [y0, y1] = ys;
        pts = [toW(x0, y0), toW(x1, y0), toW(x1, y1), toW(x0, y1)];
      } else pts = xs.map((bx, i) => toW(bx, ys[i] ?? 0));
    } else {
      pts = [ins, { x: ins.x + u.x * W, y: ins.y + u.y * W }, { x: ins.x + u.x * W + vv.x * H, y: ins.y + u.y * W + vv.y * H }, { x: ins.x + vv.x * H, y: ins.y + vv.y * H }];
    }
    pts = dedupe(pts);
    if (pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < 1e-9) pts.pop();
    if (pts.length < 3) return this.skip(sink, type);
    this.push(sink, { ...base, type: 'wipeout', pts, frame: pidXdata(r)?.$frame === '1' } as NewEntity, type);
  }

  private mline(r: DxfRecord, base: Partial<Entity>, sink: Sink, type: string) {
    const nv = rInt(r, 72, 0);
    const ne = rInt(r, 73, 0);
    const closed = (rInt(r, 71, 0) & 2) !== 0;
    if (nv < 2 || ne < 1) return this.skip(sink, type);
    const cur = new Cursor(r);
    const lines: Vec2[][] = Array.from({ length: ne }, () => []);
    for (let i = 0; i < nv; i++) {
      const vtx = cur.pt(11);
      cur.pt(12);
      const miter = cur.pt(13);
      for (let k = 0; k < ne; k++) {
        const np = cur.num(74, 0);
        let off = 0;
        for (let q = 0; q < np; q++) {
          const val = cur.num(41, 0);
          if (q === 0) off = val;
        }
        const na = cur.num(75, 0);
        for (let q = 0; q < na; q++) cur.num(42, 0);
        lines[k].push({ x: vtx.x + miter.x * off, y: vtx.y + miter.y * off });
      }
    }
    for (const ln of lines) if (ln.length >= 2) sink.list.push({ ...(base as any), type: 'polyline', pts: ln, closed });
    this.countImp(sink, type);
  }

  // ---------------------------------------------------------- finish
  finish(): DxfImportResult {
    // ATTRIBs whose block was defined after the ENTITIES section
    for (const pa of this.pendingAttribs) {
      const def = this.blocks.get(pa.ins.block);
      this.resolveAttribs(pa.ins, pa.attribs.map((a) => a.rec), def?.base ?? { x: 0, y: 0 });
    }
    // model / paper entities stored in *Model_Space / *Paper_Space blocks (non-standard writers)
    if (!this.model.length && this.blockModelRecs.length) {
      const s: Sink = { list: this.model, where: 'model' };
      for (const [r, k] of this.blockModelRecs) this.convert(r, k, s);
    }
    if (!this.paper.length && this.blockPaperRecs.length) {
      const s: Sink = { list: this.paper, where: 'paper' };
      for (const [r, k] of this.blockPaperRecs) {
        if (r.type === 'VIEWPORT') this.viewports.push(r);
        else this.convert(r, k, s);
      }
    }
    const modelCount = this.model.filter(Boolean).length;
    const paperCount = this.paper.filter(Boolean).length;
    let space: 'model' | 'paper' | 'both' = 'model';
    const want = this.opts.space ?? 'auto';
    if (want === 'paper' || (want === 'auto' && modelCount === 0 && paperCount > 0)) space = 'paper';
    else if (want === 'both' && paperCount > 0) space = 'both';

    let list: NewEntity[];
    if (space === 'model') list = this.model;
    else if (space === 'paper') list = this.paper;
    else {
      const M = this.viewportMatrix();
      const mod = M ? this.model.filter(Boolean).map((e) => transformEntity(e, M)) : this.model.filter(Boolean);
      // deferred xlines keep their placeholders in this.model; resolve them first below
      list = [...this.paper, ...mod];
    }
    // extents (before infinite lines are clipped)
    const ext = this.extentsOf(list.filter(Boolean));
    const hdrMin = this.header.get('$EXTMIN');
    const hdrMax = this.header.get('$EXTMAX');
    let hdrExt: BBox | null = null;
    if (hdrMin && hdrMax) {
      const b = { minX: rNum(hdrMin, 10), minY: rNum(hdrMin, 20), maxX: rNum(hdrMax, 10), maxY: rNum(hdrMax, 20) };
      if (b.maxX > b.minX && b.maxY > b.minY && Math.abs(b.maxX) < 1e19) hdrExt = b;
    }
    const extents = !bboxIsEmpty(ext) ? ext : hdrExt;
    // infinite lines
    for (const d of this.deferred) {
      const b = extents ?? { minX: -100, minY: -100, maxX: 100, maxY: 100 };
      const seg = clipInfinite(d.p, d.d, d.kind, b);
      const ent = seg ? ({ ...d.props, type: 'line', p1: seg[0], p2: seg[1] } as NewEntity) : null;
      d.sink.list[d.index] = ent as any;
    }
    if (space === 'both') {
      const M = this.viewportMatrix();
      const mod = this.model.filter(Boolean).map((e) => (M ? transformEntity(e, M) : e));
      list = [...this.paper.filter(Boolean), ...mod];
    } else list = list.filter(Boolean);

    // units
    const insunits = this.hNum('$INSUNITS', 70);
    const measurement = this.hNum('$MEASUREMENT', 70);
    const size = (b: BBox | null) => (b && !bboxIsEmpty(b) ? { w: b.maxX - b.minX, h: b.maxY - b.minY } : null);
    const units = guessUnits(
      insunits && insunits > 0 ? insunits : undefined,
      measurement,
      [size(ext), space === 'model' ? size(hdrExt) : null],
      this.textHeights.slice(0, 5000),
    );
    const symbolScale = units.symbolScale;

    // hatch pattern scales relative to symbolScale (rendered spacing = family spacing * patternScale * symbolScale)
    const imperial = (measurement ?? (units.units === 'in' || units.units === 'ft' ? 0 : 1)) === 0;
    for (const hf of this.hatchFix) {
      const fam = HATCH_FAMILY_SPACING[hf.e.pattern.toUpperCase()] ?? 3.175;
      // acad.pat (imperial) patterns are defined in inches, acadiso.pat in mm
      if (hf.spacing > 0) hf.e.patternScale = hf.spacing / (fam * symbolScale);
      else hf.e.patternScale = (hf.dxfScale * (imperial ? 1 / 25.4 : 1)) / symbolScale;
      if (!Number.isFinite(hf.e.patternScale!) || hf.e.patternScale! <= 0) hf.e.patternScale = 1;
    }

    // settings
    const d = new Drawing();
    const json = d.toJSON();
    const ltscale = this.hNum('$LTSCALE', 40);
    const medText = median(this.textHeights);
    const plottedText = medText / symbolScale;
    const clayer = this.hStr('$CLAYER', 8);
    json.settings = {
      ...DEFAULT_SETTINGS,
      ...json.settings,
      units: units.units,
      symbolScale,
      ltscale: ltscale && ltscale > 0 ? ltscale : 1,
      textHeight: plottedText >= 1.2 && plottedText <= 8 ? Math.round(plottedText * 10) / 10 : DEFAULT_SETTINGS.textHeight,
      gridSpacing: niceNumber(10 * symbolScale),
      snapSpacing: niceNumber(2.5 * symbolScale),
      currentLayer: '0',
      tagCounters: {},
    };
    const fileName = this.opts.fileName;
    json.info = {
      title: fileName ? fileName.replace(/\.[^.]+$/, '') : 'Imported drawing',
      fileName,
      source: this.opts.source ?? 'dxf',
      props: { acadver: this.version(), units: units.how },
    };
    // layers in table order; ensure '0'
    const layers: Layer[] = [];
    if (!this.layers.has('0')) layers.push(defaultLayer('0'));
    for (const k of this.layerOrder) {
      const l = this.layers.get(k)!;
      const lt = this.linetypeName(l.linetype) ?? 'CONTINUOUS';
      layers.push({ ...l, linetype: lt === 'BYBLOCK' ? 'CONTINUOUS' : lt });
    }
    json.layers = layers;
    if (clayer && this.layers.has(clayer.toUpperCase())) json.settings.currentLayer = this.layers.get(clayer.toUpperCase())!.name;
    // linetypes: built-ins + imported (imported override same-named built-ins)
    const lts = new Map<string, Linetype>();
    for (const lt of json.linetypes) lts.set(lt.name.toUpperCase(), lt);
    for (const [k, lt] of this.linetypes) lts.set(k, lt);
    json.linetypes = [...lts.values()];
    // blocks
    const blocks: BlockDef[] = [];
    for (const b of this.blocks.values()) {
      b.entities = (b.entities as NewEntity[]).filter(Boolean).map((e, i) => ({ ...(e as any), id: 'b' + (i + 1).toString(36), z: i + 1 }));
      blocks.push(b);
    }
    json.blocks = blocks;
    // entities with ids
    let n = 0;
    json.entities = list.map((e) => {
      n++;
      return { ...(e as any), id: n.toString(36).toUpperCase(), z: n } as Entity;
    });
    json.nextId = n + 1;
    json.assets = {};
    if (this.missingBlocks.size > 20) this.warnings.push(`${this.missingBlocks.size} blocks were missing.`);
    const insbase = pt(this.header.get('$INSBASE') ?? { type: '', c: [], v: [] }, 10, { x: 0, y: 0 })!;
    return {
      json,
      version: this.version(),
      versionName: ACAD_VERSIONS[this.version()] ?? this.version(),
      imported: space === 'paper' ? this.counts.paper.imported : space === 'model' ? this.counts.model.imported : mergeCounts(this.counts.model.imported, this.counts.paper.imported),
      skipped: space === 'paper' ? this.counts.paper.skipped : space === 'model' ? this.counts.model.skipped : mergeCounts(this.counts.model.skipped, this.counts.paper.skipped),
      warnings: this.warnings,
      units,
      modelCount,
      paperCount,
      space,
      insbase,
      extents,
      blockCount: blocks.length,
    };
  }

  version(): string {
    return this.hStr('$ACADVER', 1).toUpperCase() || 'AC1009';
  }

  /** Model -> paper transform of the largest paper-space viewport. */
  private viewportMatrix(): Mat | null {
    let best: DxfRecord | null = null;
    let bestArea = 0;
    for (const vp of this.viewports) {
      if (rInt(vp, 69, 2) === 1) continue; // the paper space "viewport" itself
      if (rHas(vp, 68) && rInt(vp, 68) <= 0) continue;
      const a = rNum(vp, 40) * rNum(vp, 41);
      if (a > bestArea) {
        bestArea = a;
        best = vp;
      }
    }
    if (!best) return null;
    const c = pt(best, 10, { x: 0, y: 0 })!;
    const ph = rNum(best, 41, 0);
    const mh = rNum(best, 45, 0);
    if (!(ph > 0 && mh > 0)) return null;
    const k = ph / mh;
    const vc = pt(best, 12, { x: 0, y: 0 })!;
    const tgt = pt(best, 17, { x: 0, y: 0 })!;
    const twist = rad(rNum(best, 51, 0));
    return matMul(matTranslate(c.x, c.y), matMul(matScale(k), matMul(matRotate(-twist), matTranslate(-(tgt.x + vc.x), -(tgt.y + vc.y)))));
  }

  /** Rough extents of entities (no text measurement). */
  extentsOf(list: NewEntity[]): BBox {
    const b = bboxEmpty();
    const cache = new Map<string, BBox>();
    for (const e of list) entBBox(e as Entity, b, this.blocks, cache, 0);
    return b;
  }
}

const HATCH_FAMILY_SPACING: Record<string, number> = Object.fromEntries(Object.entries(HATCH_FAMILIES).map(([k, f]) => [k, f[0].space]));

function entBBox(e: Entity, b: BBox, blocks: Map<string, BlockDef>, cache: Map<string, BBox>, depth: number): void {
  switch (e.type) {
    case 'line':
      bboxAdd(b, e.p1);
      bboxAdd(b, e.p2);
      break;
    case 'polyline':
    case 'wipeout':
      for (const p of e.pts) bboxAdd(b, p);
      break;
    case 'circle':
    case 'arc':
      bboxAdd(b, { x: e.c.x - e.r, y: e.c.y - e.r });
      bboxAdd(b, { x: e.c.x + e.r, y: e.c.y + e.r });
      break;
    case 'ellipse': {
      const r = Math.max(e.rx, e.ry);
      bboxAdd(b, { x: e.c.x - r, y: e.c.y - r });
      bboxAdd(b, { x: e.c.x + r, y: e.c.y + r });
      break;
    }
    case 'text':
    case 'mtext':
    case 'point':
      bboxAdd(b, e.p);
      break;
    case 'hatch':
      for (const l of e.loops) for (const p of l) bboxAdd(b, p);
      break;
    case 'dimension':
      bboxAdd(b, e.p1);
      bboxAdd(b, e.p2);
      bboxAdd(b, e.pos);
      break;
    case 'insert': {
      const def = blocks.get(e.block);
      if (!def || depth > 8) {
        bboxAdd(b, e.p);
        break;
      }
      let bb = cache.get(def.name);
      if (!bb) {
        bb = bboxEmpty();
        cache.set(def.name, bb);
        for (const be of def.entities) if (be) entBBox(be, bb, blocks, cache, depth + 1);
      }
      if (bboxIsEmpty(bb)) {
        bboxAdd(b, e.p);
        break;
      }
      const M = matInsert(e.p, e.sx, e.sy, e.rot, def.base);
      for (const c of [
        { x: bb.minX, y: bb.minY },
        { x: bb.maxX, y: bb.minY },
        { x: bb.maxX, y: bb.maxY },
        { x: bb.minX, y: bb.maxY },
      ])
        bboxAdd(b, matApply(M, c));
      break;
    }
    case 'image':
      bboxAdd(b, e.p);
      break;
  }
}

/** Clip an infinite line / ray to a box (expanded by 10%). */
function clipInfinite(p: Vec2, d: Vec2, kind: 'xline' | 'ray', box: BBox): [Vec2, Vec2] | null {
  const w = box.maxX - box.minX || 100;
  const h = box.maxY - box.minY || 100;
  const B = { minX: box.minX - w * 0.1, minY: box.minY - h * 0.1, maxX: box.maxX + w * 0.1, maxY: box.maxY + h * 0.1 };
  const l = Math.hypot(d.x, d.y);
  const ux = d.x / l;
  const uy = d.y / l;
  let t0 = kind === 'ray' ? 0 : -Infinity;
  let t1 = Infinity;
  const clip = (pp: number, uu: number, lo: number, hi: number): boolean => {
    if (Math.abs(uu) < 1e-15) return pp >= lo && pp <= hi;
    let a = (lo - pp) / uu;
    let c = (hi - pp) / uu;
    if (a > c) [a, c] = [c, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, c);
    return t0 <= t1;
  };
  if (!clip(p.x, ux, B.minX, B.maxX) || !clip(p.y, uy, B.minY, B.maxY)) return null;
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) return null;
  return [
    { x: p.x + ux * t0, y: p.y + uy * t0 },
    { x: p.x + ux * t1, y: p.y + uy * t1 },
  ];
}

/** XDATA strings of our app id ("key=value") or null. */
export function pidXdata(r: DxfRecord): Record<string, string> | null {
  const c = r.c;
  let i = -1;
  for (let k = 0; k < c.length; k++) if (c[k] === 1001 && String(r.v[k]).trim() === PID_APPID) {
    i = k;
    break;
  }
  if (i < 0) return null;
  const out: Record<string, string> = {};
  for (let k = i + 1; k < c.length && c[k] !== 1001; k++) {
    if (c[k] !== 1000) continue;
    const s = String(r.v[k]);
    const eq = s.indexOf('=');
    if (eq <= 0) continue;
    const key = s.slice(0, eq);
    const val = decodeDxfText(s.slice(eq + 1));
    // long values are split into "key=part1", "key+=part2", ...
    if (key.endsWith('+') && key.length > 1) {
      const k = key.slice(0, -1);
      out[k] = (out[k] ?? '') + val;
    } else out[key] = val;
  }
  return out;
}

/** Parse a DXF file (string or bytes) into a drawing. */
export function importDxf(input: string | Uint8Array | ArrayBuffer, opts: DxfImportOptions = {}): DxfImportResult {
  const imp = new DxfImporter(opts);
  imp.run(input);
  return imp.finish();
}

/** One-line summary of an import for the command line. */
export function importSummary(r: DxfImportResult): string {
  const total = Object.values(r.imported).reduce((a, b) => a + b, 0);
  const top = Object.entries(r.imported)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([k, n]) => `${n} ${k}`)
    .join(', ');
  const skipped = Object.entries(r.skipped)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${n} ${k}`)
    .join(', ');
  let s = `DXF ${r.versionName}: ${total} objects imported (${top || 'none'})`;
  if (r.blockCount) s += `, ${r.blockCount} block definitions`;
  if (skipped) s += `. Skipped: ${skipped}`;
  s += `. Units: ${r.units.how}, symbol scale ${Number(r.units.symbolScale.toPrecision(4))}.`;
  if (r.space === 'model' && r.paperCount) s += ` ${r.paperCount} paper-space (layout) objects not imported (use DXFIN to choose the layout).`;
  if (r.space === 'paper') s += ' Imported the paper-space layout (model space is empty).';
  return s;
}
