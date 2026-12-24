// "Sheets" panel: searchable, filterable, grouped list (or thumbnail grid) of a drawing set.

import type { App } from '../app/app';
import { confirmDialog, contextMenu } from '../ui/dialog';
import { clear, h } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { type SheetManager, sheetName } from './manager';
import { startOver } from './start-over';
import { listSets, deleteSet, type SheetMeta, type SetMeta } from './store';

type Filter = 'all' | 'edited' | 'flagged';

const ICON = {
  open: '<path d="M3 7h6l2 2h10v10H3z"/>',
  grid: '<rect x="4" y="4" width="7" height="7"/><rect x="13" y="4" width="7" height="7"/><rect x="4" y="13" width="7" height="7"/><rect x="13" y="13" width="7" height="7"/>',
  list: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>',
  export: '<path d="M12 15V3"/><path d="M7 8l5-5 5 5"/><path d="M4 15v5h16v-5"/>',
  more: '<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>',
  star: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
};
const svg = (p: string, s = 16) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round">${p}</svg>`;

export interface NavigatorActions {
  openPdf: () => void;
  importSettings: () => void;
  exportSet: () => void;
}

export class SheetNavigator {
  el: HTMLElement;
  private head: HTMLElement;
  private progress: HTMLElement;
  private search: HTMLInputElement;
  private filters: HTMLElement;
  private banner: HTMLElement;
  private list: HTMLElement;
  private filter: Filter = 'all';
  private grid = localStorage.getItem('pid-editor.sheets.view') === 'grid';
  private collapsed = new Set<string>();
  private io: IntersectionObserver | null = null;
  private raf = 0;

