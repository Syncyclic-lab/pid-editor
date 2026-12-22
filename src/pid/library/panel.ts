// Library dock panel: search, collapsible sections (Recent, Favorites, Drawing blocks,
// My Library, built-in categories), SVG thumbnails, click-to-place and drag & drop.

import type { App } from '../../app/app';
import type { Vec2 } from '../../core/geom';
import type { BlockDef, Entity } from '../../core/types';
import { confirmDialog, contextMenu, promptText, type MenuItem } from '../../ui/dialog';
import { clear, h, svgIcon } from '../../ui/dom';
import { LIB_ICONS } from './icons';
import { autoValues, collectDeps, computePlacement, renameBlock, serializeLibrary } from './logic';
import { alignTol, drawingBlocks, placementEntities, requestPlacement, resolveSym } from './place';
import {
  type SymRef,
  deleteUserSymbol,
  getPrefs,
  isFavorite,
  onPrefs,
  onUserLib,
  parseRefKey,
  putUserSymbols,
  refKey,
  renameUserSymbol,
  setPrefs,
  toggleFavorite,
  userLibSync,
} from './store';
import { CATEGORY_ORDER, alignModeOf, builtinSymbols, isDirectional, layerForSymbol, shortLabel } from './symbols';
import { thumbSvg } from './thumbs';

export const DRAG_MIME = 'application/x-pid-symbol';

interface Item {
  ref: SymRef;
  def: BlockDef;
  deps: BlockDef[];
  section: string;
}

export { shortLabel };

export class LibraryPanel {
  el: HTMLElement;
  private search: HTMLInputElement;
  private body: HTMLElement;
  private countEl: HTMLElement;
  private activeKey: string | null = null;
  private pendingRender = 0;

