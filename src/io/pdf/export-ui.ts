// Export dialogs (PDF / SVG / PNG), exporter registration and the PRINTPREVIEW command.

import type { App, Exporter } from '../../app/app';
import type { CommandDef } from '../../app/commands';
import type { Entity } from '../../core/types';
import { hasWorkMarks } from '../../pha/work-marks';
import { type FormField, formDialog, openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { closePdfDocument, getPdfDocParams } from './import';
import { getPdfJs } from './import-ui';
import { DEFAULT_PLOT, PAPERS, WORK_OPTIONS, scaleLabel } from './layout';
import type { PdfExportOptions, PdfExportResult } from './pdf-export';
import { liveSource, readTracking } from './tracking';
import { ASSET_PDF_SOURCE } from './options';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { DEFAULT_PNG, type PngExportOptions, buildPng } from './png-export';
import { DEFAULT_SVG, type SvgExportOptions, buildSvg } from './svg-export';
import { loadPrefs, savePrefs } from './util';

const PDF_PREFS = 'pid-editor.pdf-export.v1';
const SVG_PREFS = 'pid-editor.svg-export.v1';
const PNG_PREFS = 'pid-editor.png-export.v1';

export const ICON_PDF_EXPORT = '<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4"/><path d="M12 17v-7"/><path d="M9 13l3-3 3 3"/>';
export const ICON_SVG = '<path d="M4 18c4 0 4-12 8-12s4 12 8 12"/><circle cx="4" cy="18" r="1.5"/><circle cx="20" cy="18" r="1.5"/><circle cx="12" cy="6" r="1.5"/>';
export const ICON_PNG = '<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M4 17l5-5 4 4 3-3 4 4"/><circle cx="16" cy="8.5" r="1.5"/>';
export const ICON_PREVIEW = '<path d="M7 3h8l4 4v8"/><path d="M5 7h10v14H5z"/><circle cx="16" cy="17" r="3"/><path d="M18.2 19.2L21 22"/>';

export const DEFAULT_PDF: PdfExportOptions = { ...DEFAULT_PLOT, embed: true, overlay: true };

const SCALES: [string, number][] = [
  ['Fit to paper', 0],
  ['1:1', 1],
  ['1:2', 2],
  ['1:5', 5],
  ['1:10', 10],
  ['1:20', 20],
  ['1:25', 25],
  ['1:50', 50],
  ['1:100', 100],
  ['1:200', 200],
  ['1:500', 500],
];

const WORK_LABEL = 'PHA working checkboxes and notes';
const workField = (app: App): FormField[] => (hasWorkMarks(app.doc) ? [{ key: 'workMarks', label: `Include ${WORK_LABEL}`, type: 'checkbox', value: false }] : []);

const toBlob = (bytes: Uint8Array, type: string) => new Blob([bytes.slice().buffer as ArrayBuffer], { type });

function scaleOptions(cur: number) {
  const opts = SCALES.map(([label, v]) => ({ label, value: String(v) }));
  if (cur > 0 && !SCALES.some(([, v]) => v === cur)) opts.push({ label: `1:${cur}`, value: String(cur) });
  opts.push({ label: 'Custom (below)…', value: 'custom' });
  return opts;
}

/** PDF plot options dialog. */
export async function pdfOptionsDialog(app: App, title = 'Plot to PDF'): Promise<PdfExportOptions | null> {
  const p = loadPrefs<PdfExportOptions>(PDF_PREFS, DEFAULT_PDF);
  const tracking = readTracking(app.doc);
  const fields: FormField[] = [
    { key: 'paper', label: 'Paper size', type: 'select', value: p.paper, options: PAPERS.map((x) => ({ label: x.label, value: x.id })) },
    { key: 'customW', label: 'Custom width × height (mm)', type: 'number', value: p.customW, min: 10 },
    { key: 'customH', label: '', type: 'number', value: p.customH, min: 10 },
    {
      key: 'orientation',
      label: 'Orientation',
      type: 'select',
      value: p.orientation,
      options: [
        { label: 'Auto (match drawing)', value: 'auto' },
        { label: 'Landscape', value: 'landscape' },
        { label: 'Portrait', value: 'portrait' },
      ],
    },
    {
      key: 'area',
      label: 'Plot area',
      type: 'select',
      value: p.area,
      options: [
        { label: 'Extents', value: 'extents' },
        { label: 'Display (current view)', value: 'display' },
      ],
    },
    { key: 'scale', label: 'Scale (drawing units per paper mm)', type: 'select', value: String(p.scale), options: scaleOptions(p.scale) },
    { key: 'customScale', label: 'Custom scale 1:', type: 'number', value: p.scale > 0 ? p.scale : app.doc.settings.symbolScale || 1, min: 0 },
    { key: 'center', label: 'Center the plot', type: 'checkbox', value: p.center },
    { key: 'margin', label: 'Margin (mm)', type: 'number', value: p.margin, min: 0 },
    { key: 'mono', label: 'Monochrome (all colours print black)', type: 'checkbox', value: p.mono },
    { key: 'keepRevision', label: 'Keep REVISION layer colours (red clouds) in monochrome', type: 'checkbox', value: p.keepRevision },
    { key: 'lineweights', label: 'Plot lineweights', type: 'checkbox', value: p.lineweights },
    { key: 'honourLayers', label: 'Honour layer on / frozen / plot settings', type: 'checkbox', value: p.honourLayers },
    { key: 'embed', label: 'Editable PDF: embed the drawing (.pidx) so it re-opens losslessly', type: 'checkbox', value: p.embed },
  ];
  if (hasWorkMarks(app.doc)) fields.push({ key: 'workMarks', label: WORK_LABEL, type: 'select', value: 'none', options: WORK_OPTIONS });
  if (tracking) {
    fields.push({
      key: 'overlay',
      label: `Overlay on original PDF (${tracking.fileName}, page ${tracking.page})`,
      type: 'checkbox',
      value: p.overlay,
      help:
        'Uses the original page as the background (pixel-perfect) and draws only what changed since import: ' +
        'new and modified objects are drawn on top; deleted, modified or hidden imported objects are covered by white-out masks. ' +
        'Paper, scale and area follow the original page. Masked text may still be searchable in the original layer.',
    });
  }
  const r = await formDialog(title, fields, { okLabel: 'Plot', width: 520 });
  if (!r) return null;
  let scale = r.scale === 'custom' ? Number(r.customScale) : Number(r.scale);
  if (!Number.isFinite(scale) || scale < 0) scale = 0;
  const o: PdfExportOptions = {
    paper: r.paper,
    customW: Number(r.customW) || 420,
    customH: Number(r.customH) || 297,
    orientation: r.orientation,
    area: r.area,
    scale,
    center: !!r.center,
    margin: Number.isFinite(r.margin) ? Math.max(0, r.margin) : 5,
    mono: !!r.mono,
    keepRevision: !!r.keepRevision,
    lineweights: !!r.lineweights,
    honourLayers: !!r.honourLayers,
    embed: !!r.embed,
    overlay: tracking ? !!r.overlay : p.overlay,
  };
  savePrefs(PDF_PREFS, o);
  return { ...o, workMarks: r.workMarks };
}

// Original PDF of a drawing-set sheet, read from the browser store (kept briefly for previews).
let srcCache: { ref: string; bytes: Uint8Array; timer: number } | null = null;
async function referencedSource(ref: string): Promise<Uint8Array | null> {
  if (srcCache?.ref !== ref) {
    const { sourceBytes } = await import('../../sheets/store');
    const bytes = await sourceBytes(ref);
    if (!bytes) return null;
    if (srcCache) clearTimeout(srcCache.timer);
    srcCache = { ref, bytes, timer: 0 };
  }
  const c = srcCache!;
  clearTimeout(c.timer);
  c.timer = window.setTimeout(() => {
    if (srcCache === c) srcCache = null;
  }, 60000);
  return c.bytes;
}

/** Build the PDF for the current drawing. */
export async function exportPdf(app: App, o: PdfExportOptions, showBusy = true): Promise<PdfExportResult> {
  const tracking = readTracking(app.doc);
  const needEngine = o.overlay && !!tracking;
  const pdfjs = needEngine ? await getPdfJs().catch(() => null) : null;
  const byRef = needEngine && tracking?.sourceRef && !app.doc.assets.has(ASSET_PDF_SOURCE) ? tracking.sourceRef : undefined;
  const sourceBytes = byRef ? await referencedSource(byRef) : null;
  const { buildPdf } = await import('./pdf-export');
  return buildPdf({
    sourceBytes,
    sourcePdf: liveSource<PDFDocumentProxy>(byRef),
    doc: app.doc,
    opts: o,
    primsOf: (e: Entity) => app.scene.prims(e),
    displayArea: app.view.visibleBBox(),
    pdfjs,
    pidxName: app.baseName() + '.pidx',
    progress: showBusy ? (t) => app.emit('busy', t) : undefined,
  });
}

function reportPdf(app: App, r: PdfExportResult) {
  const s = r.stats;
  const L = r.layout;
  const what = s.overlay ? `overlay: ${s.changed} changed/new, ${s.masked} masked` : `${s.entities} objects, ${s.texts} texts`;
  app.message(`PDF ${Math.round(L.paperW)} × ${Math.round(L.paperH)} mm at ${scaleLabel(L.scale)} (${what}).`);
  for (const w of s.warnings) app.message(w, 'warn');
}

const pdfExporter: Exporter = {
  id: 'pdf',
  label: 'PDF (.pdf)',
  ext: '.pdf',
  export: async (app) => {
    app.emit('busy', null);
    const o = await pdfOptionsDialog(app);
    if (!o) return null;
    app.emit('busy', 'Writing PDF…');
    const r = await exportPdf(app, o);
    reportPdf(app, r);
    return toBlob(r.bytes, 'application/pdf');
  },
};

const svgExporter: Exporter = {
  id: 'svg',
  label: 'SVG vector (.svg)',
  ext: '.svg',
  export: async (app) => {
    app.emit('busy', null);
    const p = loadPrefs<SvgExportOptions>(SVG_PREFS, DEFAULT_SVG);
    const r = await formDialog(
      'Export SVG',
      [
        { key: 'area', label: 'Area', type: 'select', value: p.area, options: [{ label: 'Extents', value: 'extents' }, { label: 'Display (current view)', value: 'display' }] },
        { key: 'background', label: 'Background', type: 'select', value: p.background, options: [{ label: 'White', value: 'white' }, { label: 'Transparent', value: 'none' }] },
        { key: 'margin', label: 'Margin (paper mm)', type: 'number', value: p.margin, min: 0 },
        { key: 'mono', label: 'Monochrome', type: 'checkbox', value: p.mono },
        { key: 'lineweights', label: 'Lineweights', type: 'checkbox', value: p.lineweights },
        { key: 'honourLayers', label: 'Honour layer on / frozen / plot settings', type: 'checkbox', value: p.honourLayers },
        { key: 'images', label: 'Include images / underlays', type: 'checkbox', value: p.images },
        ...workField(app),
      ],
      { okLabel: 'Export' },
    );
    if (!r) return null;
    const o: SvgExportOptions = { ...p, area: r.area, background: r.background, margin: Number.isFinite(r.margin) ? Math.max(0, r.margin) : 2, mono: !!r.mono, lineweights: !!r.lineweights, honourLayers: !!r.honourLayers, images: !!r.images };
    savePrefs(SVG_PREFS, o);
    o.workMarks = !!r.workMarks;
    app.emit('busy', 'Writing SVG…');
    const res = buildSvg(app.doc, o, { primsOf: (e) => app.scene.prims(e), displayArea: app.view.visibleBBox() });
    app.message(`SVG ${res.widthMm.toFixed(0)} × ${res.heightMm.toFixed(0)} mm.`);
    return new Blob([res.svg], { type: 'image/svg+xml' });
  },
};

const pngExporter: Exporter = {
  id: 'png',
  label: 'PNG image (.png)',
  ext: '.png',
  export: async (app) => {
    app.emit('busy', null);
    const p = loadPrefs<PngExportOptions>(PNG_PREFS, DEFAULT_PNG);
    const r = await formDialog(
      'Export PNG',
      [
        { key: 'dpi', label: 'Resolution (DPI at plotted size)', type: 'number', value: p.dpi, min: 10, max: 1200, step: 1 },
        { key: 'area', label: 'Area', type: 'select', value: p.area, options: [{ label: 'Extents', value: 'extents' }, { label: 'Display (current view)', value: 'display' }] },
        { key: 'background', label: 'Background', type: 'select', value: p.background, options: [{ label: 'White', value: 'white' }, { label: 'Transparent', value: 'transparent' }] },
        { key: 'margin', label: 'Margin (paper mm)', type: 'number', value: p.margin, min: 0 },
        { key: 'mono', label: 'Monochrome', type: 'checkbox', value: p.mono },
        { key: 'lineweights', label: 'Lineweights', type: 'checkbox', value: p.lineweights },
        { key: 'honourLayers', label: 'Honour layer on / frozen / plot settings', type: 'checkbox', value: p.honourLayers },
        ...workField(app),
      ],
      { okLabel: 'Export' },
    );
    if (!r) return null;
    const o: PngExportOptions = {
      ...p,
      dpi: Number.isFinite(r.dpi) && r.dpi > 0 ? r.dpi : 150,
      area: r.area,
      background: r.background,
      margin: Number.isFinite(r.margin) ? Math.max(0, r.margin) : 2,
      mono: !!r.mono,
      lineweights: !!r.lineweights,
      honourLayers: !!r.honourLayers,
    };
    savePrefs(PNG_PREFS, o);
    o.workMarks = !!r.workMarks;
    app.emit('busy', 'Rendering PNG…');
    const res = await buildPng(app, o);
    app.message(`PNG ${res.w} × ${res.h} px at ${Math.round(res.dpi)} dpi.`);
    return res.blob;
  },
};

export function registerExporters(app: App) {
  app.registerExporter(pdfExporter);
  app.registerExporter(svgExporter);
  app.registerExporter(pngExporter);
}

/** Save through an exporter without the generic EXPORT format picker. */
async function runExport(app: App, x: Exporter) {
  app.emit('busy', `Exporting ${x.label}…`);
  try {
    const blob = await x.export(app);
    if (blob) {
      await app.saveBlob(blob, app.baseName() + x.ext);
      app.message(`Exported ${app.baseName()}${x.ext}`, 'success');
    }
  } finally {
    app.emit('busy', null);
  }
}

// ------------------------------------------------------------------ preview

function printBlob(blob: Blob) {
  const url = URL.createObjectURL(blob);
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0;';
  frame.src = url;
  frame.onload = () => {
    try {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    } catch {
      window.open(url, '_blank');
    }
  };
  document.body.appendChild(frame);
  setTimeout(() => {
    frame.remove();
    URL.revokeObjectURL(url);
  }, 120000);
}

/** PRINTPREVIEW: renders the plotted PDF page; download or print from the dialog. */
export async function printPreview(app: App) {
  const p = loadPrefs<PdfExportOptions>(PDF_PREFS, DEFAULT_PDF);
  const tracking = readTracking(app.doc);
  const o: PdfExportOptions = { ...p, overlay: tracking ? p.overlay : false, workMarks: 'none' };
  const sel = (key: keyof PdfExportOptions, label: string, options: { label: string; value: string }[]) => {
    const s = h('select', { 'data-key': key }, options.map((x) => h('option', { value: x.value }, x.label)));
    s.value = String(o[key]);
    s.addEventListener('change', () => {
      (o as any)[key] = key === 'scale' ? Number(s.value) : s.value;
      schedule();
    });
    return h('label', null, label, s);
  };
  const chk = (key: keyof PdfExportOptions, label: string) => {
    const c = h('input', { type: 'checkbox', 'data-key': key });
    c.checked = !!o[key];
    c.addEventListener('change', () => {
      (o as any)[key] = c.checked;
      schedule();
    });
    return h('label', { class: 'check' }, c, label);
  };
  const remember = () => savePrefs(PDF_PREFS, { ...o, workMarks: undefined });
  const canvas = h('canvas', { width: 10, height: 10 });
  const msg = h('div', { class: 'pdfpv-msg' }, 'Rendering…');
  const info = h('div', { class: 'pdfpv-info' });
  const side = h(
    'div',
    { class: 'pdfpv-side' },
    sel('paper', 'Paper', PAPERS.filter((x) => x.id !== 'CUSTOM').map((x) => ({ label: x.label, value: x.id }))),
    sel('orientation', 'Orientation', [
      { label: 'Auto', value: 'auto' },
      { label: 'Landscape', value: 'landscape' },
      { label: 'Portrait', value: 'portrait' },
    ]),
    sel('area', 'Plot area', [
      { label: 'Extents', value: 'extents' },
      { label: 'Display', value: 'display' },
    ]),
    sel('scale', 'Scale', scaleOptions(o.scale).filter((x) => x.value !== 'custom')),
    chk('mono', 'Monochrome'),
    chk('lineweights', 'Lineweights'),
    chk('embed', 'Editable PDF (.pidx)'),
    tracking ? chk('overlay', 'Overlay on original PDF') : null,
    hasWorkMarks(app.doc) ? sel('workMarks', WORK_LABEL, WORK_OPTIONS) : null,
    info,
  );
  if (o.paper === 'CUSTOM') o.paper = 'FIT';
  (side.querySelector('select[data-key="paper"]') as HTMLSelectElement).value = o.paper;
  const stage = h('div', { class: 'pdfpv-stage' }, canvas, msg);
  const content = h('div', { class: 'pdfpv' }, side, stage);
  let current: PdfExportResult | null = null;
  let currentGen = -1;
  let timer: any = null;
  let gen = 0;
  let latest: Promise<void> = Promise.resolve();
  const render = async () => {
    const my = ++gen;
    msg.textContent = 'Rendering…';
    try {
      const r = await exportPdf(app, o, false);
      if (my !== gen) return;
      current = r;
      currentGen = my;
      const pdfjs = await getPdfJs();
      const doc = await pdfjs.getDocument({ ...getPdfDocParams(), data: r.bytes.slice(), isEvalSupported: false, verbosity: 0 }).promise;
      try {
        const page = await doc.getPage(1);
        const vp1 = page.getViewport({ scale: 1 });
        const maxW = Math.min(1100, Math.max(300, stage.clientWidth - 30));
        const maxH = Math.max(300, Math.min(window.innerHeight * 0.64, 900));
        const k = Math.min(maxW / vp1.width, maxH / vp1.height) * Math.min(2, window.devicePixelRatio || 1);
        const vp = page.getViewport({ scale: k });
        canvas.width = Math.ceil(vp.width);
        canvas.height = Math.ceil(vp.height);
        canvas.style.width = Math.ceil(vp.width / Math.min(2, window.devicePixelRatio || 1)) + 'px';
        const ctx = canvas.getContext('2d')!;
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        if (my !== gen) return;
        await page.render({ canvasContext: ctx, canvas, viewport: vp } as any).promise;
      } finally {
        void closePdfDocument(doc);
      }
      const L = r.layout;
      const paper = PAPERS.find((x) => x.id === o.paper);
      info.textContent =
        `${r.stats.overlay ? 'Original page' : paper && paper.w ? paper.id.replace('_', ' ') : 'Sheet'}: ${Math.round(L.paperW)} × ${Math.round(L.paperH)} mm\n` +
        `Scale ${scaleLabel(L.scale)}\n` +
        (r.stats.overlay ? `${r.stats.changed} changed/new, ${r.stats.masked} masked\n` : `${r.stats.entities} objects, ${r.stats.texts} texts\n`) +
        `${(r.bytes.length / 1024).toFixed(0)} KB` +
        (r.stats.warnings.length ? '\n⚠ ' + r.stats.warnings.join('\n⚠ ') : '');
      msg.textContent = '';
    } catch (e) {
      if (my === gen) msg.textContent = 'Preview failed: ' + ((e as Error)?.message ?? e);
      console.error(e);
    }
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      latest = render();
    }, 120);
  };
  latest = render();
  const res = await openDialog({
    title: 'Print Preview',
    content,
    width: 1000,
    buttons: [
      { label: 'Close', value: 'close' },
      { label: 'Print…', value: 'print' },
      { label: 'Download PDF', value: 'download', primary: true },
    ],
    validate: async (v) => {
      if (v === 'close') return true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
        latest = render();
      }
      await latest;
      if (!current || currentGen !== gen) {
        app.message('The plot could not be generated; see the preview message.', 'warn');
        return false;
      }
      const blob = toBlob(current.bytes, 'application/pdf');
      if (v === 'print') {
        printBlob(blob);
        return false;
      }
      remember();
      await app.saveBlob(blob, app.baseName() + '.pdf');
      app.message(`Exported ${app.baseName()}.pdf`, 'success');
      return true;
    },
  });
  clearTimeout(timer);
  gen++;
  if (res === 'download' || res === 'close') remember();
}

