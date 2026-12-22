// Drawing-set PDF export: untouched sheets are copied straight from the source PDF with
// pdf-lib (no re-rendering), edited sheets are plotted (overlaid on their original page), and
// every sheet gets a bookmark. Exporting 100 sheets with a handful of edits takes seconds.

import type { PDFDocument as PDFDocumentT, PDFPage } from 'pdf-lib';
import type { App } from '../app/app';
import { Drawing } from '../core/document';
import { WORK_OPTIONS, type WorkMarks } from '../io/pdf/layout';
import type { PdfExportOptions } from '../io/pdf/pdf-export';
import { formDialog } from '../ui/dialog';
import { type SheetManager, sheetName, shortName } from './manager';
import * as store from './store';

export type ExportScope = 'current' | 'modified' | 'full';

const PREFS = 'pid-editor.set-export.v1';

interface SetExportPrefs {
  scope: ExportScope;
  overlay: boolean;
  mono: boolean;
  keepRevision: boolean;
  lineweights: boolean;
  embed: boolean;
  bookmarks: boolean;
  /** PHA working checkboxes and notes (default: left out). */
  workMarks?: WorkMarks;
}

const DEFAULTS: SetExportPrefs = { scope: 'full', overlay: true, mono: false, keepRevision: true, lineweights: true, embed: true, bookmarks: true };

