// Layer manager panel and current-layer combo.

import type { App } from '../app/app';
import { defaultLayer } from '../core/document';
import { LINEWEIGHTS } from '../core/colors';
import type { Layer } from '../core/types';
import { confirmDialog, promptText } from './dialog';
import { clear, h } from './dom';
import { colorPicker, swatchColor } from './properties';

const EYE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 3l18 18"/><path d="M10.6 5.1A10 10 0 0112 5c6 0 10 7 10 7a17 17 0 01-3.2 3.9M6.6 6.6A17 17 0 002 12s4 7 10 7a9.6 9.6 0 004.3-1"/></svg>';
const SUN = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5"/></svg>';
const SNOW = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7"/><path d="M9 4l3 2 3-2M9 20l3-2 3 2"/></svg>';
const LOCK = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/></svg>';
const UNLOCK = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 017.5-2"/></svg>';
const PRINTER = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M7 9V3h10v6"/><rect x="3" y="9" width="18" height="8" rx="1"/><path d="M7 14h10v7H7z"/></svg>';
const NOPRINT = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" opacity=".5"><path d="M7 9V3h10v6"/><rect x="3" y="9" width="18" height="8" rx="1"/><path d="M3 3l18 18"/></svg>';

export class LayersPanel {
  el: HTMLElement;
  private list: HTMLElement;
  private filter: HTMLInputElement;
  private pending = 0;

  constructor(private app: App) {
    this.filter = h('input', { type: 'search', placeholder: 'Filter layers…', class: 'lp-filter' });
    this.filter.addEventListener('input', () => this.render());
    this.filter.addEventListener('keydown', (e) => e.stopPropagation());
    const tb = h(
      'div',
      { class: 'lp-toolbar' },
      h('button', { class: 'btn small', title: 'New layer', onclick: () => this.newLayer() }, '+ New'),
      h('button', { class: 'btn small', title: 'Delete selected layer', onclick: () => this.deleteLayer() }, 'Delete'),
      h('button', { class: 'btn small', title: 'Turn all layers on and thaw', onclick: () => app.run('LAYON') }, 'All on'),
      this.filter,
    );
    this.list = h('div', { class: 'lp-list' });
    this.el = h('div', { class: 'layers' }, tb, this.list);
    app.doc.on('change', (ch) => {
      if (ch.layers || ch.settings || ch.full) this.schedule();
    });
    this.render();
  }

  private selected = '';

  private schedule() {
    if (this.pending) return;
    this.pending = requestAnimationFrame(() => {
      this.pending = 0;
      this.render();
    });
  }

  private set(l: Layer, patch: Partial<Layer>, label = 'Layer property') {
    this.app.doc.tx(label, () => this.app.doc.setLayer({ ...l, ...patch }));
  }

