// Application chrome: title bar, ribbon, side docks, status bar.

import type { App } from '../app/app';
import { clear, h, svgIcon } from './dom';
import { ICONS } from './icons';

export interface RibbonButton {
  cmd?: string;
  label?: string;
  icon?: string;
  title?: string;
  size?: 'lg' | 'sm';
  onClick?: () => void;
  /** Custom element instead of a button (combos etc). */
  el?: HTMLElement;
  /** Highlight state (toggle buttons). */
  active?: () => boolean;
}

interface Group {
  id: string;
  label: string;
  el: HTMLElement;
  items: HTMLElement;
}

interface Tab {
  id: string;
  label: string;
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
  icon?: string;
}

export interface StatusToggle {
  id: string;
  label: string;
  title: string;
  get: () => boolean;
  toggle: () => void;
  menu?: () => { label: string; checked?: boolean; action: () => void }[];
}

export class Shell {
  root: HTMLElement;
  titleEl: HTMLElement;
  quick: HTMLElement;
  ribbonTabs: HTMLElement;
  ribbonBody: HTMLElement;
  left: HTMLElement;
  right: HTMLElement;
  canvasHost: HTMLElement;
  cmdHost: HTMLElement;
  status: HTMLElement;
  statusLeft: HTMLElement;
  statusRight: HTMLElement;
  coordsEl: HTMLElement;
  private tabs = new Map<string, Tab>();
  private activeTab = '';
  private panels = new Map<string, { def: PanelDef; tab: HTMLButtonElement }>();
  private activePanel: Record<'left' | 'right', string> = { left: '', right: '' };
  /** Panels available in this workspace (null = all), and what was showing before the limit. */
  private only: Set<string> | null = null;
  private unlimited = this.activePanel;
  private toggles: { t: StatusToggle; el: HTMLElement }[] = [];
  private activeButtons: { el: HTMLElement; active: () => boolean }[] = [];
  app!: App;

  constructor(parent: HTMLElement) {
    this.titleEl = h('div', { class: 'doc-title' }, 'Untitled');
    this.quick = h('div', { class: 'quick' });
    const brand = h(
      'div',
      { class: 'brand' },
      h('span', {
        class: 'logo',
        html: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="7" cy="12" r="4"/><path d="M11 12h3"/><path d="M14 8l6 4-6 4z"/></svg>',
      }),
      h('span', { class: 'brand-name' }, 'P&ID Studio'),
    );
    const topbar = h('header', { class: 'topbar' }, brand, this.quick, this.titleEl, h('div', { class: 'top-right', id: 'top-right' }));
    this.ribbonTabs = h('div', { class: 'ribbon-tabs' });
    this.ribbonBody = h('div', { class: 'ribbon-body' });
    const ribbon = h('nav', { class: 'ribbon' }, this.ribbonTabs, this.ribbonBody);
    this.left = h('aside', { class: 'dock left' }, h('div', { class: 'dock-tabs' }), h('div', { class: 'dock-body' }));
    this.right = h('aside', { class: 'dock right' }, h('div', { class: 'dock-tabs' }), h('div', { class: 'dock-body' }));
    this.canvasHost = h('div', { class: 'canvas-host', id: 'canvas-host' });
    const leftHandle = h('div', { class: 'dock-handle left', title: 'Drag to resize' });
    const rightHandle = h('div', { class: 'dock-handle right', title: 'Drag to resize' });
    const main = h('main', { class: 'workspace' }, this.left, leftHandle, h('section', { class: 'canvas-wrap' }, this.canvasHost), rightHandle, this.right);
    this.cmdHost = h('div', { class: 'cmdline-host' });
    this.coordsEl = h('div', { class: 'coords' }, '0, 0');
    this.statusLeft = h('div', { class: 'status-left' }, this.coordsEl);
    this.statusRight = h('div', { class: 'status-right' });
    this.status = h('footer', { class: 'statusbar' }, this.statusLeft, this.statusRight);
    this.root = h('div', { class: 'app-root' }, topbar, ribbon, main, this.cmdHost, this.status);
    parent.appendChild(this.root);
    this.makeResizable(leftHandle, this.left, 'left');
    this.makeResizable(rightHandle, this.right, 'right');
  }