function loadPrefs(): SetExportPrefs {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(PREFS) ?? '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

/** Dialog + export. scope preselects the scope. */
export async function exportSetDialog(mgr: SheetManager, app: App, scope?: ExportScope) {
  const set = mgr.set;
  if (!set) {
    app.message('No drawing set is open. Open a multi-page PDF first.', 'warn');
    return;
  }
  await mgr.persistActive();
  const p = loadPrefs();
  const edited = set.sheets.filter((s) => s.status === 'edited' && !s.marksOnly).length;
  const cur = mgr.sheet(mgr.active);
  const r = await formDialog(
    'Export Drawing Set',
    [
      {
        key: 'scope',
        label: 'Export',
        type: 'select',
        value: scope ?? (p.scope === 'modified' && !edited ? 'full' : p.scope),
        options: [
          { label: `Full updated package – all ${set.pages} sheets, edits spliced in`, value: 'full' },
          { label: `Modified sheets only – ${edited} sheet${edited === 1 ? '' : 's'} (redline / MOC review)`, value: 'modified' },
          { label: `Current sheet – ${cur ? sheetName(cur, false) : 'none'}`, value: 'current' },
        ],
      },
      {
        key: 'overlay',
        label: 'Overlay edits on the original pages',
        type: 'checkbox',
        value: p.overlay,
        help: 'Each edited sheet keeps its original page as the background; only changes are drawn and removed items are whited out. Off = plot the edited drawing on its own.',
      },
      { key: 'mono', label: 'Monochrome edits', type: 'checkbox', value: p.mono },
      { key: 'keepRevision', label: 'Keep REVISION layer colours (red clouds) in monochrome', type: 'checkbox', value: p.keepRevision },
      { key: 'lineweights', label: 'Plot lineweights', type: 'checkbox', value: p.lineweights },
      { key: 'embed', label: 'Editable: embed edited sheets so the package re-opens losslessly (full package)', type: 'checkbox', value: p.embed },
      { key: 'bookmarks', label: 'Bookmark every sheet (drawing number – title)', type: 'checkbox', value: p.bookmarks },
      { key: 'workMarks', label: 'PHA working checkboxes and notes', type: 'select', value: 'none', options: WORK_OPTIONS },
    ],
    { okLabel: 'Export', width: 560 },
  );
  if (!r) return;
  const o: SetExportPrefs = { scope: r.scope, overlay: !!r.overlay, mono: !!r.mono, keepRevision: !!r.keepRevision, lineweights: !!r.lineweights, embed: !!r.embed, bookmarks: !!r.bookmarks };
  localStorage.setItem(PREFS, JSON.stringify(o));
  o.workMarks = r.workMarks; // (asked every time, not remembered)
  app.emit('busy', 'Preparing export…');
  try {
    const res = await exportSet(mgr, app, o);
    if (!res) return;
    await app.saveBlob(new Blob([res.bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }), res.name);
    app.message(`Exported ${res.name}: ${res.pages} sheet(s), ${res.plotted} plotted with edits, ${res.copied} copied unchanged (${(res.ms / 1000).toFixed(1)} s).`, 'success');
    for (const w of res.warnings.slice(0, 6)) app.message(w, 'warn');
  } finally {
    app.emit('busy', null);
  }
}

export interface SetExportResult {
  bytes: Uint8Array;
  name: string;
  pages: number;
  plotted: number;
  copied: number;
  warnings: string[];
  ms: number;
}

export async function exportSet(mgr: SheetManager, app: App, o: SetExportPrefs): Promise<SetExportResult | null> {
  const set = mgr.set!;
  const t0 = performance.now();
  await mgr.persistActive();
  // a sheet with nothing but working marks on it is still the original page, unless they are printed
  const editedPages = new Set(set.sheets.filter((s) => s.status === 'edited' && (!s.marksOnly || o.workMarks === 'print')).map((s) => s.page));
  let pages: number[];
  if (o.scope === 'current') pages = mgr.active ? [mgr.active] : [];
  else if (o.scope === 'modified') pages = [...editedPages].sort((a, b) => a - b);
  else pages = set.sheets.map((s) => s.page);
  if (!pages.length) {
    app.message(o.scope === 'modified' ? 'No sheet has been edited yet.' : 'Nothing to export.', 'warn');
    return null;
  }
  const [{ PDFDocument, PDFName, PDFHexString }, { appendSheet, attachPidx }, { getPdfJs }, { DEFAULT_PLOT }] = await Promise.all([
    import('pdf-lib'),
    import('../io/pdf/pdf-export'),
    import('../io/pdf/import-ui'),
    import('../io/pdf/layout'),
  ]);
  const warnings: string[] = [];
  const blob = await store.getSource(set.id);
  if (!blob) throw new Error('The source PDF of this set is no longer stored in this browser.');
  app.emit('busy', 'Reading the source PDF…');
  const srcBytes = new Uint8Array(await blob.arrayBuffer());
  const src = await PDFDocument.load(srcBytes, { ignoreEncryption: true, updateMetadata: false });
  let overlay = o.overlay;
  if (src.isEncrypted) {
    warnings.push('The original PDF is encrypted: its pages cannot be copied. Only edited sheets were exported, plotted without the original background.');
    pages = pages.filter((p) => editedPages.has(p));
    overlay = false;
    if (!pages.length) throw new Error('The original PDF is encrypted and no sheet has been edited.');
  }
  const pdfjs = overlay ? await getPdfJs().catch(() => null) : null;

  const out = await PDFDocument.create();
  const base = set.name.replace(/\.pdf$/i, '');
  out.setTitle(o.scope === 'full' ? base : `${base} – ${o.scope === 'modified' ? 'edited sheets' : sheetName(mgr.sheet(pages[0])!, false)}`, { showInWindowTitleBar: true });
  out.setCreator('P&ID Studio');
  out.setProducer('P&ID Studio (pdf-lib)');
  const now = new Date();
  out.setCreationDate(now);
  out.setModificationDate(now);

  // unchanged sheets: one copyPages call (shared resources are copied once)
  const untouched = pages.filter((p) => !editedPages.has(p));
  app.emit('busy', `Copying ${untouched.length} unchanged sheet(s)…`);
  const copiedPages = untouched.length ? await out.copyPages(src, untouched.map((p) => p - 1)) : [];
  const copied = new Map<number, PDFPage>(untouched.map((p, i) => [p, copiedPages[i]]));

  const opts: PdfExportOptions = { ...DEFAULT_PLOT, area: 'extents', mono: o.mono, keepRevision: o.keepRevision, lineweights: o.lineweights, honourLayers: true, embed: false, overlay, workMarks: o.workMarks };
  const bookmarks: { title: string; page: PDFPage }[] = [];
  let plotted = 0;
  let n = 0;
  for (const p of pages) {
    n++;
    const s = set.sheets[p - 1];
    let page = copied.get(p);
    if (!page) {
      app.emit('busy', `Plotting ${sheetName(s, false)} (${n}/${pages.length})…`);
      const json = await store.getSheet(set.id, p);
      if (!json) {
        warnings.push(`${sheetName(s, false)}: stored drawing missing; the original page was used.`);
        [page] = await out.copyPages(src, [p - 1]);
        out.addPage(page);
      } else {
        const doc = new Drawing();
        doc.load(json);
        const r = await appendSheet(out, { doc, opts, pdfjs, sourceDoc: overlay ? src : null, sourceBytes: overlay ? srcBytes : null, sourcePdf: overlay ? mgr.pdf : null });
        page = r.page;
        for (const w of r.stats.warnings) warnings.push(`${sheetName(s, false)}: ${w}`);
        if (o.embed && o.scope === 'full') await attachPidx(out, doc, `sheet-${p}.pidx`, now, o.workMarks);
        plotted++;
      }
    } else {
      out.addPage(page);
      // the page itself is unchanged, but its marks travel in the editable copy when asked for
      const json = s.marksOnly && o.workMarks === 'copy' && o.embed && o.scope === 'full' ? await store.getSheet(set.id, p) : null;
      if (json) {
        const doc = new Drawing();
        doc.load(json);
        await attachPidx(out, doc, `sheet-${p}.pidx`, now, 'copy');
      }
    }
    bookmarks.push({ title: sheetName(s), page });
  }
  if (o.bookmarks) addBookmarks(out, bookmarks, PDFName, PDFHexString);
  // the PHA register travels with the package (restored when it is reopened)
  if (o.embed && set.pha) {
    await out.attach(new TextEncoder().encode(JSON.stringify(set.pha)), 'pha.json', { mimeType: 'application/json', description: 'P&ID Studio PHA nodes, recommendations and clarifications', creationDate: now });
  }
  app.emit('busy', 'Saving PDF…');
  const bytes = await out.save({ useObjectStreams: true });
  const name =
    o.scope === 'full' ? `${base} (updated).pdf` : o.scope === 'modified' ? `${base} (edited sheets).pdf` : `${base} - ${shortName(set.sheets[pages[0] - 1]).replace(/[\\/:*?"<>|]+/g, '_')}.pdf`;
  return { bytes, name, pages: pages.length, plotted, copied: pages.length - plotted, warnings, ms: performance.now() - t0 };
}

/** Flat outline (bookmarks) pointing at pages, written with pdf-lib's low-level API. */
function addBookmarks(pdf: PDFDocumentT, items: { title: string; page: PDFPage }[], PDFName: any, PDFHexString: any) {
  if (!items.length) return;
  const ctx = pdf.context;
  const root = ctx.nextRef();
  const refs = items.map(() => ctx.nextRef());
  items.forEach((it, i) => {
    const dict: Record<string, any> = {
      Title: PDFHexString.fromText(it.title),
      Parent: root,
      Dest: ctx.obj([it.page.ref, PDFName.of('Fit')]),
    };
    if (i > 0) dict.Prev = refs[i - 1];
    if (i < items.length - 1) dict.Next = refs[i + 1];
    ctx.assign(refs[i], ctx.obj(dict));
  });
  ctx.assign(root, ctx.obj({ Type: 'Outlines', First: refs[0], Last: refs[refs.length - 1], Count: items.length }));
  pdf.catalog.set(PDFName.of('Outlines'), root);
  pdf.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'));
}
