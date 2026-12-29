// Browser side of PDF import: options dialog, password prompt, .pidx restore,
// underlay rasterization, open (replace) and insert (merge) entry points.

import type { App } from '../../app/app';
import { asNew } from '../../core/entity-utils';
import type { DrawingJSON, Entity, ImageEnt, NewEntity } from '../../core/types';
import { type FormField, confirmDialog, formDialog, promptText } from '../../ui/dialog';
import { h } from '../../ui/dom';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import {
  type PdfJsLike,
  type UnderlayImage,
  buildDrawingFromPdf,
  closePdfDocument,
  getPageInfo,
  openPdfDocument,
  pageGeometry,
  readPidxAttachment,
  underlayLayer,
} from './import';
import { renderImage } from './images';
import { ASSET_UNDERLAY_PREFIX, DEFAULT_IMPORT_OPTIONS, PDF_LAYERS, type PdfImportOptions } from './options';
import { loadPdfJs } from './pdfjs';
import { MM_PER_PT, fnv1a, loadPrefs, readFileBytes, savePrefs, yieldToUI } from './util';
import { workerVectorRunner } from './worker-runner';
import { setVectorJobRunner } from './import';

setVectorJobRunner(workerVectorRunner);

export const PREFS_KEY = 'pid-editor.pdf-import.v1';

export async function getPdfJs(): Promise<PdfJsLike> {
  return (await loadPdfJs()) as unknown as PdfJsLike;
}

/** Open a PDF (asks for a password when needed). Returns null when the user cancels. */
export async function openPdfInteractive(app: App, bytes: Uint8Array, name: string, transfer = false): Promise<{ pdfjs: PdfJsLike; pdf: PDFDocumentProxy } | null> {
  const pdfjs = await getPdfJs();
  let cancelled = false;
  try {
    const pdf = await openPdfDocument(
      pdfjs,
      bytes,
      async (retry) => {
        app.emit('busy', null);
        const pw = await promptText(retry ? 'Incorrect password' : 'Password required', `Password for ${name}`);
        if (pw === null) cancelled = true;
        else app.emit('busy', `Opening ${name}…`);
        return pw;
      },
      transfer,
    );
    return { pdfjs, pdf };
  } catch (e) {
    if (cancelled) return null;
    throw e;
  }
}

/** Rasterize a page (browser). 'mono' = grey linework on a transparent background. */
export async function renderPageImage(page: PDFPageProxy, dpi: number, style: 'mono' | 'original', annotations = true): Promise<UnderlayImage> {
  const vp1 = page.getViewport({ scale: 1 });
  let s = Math.max(10, Math.min(600, dpi || 150)) / 72;
  const MAX_AREA = 40e6;
  const MAX_SIDE = 16000;
  while ((vp1.width * s * vp1.height * s > MAX_AREA || Math.max(vp1.width, vp1.height) * s > MAX_SIDE) && s > 0.05) s *= 0.9;
  const vp = page.getViewport({ scale: s });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(vp.width));
  canvas.height = Math.max(1, Math.ceil(vp.height));
  const ctx = canvas.getContext('2d', { willReadFrequently: style === 'mono' })!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, canvas, viewport: vp, annotationMode: annotations ? 1 : 0 } as any).promise;
  if (style === 'mono') {
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      d[i] = d[i + 1] = d[i + 2] = 128;
      d[i + 3] = 255 - lum;
    }
    ctx.putImageData(img, 0, 0);
  }
  const dataUrl = canvas.toDataURL('image/png');
  canvas.width = canvas.height = 1;
  return { dataUrl, pxW: Math.ceil(vp.width), pxH: Math.ceil(vp.height), dpi: s * 72 };
}

function modeOptions() {
  return [
    { label: 'Vector – editable geometry & text', value: 'vector' },
    { label: 'Underlay – image only (scanned PDFs)', value: 'underlay' },
    { label: 'Both – vectors over a faded underlay', value: 'both' },
  ];
}

