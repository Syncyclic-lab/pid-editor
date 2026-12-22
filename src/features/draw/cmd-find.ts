// FIND: non-modal find & replace panel over text, mtext, dimension text, attributes and data.

import type { App } from '../../app/app';
import type { CommandDef } from '../../app/commands';
import type { BBox } from '../../core/geom';
import type { Entity } from '../../core/types';
import { h } from '../../ui/dom';
import { type FindHit, type FindOptions, fieldLabel, findInEntities, replaceAllIn, replaceInField, snippet } from './find-core';
import { DRAW_ICONS } from './icons';

class FindPanel {
  el: HTMLElement;
  private findIn: HTMLInputElement;
  private replIn: HTMLInputElement;
  private chk: Record<'matchCase' | 'wholeWord' | 'text' | 'attribs' | 'data', HTMLInputElement>;
  private scopeSel: HTMLSelectElement;
  private list: HTMLElement;
  private status: HTMLElement;
  private hits: FindHit[] = [];
  private cur = -1;
  /** Ids of the selection the search is limited to. */
  private scopeIds: string[] = [];
  private highlighted: string | null = null;
  private searched = false;
  private offChange: (() => void) | null = null;
  private refreshTimer = 0;

  constructor(private app: App) {
    const mk = (label: string, checked: boolean, title = '') => {
      const i = h('input', { type: 'checkbox' }) as HTMLInputElement;
      i.checked = checked;
      i.addEventListener('change', () => this.searched && this.search(true));
      return { i, el: h('label', { class: 'draw-find-chk', title }, i, label) };
    };
    const mc = mk('Match case', false);
    const ww = mk('Whole words', false);
    const tx = mk('Text', true, 'Text, multiline text and dimension text overrides');
    const at = mk('Attributes', true, 'Group attribute values (tags, line numbers...)');
    const da = mk('Data', true, 'Entity engineering data values');
    this.chk = { matchCase: mc.i, wholeWord: ww.i, text: tx.i, attribs: at.i, data: da.i };
    this.findIn = h('input', { type: 'text', class: 'draw-find-in', placeholder: 'Find what', spellcheck: false }) as HTMLInputElement;
    this.replIn = h('input', { type: 'text', class: 'draw-find-repl', placeholder: 'Replace with', spellcheck: false }) as HTMLInputElement;
    this.scopeSel = h('select', { class: 'draw-find-scope' }, h('option', { value: 'all' }, 'Entire drawing'), h('option', { value: 'sel' }, 'Current selection')) as HTMLSelectElement;
    this.scopeSel.addEventListener('change', () => {
      if (this.scopeSel.value === 'sel' && !this.scopeIds.length) this.scopeIds = [...app.selection];
      if (this.searched) this.search(true);
    });
    this.list = h('div', { class: 'draw-find-list', tabindex: 0 });
    this.status = h('div', { class: 'draw-find-status' }, 'Type a search string and press Find.');
    const btn = (label: string, fn: () => void, cls = '', title = '') => h('button', { class: 'btn ' + cls, title, onclick: fn }, label);
    const head = h(
      'div',
      { class: 'draw-find-head' },
      h('span', null, 'Find and Replace'),
      h('button', { class: 'draw-find-x', title: 'Close (Esc)', html: '&times;', onclick: () => this.close() }),
    );
    this.el = h(
      'div',
      { class: 'draw-find', role: 'dialog', 'aria-label': 'Find and Replace' },
      head,
      h(
        'div',
        { class: 'draw-find-body' },
        h('div', { class: 'draw-find-row' }, h('label', null, 'Find'), this.findIn),
        h('div', { class: 'draw-find-row' }, h('label', null, 'Replace'), this.replIn),
        h('div', { class: 'draw-find-row' }, h('label', null, 'Look in'), this.scopeSel),
        h('div', { class: 'draw-find-opts' }, mc.el, ww.el),
        h('div', { class: 'draw-find-opts' }, tx.el, at.el, da.el),
        h(
          'div',
          { class: 'draw-find-btns' },
          btn('Find', () => this.search(), 'primary draw-find-go', 'Find all matches (Enter)'),
          btn('Replace', () => this.replaceCurrent(), 'draw-find-replace', 'Replace in the current result and go to the next'),
          btn('Replace All', () => this.replaceAll(), 'draw-find-replace-all', 'Replace in all results (one undo step)'),
        ),
        this.status,
        this.list,
        h(
          'div',
          { class: 'draw-find-btns' },
          btn('Zoom to', () => this.zoomTo(this.cur), 'draw-find-zoom', 'Zoom to the current result'),
          btn('Select', () => this.selectCurrent(), 'draw-find-select', 'Select the object of the current result'),
          btn('Select All', () => this.selectAll(), 'draw-find-select-all', 'Select all objects found'),
        ),
      ),
    );
    this.el.addEventListener('keydown', (e) => this.onKey(e));
    // keep pointer / wheel events from reaching the canvas or global handlers
    this.el.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.findIn.addEventListener('input', () => {
      this.searched = false;
      this.status.textContent = 'Press Enter or Find to search.';
    });
    this.makeDraggable(head);
  }

