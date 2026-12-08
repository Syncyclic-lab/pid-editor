// The CPU-heavy half of PDF page import (operator list -> paths -> entities), packaged as a
// plain-data job so it can run in a Web Worker (vectorize.worker.ts) or inline (tests / fallback).
// The pdf.js half (parsing the page into an operator list and text items) already runs in the
// pdf.js worker; this keeps the main thread free while a dense sheet is converted.

import type { BBox, Mat } from '../../core/geom';
import type { Layer, NewEntity } from '../../core/types';
import { type BuildStats, type OcgInfo, buildEntities } from './build';
import type { PdfImportOptions } from './options';
import { itemsToFrags, mergeFrags } from './text';
import { type OperatorListLike, type OpsTable, type VectorizeStats, vectorizeOperatorList } from './vectorize';

export interface VectorJob {
  ol: OperatorListLike;
  ops: OpsTable;
  W: Mat;
  mmPerUser: number;
  /** pdf.js text content (items + styles); null when text import is off. */
  text: { items: any[]; styles: any } | null;
  opts: PdfImportOptions;
  page: BBox;
  ocgs: [string, OcgInfo][];
}

export interface VectorJobResult {
  entities: NewEntity[];
  layers: Layer[];
  stats: BuildStats;
  vstats: VectorizeStats;
  textItems: number;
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
  let frags: ReturnType<typeof itemsToFrags> = [];
  if (job.text) {
    frags = itemsToFrags(job.text.items, job.W, v.textOrigins, job.text.styles);
    if (job.opts.mergeText) frags = mergeFrags(frags);
  }
  progress?.(`Building ${v.paths.length.toLocaleString()} paths…`);
  const b = buildEntities({ paths: v.paths, frags, opts: job.opts, page: job.page, ocgs: new Map(job.ocgs) });
  return { entities: b.entities, layers: b.layers, stats: b.stats, vstats: v.stats, textItems: job.text?.items.length ?? 0 };
};

/** Content statistics of an operator list, used to tell scanned (raster) sheets from vector ones. */
export function operatorStats(ol: OperatorListLike, ops: OpsTable): { images: number; paths: number } {
  const img = new Set([
    ops.paintImageXObject,
    ops.paintInlineImageXObject,
    ops.paintInlineImageXObjectGroup,
    ops.paintImageXObjectRepeat,
    ops.paintImageMaskXObject,
    ops.paintImageMaskXObjectGroup,
    ops.paintImageMaskXObjectRepeat,
  ]);
  let images = 0;
  let paths = 0;
  const f = ol.fnArray;
  for (let i = 0; i < f.length; i++) {
    const op = f[i];
    if (op === ops.constructPath) paths++;
    else if (img.has(op)) images++;
  }
  return { images, paths };
}

/**
 * Pick the import mode for a page: scanned sheets (images, almost no vector paths) become an
 * underlay; scans with an OCR text layer get the underlay plus their (searchable) text.
 */
export function autoMode(s: { images: number; paths: number }, textItems: number): 'vector' | 'underlay' | 'both' {
  if (s.images > 0 && s.paths < 40) return textItems > 20 ? 'both' : 'underlay';
  return 'vector';
}