/** Form fields for the PDF import options (everything except the page). */
export function importOptionFields(prefs: PdfImportOptions, scale: number, auto = false): FormField[] {
  const modes = modeOptions();
  if (auto) modes.unshift({ label: 'Auto – vector, or underlay for scanned sheets', value: 'auto' });
  return [
    { key: 'mode', label: 'Import as', type: 'select', value: prefs.mode, options: modes },
    { key: 'dpi', label: 'Underlay resolution (DPI)', type: 'number', value: prefs.dpi, min: 36, max: 600, step: 1 },
    {
      key: 'underlayStyle',
      label: 'Underlay style',
      type: 'select',
      value: prefs.underlayStyle,
      options: [
        { label: 'Grey linework, transparent (works on dark & light)', value: 'mono' },
        { label: 'Original colours, opaque page', value: 'original' },
      ],
    },
    {
      key: 'scale',
      label: 'Scale (drawing units per paper mm)',
      type: 'number',
      value: scale,
      min: 0,
      help: '1 = real paper size in mm (1 PDF point = 0.3528 mm). Use e.g. 50 for a 1:50 drawing in mm.',
    },
    { key: 'text', label: 'Import text', type: 'checkbox', value: prefs.text },
    { key: 'mergeText', label: 'Merge text fragments into lines', type: 'checkbox', value: prefs.mergeText },
    { key: 'arcs', label: 'Detect circles & arcs from Bézier curves', type: 'checkbox', value: prefs.arcs },
    { key: 'mergeLines', label: 'Merge collinear touching segments', type: 'checkbox', value: prefs.mergeLines },
    { key: 'cadCleanup', label: 'Clean up CAD plots (SHX strokes to text, thick fills to lines, drop doubles)', type: 'checkbox', value: prefs.cadCleanup !== false },
    { key: 'readLettering', label: 'Read lettering that is drawn as lines (plots without text)', type: 'checkbox', value: prefs.readLettering !== false },
    { key: 'fills', label: 'Import filled areas as solid hatches', type: 'checkbox', value: prefs.fills },
    {
      key: 'whiteFills',
      label: 'White / background fills',
      type: 'select',
      value: prefs.whiteFills,
      options: [
        { label: 'Skip', value: 'skip' },
        { label: 'Wipeout (masks what is below)', value: 'wipeout' },
        { label: 'Keep as white hatch', value: 'keep' },
      ],
    },
    { key: 'lineweights', label: 'Map stroke widths to lineweights', type: 'checkbox', value: prefs.lineweights },
    { key: 'linetypes', label: 'Map dash patterns to nearest linetype', type: 'checkbox', value: prefs.linetypes },
    {
      key: 'layering',
      label: 'Layers',
      type: 'select',
      value: prefs.layering,
      options: [
        { label: 'PDF layers (OCG) if present, else fixed', value: 'ocg' },
        { label: 'By colour (PDF_<colour>)', value: 'color' },
        { label: 'Fixed: PDF_GEOMETRY, PDF_TEXT, PDF_FILL', value: 'fixed' },
      ],
    },
    { key: 'annotations', label: 'Include PDF annotations / markups', type: 'checkbox', value: prefs.annotations },
  ];
}

/** Read importOptionFields() values (page = 1). */
export function readImportOptions(r: Record<string, any>): PdfImportOptions {
  return {
    page: 1,
    mode: r.mode,
    dpi: Number.isFinite(r.dpi) && r.dpi > 0 ? r.dpi : 150,
    underlayStyle: r.underlayStyle,
    scale: Number.isFinite(r.scale) && r.scale > 0 ? r.scale : 1,
    text: !!r.text,
    mergeText: !!r.mergeText,
    arcs: !!r.arcs,
    mergeLines: !!r.mergeLines,
    whiteFills: r.whiteFills,
    fills: !!r.fills,
    lineweights: !!r.lineweights,
    linetypes: !!r.linetypes,
    layering: r.layering,
    annotations: !!r.annotations,
    cadCleanup: !!r.cadCleanup,
    readLettering: !!r.readLettering,
  };
}

/** The import options dialog. Returns null when cancelled. */
export async function importOptionsDialog(pdf: PDFDocumentProxy, fileName: string, opts: { insert?: boolean; scale?: number } = {}): Promise<PdfImportOptions | null> {
  const prefs = loadPrefs<PdfImportOptions>(PREFS_KEY, DEFAULT_IMPORT_OPTIONS);
  const n = pdf.numPages;
  const info = await getPageInfo(pdf, 1);
  const pageInfos: string[] = [`Page 1: ${info.paper} (${Math.round(info.widthMm)} × ${Math.round(info.heightMm)} mm)`];
  if (n > 1) {
    const last = await getPageInfo(pdf, n);
    pageInfos.push(`page ${n}: ${last.paper}`);
  }
  const fields: FormField[] = [
    { key: 'info', type: 'info', label: h('span', null, h('b', null, fileName), ` — ${n} page${n === 1 ? '' : 's'}. ${pageInfos.join('; ')}.`) },
    { key: 'page', label: `Page (1–${n})`, type: 'number', value: 1, min: 1, max: n, step: 1 },
    ...importOptionFields(prefs, opts.scale ?? 1),
  ];
  const r = await formDialog(opts.insert ? 'Insert PDF' : 'Import PDF', fields, { okLabel: opts.insert ? 'Insert' : 'Import', width: 520 });
  if (!r) return null;
  const page = Math.round(Number(r.page));
  const o: PdfImportOptions = { ...readImportOptions(r), page: Number.isFinite(page) ? Math.min(n, Math.max(1, page)) : 1 };
  const { page: _p, scale: _s, ...keep } = o;
  void _p;
  void _s;
  savePrefs(PREFS_KEY, keep);
  return o;
}

