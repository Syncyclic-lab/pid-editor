// Import option model shared by the importer, the dialog and the overlay exporter.

export type ImportMode = 'vector' | 'underlay' | 'both';
export type Layering = 'ocg' | 'color' | 'fixed';
export type WhiteFills = 'skip' | 'wipeout' | 'keep';

export interface PdfImportOptions {
  /** 1-based page number. */
  page: number;
  mode: ImportMode;
  /** Underlay raster resolution. */
  dpi: number;
  /** 'mono' = grey linework on a transparent background (reads well on dark and light), 'original' = opaque page. */
  underlayStyle: 'mono' | 'original';
  /** Drawing units per paper millimetre (1 = real paper size in mm). Also becomes settings.symbolScale. */
  scale: number;
  text: boolean;
  mergeText: boolean;
  arcs: boolean;
  mergeLines: boolean;
  whiteFills: WhiteFills;
  fills: boolean;
  lineweights: boolean;
  linetypes: boolean;
  layering: Layering;
  annotations: boolean;
  /**
   * Undo what CAD plotting does to a drawing: SHX strokes back to text, thick-line fills back to lines,
   * double linework dropped. Missing on drawings imported before it existed, which must re-import as they were.
   */
  cadCleanup?: boolean;
  /**
   * Read lettering that is only drawn (loose strokes or outlines, no text in the file) into texts. Missing on
   * drawings imported before it existed, like cadCleanup.
   */
  readLettering?: boolean;
}

export const DEFAULT_IMPORT_OPTIONS: PdfImportOptions = {
  page: 1,
  mode: 'vector',
  dpi: 150,
  underlayStyle: 'mono',
  scale: 1,
  text: true,
  mergeText: true,
  arcs: true,
  mergeLines: true,
  whiteFills: 'skip',
  fills: true,
  lineweights: true,
  linetypes: true,
  layering: 'ocg',
  annotations: true,
  cadCleanup: true,
  readLettering: true,
};

/** Standard layer names used by the importer. */
export const PDF_LAYERS = {
  geometry: 'PDF_GEOMETRY',
  text: 'PDF_TEXT',
  fill: 'PDF_FILL',
  underlay: 'UNDERLAY',
} as const;

/** Asset keys owned by this module. */
export const ASSET_PDF_SOURCE = 'pdf-source';
export const ASSET_PDF_IMPORT = 'pdf-import';
export const ASSET_UNDERLAY_PREFIX = 'pdf-underlay';