  bind(app: App) {
    this.app = app;
    app.on('cursor', (p: { x: number; y: number }) => {
      this.coordsEl.textContent = `${fmtC(p.x)}, ${fmtC(p.y)}`;
    });
    app.on('settings', () => this.refreshToggles());
    app.on('selection', () => this.refreshActive());
    app.on('command-end', () => this.refreshActive());
    app.doc.on('history', () => this.refreshActive());
    app.doc.on('change', (ch) => {
      if (ch.info || ch.full) this.updateTitle();
      this.updateTitle();
    });
    app.on('show-panel', (id: string) => this.showPanel(id));
    this.updateTitle();
  }

  updateTitle() {
    const d = this.app.doc;
    const name = d.info.fileName || d.info.title || 'Untitled';
    this.titleEl.textContent = (d.dirty ? '● ' : '') + name;
    document.title = `${name} — P&ID Studio`;
  }

  // ------------------------------------------------------------ quick access
  addQuick(cmd: string, icon: string, title: string) {
    const b = h('button', { class: 'qbtn', title, html: svgIcon(ICONS[icon] ?? icon, 18), onclick: () => this.app.run(cmd) });
    this.quick.appendChild(b);
    if (cmd === 'UNDO') this.activeButtons.push({ el: b, active: () => false });
    return b;
  }

  // ------------------------------------------------------------ ribbon
  addTab(id: string, label: string, order = 50): Tab {
    let t = this.tabs.get(id);
    if (t) return t;
    const btn = h('button', { class: 'rtab', onclick: () => this.selectTab(id) }, label);
    const panel = h('div', { class: 'rpanel', 'data-tab': id });
    t = { id, label, order, btn, panel, groups: new Map() };
    this.tabs.set(id, t);
    const sorted = [...this.tabs.values()].sort((a, b) => a.order - b.order);
    clear(this.ribbonTabs);
    sorted.forEach((x) => this.ribbonTabs.appendChild(x.btn));
    this.ribbonBody.appendChild(panel);
    if (!this.activeTab) this.selectTab(id);
    else panel.style.display = 'none';
    return t;
  }

  selectTab(id: string) {
    this.activeTab = id;
    for (const t of this.tabs.values()) {
      t.btn.classList.toggle('active', t.id === id);
      t.panel.style.display = t.id === id ? '' : 'none';
    }
  }

  addGroup(tabId: string, groupId: string, label: string): Group {
    const t = this.tabs.get(tabId) ?? this.addTab(tabId, tabId);
    let g = t.groups.get(groupId);
    if (g) return g;
    const items = h('div', { class: 'rgroup-items' });
    const el = h('div', { class: 'rgroup' }, items, h('div', { class: 'rgroup-label' }, label));
    g = { id: groupId, label, el, items };
    t.groups.set(groupId, g);
    t.panel.appendChild(el);
    return g;
  }

  /** Add a ribbon button. Missing label/icon/title come from the command definition. */
  addButton(tabId: string, groupId: string, b: RibbonButton): HTMLElement {
    const g = this.addGroup(tabId, groupId, groupId);
    if (b.el) {
      g.items.appendChild(b.el);
      return b.el;
    }
    const def = b.cmd ? this.app.commands.get(b.cmd) : undefined;
    const label = b.label ?? def?.label ?? b.cmd ?? '';
    const icon = b.icon ? ICONS[b.icon] ?? b.icon : def?.icon;
    const title =
      b.title ??
      (def ? `${def.label} (${def.name}${def.aliases?.length ? ', ' + def.aliases.join(', ') : ''})${def.shortcut ? ' — ' + def.shortcut : ''}${def.description ? '\n' + def.description : ''}` : label);
    const size = b.size ?? 'sm';
    const el = h(
      'button',
      {
        class: 'rbtn ' + size,
        title,
        onclick: () => (b.onClick ? b.onClick() : b.cmd && this.app.run(b.cmd)),
      },
      h('span', { class: 'ico', html: svgIcon(icon, size === 'lg' ? 26 : 18) }),
      h('span', { class: 'lbl' }, label),
    );
    if (size === 'sm') {
      // small buttons stack in columns of 3
      let col = g.items.lastElementChild as HTMLElement | null;
      if (!col || !col.classList.contains('rcol') || col.childElementCount >= 3) {
        col = h('div', { class: 'rcol' });
        g.items.appendChild(col);
      }
      col.appendChild(el);
    } else g.items.appendChild(el);
    if (b.active) this.activeButtons.push({ el, active: b.active });
    return el;
  }

