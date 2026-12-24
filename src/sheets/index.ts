// Drawing sets: open a multi-page P&ID PDF as a set of sheets (navigator, tabs, package export).

import type { App } from '../app/app';
import type { DrawingJSON, Entity } from '../core/types';
import { h } from '../ui/dom';
import { confirmDialog, formDialog, isDialogOpen, pickFile } from '../ui/dialog';
import type { Finder } from '../ui/finder';
import type { Shell } from '../ui/shell';
import { type SheetManager as SheetManagerT, SheetManager, sheetName } from './manager';
import { SheetNavigator } from './navigator';
import { startOver } from './start-over';
import * as store from './store';
import { sheetSwitch } from './switch';
import './sheets.css';

declare global {
  interface Window {
    sheets?: SheetManagerT;
  }
}

const ICON_SET = '<rect x="7" y="3" width="13" height="16" rx="1"/><path d="M4 7v14h12"/><path d="M10 8h7M10 11h7M10 14h4"/>';
const ICON_EXPORT_SET = '<rect x="6" y="3" width="12" height="15" rx="1"/><path d="M3 7v14h12"/><path d="M12 13V7"/><path d="M9.5 9.5L12 7l2.5 2.5"/>';

/** Text of an entity that may reference another sheet (connector attributes, notes). */
function refText(e: Entity): string {
  if (e.type === 'insert') return e.attribs.map((a) => a.value).join(' ');
  if (e.type === 'text' || e.type === 'mtext') return (e as any).text ?? '';
  return '';
}

