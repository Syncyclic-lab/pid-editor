// Application chrome. The drawing fills the window; everything else floats over it: a bar with
// the file and sheet at the top, the tools at the bottom, drawers at the sides that stay closed
// until they are asked for, and one place to find everything else (finder.ts).

import type { App } from '../app/app';
import { clear, h, svgIcon } from './dom';
import { ICONS } from './icons';

export interface ToolButton {
  cmd?: string;
  label?: string;
  icon?: string;
  title?: string;
  /** Kept by the feature modules for the order of importance; tiles are all one size. */
  size?: 'lg' | 'sm';
  onClick?: () => void;
  /** Custom element instead of a button (combos etc). */
  el?: HTMLElement;
  /** Highlight state (toggle buttons). */
  active?: () => boolean;
}

interface Group {
  el: HTMLElement;
  items: HTMLElement;
}

interface Tab {
  id: string;
  order: number;
  btn: HTMLButtonElement;
  panel: HTMLElement;
  groups: Map<string, Group>;
}

export interface PanelDef {
  id: string;
  title: string;
  side: 'left' | 'right';
  el: HTMLElement;
  order?: number;
}

export interface Aid {
  label: string;
  get: () => boolean;
  toggle: () => void;
}

type Side = 'left' | 'right';
const SIDES = ['left', 'right'] as const;

/** Below this width a drawer covers most of the sheet, so it closes once something was chosen in it. */
const ROOMY = 1280;

export class Shell {
  root: HTMLElement;
  topbar: HTMLElement;
  /** Name of the drawing or sheet. */
  titleEl: HTMLElement;
  /** Holds the title and, for a drawing set, the way to other sheets. */
  where: HTMLElement;
  topRight: HTMLElement;
  left: HTMLElement;
  right: HTMLElement;
  canvasHost: HTMLElement;
  /** Messages and what to do next, top centre. */
  hintHost: HTMLElement;
  /** Tool bars, bottom centre. */
  beltHost: HTMLElement;
  /** Modules put ways to continue earlier work here (start screen). */
  startSlot = h('div', { class: 'start-recent' });
  /** All tools by subject; shown in the finder. */
  toolTabs: HTMLElement;
  toolPanels: HTMLElement;
  aids: Aid[] = [];
  /** Name of the open sheet of a drawing set. */
  sheetTitle: () => string | undefined = () => undefined;
  private tabs = new Map<string, Tab>();
  private panels = new Map<string, { def: PanelDef; tab: HTMLButtonElement }>();
  private activePanel: Record<Side, string> = { left: '', right: '' };
  /** Panels available in this workspace (null = all), and what was showing before the limit. */
  private only: Set<string> | null = null;
  private unlimited = this.activePanel;
  private activeButtons: { el: HTMLElement; active: () => boolean }[] = [];
  app!: App;

  constructor(parent: HTMLElement) {
    this.titleEl = h('span', { class: 'doc-title' }, 'Untitled');
    this.where = h('div', { class: 'where' }, this.titleEl);
    this.topRight = h('div', { class: 'top-right' });
    this.topbar = h('header', { class: 'topbar' }, this.where, this.topRight);
    this.toolTabs = h('div', { class: 'tool-tabs' });
    this.toolPanels = h('div', { class: 'tool-panels' });
    this.canvasHost = h('div', { class: 'canvas-host', id: 'canvas-host' });
    this.left = this.drawer('left');
    this.right = this.drawer('right');
    this.hintHost = h('div', { class: 'hint-host cmdline-host' });
    this.beltHost = h('div', { class: 'belt-host' });
    const stage = h('main', { class: 'stage' }, this.canvasHost, this.hintHost, this.beltHost, this.left, this.right);
    this.root = h('div', { class: 'app-root' }, this.topbar, stage);
    parent.appendChild(this.root);
  }

  bind(app: App) {
    this.app = app;
    app.on('settings', () => this.refreshActive());
    app.on('selection', () => this.refreshActive());
    app.on('command-end', () => this.refreshActive());
    app.doc.on('history', () => this.refreshActive());
    app.doc.on('change', () => this.updateTitle());
    app.on('show-panel', (id: string) => this.showPanel(id));
    new ResizeObserver(() => this.updateInsets()).observe(this.canvasHost);
    this.updateTitle();
  }