  render() {
    const app = this.app;
    const doc = app.doc;
    clear(this.list);
    const f = this.filter.value.trim().toLowerCase();
    const counts = new Map<string, number>();
    for (const e of doc.entities.values()) counts.set(e.layer, (counts.get(e.layer) ?? 0) + 1);
    const layers = [...doc.layers.values()].filter((l) => !f || l.name.toLowerCase().includes(f)).sort((a, b) => (a.name === '0' ? -1 : b.name === '0' ? 1 : a.name.localeCompare(b.name, undefined, { numeric: true })));
    this.list.appendChild(
      h('div', { class: 'lp-row lp-headrow' }, h('span', null, ''), h('span', null, 'Name'), h('span', { title: 'On/Off' }, 'On'), h('span', { title: 'Freeze' }, 'Frz'), h('span', { title: 'Lock' }, 'Lck'), h('span', { title: 'Plot' }, 'Plt'), h('span', null, 'Color'), h('span', null, 'Linetype'), h('span', null, 'LW')),
    );
    for (const l of layers) {
      const cur = doc.settings.currentLayer === l.name;
      const name = h('span', { class: 'lp-name', title: `${l.name} — ${counts.get(l.name) ?? 0} objects. Double-click to rename.` }, l.name, h('small', null, ` ${counts.get(l.name) ?? 0}`));
      name.addEventListener('dblclick', async () => {
        if (l.name === '0') return;
        const n = await promptText('Rename layer', 'New name', l.name);
        if (n && n !== l.name) {
          if (doc.layers.has(n)) app.message(`Layer "${n}" already exists.`, 'warn');
          else doc.renameLayer(l.name, n);
        }
      });
      const lt = h('select', { class: 'lp-lt' }, [...doc.linetypes.keys()].map((n) => h('option', { value: n }, n)));
      lt.value = l.linetype;
      lt.addEventListener('change', () => this.set(l, { linetype: lt.value }));
      const lw = h('select', { class: 'lp-lw' }, LINEWEIGHTS.map((w) => h('option', { value: String(w) }, w.toFixed(2))));
      lw.value = String(l.lineweight);
      lw.addEventListener('change', () => this.set(l, { lineweight: parseFloat(lw.value) }));
      const sw = h('button', { class: 'lp-color', title: 'Color', style: { background: swatchColor(l.color) } });
      sw.addEventListener('click', (e) => {
        e.stopPropagation();
        const pop = h('div', { class: 'popover' });
        const closePop = () => {
          pop.remove();
          document.removeEventListener('mousedown', off, true);
        };
        const off = (ev: Event) => {
          if (!pop.contains(ev.target as Node)) closePop();
        };
        const cp = colorPicker(l.color, (v) => {
          this.set(l, { color: v || 'FG' });
          closePop();
        });
        pop.appendChild(cp);
        document.body.appendChild(pop);
        const r = sw.getBoundingClientRect();
        pop.style.left = r.left + 'px';
        pop.style.top = r.bottom + 4 + 'px';
        setTimeout(() => document.addEventListener('mousedown', off, true), 0);
      });
      const tbtn = (html: string, title: string, on: () => void) => h('button', { class: 'lp-ico', title, html, onclick: (e: Event) => (e.stopPropagation(), on()) });
      const row = h(
        'div',
        {
          class: 'lp-row' + (cur ? ' current' : '') + (this.selected === l.name ? ' sel' : '') + (!l.on || l.frozen ? ' dim' : ''),
          onclick: (e: MouseEvent) => {
            this.selected = l.name;
            this.list.querySelectorAll('.lp-row.sel').forEach((el) => el.classList.remove('sel'));
            (e.currentTarget as HTMLElement).classList.add('sel');
          },
          ondblclick: (e: MouseEvent) => {
            if ((e.target as HTMLElement).closest('.lp-name,select,button')) return;
            app.doc.setSettings({ currentLayer: l.name });
          },
        },
        h('button', { class: 'lp-cur', title: 'Set current', onclick: (e: Event) => (e.stopPropagation(), l.frozen ? app.message('Cannot set a frozen layer current.', 'warn') : app.doc.setSettings({ currentLayer: l.name })), html: cur ? '&#x2714;' : '' }),
        name,
        tbtn(l.on ? EYE : EYE_OFF, l.on ? 'Turn off' : 'Turn on', () => this.set(l, { on: !l.on })),
        tbtn(l.frozen ? SNOW : SUN, l.frozen ? 'Thaw' : 'Freeze', () => {
          if (cur && !l.frozen) return app.message('Cannot freeze the current layer.', 'warn');
          this.set(l, { frozen: !l.frozen });
        }),
        tbtn(l.locked ? LOCK : UNLOCK, l.locked ? 'Unlock' : 'Lock', () => this.set(l, { locked: !l.locked })),
        tbtn(l.plot ? PRINTER : NOPRINT, l.plot ? 'Do not plot' : 'Plot', () => this.set(l, { plot: !l.plot })),
        sw,
        lt,
        lw,
      );
      this.list.appendChild(row);
    }
  }

  private async newLayer() {
    const doc = this.app.doc;
    let i = 1;
    while (doc.layers.has(`Layer${i}`)) i++;
    const n = await promptText('New layer', 'Layer name', `Layer${i}`);
    if (!n) return;
    if (doc.layers.has(n)) return this.app.message(`Layer "${n}" already exists.`, 'warn');
    doc.tx('New layer', () => doc.setLayer(defaultLayer(n)));
    this.selected = n;
  }

  private async deleteLayer() {
    const n = this.selected;
    const doc = this.app.doc;
    if (!n || !doc.layers.has(n)) return this.app.message('Select a layer row first.', 'warn');
    if (n === '0') return this.app.message('Layer 0 cannot be deleted.', 'warn');
    let count = 0;
    for (const e of doc.entities.values()) if (e.layer === n) count++;
    if (count && !(await confirmDialog('Delete layer', `Layer "${n}" has ${count} objects. They will be moved to layer 0. Continue?`, 'Delete', true))) return;
    doc.deleteLayer(n);
  }
}

/** Ribbon combo showing/setting the current layer. */
export function layerCombo(app: App): HTMLElement {
  const sel = h('select', { class: 'layer-combo', title: 'Current layer' });
  const sw = h('span', { class: 'swatch' });
  const refresh = () => {
    clear(sel);
    const names = [...app.doc.layers.keys()].sort((a, b) => (a === '0' ? -1 : b === '0' ? 1 : a.localeCompare(b, undefined, { numeric: true })));
    for (const n of names) sel.appendChild(h('option', { value: n }, n));
    sel.value = app.doc.settings.currentLayer;
    sw.style.background = swatchColor(app.doc.layers.get(sel.value)?.color);
  };
  sel.addEventListener('change', () => {
    if (app.selection.size) {
      // AutoCAD behavior: with a selection, the combo changes the objects' layer
      const ids = [...app.selection];
      app.doc.tx('Change layer', () => ids.forEach((id) => app.doc.modify(id, (e) => void (e.layer = sel.value))));
      refresh();
      return;
    }
    app.doc.setSettings({ currentLayer: sel.value });
  });
  app.doc.on('change', (ch) => (ch.layers || ch.settings || ch.full) && refresh());
  app.on('selection', () => {
    const ents = app.selectedEntities();
    if (ents.length && ents.every((e) => e.layer === ents[0].layer)) {
      sel.value = ents[0].layer;
      sw.style.background = swatchColor(app.doc.layers.get(ents[0].layer)?.color);
    } else refresh();
  });
  refresh();
  return h('div', { class: 'combo-wrap' }, sw, sel);
}