export function registerSheets(app: App, shell: Shell, finder: Finder) {
  const mgr = new SheetManager(app);
  window.sheets = mgr;

  const openPdf = async () => {
    if (app.doc.dirty && app.doc.entities.size && !mgr.attached) {
      if (!(await confirmDialog('Open drawing set', 'Discard unsaved changes to the current drawing?', 'Discard', true))) return;
      app.discardConfirmed = app.doc.revision; // not asked again when the file opens
    }
    const [f] = await pickFile('.pdf');
    if (f) await app.openFile(f, 'open');
  };
  const showNavigator = () => {
    shell.showPanel('sheets');
    nav.focusSearch();
  };

  const importSettings = async () => {
    const set = mgr.set;
    if (!set) return;
    const { importOptionFields, readImportOptions } = await import('../io/pdf/import-ui');
    const d = set.defaults;
    const fields = importOptionFields({ ...d, page: 1, mode: d.mode as any }, d.scale, true);
    const cur = mgr.attached ? mgr.sheet(mgr.active) : undefined;
    if (cur) fields.push({ key: 'reconvert', label: `Re-convert the current sheet now${cur.status === 'edited' ? ' (discards its edits)' : ''}`, type: 'checkbox', value: false });
    const r = await formDialog('Drawing Set – Import Settings', fields, {
      okLabel: 'Save',
      width: 540,
      intro: 'Used when a sheet is opened for the first time. Auto makes vector sheets editable and imports scanned sheets as an underlay.',
    });
    if (!r) return;
    const { page: _p, ...o } = readImportOptions(r);
    void _p;
    mgr.updateDefaults({ ...o, mode: r.mode });
    if (r.reconvert && cur) {
      if (cur.status === 'edited' && !(await confirmDialog('Re-convert sheet', `Discard all changes to ${sheetName(cur, false)}?`, 'Discard', true))) return;
      await mgr.reimportActive();
    }
  };
  const exportSet = async () => (await import('./export')).exportSetDialog(mgr, app);

  const nav = new SheetNavigator(app, mgr, { openPdf, importSettings, exportSet });
  shell.addPanel({ id: 'sheets', title: 'Sheets', side: 'left', el: nav.el, order: 20 });
  sheetSwitch(shell, mgr, () => shell.togglePanel('sheets'));
  let shownFor: string | null = null;
  mgr.on('set', () => {
    app.emit(mgr.set ? 'sheet-open' : 'set-closed');
    if (!mgr.set) shell.closeDock('left');
    // a set of several sheets starts with its list open, where there is room for it
    else if (mgr.set.id !== shownFor && mgr.set.pages > 1 && shell.roomy) shell.showPanel('sheets');
    shownFor = mgr.set?.id ?? null;
  });
  mgr.on('active', () => shell.closeIfNarrow('left'));
  finder.sources.push((q) => {
    const words = q.toLowerCase().split(/\s+/);
    return (mgr.set?.sheets ?? [])
      .filter((s) => s.page !== mgr.active && mgr.matches(s, words))
      .map((s) => ({ label: sheetName(s), about: `Sheet ${s.page}`, icon: ICON_SET, go: () => void mgr.openSheet(s.page) }));
  });

  // Every PDF opens as a drawing set (a one-page PDF is a set of one); inserting a PDF page
  // into the current drawing keeps the classic page-picker dialog.
  const pdfImp = app.importers.find((i) => i.id === 'pdf');
  // the classic one-page import (options dialog) stays available by id / via PDFIMPORT
  if (pdfImp) app.registerImporter({ ...pdfImp, id: 'pdf-page', label: 'PDF page (import options)', exts: [] });
  app.registerImporter({
    id: 'pdf',
    label: 'PDF (.pdf)',
    exts: ['.pdf'],
    open: async (f) => ((await mgr.openFile(f)) ? 'quiet' : false),
    insert: pdfImp?.insert,
  });

  // Off-page connectors: double-click jumps to the referenced sheet.
  app.editors.unshift(async (e) => {
    if (!mgr.set || !mgr.attached || e.type !== 'insert') return false;
    const dn = e.attribs.find((a) => /^(DWG_?NO|DWG|DRAWING|SHEET|REF_DWG)$/i.test(a.tag))?.value ?? '';
    if (!dn.trim()) return false;
    const hits = mgr.findRefs(dn).filter((s) => s.page !== mgr.active);
    if (!hits.length) return false;
    let page = hits[0].page;
    if (hits.length > 1) {
      const r = await formDialog('Go to sheet', [{ key: 'p', label: 'Sheet', type: 'select', value: String(page), options: hits.map((s) => ({ label: sheetName(s), value: String(s.page) })) }], { okLabel: 'Go' });
      if (!r) return true;
      page = Number(r.p);
    }
    await mgr.openSheet(page);
    app.message(`Jumped to ${sheetName(mgr.sheet(page)!, false)}. (Edit connector attributes in Properties.)`);
    return true;
  });

  app.contextMenuProviders.push((a) => {
    if (!mgr.set || a.selection.size !== 1) return [];
    const e = a.doc.get([...a.selection][0]);
    if (!e) return [];
    return mgr
      .findRefs(refText(e))
      .filter((s) => s.page !== mgr.active)
      .slice(0, 4)
      .map((s) => ({ label: `Go to sheet ${sheetName(s)}`, action: () => void mgr.openSheet(s.page) }));
  });

  // Saving a sheet as a project file: embed just its own source page (extracted with pdf-lib),
  // so the .pidx is self-contained and small.
  app.saveTransforms.push(async (json: DrawingJSON) => {
    const props = json.info?.props;
    if (!props?.['sheet.package']) return json;
    const { ASSET_PDF_IMPORT, ASSET_PDF_SOURCE } = await import('../io/pdf/options');
    const { dataUrlToText, textToDataUrl, bytesToDataUrl } = await import('../io/pdf/util');
    const { 'sheet.package': _pkg, 'sheet.page': _pg, ...rest } = props;
    void _pkg;
    void _pg;
    const out: DrawingJSON = { ...json, info: { ...json.info, props: rest }, assets: { ...json.assets } };
    const tr = out.assets[ASSET_PDF_IMPORT];
    if (!tr) return out;
    try {
      const t = JSON.parse(dataUrlToText(tr));
      if (!t.sourceRef) return out;
      const bytes = await store.sourceBytes(t.sourceRef);
      if (!bytes) return out;
      const { PDFDocument } = await import('pdf-lib');
      const src = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
      const one = await PDFDocument.create();
      const [pg] = await one.copyPages(src, [t.page - 1]);
      one.addPage(pg);
      out.assets[ASSET_PDF_SOURCE] = bytesToDataUrl(await one.save({ useObjectStreams: true }), 'application/pdf');
      t.page = 1;
      delete t.sourceRef;
      out.assets[ASSET_PDF_IMPORT] = textToDataUrl(JSON.stringify(t));
    } catch (e) {
      console.warn('Embedding the source page failed', e);
    }
    return out;
  });

  app.sheetScope = { active: () => !!mgr.set && mgr.attached, docs: () => mgr.sheetDocs() };

  // ------------------------------------------------------------ commands
  // Opening a sheet first waits for the running command to end, so commands that open one do not
  // wait for it (they would wait for each other for ever).
  app.register({ name: 'SHEETS', aliases: ['SHEETSET', 'SSM', 'BINDER'], label: 'Sheets', icon: ICON_SET, description: 'Show the drawing-set sheet navigator (search by drawing number, title or tag)', run: () => showNavigator() });
  app.register({ name: 'SHEETOPEN', aliases: ['OPENSET', 'PDFSET'], label: 'Open PDF Set', icon: ICON_SET, repeatable: false, description: 'Open a multi-page P&ID PDF as a drawing set', run: () => void openPdf() });
  app.register({ name: 'SHEETEXPORT', aliases: ['SETEXPORT', 'EXPORTSET'], label: 'Export Set', icon: ICON_EXPORT_SET, repeatable: false, description: 'Export the current sheet, the modified sheets, or the full updated PDF package', run: () => exportSet() });
  app.register({ name: 'SHEETNEXT', aliases: ['NEXTSHEET'], label: 'Next Sheet', shortcut: 'Ctrl+PageDown (tabs)', description: 'Go to the next sheet of the set', run: () => mgr.step(1) });
  app.register({ name: 'SHEETPREV', aliases: ['PREVSHEET'], label: 'Previous Sheet', shortcut: 'Ctrl+PageUp (tabs)', description: 'Go to the previous sheet of the set', run: () => mgr.step(-1) });
  app.register({ name: 'SHEETSETTINGS', aliases: ['SETIMPORT'], label: 'Set Import Settings', description: 'Import settings for sheets of the open drawing set', run: () => void importSettings() });
  app.register({ name: 'SHEETCLOSE', aliases: ['CLOSESET'], label: 'Close Set', description: 'Close the drawing set (edits stay stored in this browser)', run: () => void mgr.close(false).catch((e) => app.reportError(e)) });
  app.register({ name: 'SHEETRESET', aliases: ['STARTOVER', 'RESETSET'], label: 'Start Over', icon: 'undo', repeatable: false, description: 'Delete all work on this drawing set and start again from the original file', run: () => void (mgr.set && startOver(app, mgr, mgr.set)) });
  app.register({
    name: 'SHEETGOTO',
    aliases: ['GOTOSHEET', 'GOSHEET'],
    label: 'Go to Sheet',
    description: 'Open a sheet by page number, drawing number, title or tag',
    run: async (ctx) => {
      if (!mgr.set) {
        ctx.print('No drawing set is open.');
        return;
      }
      const q = (await ctx.getString({ prompt: 'Sheet (page, drawing no., title or tag)', spaces: true })).trim();
      if (!q) return;
      const set = mgr.set;
      let target = /^\d+$/.test(q) && Number(q) <= set.pages ? set.sheets[Number(q) - 1] : undefined;
      target ??= mgr.findRefs(q)[0] ?? set.sheets.find((s) => mgr.matches(s, q.toLowerCase().split(/\s+/)));
      if (!target) {
        ctx.print(`No sheet matches "${q}".`);
        return;
      }
      const { page } = target;
      void mgr.openSheet(page).then(() => mgr.active === page && app.message(`Opened ${sheetName(mgr.sheet(page)!)}.`), (e) => app.reportError(e));
    },
  });

  shell.addGroup('insert', 'sheets', 'Drawing Set');
  shell.addButton('insert', 'sheets', { cmd: 'SHEETOPEN', size: 'lg', label: 'Open PDF Set' });
  shell.addButton('insert', 'sheets', { cmd: 'SHEETS', label: 'Sheets' });
  shell.addButton('insert', 'sheets', { cmd: 'SHEETEXPORT', label: 'Export Set' });
  shell.addButton('insert', 'sheets', { cmd: 'SHEETGOTO', label: 'Go to Sheet' });
  shell.addButton('output', 'export', { cmd: 'SHEETEXPORT', label: 'Export Set' });

  // Ctrl+PageUp / Ctrl+PageDown (and Alt+PageUp / Alt+PageDown) cycle the sheet tabs
  window.addEventListener(
    'keydown',
    (e) => {
      if (!mgr.set || isDialogOpen() || (e.key !== 'PageDown' && e.key !== 'PageUp') || !(e.ctrlKey || e.altKey)) return;
      e.preventDefault();
      e.stopPropagation();
      mgr.cycleTab(e.key === 'PageDown' ? 1 : -1);
    },
    true,
  );

  // Earlier drawing sets, on the start screen.
  const showEarlier = async () => {
    const sets = (await store.listSets()).slice(0, 4);
    if (mgr.set) return;
    if (!sets.length) return shell.startSlot.replaceChildren();
    shell.startSlot.replaceChildren(
      h('h2', null, 'Continue where you left off'),
      ...sets.map((m) => {
        const edited = m.sheets.filter((s) => s.status === 'edited').length;
        const resume = h('button', { class: 'start-set', onclick: () => void mgr.resume(m.id).catch((e) => app.reportError(e)) }, h('b', null, m.name), h('span', null, `${m.pages} ${m.pages === 1 ? 'sheet' : 'sheets'}${edited ? `, ${edited} edited` : ''}`), h('span', null, new Date(m.opened).toLocaleDateString()));
        const again = async () => (await startOver(app, mgr, m)) && showEarlier();
        return h('div', { class: 'start-row' }, resume, m.fresh ? null : h('button', { class: 'start-over', title: 'Delete the work on this drawing and keep the file', 'aria-label': `Start over with ${m.name}`, onclick: () => void again() }, 'Start over'));
      }),
    );
  };
  app.on('ready', () => void showEarlier());
  app.on('set-closed', () => void showEarlier());
}