  updateTitle() {
    const d = this.app.doc;
    const name = this.sheetTitle() || d.info.fileName || d.info.title || 'Untitled';
    this.titleEl.textContent = name.replace(/\.pidx$/i, '');
    this.where.classList.toggle('unsaved', d.dirty && d.entities.size > 0);
    this.titleEl.title = d.dirty ? `${name} (changed since it was saved)` : name;
    document.title = `${d.dirty ? '● ' : ''}${name} — P&ID Studio`;
  }

  /** A square button for the top bar. */
  iconButton(icon: string, title: string, action: () => void, cls = ''): HTMLButtonElement {
    return h('button', { class: `tbtn ${cls}`, title, 'aria-label': title, html: svgIcon(ICONS[icon] ?? icon, 20), onclick: action });
  }

  // ------------------------------------------------------------ all tools, by subject
  addTab(id: string, label: string, order = 50): Tab {
    let t = this.tabs.get(id);
    if (t) return t;
    const btn = h('button', { class: 'rtab', onclick: () => this.selectTab(id) }, label);
    t = { id, order, btn, panel: h('div', { class: 'rpanel', 'data-tab': id }), groups: new Map() };
    this.tabs.set(id, t);
    this.toolTabs.replaceChildren(...[...this.tabs.values()].sort((a, b) => a.order - b.order).map((x) => x.btn));
    this.toolPanels.appendChild(t.panel);
    this.selectTab(this.tabs.keys().next().value!);
    return t;
  }

  selectTab(id: string) {
    for (const t of this.tabs.values()) {
      t.btn.classList.toggle('active', t.id === id);
      t.panel.hidden = t.id !== id;
    }
    this.toolPanels.scrollTop = 0;
  }

  addGroup(tabId: string, groupId: string, label: string): Group {
    const t = this.tabs.get(tabId) ?? this.addTab(tabId, tabId);
    let g = t.groups.get(groupId);
    if (g) return g;
    const items = h('div', { class: 'rgroup-items' });
    const el = h('section', { class: 'rgroup' }, h('h3', { class: 'rgroup-label' }, label), items);
    g = { el, items };
    t.groups.set(groupId, g);
    t.panel.appendChild(el);
    return g;
  }

  /** Add a tool. Missing label/icon/title come from the command definition. */
  addButton(tabId: string, groupId: string, b: ToolButton): HTMLElement {
    const g = this.addGroup(tabId, groupId, groupId);
    if (b.el) {
      g.items.appendChild(b.el);
      return b.el;
    }
    const def = b.cmd ? this.app.commands.get(b.cmd) : undefined;
    const label = b.label ?? def?.label ?? b.cmd ?? '';
    const el = h(
      'button',
      {
        class: 'rbtn',
        title: b.title ?? [def?.description ?? label, def?.shortcut && `(${def.shortcut})`].filter(Boolean).join(' '),
        'data-cmd': b.cmd,
        onclick: () => {
          this.app.emit('tool-chosen');
          if (b.onClick) b.onClick();
          else if (b.cmd) void this.app.run(b.cmd);
        },
      },
      h('span', { class: 'ico', html: svgIcon(b.icon ? ICONS[b.icon] ?? b.icon : def?.icon, 22) }),
      h('span', { class: 'lbl' }, label),
    );
    g.items.appendChild(el);
    if (b.active) this.activeButtons.push({ el, active: b.active });
    return el;
  }

  /** The commands of all tools, by subject. */
  subjects(): { title: string; cmds: string[] }[] {
    return [...this.tabs.values()]
      .sort((a, b) => a.order - b.order)
      .flatMap((t) => [...t.groups.values()])
      .map((g) => ({ title: g.el.querySelector('h3')!.textContent!, cmds: [...g.items.querySelectorAll<HTMLElement>('[data-cmd]')].map((b) => b.dataset.cmd!) }));
  }

  refreshActive() {
    for (const { el, active } of this.activeButtons) el.classList.toggle('on', !!active());
  }

  // ------------------------------------------------------------ drawers
  private drawer(side: Side): HTMLElement {
    const close = h('button', { class: 'dock-x', title: 'Close', 'aria-label': 'Close panel', onclick: () => this.closeDock(side) }, '×');
    const handle = h('div', { class: 'dock-handle', title: 'Drag to resize' });
    const el = h('aside', { class: `dock ${side} collapsed` }, h('div', { class: 'dock-head' }, h('div', { class: 'dock-tabs' }), close), h('div', { class: 'dock-body' }), handle);
    this.makeResizable(handle, el, side);
    return el;
  }

  private dock(side: Side) {
    return side === 'left' ? this.left : this.right;
  }