/** Offer to restore an embedded P&ID Studio drawing. Returns true when restored. */
export async function maybeRestorePidx(app: App, pdf: PDFDocumentProxy, file: File, insert: boolean): Promise<boolean> {
  const att = await readPidxAttachment(pdf);
  if (!att) return false;
  app.emit('busy', null);
  const ok = await confirmDialog(
    'Editable PDF',
    `"${file.name}" was exported by P&ID Studio and contains the original drawing (${att.name}, ${att.json.entities?.length ?? 0} objects). ` +
      (insert ? 'Insert that drawing losslessly instead of converting the PDF graphics?' : 'Open that drawing losslessly instead of converting the PDF graphics?'),
    insert ? 'Insert drawing' : 'Open drawing',
  );
  if (!ok) return false;
  const json: DrawingJSON = att.json;
  if (insert) {
    mergeDrawing(app, json, 'Insert drawing');
  } else {
    json.info = { ...(json.info ?? { title: file.name }), fileName: file.name.replace(/\.pdf$/i, '.pidx'), source: 'project' };
    app.doc.load(json);
    app.zoomExtents();
  }
  app.message(`Restored drawing embedded in ${file.name} (${json.entities.length} objects).`, 'success');
  return true;
}

/** Merge entities, layers, blocks, linetypes and assets of a drawing into the current one. */
export function mergeDrawing(app: App, json: DrawingJSON, label: string, skipAssets: string[] = []): string[] {
  const doc = app.doc;
  const ids: string[] = [];
  doc.tx(label, () => {
    for (const l of json.layers ?? []) if (!doc.layers.has(l.name)) doc.setLayer(structuredClone(l));
    for (const lt of json.linetypes ?? []) if (!doc.linetypes.has(lt.name)) doc.setLinetype(structuredClone(lt));
    for (const b of json.blocks ?? []) if (!doc.blocks.has(b.name)) doc.setBlock(structuredClone(b));
    for (const [k, v] of Object.entries(json.assets ?? {})) if (!skipAssets.includes(k) && !doc.assets.has(k)) doc.setAsset(k, v);
    for (const e of json.entities ?? []) ids.push(doc.add(asNew(e as Entity) as NewEntity).id);
    const under = ids.filter((id) => doc.get(id)?.type === 'image');
    if (under.length) doc.sendToBack(under);
  });
  return ids;
}

/** OPEN handler: replace the drawing with the imported PDF page. */
export async function pdfOpen(file: File, app: App): Promise<void> {
  await pdfImportFile(file, app, false);
}

/** IMPORT (insert) handler: merge the page into the current drawing at the origin. */
export async function pdfInsert(file: File, app: App): Promise<void> {
  await pdfImportFile(file, app, true);
}

