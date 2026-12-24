import type { Vec2 } from './geom';

/**
 * Colors:
 *   undefined  -> ByLayer
 *   'BYBLOCK'  -> inherit from containing block insert
 *   'FG'       -> foreground (ACI 7: white on dark background, black on paper)
 *   '#rrggbb'  -> explicit color
 */
export type ColorValue = string | undefined;

export type HAlign = 'left' | 'center' | 'right';
export type VAlign = 'baseline' | 'bottom' | 'middle' | 'top';

export interface EntityBase {
  id: string;
  type: string;
  layer: string;
  color?: string;
  /** Linetype name; undefined = ByLayer, 'BYBLOCK' = inherit. */
  linetype?: string;
  /** Lineweight in mm; undefined/-1 = ByLayer. */
  lineweight?: number;
  /** Per-entity linetype scale (CELTSCALE). */
  ltscale?: number;
  /** Draw order key (higher draws on top). Managed by Drawing. */
  z?: number;
  /** Free-form engineering data (line number, service, spec, etc). */
  data?: Record<string, string>;
  /** 0..1 translucency for strokes and fills (highlights); undefined = opaque. */
  opacity?: number;
}

export interface LineEnt extends EntityBase {
  type: 'line';
  p1: Vec2;
  p2: Vec2;
}

export interface PolylineEnt extends EntityBase {
  type: 'polyline';
  pts: Vec2[];
  /** Optional bulge per vertex (segment i -> i+1). tan(sweep/4); + = CCW. */
  bulges?: number[];
  closed: boolean;
  /** Constant width in drawing units (0 = hairline). */
  width?: number;
  /** Flow arrows (P&ID process lines). size in paper mm (scaled by symbolScale). */
  arrows?: { start?: boolean; end?: boolean; mid?: boolean; size?: number };
  /** Marks polyline as a revision cloud (for filtering / reports). */
  cloud?: boolean;
}

export interface CircleEnt extends EntityBase {
  type: 'circle';
  c: Vec2;
  r: number;
}

/** CCW arc from a0 to a1 (radians). */
export interface ArcEnt extends EntityBase {
  type: 'arc';
  c: Vec2;
  r: number;
  a0: number;
  a1: number;
}

export interface EllipseEnt extends EntityBase {
  type: 'ellipse';
  c: Vec2;
  rx: number;
  ry: number;
  rot: number;
  /** Parametric start/end (0..2PI for full). */
  a0: number;
  a1: number;
}

export interface TextEnt extends EntityBase {
  type: 'text';
  p: Vec2;
  text: string;
  height: number;
  rot: number;
  align: HAlign;
  valign: VAlign;
  widthFactor?: number;
  oblique?: number;
  font?: string;
}

export interface MTextEnt extends EntityBase {
  type: 'mtext';
  p: Vec2;
  /** Plain text with '\n' line breaks (formatting codes stripped on import). */
  text: string;
  height: number;
  rot: number;
  /** Wrap width (0 = no wrapping). */
  width: number;
  /** Attachment 1..9: TL TC TR ML MC MR BL BC BR. */
  attach: number;
  lineSpacing?: number;
  font?: string;
}

export interface AttribVal {
  tag: string;
  value: string;
  /** Position in block-local coordinates (before insert transform). */
  p: Vec2;
  height: number;
  /** Rotation relative to the block. */
  rot: number;
  align: HAlign;
  valign: VAlign;
  invisible?: boolean;
  widthFactor?: number;
  /** When it is not the color of the insert. */
  color?: string;
}

export interface InsertEnt extends EntityBase {
  type: 'insert';
  block: string;
  p: Vec2;
  sx: number;
  sy: number;
  rot: number;
  attribs: AttribVal[];
}

export interface HatchEnt extends EntityBase {
  type: 'hatch';
  loops: Vec2[][];
  /** 'SOLID' or a line pattern name (ANSI31, ANSI37, NET, DOTS...). */
  pattern: string;
  patternScale?: number;
  patternAngle?: number;
}

/** Masks what is beneath it with the background color. */
export interface WipeoutEnt extends EntityBase {
  type: 'wipeout';
  pts: Vec2[];
  frame?: boolean;
}

export interface PointEnt extends EntityBase {
  type: 'point';
  p: Vec2;
}

export interface DimensionEnt extends EntityBase {
  type: 'dimension';
  kind: 'aligned' | 'horizontal' | 'vertical';
  p1: Vec2;
  p2: Vec2;
  /** A point the dimension line passes through. */
  pos: Vec2;
  /** Override text; '<>' is replaced with the measurement. */
  text?: string;
  textHeight?: number;
  arrowSize?: number;
}