  get isOpen() {
    return !!this.el.parentElement;
  }

  open(query?: string) {
    const app = this.app;
    if (!this.isOpen) {
      document.body.appendChild(this.el);
      const r = app.canvasHost.getBoundingClientRect();
      const w = 340;
      this.el.style.left = Math.max(8, r.right - w - 16) + 'px';
      this.el.style.top = Math.max(8, r.top + 12) + 'px';
      this.offChange = app.doc.on('change', () => this.scheduleRefresh());
    }
    if (app.selection.size) {
      this.scopeIds = [...app.selection];
      this.scopeSel.value = 'sel';
    } else if (this.scopeSel.value === 'sel' && !this.scopeIds.length) this.scopeSel.value = 'all';
    if (query !== undefined) this.findIn.value = query;
    setTimeout(() => {
      this.findIn.focus();
      this.findIn.select();
    }, 0);
    if (this.findIn.value) this.search(true);
  }

  close() {
    if (!this.isOpen) return;
    this.setHighlight(null);
    this.el.remove();
    this.offChange?.();
    this.offChange = null;
    this.app.renderer.over.focus();
  }

  private opts(): FindOptions {
    return {
      matchCase: this.chk.matchCase.checked,
      wholeWord: this.chk.wholeWord.checked,
      text: this.chk.text.checked,
      attribs: this.chk.attribs.checked,
      data: this.chk.data.checked,
    };
  }

  private candidates(): Entity[] {
    const doc = this.app.doc;
    if (this.scopeSel.value === 'sel') return this.scopeIds.map((id) => doc.get(id)).filter((e): e is Entity => !!e);
    return doc.sorted();
  }

  /** Run the search. `keep` keeps the current result index (refresh). */
  search(keep = false) {
    const q = this.findIn.value;
    const prevId = keep && this.cur >= 0 ? this.hits[this.cur]?.id : undefined;
    this.searched = true;
    this.hits = q ? findInEntities(this.candidates(), q, this.opts()) : [];
    if (!q) this.status.textContent = 'Type a search string.';
    else if (!this.hits.length) this.status.textContent = `No matches for "${q}".`;
    else {
      const objs = new Set(this.hits.map((x) => x.id)).size;
      const n = this.hits.reduce((s, x) => s + x.count, 0);
      this.status.textContent = `${n} match${n === 1 ? '' : 'es'} in ${objs} object${objs === 1 ? '' : 's'}.`;
    }
    let idx = prevId ? this.hits.findIndex((x) => x.id === prevId) : -1;
    if (idx < 0 && keep && this.cur >= 0) idx = Math.min(this.cur, this.hits.length - 1);
    if (idx < 0 && this.hits.length) idx = 0;
    this.renderList();
    this.setCurrent(idx, !keep);
  }