  refreshActive() {
    for (const { el, active } of this.activeButtons) el.classList.toggle('on', !!active());
  }

  // ------------------------------------------------------------ docks
  addPanel(def: PanelDef) {
    const dock = def.side === 'left' ? this.left : this.right;
    const tabs = dock.querySelector('.dock-tabs')!;
    const body = dock.querySelector('.dock-body')!;
    const tab = h('button', { class: 'dtab', onclick: () => this.showPanel(def.id) }, def.title);
    def.el.classList.add('panel');
    def.el.dataset.panel = def.id;
    this.panels.set(def.id, { def, tab });
    const ordered = [...this.panels.values()].filter((p) => p.def.side === def.side).sort((a, b) => (a.def.order ?? 50) - (b.def.order ?? 50));
    clear(tabs);
    ordered.forEach((p) => tabs.appendChild(p.tab));
    body.appendChild(def.el);
    if (!this.activePanel[def.side] || (def.order ?? 50) < (this.panels.get(this.activePanel[def.side])?.def.order ?? 50)) this.showPanel(def.id);
    else def.el.style.display = 'none';
  }

  showPanel(id: string) {
    const p = this.panels.get(id);
    if (!p || (this.only && !this.only.has(id))) return;
    const side = p.def.side;
    const dock = side === 'left' ? this.left : this.right;
    if (dock.classList.contains('collapsed')) {
      dock.classList.remove('collapsed');
      // the canvas shrinks to make room for the reopened dock
      this.app?.renderer?.resize();
    }
    this.activatePanel(side, id);
  }

  private activatePanel(side: 'left' | 'right', id: string) {
    this.activePanel[side] = id;
    for (const q of this.panels.values()) {
      if (q.def.side !== side) continue;
      q.tab.classList.toggle('active', q.def.id === id);
      q.def.el.style.display = q.def.id === id ? '' : 'none';
    }
  }

  /** Offer only these panels (a workspace with fewer tools); null brings the others back. */
  limitPanels(ids: string[] | null) {
    if (!ids && !this.only) return;
    if (!this.only) this.unlimited = { ...this.activePanel };
    this.only = ids && new Set(ids);
    for (const side of ['left', 'right'] as const) {
      const all = [...this.panels.values()].filter((p) => p.def.side === side);
      const shown = all.filter((p) => !this.only || this.only.has(p.def.id)).map((p) => p.def.id);
      for (const p of all) p.tab.style.display = shown.includes(p.def.id) ? '' : 'none';
      const want = (ids ? this.activePanel : this.unlimited)[side];
      this.activatePanel(side, shown.includes(want) ? want : shown[0] ?? '');
      (side === 'left' ? this.left : this.right).classList.toggle('empty', !shown.length);
    }
    this.app.renderer.resize();
  }

  toggleDock(side: 'left' | 'right') {
    const dock = side === 'left' ? this.left : this.right;
    dock.classList.toggle('collapsed');
    this.app.renderer.resize();
  }

  private makeResizable(handle: HTMLElement, dock: HTMLElement, side: 'left' | 'right') {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = dock.getBoundingClientRect().width;
      handle.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        const w = Math.max(160, Math.min(560, side === 'left' ? startW + dx : startW - dx));
        dock.style.width = w + 'px';
      };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
    });
    handle.addEventListener('dblclick', () => this.toggleDock(side));
  }

  // ------------------------------------------------------------ status bar
  addToggle(t: StatusToggle) {
    const el = h('button', {
      class: 'stoggle',
      title: t.title,
      onclick: () => {
        t.toggle();
        this.refreshToggles();
      },
    }, t.label);
    if (t.menu) {
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        this.app.emit('menu', { x: e.clientX, y: e.clientY, items: t.menu!().map((m) => ({ label: (m.checked ? '✓ ' : ' ') + m.label, action: m.action })) });
      });
    }
    this.statusRight.appendChild(el);
    this.toggles.push({ t, el });
    this.refreshToggles();
    return el;
  }

  addStatusItem(el: HTMLElement, side: 'left' | 'right' = 'right') {
    (side === 'left' ? this.statusLeft : this.statusRight).appendChild(el);
  }

  refreshToggles() {
    for (const { t, el } of this.toggles) el.classList.toggle('on', t.get());
  }
}

function fmtC(n: number) {
  const a = Math.abs(n);
  const d = a >= 10000 ? 1 : a >= 100 ? 2 : 3;
  return n.toFixed(d);
}