async function pdfImportFile(file: File, app: App, insert: boolean): Promise<boolean> {
  app.emit('busy', `Loading PDF engine…`);
  const bytes = await readFileBytes(file);
  const opened = await openPdfInteractive(app, bytes, file.name);
  if (!opened) {
    app.message('PDF import cancelled.');
    return false;
  }
  const { pdfjs, pdf } = opened;
  try {
    if (await maybeRestorePidx(app, pdf, file, insert)) return true;
    app.emit('busy', null);
    const opts = await importOptionsDialog(pdf, file.name, { insert, scale: insert ? app.doc.settings.symbolScale || 1 : 1 });
    if (!opts) {
      app.message('PDF import cancelled.');
      return false;
    }
    const t0 = performance.now();
    const progress = (t: string) => app.emit('busy', t);
    progress(`Importing ${file.name} page ${opts.page}…`);
    await yieldToUI();
    const built = await buildDrawingFromPdf(pdfjs, pdf, bytes, file.name, opts, {
      progress,
      keepSource: !insert,
      readImage: renderImage,
      renderUnderlay: (page, o) => renderPageImage(page, o.dpi, o.underlayStyle, o.annotations),
    });
    progress('Loading drawing…');
    await yieldToUI();
    if (insert) {
      // fresh asset keys so an inserted underlay never clobbers an existing one
      const json = built.json;
      const rename = new Map<string, string>();
      for (const k of Object.keys(json.assets)) {
        if (!k.startsWith(ASSET_UNDERLAY_PREFIX)) continue;
        const nk = `${ASSET_UNDERLAY_PREFIX}-${fnv1a(file.name + Date.now()).toString(36)}-${opts.page}`;
        rename.set(k, nk);
        json.assets[nk] = json.assets[k];
        delete json.assets[k];
      }
      for (const e of json.entities) if (e.type === 'image' && rename.has(e.asset)) (e as ImageEnt).asset = rename.get(e.asset)!;
      const ids = mergeDrawing(app, json, 'Insert PDF', ['pdf-source', 'pdf-import']);
      app.select(ids, false);
    } else {
      app.doc.load(await app.transformImport(built.json, { source: 'pdf' }));
      app.zoomExtents();
    }
    const dt = ((performance.now() - t0) / 1000).toFixed(1);
    app.message(`${built.summary} (${dt} s)`, 'success');
    return true;
  } finally {
    void closePdfDocument(pdf);
  }
}

/** Ask for a PDF page and rasterize it as an underlay image (PDFATTACH). */
export async function pdfUnderlayFromFile(app: App, file: File): Promise<{ asset: string; dataUrl: string; w: number; h: number; name: string } | null> {
  const bytes = await readFileBytes(file);
  app.emit('busy', 'Loading PDF engine…');
  let opened: Awaited<ReturnType<typeof openPdfInteractive>>;
  try {
    opened = await openPdfInteractive(app, bytes, file.name);
  } finally {
    app.emit('busy', null);
  }
  if (!opened) return null;
  const { pdf } = opened;
  try {
    const n = pdf.numPages;
    const info = await getPageInfo(pdf, 1);
    const prefs = loadPrefs<PdfImportOptions>(PREFS_KEY, DEFAULT_IMPORT_OPTIONS);
    const r = await formDialog(
      'Attach PDF Underlay',
      [
        { key: 'info', type: 'info', label: h('span', null, h('b', null, file.name), ` — ${n} page${n === 1 ? '' : 's'}. Page 1: ${info.paper}.`) },
        { key: 'page', label: `Page (1–${n})`, type: 'number', value: 1, min: 1, max: n, step: 1 },
        { key: 'dpi', label: 'Resolution (DPI)', type: 'number', value: prefs.dpi, min: 36, max: 600, step: 1 },
        {
          key: 'style',
          label: 'Style',
          type: 'select',
          value: prefs.underlayStyle,
          options: [
            { label: 'Grey linework, transparent', value: 'mono' },
            { label: 'Original colours, opaque page', value: 'original' },
          ],
        },
        { key: 'scale', label: 'Scale (drawing units per paper mm)', type: 'number', value: app.doc.settings.symbolScale || 1, min: 0 },
      ],
      { okLabel: 'Attach' },
    );
    if (!r) return null;
    const pageNo = Math.min(n, Math.max(1, Math.round(Number(r.page)) || 1));
    const scale = Number.isFinite(r.scale) && r.scale > 0 ? r.scale : 1;
    app.emit('busy', `Rendering page ${pageNo}…`);
    try {
      const page = await pdf.getPage(pageNo);
      const vp = page.getViewport({ scale: 1 });
      const g = pageGeometry(vp as any, (page as any).userUnit ?? 1, scale);
      const img = await renderPageImage(page, Number(r.dpi) || 150, r.style === 'original' ? 'original' : 'mono');
      page.cleanup();
      const asset = `${ASSET_UNDERLAY_PREFIX}-${fnv1a(file.name + ':' + pageNo + ':' + Date.now()).toString(36)}`;
      return { asset, dataUrl: img.dataUrl, w: g.page.maxX, h: g.page.maxY, name: `${file.name} p${pageNo}` };
    } finally {
      app.emit('busy', null);
    }
  } finally {
    void closePdfDocument(pdf);
  }
}

/** Ensure the UNDERLAY layer exists (inside the caller's transaction). */
export function ensureUnderlayLayer(app: App) {
  if (!app.doc.layers.has(PDF_LAYERS.underlay)) app.doc.setLayer(underlayLayer());
}

export { MM_PER_PT };