  constructor(private app: App) {
    this.search = h('input', { type: 'search', class: 'pidlib-search', placeholder: 'Search symbols (gate, PT, pump…)', spellcheck: false });
    this.search.addEventListener('input', () => this.render());
    this.search.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.search.value = '';
        this.render();
      } else if (e.key === 'Enter') {
        const first = this.body.querySelector<HTMLElement>('.pidlib-tile');
        first?.click();
      }
      e.stopPropagation();
    });
    const prefs = getPrefs();
    const promptCb = h('input', { type: 'checkbox' });
    promptCb.checked = prefs.promptAttrs;
    promptCb.addEventListener('change', () => setPrefs({ promptAttrs: promptCb.checked }));
    const alignCb = h('input', { type: 'checkbox' });
    alignCb.checked = prefs.autoAlign;
    alignCb.addEventListener('change', () => setPrefs({ autoAlign: alignCb.checked }));
    onPrefs(() => {
      const p = getPrefs();
      promptCb.checked = p.promptAttrs;
      alignCb.checked = p.autoAlign;
    });
    const menuBtn = h('button', { class: 'pidlib-iconbtn', title: 'Library commands', html: svgIcon(LIB_ICONS.menu, 16) });
    menuBtn.addEventListener('click', (e) => {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      contextMenu(r.left, r.bottom + 2, this.menuItems());
    });
    this.countEl = h('span', { class: 'pidlib-count' });
    this.body = h('div', { class: 'pidlib-body' });
    this.el = h(
      'div',
      { class: 'pidlib' },
      h('div', { class: 'pidlib-top' }, this.search, menuBtn),
      h(
        'div',
        { class: 'pidlib-opts' },
        h('label', { title: 'Show the attribute dialog (tag number, loop…) for every placed symbol' }, promptCb, 'Prompt for attributes'),
        h('label', { title: 'Rotate valves and inline symbols onto the pipe under the cursor' }, alignCb, 'Align to pipes'),
      ),
      this.body,
      h('div', { class: 'pidlib-foot' }, this.countEl, h('span', null, 'Click or drag to place · R rotate · F flip · Enter ends')),
    );
    app.doc.on('change', (ch) => {
      if (ch.full || ch.blocks.size) this.scheduleRender();
    });
    onUserLib(() => this.scheduleRender());
    onPrefs(() => this.scheduleRender());
    app.on('command-start', () => this.markActive());
    app.on('command-end', () => {
      this.activeKey = null;
      this.markActive();
    });
    this.render();
  }

  private scheduleRender() {
    if (this.pendingRender) return;
    this.pendingRender = window.setTimeout(() => {
      this.pendingRender = 0;
      this.render();
    }, 60);
  }

  focusSearch() {
    this.search.focus();
    this.search.select();
  }

  private menuItems(): MenuItem[] {
    const run = (c: string) => () => this.app.run(c);
    return [
      { label: 'Insert dialog… (INSERT)', action: run('INSERT') },
      { label: 'Title block… (TITLEBLOCK)', action: run('TITLEBLOCK') },
      { separator: true, label: '' },
      { label: 'Create symbol from selection (BLOCK)', action: run('BLOCK') },
      { label: 'Save group to My Library (LIBSAVE)', action: run('LIBSAVE') },
      { label: 'Import library file… (LIBIMPORT)', action: run('LIBIMPORT') },
      { label: 'Add drawing groups to My Library (LIBIMPORTDWG)', action: run('LIBIMPORTDWG') },
      { label: 'Read groups from a DWG/DXF file… (LIBIMPORTFILE)', action: run('LIBIMPORTFILE') },
      { label: 'Export library… (LIBEXPORT)', action: run('LIBEXPORT') },
      { separator: true, label: '' },
      { label: 'Purge unused groups/layers (PURGE)', action: run('PURGE') },
      { label: 'Clear recent symbols', action: () => setPrefs({ recent: [] }) },
    ];
  }

  // ------------------------------------------------------------ data

  private resolve(ref: SymRef, section: string): Item | null {
    const s = resolveSym(this.app, ref);
    return s ? { ref, def: s.def, deps: s.deps, section } : null;
  }

  private sections(): { id: string; title: string; items: Item[]; empty?: string }[] {
    const prefs = getPrefs();
    const out: { id: string; title: string; items: Item[]; empty?: string }[] = [];
    const recent = prefs.recent.map(parseRefKey).filter(Boolean).map((r) => this.resolve(r!, 'Recent')).filter(Boolean) as Item[];
    if (recent.length) out.push({ id: 'recent', title: 'Recent', items: recent });
    const favs = prefs.favorites.map(parseRefKey).filter(Boolean).map((r) => this.resolve(r!, 'Favorites')).filter(Boolean) as Item[];
    out.push({ id: 'favorites', title: 'Favorites', items: favs, empty: 'Star a symbol (hover ☆) to pin it here.' });
    const dwg = drawingBlocks(this.app).map((def) => ({ ref: { source: 'drawing' as const, name: def.name }, def, deps: [], section: 'Drawing groups' }));
    out.push({ id: 'drawing', title: 'Drawing groups', items: dwg, empty: 'Groups defined in this drawing (imported DWG/DXF groups, BLOCK) appear here.' });
    const mine = [...userLibSync().values()]
      .sort((a, b) => (a.def.category ?? '').localeCompare(b.def.category ?? '') || a.name.localeCompare(b.name))
      .map((e) => ({ ref: { source: 'user' as const, name: e.name }, def: e.def, deps: e.deps ?? [], section: 'My Library' }));
    out.push({ id: 'mine', title: 'My Library', items: mine, empty: 'Save groups here with BLOCK, LIBSAVE, LIBIMPORT or LIBIMPORTDWG.' });
    const byCat = new Map<string, Item[]>();
    for (const def of builtinSymbols()) {
      const c = def.category ?? 'Other';
      if (!byCat.has(c)) byCat.set(c, []);
      byCat.get(c)!.push({ ref: { source: 'builtin', name: def.name }, def, deps: [], section: c });
    }
    const cats = [...byCat.keys()].sort((a, b) => (CATEGORY_ORDER.indexOf(a) + 1 || 99) - (CATEGORY_ORDER.indexOf(b) + 1 || 99));
    for (const c of cats) out.push({ id: 'cat:' + c, title: c, items: byCat.get(c)! });
    return out;
  }

  // ------------------------------------------------------------ render

  render() {
    const q = this.search.value.trim().toLowerCase();
    clear(this.body);
    const secs = this.sections();
    let total = 0;
    if (q) {
      const seen = new Set<string>();
      const hits: Item[] = [];
      const words = q.split(/\s+/);
      for (const s of secs) {
        if (s.id === 'recent' || s.id === 'favorites') continue;
        for (const it of s.items) {
          const k = refKey(it.ref);
          if (seen.has(k)) continue;
          const text = `${it.def.name} ${it.def.description ?? ''} ${it.def.category ?? ''} ${it.section} ${it.def.pid?.tagPrefix ?? ''} ${it.def.pid?.kind ?? ''}`.toLowerCase();
          if (words.every((w) => text.includes(w))) {
            seen.add(k);
            hits.push(it);
          }
        }
      }
      total = hits.length;
      this.body.appendChild(this.section({ id: 'results', title: `Results for "${this.search.value.trim()}"`, items: hits, empty: 'No symbols match.' }, false));
    } else {
      const collapsed = getPrefs().collapsed;
      for (const s of secs) {
        total += s.id.startsWith('cat:') || s.id === 'mine' || s.id === 'drawing' ? s.items.length : 0;
        const isCollapsed = collapsed[s.id] ?? s.id === 'cat:Sheets';
        this.body.appendChild(this.section(s, isCollapsed));
      }
    }
    this.countEl.textContent = `${total} symbol${total === 1 ? '' : 's'}`;
    this.markActive();
  }

  private section(s: { id: string; title: string; items: Item[]; empty?: string }, collapsed: boolean): HTMLElement {
    const grid = h('div', { class: 'pidlib-grid' });
    if (!collapsed) {
      for (const it of s.items) grid.appendChild(this.tile(it));
      if (!s.items.length && s.empty) grid.appendChild(h('div', { class: 'pidlib-empty' }, s.empty));
    }
    const head = h(
      'button',
      { class: 'pidlib-sec-head' + (collapsed ? ' collapsed' : ''), 'aria-expanded': String(!collapsed), title: collapsed ? 'Expand' : 'Collapse' },
      h('span', { class: 'pidlib-chev', html: '<svg width="10" height="10" viewBox="0 0 10 10"><path d="M2 3.5l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>' }),
      h('span', { class: 'pidlib-sec-title' }, s.title),
      h('span', { class: 'pidlib-sec-n' }, String(s.items.length)),
    );
    if (s.id !== 'results')
      head.addEventListener('click', () => {
        const c = { ...getPrefs().collapsed, [s.id]: !collapsed };
        setPrefs({ collapsed: c });
      });
    return h('section', { class: 'pidlib-sec', 'data-sec': s.id }, head, grid);
  }

  private tile(it: Item): HTMLElement {
    const key = refKey(it.ref);
    const fav = isFavorite(it.ref);
    const star = h('button', { class: 'pidlib-star' + (fav ? ' on' : ''), title: fav ? 'Remove from Favorites' : 'Add to Favorites', html: svgIcon(LIB_ICONS.star, 13) });
    star.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleFavorite(it.ref);
    });
    const src = it.ref.source === 'builtin' ? 'Built-in' : it.ref.source === 'user' ? 'My Library' : 'Drawing group';
    const tip = `${shortLabel(it.def)}\n${it.def.name}${it.def.description && shortLabel(it.def) !== it.def.description ? `\n${it.def.description}` : ''}\n${src}${it.def.pid?.tagPrefix ? ` · tag ${it.def.pid.tagPrefix}` : ''}${it.def.pid?.inline ? ' · inline' : ''}\nClick to place, or drag onto the drawing.`;
    const el = h(
      'div',
      { class: 'pidlib-tile', draggable: 'true', title: tip, 'data-key': key, tabindex: '0', role: 'button' },
      h('div', { class: 'pidlib-thumb', html: thumbSvg(it.def, it.deps) }),
      h('div', { class: 'pidlib-name' }, shortLabel(it.def)),
      star,
    );
    el.addEventListener('click', () => this.place(it.ref));
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.place(it.ref);
      }
    });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      contextMenu(e.clientX, e.clientY, this.tileMenu(it));
    });
    el.addEventListener('dragstart', (e) => {
      if (!e.dataTransfer) return;
      e.dataTransfer.setData(DRAG_MIME, key);
      e.dataTransfer.setData('text/plain', it.def.name);
      e.dataTransfer.effectAllowed = 'copy';
      const th = el.querySelector('.pidlib-thumb');
      if (th) e.dataTransfer.setDragImage(th as Element, 28, 28);
      activeDrag = it.ref;
    });
    el.addEventListener('dragend', () => {
      activeDrag = null;
      clearDragPreview(this.app);
    });
    return el;
  }

  private place(ref: SymRef) {
    this.activeKey = refKey(ref);
    requestPlacement(this.app, { ref });
    this.markActive();
  }

  private markActive() {
    for (const t of this.body.querySelectorAll<HTMLElement>('.pidlib-tile')) t.classList.toggle('active', !!this.activeKey && t.dataset.key === this.activeKey && !!this.app.active);
  }

  private tileMenu(it: Item): MenuItem[] {
    const app = this.app;
    const items: MenuItem[] = [
      { label: 'Place', action: () => this.place(it.ref) },
      { label: 'Place exploded', action: () => requestPlacement(app, { ref: it.ref, explode: true }) },
      { label: isFavorite(it.ref) ? 'Remove from Favorites' : 'Add to Favorites', action: () => toggleFavorite(it.ref) },
    ];
    if (it.ref.source === 'drawing') {
      items.push(
        { separator: true, label: '' },
        {
          label: 'Select all references',
          action: () => {
            const ids = [...app.doc.entities.values()].filter((e) => e.type === 'insert' && e.block === it.def.name).map((e) => e.id);
            app.select(ids, false);
            app.message(`${ids.length} reference(s) of ${it.def.name} selected.`);
          },
        },
        {
          label: 'Save to My Library',
          action: () => {
            app.select([], false);
            const ins = [...app.doc.entities.values()].find((e) => e.type === 'insert' && e.block === it.def.name);
            if (ins) {
              app.select([ins.id], false);
              app.run('LIBSAVE');
            } else void saveDefToLibrary(app, it.def);
          },
        },
        {
          label: 'Rename…',
          action: async () => {
            const n = (await promptText('Rename Group', 'New name', it.def.name))?.trim();
            if (!n || n === it.def.name) return;
            if (app.doc.blocks.has(n)) return app.message(`Group "${n}" already exists.`, 'warn');
            app.doc.tx('Rename group', () => renameBlock(app.doc, it.def.name, n));
          },
        },
      );
    }
    if (it.ref.source === 'user') {
      items.push(
        { separator: true, label: '' },
        {
          label: 'Rename…',
          action: async () => {
            const n = (await promptText('Rename Library Symbol', 'New name', it.def.name))?.trim();
            if (!n || n === it.def.name) return;
            if (!(await renameUserSymbol(it.def.name, n))) app.message(`"${n}" already exists in My Library.`, 'warn');
            else this.renameKeys(it.ref, { source: 'user', name: n });
          },
        },
        {
          label: 'Export…',
          action: () => {
            const e = userLibSync().get(it.def.name);
            if (e) void app.saveBlob(new Blob([serializeLibrary([e])], { type: 'application/json' }), `${it.def.name}.pidlib.json`);
          },
        },
        {
          label: 'Delete from My Library…',
          action: async () => {
            if (await confirmDialog('My Library', `Delete "${it.def.name}" from My Library? Drawings that use it keep their copy.`, 'Delete', true)) {
              await deleteUserSymbol(it.def.name);
              this.renameKeys(it.ref, null);
            }
          },
        },
      );
    }
    if (it.ref.source === 'builtin') {
      items.push({ separator: true, label: '' }, { label: 'Copy to My Library (to customise)', action: () => void saveDefToLibrary(app, it.def, 1) });
    }
    return items;
  }

  private renameKeys(from: SymRef, to: SymRef | null) {
    const k = refKey(from);
    const map = (list: string[]) => (to ? list.map((x) => (x === k ? refKey(to) : x)) : list.filter((x) => x !== k));
    const p = getPrefs();
    setPrefs({ favorites: map(p.favorites), recent: map(p.recent) });
  }

  // ------------------------------------------------------------ drag & drop

  /** Wire HTML5 drops of library tiles onto the canvas. */
  installDrop() {
    installDrop(this.app);
  }
}