  constructor(
    private app: App,
    private mgr: SheetManager,
    private actions: NavigatorActions,
  ) {
    this.head = h('div', { class: 'sp-head' });
    this.progress = h('div', { class: 'sp-progress' });
    this.search = h('input', { class: 'sp-search', type: 'search', placeholder: 'Search sheets, drawing no., tags (P-101)…', spellcheck: false });
    this.search.addEventListener('input', () => this.refresh());
    this.search.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        const first = this.visible()[0];
        if (first) void this.mgr.openSheet(first.page);
      } else if (e.key === 'Escape') {
        this.search.value = '';
        this.refresh();
      }
    });
    this.filters = h('div', { class: 'sp-filters' });
    this.banner = h('div', { class: 'sp-banner' });
    this.list = h('div', { class: 'sp-list' });
    this.el = h('div', { class: 'sheets-panel' }, this.head, this.progress, this.search, this.filters, this.banner, this.list);
    for (const ev of ['set', 'meta', 'active', 'progress'] as const) mgr.on(ev, () => this.refresh());
    this.refresh();
  }

  /** Re-render on the next frame (coalesces bursts of updates). */
  refresh() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.render();
    });
  }

  focusSearch() {
    this.search.focus();
    this.search.select();
  }

  private words(): string[] {
    return this.search.value.toLowerCase().split(/\s+/).filter(Boolean);
  }

  private visible(): SheetMeta[] {
    const set = this.mgr.set;
    if (!set) return [];
    const words = this.words();
    return set.sheets.filter((s) => (this.filter === 'all' || (this.filter === 'edited' ? s.status === 'edited' : s.flagged)) && this.mgr.matches(s, words));
  }

  private iconBtn(icon: string, title: string, onclick: (e: MouseEvent) => void, cls = '') {
    return h('button', { class: 'sp-ico ' + cls, title, html: svg(icon), onclick });
  }

  private render() {
    const set = this.mgr.set;
    this.io?.disconnect();
    this.io = null;
    clear(this.head);
    clear(this.filters);
    clear(this.list);
    this.banner.style.display = 'none';
    this.progress.style.display = 'none';
    if (!set) {
      this.search.style.display = 'none';
      this.renderEmpty();
      return;
    }
    this.search.style.display = '';
    const edited = set.sheets.filter((s) => s.status === 'edited').length;
    const flagged = set.sheets.filter((s) => s.flagged).length;
    this.head.append(
      h('div', { class: 'sp-name', title: `${set.name}\n${set.pages} sheets · ${(set.size / 1048576).toFixed(1)} MB` }, set.name.replace(/\.pdf$/i, '')),
      this.iconBtn(this.grid ? ICON.list : ICON.grid, this.grid ? 'List view' : 'Thumbnail grid', () => {
        this.grid = !this.grid;
        localStorage.setItem('pid-editor.sheets.view', this.grid ? 'grid' : 'list');
        this.render();
      }),
      this.iconBtn(ICON.gear, 'Import settings for sheets of this set', () => this.actions.importSettings()),
      this.iconBtn(ICON.export, 'Export: current sheet, modified sheets or the full updated package', () => this.actions.exportSet()),
      this.iconBtn(ICON.more, 'More', (e) => this.moreMenu(e)),
    );
    const ix = this.mgr.indexing;
    if (ix.running) {
      this.progress.style.display = '';
      clear(this.progress);
      this.progress.append(h('div', { class: 'sp-bar', style: { width: `${Math.round((ix.done / Math.max(1, ix.total)) * 100)}%` } }), h('span', null, `Indexing sheets ${ix.done}/${ix.total}…`));
    }
    const chip = (f: Filter, label: string, n: number) =>
      h(
        'button',
        {
          class: 'sp-chip' + (this.filter === f ? ' on' : ''),
          onclick: () => {
            this.filter = f;
            this.render();
          },
        },
        `${label} ${n}`,
      );
    this.filters.append(chip('all', 'All', set.pages), chip('edited', 'Edited', edited), chip('flagged', 'Flagged', flagged));
    if (!this.mgr.attached) {
      this.banner.style.display = '';
      this.banner.textContent = 'Another drawing is open. Pick a sheet to return to this set.';
    }

    const rows = this.visible();
    if (!rows.length) {
      this.list.append(h('div', { class: 'sp-none' }, this.words().length ? 'No sheet matches the search.' : this.filter === 'edited' ? 'No edited sheets yet.' : 'No flagged sheets.'));
      return;
    }
    const words = this.words();
    if (this.grid) {
      this.io = new IntersectionObserver((entries) => this.onIntersect(entries), { root: this.list, rootMargin: '200px 0px' });
    }
    // groups (bookmarks / drawing-number series) when they exist
    const groups = new Map<string, SheetMeta[]>();
    for (const s of rows) {
      const g = s.group || '';
      let arr = groups.get(g);
      if (!arr) groups.set(g, (arr = []));
      arr.push(s);
    }
    const grouped = groups.size > 1 || (groups.size === 1 && !groups.has(''));
    for (const [g, sheets] of groups) {
      let container: HTMLElement = this.list;
      if (grouped) {
        const closed = this.collapsed.has(g) && !words.length;
        const head = h(
          'button',
          {
            class: 'sp-group' + (closed ? ' closed' : ''),
            onclick: () => {
              if (this.collapsed.has(g)) this.collapsed.delete(g);
              else this.collapsed.add(g);
              this.render();
            },
          },
          h('span', { class: 'caret' }, closed ? '▸' : '▾'),
          h('span', { class: 'gname' }, g || 'Other'),
          h('span', { class: 'gcount' }, String(sheets.length)),
        );
        this.list.append(head);
        if (closed) continue;
      }
      if (this.grid) {
        container = h('div', { class: 'sp-grid' });
        this.list.append(container);
      }
      for (const s of sheets) container.append(this.grid ? this.tile(s) : this.row(s, words));
    }
    this.list.querySelector('.sp-row.active, .sp-tile.active')?.scrollIntoView({ block: 'nearest' });
  }

  private badges(s: SheetMeta): HTMLElement {
    const b = h('span', { class: 'sp-badges' });
    if (s.status === 'edited') b.append(h('span', { class: 'sp-badge edited', title: 'Edited' }, 'Edited'));
    else if (s.status === 'opened') b.append(h('span', { class: 'sp-badge opened', title: 'Opened (no changes)' }, '•'));
    if (s.mode && s.mode !== 'vector') b.append(h('span', { class: 'sp-badge scan', title: 'Scanned sheet (underlay)' }, 'Scan'));
    else if (s.lettering && s.textItems === 0 && !s.mode) b.append(h('span', { class: 'sp-badge scan', title: 'No text found: probably a scanned sheet' }, 'Scan?'));
    return b;
  }

  private tooltip(s: SheetMeta): string {
    return [sheetName(s), `Page ${s.page}${s.label !== String(s.page) ? ` (label ${s.label})` : ''}${s.rev ? ` · Rev ${s.rev}` : ''}${s.paper ? ` · ${s.paper}` : ''}`, s.tags.length ? `Tags: ${s.tags.slice(0, 12).join(', ')}${s.tags.length > 12 ? '…' : ''}` : '']
      .filter(Boolean)
      .join('\n');
  }

  private star(s: SheetMeta) {
    return h('button', {
      class: 'sp-star' + (s.flagged ? ' on' : ''),
      title: s.flagged ? 'Unflag' : 'Flag for review',
      html: svg(ICON.star, 14),
      onclick: (e: MouseEvent) => {
        e.stopPropagation();
        this.mgr.setFlag(s.page, !s.flagged);
      },
    });
  }

  private rowEvents(el: HTMLElement, s: SheetMeta) {
    el.addEventListener('click', () => void this.mgr.openSheet(s.page));
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.sheetMenu(e, s);
    });
  }

  private row(s: SheetMeta, words: string[]): HTMLElement {
    const active = this.mgr.attached && this.mgr.active === s.page;
    const idText = s.drawingNo || (s.label !== String(s.page) ? s.label : `p.${s.page}`);
    const title = s.title || s.bookmark || (s.indexed ? '' : '…');
    const el = h(
      'div',
      { class: 'sp-row' + (active ? ' active' : '') + (s.status === 'edited' ? ' edited' : ''), title: this.tooltip(s), 'data-page': String(s.page) },
      this.star(s),
      h('span', { class: 'sp-pg' }, String(s.page)),
      h('div', { class: 'sp-main' }, h('div', { class: 'sp-dn' }, idText), title ? h('div', { class: 'sp-title' }, title) : null, this.matchedTags(s, words)),
      this.badges(s),
    );
    this.rowEvents(el, s);
    return el;
  }

  /** Tags that matched the search, so the user sees why a sheet is listed. */
  private matchedTags(s: SheetMeta, words: string[]): HTMLElement | null {
    if (!words.length) return null;
    const norm = (x: string) => x.toUpperCase().replace(/[\s\-_./]/g, '');
    const hits = s.tags.filter((t) => words.some((w) => w.length >= 2 && norm(t).includes(norm(w)))).slice(0, 4);
    return hits.length ? h('div', { class: 'sp-tags' }, hits.map((t) => h('span', { class: 'sp-tag' }, t))) : null;
  }

  private tile(s: SheetMeta): HTMLElement {
    const active = this.mgr.attached && this.mgr.active === s.page;
    const img = h('img', { alt: '', draggable: false });
    const el = h(
      'div',
      { class: 'sp-tile' + (active ? ' active' : '') + (s.status === 'edited' ? ' edited' : ''), title: this.tooltip(s), 'data-page': String(s.page) },
      h('div', { class: 'sp-thumb' }, img, this.star(s), this.badges(s)),
      h('div', { class: 'sp-cap' }, s.drawingNo || `p.${s.page}`),
    );
    this.rowEvents(el, s);
    this.io?.observe(el);
    return el;
  }

  private onIntersect(entries: IntersectionObserverEntry[]) {
    for (const en of entries) {
      const el = en.target as HTMLElement;
      const page = Number(el.dataset.page);
      const img = el.querySelector('img')!;
      if (en.isIntersecting) {
        if (img.src) continue;
        void this.mgr.thumb(page).then((url) => {
          if (url && el.isConnected) img.src = url;
        });
      } else if (!img.src) this.mgr.cancelThumb(page);
    }
  }

  private sheetMenu(e: MouseEvent, s: SheetMeta) {
    contextMenu(e.clientX, e.clientY, [
      { label: 'Open', action: () => void this.mgr.openSheet(s.page) },
      { label: s.flagged ? 'Unflag' : 'Flag for review', action: () => this.mgr.setFlag(s.page, !s.flagged) },
      { label: '', separator: true },
      {
        label: s.status === 'edited' ? 'Discard edits (back to original)…' : 'Re-convert with current import settings',
        disabled: s.status === 'source',
        action: async () => {
          if (s.status === 'edited' && !(await confirmDialog('Discard edits', `Discard all changes to ${sheetName(s, false)} and go back to the original page?`, 'Discard', true))) return;
          await this.mgr.revertSheet(s.page);
        },
      },
      { label: 'Copy drawing number', disabled: !s.drawingNo, action: () => void navigator.clipboard?.writeText(s.drawingNo) },
    ]);
  }

  private moreMenu(e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const set = this.mgr.set;
    contextMenu(r.left, r.bottom + 2, [
      { label: 'Open another PDF set…', action: () => this.actions.openPdf() },
      { label: 'Expand all groups', action: () => (this.collapsed.clear(), this.render()) },
      {
        label: 'Collapse all groups',
        action: () => {
          for (const s of set?.sheets ?? []) this.collapsed.add(s.group || '');
          this.render();
        },
      },
      { label: '', separator: true },
      { label: 'Start over…', disabled: !set, action: () => set && void startOver(this.app, this.mgr, set) },
      { label: 'Close set (edits stay stored in this browser)', action: () => void this.mgr.close(false) },
    ]);
  }

  private renderEmpty() {
    this.list.append(
      h(
        'div',
        { class: 'sp-empty' },
        h('div', { class: 'sp-empty-title' }, 'Drawing sets'),
        h('p', null, 'Open a multi-page P&ID PDF to work on it sheet by sheet: search by drawing number, title or tag, edit sheets and export the updated package.'),
        h('button', { class: 'btn primary', onclick: () => this.actions.openPdf() }, 'Open PDF set…'),
      ),
    );
    void listSets().then((sets) => {
      if (this.mgr.set || !sets.length) return;
      const box = h('div', { class: 'sp-recent' }, h('div', { class: 'sp-recent-title' }, 'Stored in this browser'));
      for (const m of sets.slice(0, 12)) box.append(this.recentRow(m));
      this.list.append(box);
    });
  }

  private recentRow(m: SetMeta): HTMLElement {
    const edited = m.sheets.filter((s) => s.status === 'edited').length;
    const row = h(
      'div',
      { class: 'sp-recent-row', title: `Resume ${m.name}`, onclick: () => void this.mgr.resume(m.id) },
      h('div', { class: 'sp-main' }, h('div', { class: 'sp-dn' }, m.name.replace(/\.pdf$/i, '')), h('div', { class: 'sp-title' }, `${m.pages} sheets · ${edited} edited · ${new Date(m.opened).toLocaleDateString()}`)),
      m.fresh
        ? null
        : h('button', {
            class: 'sp-ico',
            title: 'Start over: delete the work, keep the drawing',
            'aria-label': `Start over with ${m.name}`,
            html: svg(ICONS.undo),
            onclick: async (e: MouseEvent) => {
              e.stopPropagation();
              if (await startOver(this.app, this.mgr, m)) this.render();
            },
          }),
      h('button', {
        class: 'sp-ico',
        title: 'Delete from this browser',
        html: '×',
        onclick: async (e: MouseEvent) => {
          e.stopPropagation();
          if (!(await confirmDialog('Delete drawing set', `Delete "${m.name}" and ${edited} edited sheet(s) from this browser? This cannot be undone.`, 'Delete', true))) return;
          await deleteSet(m.id);
          this.render();
        },
      }),
    );
    return row;
  }
}