export interface ImageEnt extends EntityBase {
  type: 'image';
  /** Lower-left corner in world coords. */
  p: Vec2;
  w: number;
  h: number;
  rot: number;
  /** Key into Drawing.assets (data URL). */
  asset: string;
  opacity?: number;
  name?: string;
}

export type Entity =
  | LineEnt
  | PolylineEnt
  | CircleEnt
  | ArcEnt
  | EllipseEnt
  | TextEnt
  | MTextEnt
  | InsertEnt
  | HatchEnt
  | WipeoutEnt
  | PointEnt
  | DimensionEnt
  | ImageEnt;

export type EntityType = Entity['type'];

/** Distributive Omit so object literals of a specific entity type type-check. */
export type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never;
/** Entity without id (Drawing.add assigns one). */
export type NewEntity = DistributiveOmit<Entity, 'id'> & { id?: string };

export interface AttDef {
  tag: string;
  prompt: string;
  /** Default value. */
  value: string;
  p: Vec2;
  height: number;
  rot: number;
  align: HAlign;
  valign: VAlign;
  invisible?: boolean;
  constant?: boolean;
  color?: string;
}

export type PidKind = 'valve' | 'instrument' | 'equipment' | 'fitting' | 'pump' | 'line' | 'annotation' | 'other';

export interface PidMeta {
  kind: PidKind;
  /** Connection points in block-local coords. */
  ports?: Vec2[];
  /** Symbol sits inline on a pipe: inserting it on a line breaks the line. */
  inline?: boolean;
  /** Local x-extent [from, to] of the gap cut into a pipe when placed inline. */
  gap?: [number, number];
  /** Tag prefix used for auto-numbering (e.g. 'HV', 'P', 'FIC'). */
  tagPrefix?: string;
}

export interface BlockDef {
  name: string;
  base: Vec2;
  /** Entities in block-local coordinates (ids are local to the block). */
  entities: Entity[];
  attdefs: AttDef[];
  description?: string;
  category?: string;
  pid?: PidMeta;
  /** Made by auto-block (one definition per object; the library lists one per symbol). */
  auto?: boolean;
}

export interface Layer {
  name: string;
  /** 'FG' or '#rrggbb'. */
  color: string;
  linetype: string;
  /** mm */
  lineweight: number;
  on: boolean;
  frozen: boolean;
  locked: boolean;
  plot: boolean;
  description?: string;
}

export type LtMarkShape = 'slash' | 'slash2' | 'x' | 'L' | 'circle' | 'sine' | 'dot';

export interface LtMark {
  shape: LtMarkShape;
  /** Distance between marks (pattern units). */
  spacing: number;
  /** Mark size (pattern units). */
  size: number;
}

export interface Linetype {
  name: string;
  description: string;
  /** Dash lengths: positive = dash, negative = gap, 0 = dot. Empty = continuous. */
  pattern: number[];
  /** Symbols repeated along the line (ISA signal lines). */
  marks?: LtMark[];
  /** If true, pattern units are paper-mm and get multiplied by settings.symbolScale. */
  paper?: boolean;
}

/** The last typed tag ('T-126'), or function letters and loop number, of a kind of symbol. */
export interface TagStyle {
  tag?: string;
  func?: string;
  loop?: string;
}

export interface DocSettings {
  units: 'mm' | 'in' | 'ft' | 'm' | 'unitless';
  /** Global linetype scale (LTSCALE). */
  ltscale: number;
  /** Drawing units per plotted millimetre; scales symbols, text heights and arrows. */
  symbolScale: number;
  /** Default text height in paper mm. */
  textHeight: number;
  currentLayer: string;
  currentColor?: string;
  currentLinetype?: string;
  currentLineweight?: number;
  gridSpacing: number;
  snapSpacing: number;
  /** Default flow arrow size in paper mm. */
  arrowSize: number;
  /** Next auto tag numbers keyed by prefix. */
  tagCounters?: Record<string, number>;
  /** How the last tag was typed, keyed by symbol name and by usual prefix: new symbols go on in the same way. */
  tagStyles?: Record<string, TagStyle>;
  /** Current revision label used by revision clouds / triangles. */
  revision?: string;
}

export interface DrawingInfo {
  title: string;
  fileName?: string;
  source?: 'new' | 'dxf' | 'dwg' | 'pdf' | 'project';
  /** Free-form metadata (drawing number, project...). */
  props?: Record<string, string>;
}

export interface DrawingJSON {
  format: 'pidx';
  version: 1;
  info: DrawingInfo;
  settings: DocSettings;
  layers: Layer[];
  linetypes: Linetype[];
  blocks: BlockDef[];
  entities: Entity[];
  assets: Record<string, string>;
  nextId: number;
}