export function exportCommands(app: App): CommandDef[] {
  const byId = (id: string) => app.exporters.find((x) => x.id === id)!;
  return [
    {
      name: 'PDFEXPORT',
      aliases: ['PDFOUT'],
      label: 'Export PDF',
      icon: ICON_PDF_EXPORT,
      repeatable: false,
      description: 'Plot the drawing to a vector PDF with searchable text (optionally editable / overlaid on the original PDF)',
      run: () => runExport(app, byId('pdf')),
    },
    {
      name: 'SVGEXPORT',
      aliases: ['SVGOUT', 'EXPORTSVG'],
      label: 'Export SVG',
      icon: ICON_SVG,
      repeatable: false,
      description: 'Export the drawing as a layered vector SVG',
      run: () => runExport(app, byId('svg')),
    },
    {
      name: 'PNGEXPORT',
      aliases: ['PNGOUT', 'EXPORTPNG'],
      label: 'Export PNG',
      icon: ICON_PNG,
      repeatable: false,
      description: 'Export the drawing as a PNG image',
      run: () => runExport(app, byId('png')),
    },
    {
      name: 'PRINTPREVIEW',
      aliases: ['PREVIEW', 'PRE'],
      label: 'Print Preview',
      icon: ICON_PREVIEW,
      repeatable: false,
      description: 'Preview the plotted sheet, then download the PDF or print it',
      run: () => printPreview(app),
    },
  ];
}