async function saveDefToLibrary(app: App, def: BlockDef, paperScale?: number) {
  await putUserSymbols([{ name: def.name, def: structuredClone(def), deps: collectDeps((n) => app.doc.blocks.get(n), def), paperScale: paperScale ?? (app.doc.settings.symbolScale || 1) }]);
  app.message(`"${def.name}" saved to My Library.`, 'success');
}

// ---------------------------------------------------------------- drop handling

let activeDrag: SymRef | null = null;
let dropInstalled = false;

function hasMime(e: DragEvent): boolean {
  const t = e.dataTransfer?.types;
  if (!t) return false;
  for (let i = 0; i < t.length; i++) if (t[i] === DRAG_MIME) return true;
  return false;
}

function clearDragPreview(app: App) {
  const o = app.renderer.overlay;
  o.preview = [];
  o.snap = null;
  app.renderer.requestOverlay();
}

function screenPoint(app: App, e: DragEvent): Vec2 {
  const r = app.renderer.over.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

/** Preview of a library symbol following the drag position (aligned to pipes like normal placement). */
function dragPreview(app: App, ref: SymRef, w: Vec2): Entity[] {
  const sym = resolveSym(app, ref);
  if (!sym) return [];
  const def = app.doc.blocks.get(sym.def.name) ?? sym.def;
  const st = { rot: 0, scale: sym.baseScale, flipX: false, flipY: false, baseLocal: null, align: getPrefs().autoAlign };
  const tol = alignTol(app);
  const pl = computePlacement(def, w, st, app.scene.near(w, tol), tol, alignModeOf(def), isDirectional(def));
  const layer = def.pid ? layerForSymbol(def) : app.doc.settings.currentLayer || '0';
  return placementEntities(app, sym, def, pl, layer, autoValues(app.doc, def, new Map())).map((e, i) => ({ ...(e as any), id: '_drag' + i }) as Entity);
}

export function installDrop(app: App) {
  if (dropInstalled) return;
  dropInstalled = true;
  const host = app.canvasHost;
  host.addEventListener('dragover', (e) => {
    if (!hasMime(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    const sp = screenPoint(app, e);
    const snap = app.snap.snap(sp, null);
    const o = app.renderer.overlay;
    o.cursor = sp;
    o.snap = snap.kind ? { p: snap.p, kind: snap.kind } : null;
    o.preview = activeDrag ? dragPreview(app, activeDrag, snap.p) : [];
    app.renderer.requestOverlay();
  });
  host.addEventListener('dragleave', (e) => {
    if (!hasMime(e)) return;
    if (e.relatedTarget && host.contains(e.relatedTarget as Node)) return;
    clearDragPreview(app);
  });
  host.addEventListener('drop', (e) => {
    if (!hasMime(e)) return;
    e.preventDefault();
    e.stopPropagation();
    (e as any).handled = true;
    const ref = parseRefKey(e.dataTransfer?.getData(DRAG_MIME) ?? '') ?? activeDrag;
    const sp = screenPoint(app, e);
    const p = app.snap.snap(sp, null).p;
    clearDragPreview(app);
    activeDrag = null;
    if (!ref) return;
    if (!resolveSym(app, ref)) {
      app.message(`Symbol "${ref.name}" is no longer available.`, 'warn');
      return;
    }
    requestPlacement(app, { ref, point: p });
    app.renderer.over.focus?.();
  });
  // Keep the window-level file-drop overlay out of library drags (registered before main's handlers).
  window.addEventListener('dragover', (e) => {
    if (hasMime(e)) e.stopImmediatePropagation();
  });
  window.addEventListener('drop', (e) => {
    if (!hasMime(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  });
}
