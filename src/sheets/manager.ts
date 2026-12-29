// Drawing-set (sheet set) manager for multi-page P&ID PDFs.
//
//  * The source PDF is stored once as a Blob in IndexedDB and opened once with pdf.js for the
//    session (its buffer is handed to the pdf.js worker, not copied on the main thread).
//  * Sheets stay lightweight metadata until opened. Opening one converts just that page
//    (vectorization runs in a Web Worker); scanned sheets are detected and become underlays.
//  * One Drawing is edited at a time. The last few visited sheets stay parked in memory with
//    their undo history (LRU); every edited sheet is also persisted to IndexedDB, so parking
//    can drop the oldest without losing anything.
//  * A background pass reads each page's text (no rendering) to index drawing number, title,
//    revision and tags for search and grouping.

import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { App } from '../app/app';
import { type ChangeSet, Drawing, type DrawingState } from '../core/document';
import type { DrawingJSON } from '../core/types';
import { type PdfJsLike, closePdfDocument } from '../io/pdf/import';
import { shxPageText, shxTexts } from '../io/pdf/cad-plot';
import { DEFAULT_IMPORT_OPTIONS, type PdfImportOptions } from '../io/pdf/options';
import { dropUnusedImages } from '../core/images';
import { registerLiveSource } from '../io/pdf/tracking';
import { resetFileHandle } from '../io/project';
import { NODE_LAYER, REDLINE_LAYER, WORK_LAYER, isWorkMark } from '../pha/context';
import { confirmDialog } from '../ui/dialog';
import * as store from './store';
import type { SetMeta, SheetMeta, SheetMode } from './store';
import { type SheetText, extractSheetText, normRef, seriesOf, toPageText } from './titleblock';

/** Sheets kept in memory (with undo history) besides the active one. */
const PARK_MAX = 4;
/** Sheet tabs kept in the bottom strip. */
const TAB_MAX = 8;
const INDEX_BATCH = 6;

type Ev = 'set' | 'active' | 'meta' | 'progress';

interface ViewState {
  scale: number;
  ox: number;
  oy: number;
}

const idle = () => new Promise<void>((r) => ((window as any).requestIdleCallback ? (window as any).requestIdleCallback(() => r(), { timeout: 120 }) : setTimeout(r, 0)));

/** Display name of a sheet: drawing number (or page label) and title. */
export function sheetName(s: SheetMeta, withTitle = true): string {
  const id = s.drawingNo || (s.label && s.label !== String(s.page) ? s.label : `Page ${s.page}`);
  const t = s.title || s.bookmark;
  return withTitle && t ? `${id} – ${t}` : id;
}

export function shortName(s: SheetMeta): string {
  return s.drawingNo || (s.label && s.label !== String(s.page) ? s.label : `Page ${s.page}`);
}

export class SheetManager {
  set: SetMeta | null = null;
  pdf: PDFDocumentProxy | null = null;
  /** True while the app's drawing is a sheet of the set (false after opening another file). */
  attached = false;
  /** Active sheet page (1-based); 0 = none. */
  active = 0;
  indexing = { done: 0, total: 0, running: false };
  /** Full page text per sheet (index = page - 1). */
  texts: string[] = [];

  private pdfjs: PdfJsLike | null = null;
  private parked = new Map<number, DrawingState>();
  private views = new Map<number, ViewState>();
  private switching = false;
  private gen = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private persistTimer = 0;
  /** The sheet write in progress, if any. */
  private persistInFlight: Promise<void> | null = null;
  private metaTimer = 0;
  private listeners = new Map<Ev, Set<() => void>>();
  private thumbs = new Map<number, string>();
  private thumbJobs: { page: number; resolve: (u: string | null) => void }[] = [];
  private thumbRunning = false;
  private thumbCanvas: HTMLCanvasElement | null = null;