  private scheduleRefresh() {
    if (!this.searched || this.refreshTimer) return;
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = 0;
      if (this.isOpen && this.searched) this.search(true);
    }, 30);
  }

  private renderList() {
    this.list.replaceChildren(
      ...this.hits.map((hit, i) => {
        const s = snippet(hit);
        return h(
          'div',
          {
            class: 'draw-find-item',
            'data-i': String(i),
            title: hit.value,
            onclick: () => this.setCurrent(i, true),
            ondblclick: () => this.selectCurrent(),
          },
          h('div', { class: 'draw-find-what' }, h('span', null, fieldLabel(hit)), h('span', { class: 'draw-find-layer' }, hit.layer)),
          h('div', { class: 'draw-find-snip' }, s.before, h('mark', null, s.match), s.after),
        );
      }),
    );
  }

  private setCurrent(i: number, zoom: boolean) {
    this.cur = i;
    this.list.querySelectorAll('.draw-find-item.cur').forEach((n) => n.classList.remove('cur'));
    const row = i >= 0 ? (this.list.children[i] as HTMLElement | undefined) : undefined;
    row?.classList.add('cur');
    row?.scrollIntoView?.({ block: 'nearest' });
    this.setHighlight(i >= 0 ? this.hits[i]?.id ?? null : null);
    if (zoom && i >= 0) this.zoomTo(i);
  }

  private setHighlight(id: string | null) {
    const hl = this.app.renderer.overlay.highlight;
    if (this.highlighted) hl.delete(this.highlighted);
    this.highlighted = id;
    if (id) hl.add(id);
    this.app.renderer.requestOverlay();
  }

  zoomTo(i: number) {
    const hit = this.hits[i];
    const e = hit && this.app.doc.get(hit.id);
    if (!e) return;
    const b: BBox = this.app.scene.bbox(e);
    if (!(b.maxX >= b.minX)) return;
    const s = this.app.doc.settings.symbolScale || 1;
    const size = Math.max(b.maxX - b.minX, b.maxY - b.minY);
    const pad = Math.max(size * 0.75, 40 * s);
    this.app.view.fit({ minX: b.minX - pad, minY: b.minY - pad, maxX: b.maxX + pad, maxY: b.maxY + pad }, 0.04);
    this.app.renderer.requestRender();
  }

  /** PHA highlights are found everywhere but changed and selected only in PHA Prep. */
  private usable(e: Entity): boolean {
    return this.app.scene.pickable?.(e) ?? true;
  }

  private selectCurrent() {
    const hit = this.hits[this.cur];
    if (!hit || !this.app.doc.get(hit.id)) return;
    if (this.app.active) this.app.cancel();
    this.app.select([hit.id], false);
    if (!this.app.selection.size) this.app.message('This object cannot be selected here.', 'warn');
  }

  private selectAll() {
    const ids = [...new Set(this.hits.map((x) => x.id))].filter((id) => this.app.doc.get(id));
    if (!ids.length) return;
    if (this.app.active) this.app.cancel();
    this.app.select(ids, false);
    this.app.message(`${this.app.selection.size} object(s) selected.`);
  }

  private replaceCurrent() {
    if (!this.searched) this.search();
    const hit = this.hits[this.cur];
    if (!hit) return;
    const doc = this.app.doc;
    const e = doc.get(hit.id);
    if (!e) return;
    if (!this.usable(e)) {
      this.app.message('PHA highlights are not changed by Replace.', 'warn');
      return this.setCurrent((this.cur + 1) % this.hits.length, true);
    }
    const r = replaceInField(e, hit.field, this.findIn.value, this.replIn.value, this.opts());
    if (!r) return;
    doc.tx('Replace text', () => doc.update(r.entity));
    this.app.message(`Replaced ${r.count} occurrence(s).`);
    const next = this.cur;
    this.search(false);
    if (this.hits.length) this.setCurrent(Math.min(next, this.hits.length - 1), true);
  }

  private replaceAll() {
    if (!this.searched) this.search();
    const doc = this.app.doc;
    const ids = [...new Set(this.hits.map((x) => x.id))];
    const ents = ids.map((id) => doc.get(id)).filter((e): e is Entity => !!e && this.usable(e));
    const { changed, count } = replaceAllIn(ents, this.findIn.value, this.replIn.value, this.opts());
    if (!changed.length) {
      this.status.textContent = 'Nothing to replace.';
      return;
    }
    doc.tx('Replace all', () => changed.forEach((e) => doc.update(e)));
    this.search(false);
    const msg = `Replaced ${count} occurrence(s) in ${changed.length} object(s).`;
    this.status.textContent = msg + (this.hits.length ? ` ${this.hits.length} result(s) remain.` : '');
    this.app.message(msg);
  }

  private onKey(e: KeyboardEvent) {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      this.close();
    } else if (e.key === 'Enter' && e.target === this.findIn) {
      e.preventDefault();
      this.search();
    } else if (e.key === 'Enter' && e.target === this.replIn) {
      e.preventDefault();
      this.replaceCurrent();
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && this.hits.length && !(e.target instanceof HTMLSelectElement)) {
      e.preventDefault();
      const d = e.key === 'ArrowDown' ? 1 : -1;
      this.setCurrent((this.cur + d + this.hits.length) % this.hits.length, true);
    }
  }

  private makeDraggable(handle: HTMLElement) {
    let start: { x: number; y: number; l: number; t: number } | null = null;
    handle.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      start = { x: e.clientX, y: e.clientY, l: this.el.offsetLeft, t: this.el.offsetTop };
      handle.setPointerCapture(e.pointerId);
    });
    handle.addEventListener('pointermove', (e) => {
      if (!start) return;
      const l = Math.max(0, Math.min(window.innerWidth - 60, start.l + e.clientX - start.x));
      const t = Math.max(0, Math.min(window.innerHeight - 30, start.t + e.clientY - start.y));
      this.el.style.left = l + 'px';
      this.el.style.top = t + 'px';
    });
    handle.addEventListener('pointerup', () => (start = null));
  }
}

let panel: FindPanel | null = null;

export function findPanel(app: App): FindPanel {
  if (!panel) panel = new FindPanel(app);
  return panel;
}

export const FIND_COMMANDS: CommandDef[] = [
  {
    name: 'FIND',
    label: 'Find',
    icon: DRAW_ICONS.find,
    description: 'Find and replace text in text, multiline text, dimension text, group attributes and entity data.',
    shortcut: 'Ctrl+F',
    run: (ctx) => {
      findPanel(ctx.app).open();
    },
  },
];