  addPanel(def: PanelDef) {
    const dock = this.dock(def.side);
    const tab = h('button', { class: 'dtab', onclick: () => this.showPanel(def.id) }, def.title);
    def.el.classList.add('panel');
    def.el.dataset.panel = def.id;
    this.panels.set(def.id, { def, tab });
    const ordered = this.panelsAt(def.side);
    const tabs = dock.querySelector('.dock-tabs')!;
    clear(tabs);
    ordered.forEach((p) => tabs.appendChild(p.tab));
    dock.querySelector('.dock-body')!.appendChild(def.el);
    this.activatePanel(def.side, ordered[0].def.id);
  }

  private panelsAt(side: Side) {
    return [...this.panels.values()].filter((p) => p.def.side === side).sort((a, b) => (a.def.order ?? 50) - (b.def.order ?? 50));
  }

  /** The panels that can be opened now. */
  availablePanels(): PanelDef[] {
    return SIDES.flatMap((s) => this.panelsAt(s)).map((p) => p.def).filter((d) => !this.only || this.only.has(d.id));
  }

  panelOpen(id: string): boolean {
    const p = this.panels.get(id);
    return !!p && this.activePanel[p.def.side] === id && !this.dock(p.def.side).classList.contains('collapsed');
  }

  get roomy(): boolean {
    return window.innerWidth >= ROOMY;
  }

  showPanel(id: string) {
    const p = this.panels.get(id);
    if (!p || (this.only && !this.only.has(id))) return;
    if (!this.roomy) this.closeDock(p.def.side === 'left' ? 'right' : 'left');
    this.activatePanel(p.def.side, id);
    this.dock(p.def.side).classList.remove('collapsed');
    this.updateInsets();
    this.app?.emit('panel', id);
  }

  togglePanel(id: string) {
    const p = this.panels.get(id);
    if (p && this.panelOpen(id)) this.closeDock(p.def.side);
    else this.showPanel(id);
  }

  closeDock(side: Side) {
    this.dock(side).classList.add('collapsed');
    this.updateInsets();
    this.app?.emit('panel', null);
  }

  /** Something was chosen in a drawer: get it out of the way where it hides the sheet. */
  closeIfNarrow(side: Side) {
    if (!this.roomy) this.closeDock(side);
  }

  private activatePanel(side: Side, id: string) {
    this.activePanel[side] = id;
    for (const q of this.panelsAt(side)) {
      q.tab.classList.toggle('active', q.def.id === id);
      q.def.el.style.display = q.def.id === id ? '' : 'none';
    }
  }

  /** Offer only these panels (a workspace with fewer tools); null brings the others back. */
  limitPanels(ids: string[] | null) {
    if (!ids && !this.only) return;
    if (!this.only) this.unlimited = { ...this.activePanel };
    this.only = ids && new Set(ids);
    for (const side of SIDES) {
      const all = this.panelsAt(side);
      const shown = all.filter((p) => !this.only || this.only.has(p.def.id)).map((p) => p.def.id);
      for (const p of all) p.tab.style.display = shown.includes(p.def.id) ? '' : 'none';
      const want = (ids ? this.activePanel : this.unlimited)[side];
      this.activatePanel(side, shown.includes(want) ? want : shown[0] ?? '');
      this.dock(side).classList.toggle('empty', !shown.length);
    }
    this.updateInsets();
  }

  /** What covers the edges of the sheet, so that zooming to fit shows all of it. */
  updateInsets() {
    if (!this.app) return;
    const wide = (d: HTMLElement) => (this.roomy && d.offsetWidth ? d.offsetWidth + 12 : 0);
    this.app.view.insets = { left: wide(this.left), right: wide(this.right), top: 60, bottom: this.beltHost.offsetHeight + 16 };
    // the bars are centred on the part of the sheet that is free
    this.root.style.setProperty('--free-left', `${this.app.view.insets.left}px`);
    this.root.style.setProperty('--free-right', `${this.app.view.insets.right}px`);
  }

  private makeResizable(handle: HTMLElement, dock: HTMLElement, side: Side) {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = dock.getBoundingClientRect().width;
      handle.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        dock.style.width = Math.max(240, Math.min(620, side === 'left' ? startW + dx : startW - dx)) + 'px';
      };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        this.updateInsets();
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
    });
  }

  /** Something small that is always in sight while it matters (the live badge). */
  addStatusItem(el: HTMLElement) {
    this.topRight.prepend(el);
  }
}