  constructor(public app: App) {
    app.doc.on('beforeload', () => this.onBeforeLoad());
    app.doc.on('change', (ch) => {
      const marksOnly = this.onlyMarks(ch);
      if (this.switching || !this.attached || ch.full) return;
      // checked after the current task: automatic housekeeping (e.g. the change-tracking
      // baseline captured after a load) marks the drawing clean again right after its change
      queueMicrotask(() => {
        if (!this.attached || !app.doc.dirty) return;
        const s = this.sheet(this.active);
        if (s && s.status !== 'edited') {
          s.status = 'edited';
          if (marksOnly) s.marksOnly = true;
          this.emit('meta');
          this.saveMetaSoon();
        } else if (s?.marksOnly && !marksOnly) {
          delete s.marksOnly;
          this.saveMetaSoon();
        }
        clearTimeout(this.persistTimer);
        this.persistTimer = window.setTimeout(() => this.persistActive(), 2500);
      });
    });
    // (not beforeunload: it runs even when leaving is cancelled, and would clear the unsaved state
    // the leave warning checks; going to the background starts the write before the page unloads)
    window.addEventListener('pagehide', () => void this.persistActive());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void this.persistActive();
    });
  }

  /** Ids of the PHA working marks on the open sheet (a removed one can no longer be looked up). */
  private marks = new Set<string>();

  /** The change touched nothing but PHA working marks. */
  private onlyMarks(ch: ChangeSet): boolean {
    const doc = this.app.doc;
    if (ch.full) this.marks = new Set([...doc.entities.values()].filter(isWorkMark).map((e) => e.id));
    let only = !ch.full;
    for (const id of ch.entities) {
      const e = doc.get(id);
      if (e && isWorkMark(e)) this.marks.add(id);
      else if (e || !this.marks.has(id)) only = false;
    }
    // (the PHA workspaces add their layers and choose the current one by themselves)
    const pha = [WORK_LAYER, NODE_LAYER, REDLINE_LAYER];
    if ([...ch.layerNames].some((n) => !pha.includes(n)) || (ch.layers && !ch.layerNames.size)) only = false;
    if ([...ch.settingKeys].some((k) => k !== 'currentLayer') || (ch.settings && !ch.settingKeys.size)) only = false;
    return only && !ch.blocks.size && !ch.linetypes && !ch.assets;
  }

  // ------------------------------------------------------------ events
  on(ev: Ev, fn: () => void): () => void {
    let s = this.listeners.get(ev);
    if (!s) this.listeners.set(ev, (s = new Set()));
    s.add(fn);
    return () => s!.delete(fn);
  }

  private emit(ev: Ev) {
    this.listeners.get(ev)?.forEach((fn) => {
      try {
        fn();
      } catch (e) {
        console.error(e);
      }
    });
  }

  sheet(page: number): SheetMeta | undefined {
    return this.set?.sheets[page - 1];
  }

  /** Run set operations one at a time (sheet switches must not interleave). */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const job = this.queue.then(fn);
    this.queue = job.catch(() => undefined);
    return job;
  }

  /** Resolves when the sheet switches and other set operations asked for so far are done. */
  settled(): Promise<unknown> {
    return this.queue;
  }

  // ------------------------------------------------------------ open / close
  /** Open a (multi-page) PDF as a drawing set. Returns false when cancelled. */
  openFile(file: File): Promise<boolean> {
    return this.serial(() => this.doOpenFile(file));
  }

  private async doOpenFile(file: File): Promise<boolean> {
    const app = this.app;
    // ask before anything replaces an unsaved drawing (OPEN / drop already asked)
    if (!this.attached && app.doc.dirty && app.doc.entities.size && app.discardConfirmed !== app.doc.revision) {
      app.emit('busy', null);
      const ok = await confirmDialog('Open drawing set', `Discard unsaved changes to the current drawing and open "${file.name}"?`, 'Discard', true);
      if (!ok) return false;
    }
    app.emit('busy', `Opening ${file.name}…`);
    const ui = await import('../io/pdf/import-ui');
    const id = await store.fileId(file);
    // the buffer goes to the pdf.js worker; the File itself stays a disk-backed Blob
    const opened = await ui.openPdfInteractive(app, new Uint8Array(await file.arrayBuffer()), file.name, true);
    if (!opened) {
      app.message('PDF import cancelled.');
      return false;
    }
    const { pdfjs, pdf } = opened;
    let keep = false;
    try {
      const sheetsInPdf = await readSheetAttachments(pdf);
      // a single-sheet "editable PDF" written by this app: offer the lossless drawing
      if (pdf.numPages === 1 && !sheetsInPdf.size && (await ui.maybeRestorePidx(app, pdf, file, false))) return true;

      await this.closeSet(false);
      const stored = await store.loadSetMeta(id);
      const resumed = !!stored && !stored.fresh;
      const meta = resumed ? stored : await newSetMeta(id, file, pdf);
      meta.opened = Date.now();
      // the source is stored once (raw Blob, never base64 inside a drawing)
      if (!stored || !(await store.getSource(id))) await store.putSource(id, file);
      if (!resumed && sheetsInPdf.size) await restoreSheets(meta, sheetsInPdf);
      if (!resumed && !meta.pha) {
        const pha = await readJsonAttachment(pdf, 'pha.json');
        if (pha) meta.pha = pha;
      }

      this.set = meta;
      this.pdf = pdf;
      this.pdfjs = pdfjs;
      this.texts = await store.getTexts(id);
      this.gen++;
      registerLiveSource(id, pdf);
      await store.saveSetMeta(meta);
      await store.setLastSet(id);
      keep = true;
      this.emit('set');

      const first = meta.active && meta.active <= meta.pages ? meta.active : 1;
      await this.doOpenSheet(first, true);
      const edited = meta.sheets.filter((s) => s.status === 'edited').length;
      app.message(
        resumed
          ? `Resumed drawing set ${meta.name}: ${meta.pages} sheets, ${edited} edited.`
          : `Opened ${meta.name} as a drawing set: ${meta.pages} sheet${meta.pages === 1 ? '' : 's'}${sheetsInPdf.size ? `, ${sheetsInPdf.size} restored from the embedded drawings` : ''}. Sheets convert when you open them.`,
        'success',
      );
      void this.indexAll(this.gen);
      return true;
    } finally {
      app.emit('busy', null);
      if (!keep) void closePdfDocument(pdf);
    }
  }

  /** Re-open a stored set from this browser (no file needed). */
  resume(id: string): Promise<boolean> {
    return this.serial(async () => {
      const meta = await store.loadSetMeta(id);
      const blob = await store.getSource(id);
      if (!meta || !blob) {
        this.app.message('That drawing set is no longer stored in this browser.', 'warn');
        return false;
      }
      const file = new File([blob], meta.name, { type: 'application/pdf' });
      return this.doOpenFile(file);
    });
  }

  /**
   * Delete all work on a stored set and keep its PDF. The open set closes first and opens again
   * from the PDF, as if for the first time.
   */
  startOver(id: string): Promise<void> {
    return this.serial(async () => {
      const app = this.app;
      const open = this.set?.id === id;
      app.emit('busy', 'Starting over…');
      try {
        if (open) {
          if (app.active) {
            app.cancel();
            await app.idle();
          }
          await this.persistInFlight;
          if (this.attached) app.doc.savedRevision = app.doc.revision; // nothing to keep
          await this.closeSet(false);
        }
        await store.resetSet(id);
        if (!open) return;
        const meta = await store.loadSetMeta(id);
        const blob = await store.getSource(id);
        if (meta && blob) await this.doOpenFile(new File([blob], meta.name, { type: 'application/pdf' }));
      } finally {
        app.emit('busy', null);
      }
    });
  }

  /** Close the set (edits stay stored). keepDrawing=false starts a new empty drawing. */
  close(keepDrawing = false): Promise<void> {
    return this.serial(() => this.closeSet(keepDrawing));
  }

  private async closeSet(keepDrawing: boolean) {
    if (!this.set) return;
    await this.persistActive();
    clearTimeout(this.metaTimer);
    await store.saveSetMeta(this.set);
    const id = this.set.id;
    const wasAttached = this.attached;
    this.gen++;
    this.attached = false;
    this.parked.clear();
    this.views.clear();
    for (const u of this.thumbs.values()) URL.revokeObjectURL(u);
    this.thumbs.clear();
    for (const j of this.thumbJobs) j.resolve(null);
    this.thumbJobs = [];
    registerLiveSource(id, null);
    void closePdfDocument(this.pdf);
    this.pdf = null;
    this.pdfjs = null;
    this.set = null;
    this.active = 0;
    this.texts = [];
    this.indexing = { done: 0, total: 0, running: false };
    await store.setLastSet(null);
    if (wasAttached && !keepDrawing) {
      this.switching = true;
      try {
        this.app.doc.newDrawing();
      } finally {
        this.switching = false;
      }
      this.app.zoomExtents();
    }
    this.emit('set');
    this.emit('active');
  }

  // ------------------------------------------------------------ sheets
  openSheet(page: number): Promise<void> {
    return this.serial(() => this.doOpenSheet(page, false));
  }

  private async doOpenSheet(page: number, force: boolean) {
    const app = this.app;
    const set = this.set;
    if (!set || !this.pdf || page < 1 || page > set.pages) return;
    if (!force && this.attached && this.active === page) return;
    if (app.active) {
      app.cancel();
      await app.idle();
    }
    if (!force && !this.attached && app.doc.dirty && app.doc.entities.size) {
      const ok = await confirmDialog('Return to drawing set', 'Discard unsaved changes to the current drawing and return to the drawing set?', 'Discard', true);
      if (!ok) return;
    }
    // 1. prepare the target first; the current sheet stays editable meanwhile
    if (!set.sheets[page - 1].indexed) await this.indexPage(this.pdf, set, page).catch(() => undefined);
    let state = this.parked.get(page) ?? null;
    let json: DrawingJSON | null = null;
    if (!state) {
      json = (await store.getSheet(set.id, page)) ?? null;
      if (json) json = await this.withImages(app.transformOpened(json));
      else {
        try {
          json = await this.buildSheet(page);
        } finally {
          app.emit('busy', null);
        }
      }
    }
    if (this.set !== set) return;
    // 2. park the current sheet (persisted first, so the LRU may drop it at any time)
    if (this.attached && this.active && !this.switching) {
      await this.persistActive();
      this.views.set(this.active, { scale: app.view.scale, ox: app.view.ox, oy: app.view.oy });
      if (this.active !== page) this.parked.set(this.active, app.doc.detachState());
    }
    // 3. swap in the target
    this.switching = true;
    try {
      if (state) {
        this.parked.delete(page);
        app.doc.attachState(state);
      } else app.doc.load(json!);
    } finally {
      this.switching = false;
    }
    while (this.parked.size > PARK_MAX) this.parked.delete(this.parked.keys().next().value!);
    this.attached = true;
    this.active = page;
    resetFileHandle();
    const v = this.views.get(page);
    if (v) {
      app.view.scale = v.scale;
      app.view.ox = v.ox;
      app.view.oy = v.oy;
      app.view.onChange?.();
    } else app.zoomExtents();
    const s = set.sheets[page - 1];
    if (s.status === 'source') s.status = 'opened';
    if (!set.tabs.includes(page)) {
      set.tabs.push(page);
      while (set.tabs.length > TAB_MAX) {
        const i = set.tabs.findIndex((p) => p !== page);
        set.tabs.splice(i, 1);
      }
    }
    set.active = page;
    this.saveMetaSoon();
    this.emit('active');
    this.emit('meta');
  }

  /** A sheet edited before images were read gets those of its page. Nothing is stored until it is edited again. */
  private async withImages(json: DrawingJSON): Promise<DrawingJSON> {
    try {
      const [{ addPageImages, renderImage }, { baselineWith }] = await Promise.all([import('../io/pdf/images'), import('../pid/smart/revisions')]);
      const r = await addPageImages(json, this.pdfjs!, this.pdf!, renderImage);
      return baselineWith(r.json, r.added);
    } catch (e) {
      console.warn('Reading the images of the page failed', e);
      return json;
    }
  }

  /** Convert a page into a drawing (vector, or underlay for scanned sheets). */
  private async buildSheet(page: number): Promise<DrawingJSON> {
    const set = this.set!;
    const pdf = this.pdf!;
    const pdfjs = this.pdfjs!;
    const s = set.sheets[page - 1];
    const name = sheetName(s, false);
    const progress = (t: string) => this.app.emit('busy', `${name}: ${t}`);
    progress('Reading page…');
    const [{ buildDrawingFromPdf }, { renderPageImage }, { operatorStats, autoMode }, { renderImage }] = await Promise.all([
      import('../io/pdf/import'),
      import('../io/pdf/import-ui'),
      import('../io/pdf/vector-job'),
      import('../io/pdf/images'),
    ]);
    const d = set.defaults;
    let mode = d.mode === 'auto' ? undefined : d.mode;
    // content read to choose the mode is handed to the import, not read again
    const preloaded: { operatorList?: unknown; textContent?: unknown } = {};
    if (!mode) {
      const pg = await pdf.getPage(page);
      const am = pdfjs.AnnotationMode ?? { DISABLE: 0, ENABLE: 1 };
      const ol = await pg.getOperatorList({ annotationMode: d.annotations ? am.ENABLE : am.DISABLE } as any);
      preloaded.operatorList = ol;
      let textItems = s.textItems;
      if (!s.indexed) {
        const tc: any = await pg.getTextContent();
        preloaded.textContent = tc;
        textItems = tc.items.length;
      }
      mode = autoMode(operatorStats(ol, pdfjs.OPS as any), textItems);
    }
    const opts: PdfImportOptions = { ...DEFAULT_IMPORT_OPTIONS, ...d, page, mode };
    const t0 = performance.now();
    const built = await buildDrawingFromPdf(pdfjs, pdf, null, set.name, opts, {
      sourceRef: set.id,
      preloaded,
      progress,
      readImage: renderImage,
      renderUnderlay: (pg, o) => renderPageImage(pg, o.dpi, o.underlayStyle, o.annotations),
    });
    s.mode = mode;
    const json = built.json;
    const base = set.name.replace(/\.[^.]+$/, '');
    json.info = {
      ...json.info,
      title: sheetName(s),
      fileName: `${base} - ${shortName(s).replace(/[\\/:*?"<>|]+/g, '_')}.pidx`,
      props: { ...(json.info.props ?? {}), 'sheet.package': set.id, 'sheet.page': String(page), 'sheet.name': sheetName(s) },
    };
    const dt = ((performance.now() - t0) / 1000).toFixed(1);
    this.app.message(`${name}: ${built.summary}${mode !== 'vector' ? ' Scanned sheet detected: imported as an underlay.' : ''} (${dt} s)`);
    return mode === 'underlay' ? json : await this.app.transformImport(json, { source: 'pdf', sheet: true });
  }

  /**
   * Persist the active sheet when it has unsaved changes. The snapshot is taken now; the returned
   * promise settles when it is stored (or when an earlier write still in flight is). A failed write
   * marks the drawing unsaved again.
   */
  persistActive(): Promise<void> {
    clearTimeout(this.persistTimer);
    const set = this.set;
    const app = this.app;
    if (!set || !this.attached || !this.active || !app.doc.dirty) return this.persistInFlight ?? Promise.resolve();
    const json = dropUnusedImages(app.doc.snapshotJSON());
    const page = this.active;
    const doc = app.doc;
    const rev = doc.revision;
    const prevSaved = doc.savedRevision;
    doc.savedRevision = rev;
    const s = set.sheets[page - 1];
    s.status = 'edited';
    const p: Promise<void> = store
      .putSheet(set.id, page, json)
      .catch((e) => {
        console.error('Saving sheet failed', e);
        // still the same sheet, nothing saved since: it is unsaved again
        if (this.set === set && this.attached && this.active === page && doc.savedRevision === rev) doc.savedRevision = prevSaved;
        app.message(`Could not store sheet ${sheetName(s, false)} in the browser (${(e as Error).message}). Export the set to keep your changes.`, 'error');
      })
      .finally(() => {
        if (this.persistInFlight === p) this.persistInFlight = null;
      });
    this.persistInFlight = p;
    this.saveMetaSoon();
    this.emit('meta');
    return p;
  }

  /** Something else replaced the drawing (OPEN, NEW, …): store the sheet and step out of the set. */
  private onBeforeLoad() {
    if (this.switching || !this.attached) return;
    void this.persistActive();
    this.views.set(this.active, { scale: this.app.view.scale, ox: this.app.view.ox, oy: this.app.view.oy });
    this.attached = false;
    queueMicrotask(() => this.emit('active'));
  }

  /** Discard a sheet's edits and go back to the original page. */
  revertSheet(page: number): Promise<void> {
    return this.serial(async () => {
      const set = this.set;
      if (!set) return;
      await store.delSheet(set.id, page);
      this.parked.delete(page);
      this.views.delete(page);
      const s = set.sheets[page - 1];
      s.status = 'source';
      delete s.marksOnly;
      s.mode = undefined;
      if (this.attached && this.active === page) {
        this.app.doc.savedRevision = this.app.doc.revision; // nothing to keep
        await this.doOpenSheet(page, true);
        this.app.doc.clearHistory();
      }
      this.saveMetaSoon();
      this.emit('meta');
    });
  }

  /** Re-convert the active sheet (after changing the import settings). */
  reimportActive(): Promise<void> {
    const page = this.active;
    return page ? this.revertSheet(page) : Promise.resolve();
  }

  setFlag(page: number, flagged: boolean) {
    const s = this.sheet(page);
    if (!s) return;
    s.flagged = flagged;
    this.saveMetaSoon();
    this.emit('meta');
  }

  closeTab(page: number) {
    const set = this.set;
    if (!set) return;
    const i = set.tabs.indexOf(page);
    if (i < 0 || set.tabs.length <= 1) return;
    set.tabs.splice(i, 1);
    if (page === this.active && this.attached) void this.openSheet(set.tabs[Math.min(i, set.tabs.length - 1)]);
    this.saveMetaSoon();
    this.emit('meta');
  }

  /** Next / previous open tab (Ctrl+PageDown / Ctrl+PageUp). */
  cycleTab(dir: 1 | -1) {
    const set = this.set;
    if (!set || !set.tabs.length) return;
    const i = set.tabs.indexOf(this.active);
    const n = set.tabs.length;
    void this.openSheet(set.tabs[(((i < 0 ? 0 : i + dir) % n) + n) % n]);
  }

  /** Next / previous sheet in page order. */
  step(dir: 1 | -1) {
    const set = this.set;
    if (!set) return;
    const p = Math.min(set.pages, Math.max(1, (this.active || 1) + dir));
    if (p !== this.active || !this.attached) void this.openSheet(p);
  }

  /** Sheets whose drawing number or label is referenced in text (off-page connectors, notes). */
  findRefs(text: string): SheetMeta[] {
    const set = this.set;
    if (!set || !text.trim()) return [];
    const t = normRef(text);
    const out: SheetMeta[] = [];
    for (const s of set.sheets) {
      const dn = s.drawingNo && normRef(s.drawingNo);
      if (dn && dn.length >= 4 && t.includes(dn)) out.push(s);
    }
    if (out.length) return out;
    const m = /\b(?:SHEET|SHT|SH|PAGE|PG)\.?\s*(?:NO\.?\s*)?([A-Z]?\d{1,4})\b/i.exec(text);
    if (m) {
      const key = m[1].toUpperCase();
      for (const s of set.sheets) if (s.label.toUpperCase() === key || String(s.page) === key) out.push(s);
    }
    return out;
  }

  /** Drawings of all edited sheets (plus the active one), for set-wide reports. */
  async sheetDocs(): Promise<{ page: number; name: string; doc: Drawing; current: boolean }[]> {
    const set = this.set;
    if (!set) return [];
    await this.persistActive();
    const out: { page: number; name: string; doc: Drawing; current: boolean }[] = [];
    for (const s of set.sheets) {
      const current = this.attached && s.page === this.active;
      if (!current && s.status !== 'edited') continue;
      let doc: Drawing | null = null;
      if (current) doc = this.app.doc;
      else {
        const json = await store.getSheet(set.id, s.page);
        if (json) {
          doc = new Drawing();
          doc.load(json);
        }
      }
      if (doc) out.push({ page: s.page, name: sheetName(s, false), doc, current });
    }
    return out;
  }

  /** Stored drawing of an edited sheet (the active one is persisted first). */
  async sheetJSON(page: number): Promise<DrawingJSON | null> {
    if (this.attached && page === this.active) await this.persistActive();
    return this.set ? ((await store.getSheet(this.set.id, page)) ?? null) : null;
  }

  saveMetaSoon() {
    clearTimeout(this.metaTimer);
    this.metaTimer = window.setTimeout(() => {
      if (this.set) void store.saveSetMeta(this.set);
    }, 800);
  }

  updateDefaults(d: SetMeta['defaults']) {
    if (!this.set) return;
    this.set.defaults = d;
    this.saveMetaSoon();
  }

  // ------------------------------------------------------------ indexing
  private async indexAll(gen: number) {
    const set = this.set;
    const pdf = this.pdf;
    if (!set || !pdf) return;
    const todo = set.sheets.filter((s) => !s.indexed).map((s) => s.page);
    if (!todo.length) {
      this.groupSheets();
      void this.readLettering(gen);
      return;
    }
    this.indexing = { done: set.pages - todo.length, total: set.pages, running: true };
    this.emit('progress');
    const t0 = performance.now();
    for (let i = 0; i < todo.length; i += INDEX_BATCH) {
      if (gen !== this.gen) return;
      const batch = todo.slice(i, i + INDEX_BATCH);
      await Promise.all(batch.map((p) => this.indexPage(pdf, set, p).catch((e) => console.warn('index page', p, e))));
      if (gen !== this.gen) return;
      this.indexing.done += batch.length;
      this.emit('progress');
      this.emit('meta');
      await idle();
    }
    this.groupSheets();
    this.indexing.running = false;
    this.emit('progress');
    this.emit('meta');
    await store.saveSetMeta(set);
    await store.putTexts(set.id, this.texts);
    console.info(`Indexed ${todo.length} sheets in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    void this.readLettering(gen);
  }

  private async indexPage(pdf: PDFDocumentProxy, set: SetMeta, page: number) {
    const pg = await pdf.getPage(page);
    try {
      const vp = pg.getViewport({ scale: 1 });
      const tc: any = await pg.getTextContent();
      const runs = toPageText(tc.items, vp.transform, vp.height);
      // text plotted with an SHX font is strokes; its strings are in annotations
      runs.push(...shxPageText(shxTexts(await pg.getAnnotations()), vp.transform, vp.height));
      const t = extractSheetText(runs, vp.width, vp.height);
      const s = set.sheets[page - 1];
      const { guessPaper } = await import('../io/pdf/import');
      const { MM_PER_PT } = await import('../io/pdf/util');
      s.paper = guessPaper(vp.width * MM_PER_PT, vp.height * MM_PER_PT);
      this.putText(s, t, runs.length);
      s.indexed = true;
    } finally {
      pg.cleanup();
    }
  }

  private putText(s: SheetMeta, t: SheetText, count: number) {
    s.drawingNo = s.drawingNo || t.drawingNo;
    s.title = s.title || t.title;
    s.rev = s.rev || t.rev;
    s.tags = t.tags;
    s.textItems = count;
    s.search = searchText(s);
    this.texts[s.page - 1] = t.text.toLowerCase();
  }

  /**
   * Sheets without any text may have lettering that is drawn as lines: read it for the sheet names, tags
   * and search. Takes a second or more a sheet, so it runs in a worker of its own, after everything else.
   */
  private async readLettering(gen: number) {
    const set = this.set;
    const pdf = this.pdf;
    const pdfjs = this.pdfjs;
    const todo = set?.sheets.filter((s) => s.indexed && !s.textItems && !s.lettering) ?? [];
    if (!set || !pdf || !pdfjs || !todo.length) return;
    const [{ readPageLettering }, { createWorkerRunner }] = await Promise.all([import('../io/pdf/import'), import('../io/pdf/worker-runner')]);
    const runner = createWorkerRunner();
    try {
      while (todo.length) {
        // opening a sheet comes first, then the sheet that is open
        await this.settled();
        await idle();
        if (gen !== this.gen) return;
        const [s] = todo.splice(Math.max(0, todo.findIndex((t) => t.page === this.active)), 1);
        try {
          const runs = await readPageLettering(pdfjs, pdf, s.page, runner.run);
          if (gen !== this.gen) return;
          if (runs?.length) {
            const { width, height } = (await pdf.getPage(s.page)).getViewport({ scale: 1 });
            this.putText(s, extractSheetText(runs, width, height), runs.length);
            await store.putTexts(set.id, this.texts);
          }
        } catch (e) {
          console.warn('read lettering', s.page, e);
        }
        if (gen !== this.gen) return;
        s.lettering = true;
        this.saveMetaSoon();
        this.emit('meta');
      }
    } finally {
      runner.close();
    }
    this.groupSheets();
    this.emit('meta');
    await store.saveSetMeta(set);
  }

  /** Groups from bookmarks (set at open) or from drawing-number series. */
  private groupSheets() {
    const set = this.set;
    if (!set || set.grouping === 'bookmarks') return;
    const series = set.sheets.map((s) => seriesOf(s.drawingNo));
    const distinct = new Set(series.filter(Boolean));
    const useful = distinct.size >= 2 && distinct.size < set.pages * 0.8;
    set.sheets.forEach((s, i) => (s.group = useful ? series[i] || 'Other' : ''));
    set.grouping = useful ? 'series' : '';
  }

  /** Does a sheet match every word of the query? */
  matches(s: SheetMeta, words: string[]): boolean {
    if (!words.length) return true;
    const hay = s.search || searchText(s);
    const text = this.texts[s.page - 1] ?? '';
    for (const w of words) {
      if (hay.includes(w) || text.includes(w)) continue;
      const n = normRef(w);
      if (n.length >= 3 && (normRef(hay).includes(n) || s.tags.some((t) => normRef(t).includes(n)))) continue;
      return false;
    }
    return true;
  }

  // ------------------------------------------------------------ thumbnails
  /** Object URL of a small page preview (rendered on demand, one at a time). */
  thumb(page: number): Promise<string | null> {
    const u = this.thumbs.get(page);
    if (u) return Promise.resolve(u);
    return new Promise((resolve) => {
      this.thumbJobs.push({ page, resolve });
      void this.pumpThumbs();
    });
  }

  /** Drop queued thumbnails that scrolled out of view. */
  cancelThumb(page: number) {
    this.thumbJobs = this.thumbJobs.filter((j) => {
      if (j.page !== page) return true;
      j.resolve(null);
      return false;
    });
  }

  private async pumpThumbs() {
    if (this.thumbRunning) return;
    this.thumbRunning = true;
    try {
      while (this.thumbJobs.length) {
        const job = this.thumbJobs.shift()!;
        const cached = this.thumbs.get(job.page);
        if (cached) {
          job.resolve(cached);
          continue;
        }
        const pdf = this.pdf;
        if (!pdf) {
          job.resolve(null);
          continue;
        }
        try {
          const pg = await pdf.getPage(job.page);
          const vp1 = pg.getViewport({ scale: 1 });
          const k = 240 / Math.max(vp1.width, vp1.height);
          const vp = pg.getViewport({ scale: k });
          const c = (this.thumbCanvas ??= document.createElement('canvas'));
          c.width = Math.ceil(vp.width);
          c.height = Math.ceil(vp.height);
          const ctx = c.getContext('2d')!;
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, c.width, c.height);
          await pg.render({ canvasContext: ctx, canvas: c, viewport: vp, annotationMode: 0 } as any).promise;
          pg.cleanup();
          const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
          if (!blob || pdf !== this.pdf) {
            job.resolve(null);
            continue;
          }
          const url = URL.createObjectURL(blob);
          this.thumbs.set(job.page, url);
          if (this.thumbs.size > 400) {
            const [oldPage, oldUrl] = this.thumbs.entries().next().value!;
            this.thumbs.delete(oldPage);
            URL.revokeObjectURL(oldUrl);
          }
          job.resolve(url);
        } catch (e) {
          console.warn('thumbnail', job.page, e);
          job.resolve(null);
        }
      }
    } finally {
      this.thumbRunning = false;
    }
  }
}

/** Lower-cased search text of a sheet's index fields. */
export function searchText(s: SheetMeta): string {
  return [s.page, s.label, s.drawingNo, s.title, s.bookmark, s.rev ? 'rev ' + s.rev : '', s.group, ...s.tags].join(' ').toLowerCase();
}

// ------------------------------------------------------------------ setup helpers

async function newSetMeta(id: string, file: File, pdf: PDFDocumentProxy): Promise<SetMeta> {
  const { PREFS_KEY } = await import('../io/pdf/import-ui');
  const { loadPrefs } = await import('../io/pdf/util');
  const prefs = loadPrefs<PdfImportOptions>(PREFS_KEY, DEFAULT_IMPORT_OPTIONS);
  const { page: _p, scale: _s, mode: _m, ...rest } = prefs;
  void _p;
  void _s;
  void _m;
  const n = pdf.numPages;
  let labels: string[] | null = null;
  try {
    labels = (await pdf.getPageLabels()) as string[] | null;
  } catch {
    labels = null;
  }
  const sheets: SheetMeta[] = [];
  for (let p = 1; p <= n; p++) {
    sheets.push({
      page: p,
      label: labels?.[p - 1]?.trim() || String(p),
      drawingNo: '',
      title: '',
      rev: '',
      bookmark: '',
      group: '',
      paper: '',
      textItems: 0,
      tags: [],
      search: '',
      status: 'source',
      flagged: false,
      indexed: false,
    });
  }
  const meta: SetMeta = {
    v: 1,
    id,
    name: file.name,
    size: file.size,
    pages: n,
    created: Date.now(),
    opened: Date.now(),
    sheets,
    defaults: { ...DEFAULT_IMPORT_OPTIONS, ...rest, scale: 1, mode: 'auto' as SheetMode },
    tabs: [],
    active: 1,
    grouping: '',
  };
  await applyOutline(meta, pdf);
  for (const s of sheets) s.search = searchText(s);
  return meta;
}

interface OutlineEntry {
  title: string;
  page: number;
  depth: number;
}

async function destPage(pdf: PDFDocumentProxy, dest: any): Promise<number> {
  try {
    let d = dest;
    if (typeof d === 'string') d = await pdf.getDestination(d);
    if (!Array.isArray(d) || !d.length) return 0;
    const ref = d[0];
    if (typeof ref === 'number') return ref + 1;
    return (await pdf.getPageIndex(ref)) + 1;
  } catch {
    return 0;
  }
}

/** Bookmarks: per-page titles, and groups when top-level bookmarks span several pages. */
async function applyOutline(meta: SetMeta, pdf: PDFDocumentProxy) {
  let outline: any[] | null = null;
  try {
    outline = await pdf.getOutline();
  } catch {
    outline = null;
  }
  if (!outline?.length) return;
  const entries: OutlineEntry[] = [];
  const walk = async (items: any[], depth: number) => {
    for (const it of items) {
      if (entries.length > 5000) return;
      const page = await destPage(pdf, it.dest);
      if (page) entries.push({ title: String(it.title ?? '').trim(), page, depth });
      if (it.items?.length) await walk(it.items, depth + 1);
    }
  };
  await walk(outline, 0);
  // the deepest bookmark pointing at a page names it
  for (const e of entries) {
    const s = meta.sheets[e.page - 1];
    if (s && e.title && (!s.bookmark || e.depth >= 1)) s.bookmark = e.title.slice(0, 140);
  }
  const tops = entries.filter((e) => e.depth === 0 && e.title).sort((a, b) => a.page - b.page);
  if (tops.length >= 2 && tops.length <= meta.pages * 0.6) {
    let ti = -1;
    for (const s of meta.sheets) {
      while (ti + 1 < tops.length && tops[ti + 1].page <= s.page) ti++;
      s.group = ti >= 0 ? tops[ti].title : 'Front matter';
    }
    meta.grouping = 'bookmarks';
  }
}

/** Edited sheets embedded by a drawing-set export (attachments named sheet-<page>.pidx). */
/** A JSON attachment by file name (e.g. pha.json written by package export). */
export async function readJsonAttachment(pdf: PDFDocumentProxy, fileName: string): Promise<unknown> {
  let att: any;
  try {
    att = await pdf.getAttachments();
  } catch {
    return null;
  }
  if (!att) return null;
  const entries: [string, any][] = att instanceof Map ? [...att.entries()] : Object.entries(att);
  for (const [key, val] of entries) {
    if (String(val?.filename ?? key).toLowerCase() !== fileName.toLowerCase()) continue;
    let content: Uint8Array | null = val?.content ?? null;
    if (!content && typeof (pdf as any).getAttachmentContent === 'function') content = await (pdf as any).getAttachmentContent(key).catch(() => null);
    if (!content) return null;
    try {
      return JSON.parse(new TextDecoder().decode(content));
    } catch {
      return null;
    }
  }
  return null;
}

async function readSheetAttachments(pdf: PDFDocumentProxy): Promise<Map<number, DrawingJSON>> {
  const out = new Map<number, DrawingJSON>();
  let att: any;
  try {
    att = await pdf.getAttachments();
  } catch {
    return out;
  }
  if (!att) return out;
  const entries: [string, any][] = att instanceof Map ? [...att.entries()] : Object.entries(att);
  for (const [key, val] of entries) {
    const name = String(val?.filename ?? key);
    const m = /^sheet-(\d+)\.pidx$/i.exec(name);
    if (!m) continue;
    // pdf.js v6 loads attachment bytes on demand
    let content: Uint8Array | null = val?.content ?? null;
    if (!content && typeof (pdf as any).getAttachmentContent === 'function') {
      try {
        content = await (pdf as any).getAttachmentContent(key);
      } catch {
        content = null;
      }
    }
    if (!content) continue;
    try {
      const json = JSON.parse(new TextDecoder().decode(content));
      if (json?.format === 'pidx') out.set(Number(m[1]), json);
    } catch {
      /* not ours */
    }
  }
  return out;
}

/** Store drawings restored from an exported set as edited sheets of the new set. */
async function restoreSheets(meta: SetMeta, sheets: Map<number, DrawingJSON>) {
  const { ASSET_PDF_IMPORT } = await import('../io/pdf/options');
  const { dataUrlToText, textToDataUrl } = await import('../io/pdf/util');
  for (const [page, json] of sheets) {
    const s = meta.sheets[page - 1];
    if (!s) continue;
    json.info = { ...json.info, props: { ...(json.info?.props ?? {}), 'sheet.package': meta.id, 'sheet.page': String(page) } };
    const tr = json.assets?.[ASSET_PDF_IMPORT];
    if (tr) {
      try {
        const t = JSON.parse(dataUrlToText(tr));
        t.sourceRef = meta.id;
        t.page = page;
        json.assets[ASSET_PDF_IMPORT] = textToDataUrl(JSON.stringify(t));
      } catch {
        /* keep */
      }
    }
    await store.putSheet(meta.id, page, json);
    s.status = 'edited';
  }
}
