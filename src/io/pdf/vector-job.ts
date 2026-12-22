// The CPU-heavy half of PDF page import (operator list -> paths -> entities), packaged as a
// plain-data job so it can run in a Web Worker (vectorize.worker.ts) or inline (tests / fallback).
// The pdf.js half (parsing the page into an operator list and text items) already runs in the
// pdf.js worker; this keeps the main thread free while a dense sheet is converted.

import type { BBox, Mat } from '../../core/geom';
import type { Layer, NewEntity } from '../../core/types';
import { type BuildStats, type OcgInfo, buildEntities } from './build';
import { type ShxText, cleanCadPlot, letteringOf } from './cad-plot';
import type { PdfImportOptions } from './options';
import { type TextFrag, itemsToFrags, mergeFrags } from './text';
import { type OperatorListLike, type OpsTable, type VectorizeStats, vectorizeOperatorList } from './vectorize';

export interface VectorJob {
  ol: OperatorListLike;
  ops: OpsTable;
  W: Mat;
  mmPerUser: number;
  /** pdf.js text content (items + styles); null when text import is off. */
  text: { items: any[]; styles: any } | null;
  /** Strings of SHX (stroke font) texts, from the page's annotations. */
  shx?: ShxText[];
  opts: PdfImportOptions;
  page: BBox;
  ocgs: [string, OcgInfo][];
  /** Only read the lettering drawn as lines (for the sheet index); builds nothing. */
  readOnly?: boolean;
}

export interface VectorJobResult {
  entities: NewEntity[];
  layers: Layer[];
  stats: BuildStats;
  vstats: VectorizeStats;
  textItems: number;
  /** The lettering, when that was all that was asked for. */
  lettering?: TextFrag[];
}

export type VectorJobRunner = (job: VectorJob, progress?: (t: string) => void) => Promise<VectorJobResult>;

export const runVectorJobInline: VectorJobRunner = async (job, progress) => {
  progress?.(`Vectorizing ${job.ol.fnArray.length.toLocaleString()} operators…`);
  const v = await vectorizeOperatorList(job.ol, {
    W: job.W,
    mmPerUser: job.mmPerUser,
    ops: job.ops,
    progress: (f) => progress?.(`Vectorizing… ${Math.round(f * 100)}%`),
  });
  const unit = job.opts.scale > 0 ? job.opts.scale : 1;
  if (job.readOnly) {
    const lettering = letteringOf(v.paths, unit);
    return { entities: [], layers: [], stats: {} as BuildStats, vstats: v.stats, textItems: lettering.length, lettering };
  }
  let frags: TextFrag[] = [];
  if (job.text) {
    frags = itemsToFrags(job.text.items, job.W, v.textOrigins, job.text.styles);
    if (job.opts.mergeText) frags = mergeFrags(frags);
  }
  let paths = v.paths;
  let read = 0;
  if (job.opts.cadCleanup) {
    const c = cleanCadPlot(paths, job.shx ?? [], job.W, unit, job.opts.readLettering === undefined ? undefined : job.opts.text && job.opts.readLettering);
    paths = c.paths;
    frags = [...frags, ...c.frags];
    read = job.shx?.length || c.frags.length;
  }
  progress?.(`Building ${paths.length.toLocaleString()} paths…`);
  const b = buildEntities({ paths, frags, opts: job.opts, page: job.page, ocgs: new Map(job.ocgs) });
  return { entities: b.entities, layers: b.layers, stats: b.stats, vstats: v.stats, textItems: (job.text?.items.length ?? 0) + read };
};

/** Content statistics of an operator list, used to tell scanned (raster) sheets from vector ones. */
export function operatorStats(ol: OperatorListLike, ops: OpsTable): { images: number; paths: number; text: number; hiddenText: number } {
  const img = new Set([
    ops.paintImageXObject,
    ops.paintInlineImageXObject,
    ops.paintInlineImageXObjectGroup,
    ops.paintImageXObjectRepeat,
    ops.paintImageMaskXObject,
    ops.paintImageMaskXObjectGroup,
    ops.paintImageMaskXObjectRepeat,
  ]);
  const show = new Set([ops.showText, ops.showSpacedText, ops.nextLineShowText, ops.nextLineSetSpacingShowText]);
  let images = 0;
  let paths = 0;
  let text = 0;
  let hiddenText = 0;
  // text rendering mode is graphics state: 3 (and 7, clip only) paint nothing, which is how OCR layers are written
  let tr = 0;
  const stack: number[] = [];
  const f = ol.fnArray;
  for (let i = 0; i < f.length; i++) {
    const op = f[i];
    if (op === ops.constructPath) paths++;
    else if (img.has(op)) images++;
    else if (show.has(op)) {
      text++;
      if (tr === 3 || tr === 7) hiddenText++;
    } else if (op === ops.setTextRenderingMode) tr = Number(ol.argsArray[i]?.[0]) || 0;
    else if (op === ops.save) stack.push(tr);
    else if (op === ops.restore) tr = stack.pop() ?? 0;
  }
  return { images, paths, text, hiddenText };
}

/**
 * Pick the import mode for a page: scanned sheets (images, almost no vector paths) become an underlay.
 * A scan that also carries visible text gets the underlay plus that text. A hidden OCR layer is not drawn
 * (it would print garbled text over the scan); it stays searchable through the sheet index.
 */
export function autoMode(s: { images: number; paths: number; text?: number; hiddenText?: number }, textItems: number): 'vector' | 'underlay' | 'both' {
  if (s.images > 0 && s.paths < 40) {
    const visible = s.text === undefined ? textItems : s.text - (s.hiddenText ?? 0);
    return textItems > 20 && visible > (s.text ?? textItems) / 2 ? 'both' : 'underlay';
  }
  return 'vector';
}
