// PHA panel (right dock): recommendations / clarifications with their markups, and the node list.
// Click an item to jump to its markups (opening the sheet in a drawing set); CSV exports for the report.

import { Drawing } from '../core/document';
import { type BBox, bboxIsEmpty } from '../core/geom';
import { shortName } from '../sheets/manager';
import { flashBox } from '../pid/smart/palette';
import { confirmDialog, contextMenu, promptText, toast } from '../ui/dialog';
import { h } from '../ui/dom';
import { type PhaCtx, groupEntities } from './context';
import { PHA_ICONS } from './icons';
import { type PhaItem, cmpRef, itemsCsv, nodesCsv, styleOf } from './register';
import { styleSwatch } from './styles';

interface MarkupRef {
  page: number; // 0 = not a drawing set
  id: string;
  ref?: string;
  type?: string;
  kind: string;
}
interface SheetIndex {
  markups: Map<string, MarkupRef>;
  nodes: Map<string, Set<string>>; // node id -> graphic group ids
}

function indexDoc(doc: Drawing, page: number): SheetIndex {
  const markups = new Map<string, MarkupRef>();
  const nodes = new Map<string, Set<string>>();
  for (const e of doc.entities.values()) {
    const d = e.data;
    if (!d) continue;
    if (d['rl.id'] && !markups.has(d['rl.id'])) markups.set(d['rl.id'], { page, id: d['rl.id'], ref: d['rl.ref'], type: d['rl.type'], kind: d['rl.kind'] ?? 'markup' });
    else if (d['rl.id'] && d['rl.ref'] && !markups.get(d['rl.id'])!.ref) markups.get(d['rl.id'])!.ref = d['rl.ref'];
    if (d['pha.id'] && d['pha.node']) {
      let s = nodes.get(d['pha.node']);
      if (!s) nodes.set(d['pha.node'], (s = new Set()));
      s.add(d['pha.id']);
    }
  }
  return { markups, nodes };
}

export interface PhaIndex {
  sheets: Map<number, SheetIndex>;
}

export function installPanel(c: PhaCtx) {
  const { app, shell, store } = c;
  const index: PhaIndex = { sheets: new Map() };
  const pageName = (page: number) => {
    const set = c.sheets()?.set;
    if (!set || !page) return app.doc.info.fileName?.replace(/\.[^.]+$/, '') || 'This drawing';
    const s = set.sheets[page - 1];
    return s ? shortName(s) : `Page ${page}`;
  };
  const activePage = () => (c.sheets()?.set ? c.sheets()!.active : 0);

  const refreshCurrent = () => {
    index.sheets.set(activePage(), indexDoc(app.doc, activePage()));
  };
  let full = 0;
  const refreshAll = async () => {
    const my = ++full;
    const mgr = c.sheets();
    const next = new Map<number, SheetIndex>();
    if (mgr?.set) {
      for (const d of await mgr.sheetDocs()) next.set(d.page, indexDoc(d.doc, d.page));
    }
    if (my !== full) return;
    index.sheets = next;
    refreshCurrent();
    render();
  };

  // ---------------------------------------------------------------- jump
  const jump = async (page: number, key: 'rl.id' | 'pha.id', ids: string[]) => {
    const mgr = c.sheets();
    if (mgr?.set && page && page !== mgr.active) await mgr.openSheet(page);
    const doc = app.doc;
    const ents = ids.flatMap((id) => groupEntities(doc, key, id));
    if (!ents.length) {
      toast('That markup is no longer on the sheet.', 'warn');
      return;
    }
    const b: BBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const e of ents) {
      const q = app.scene.bbox(e);
      if (bboxIsEmpty(q)) continue;
      b.minX = Math.min(b.minX, q.minX);
      b.minY = Math.min(b.minY, q.minY);
      b.maxX = Math.max(b.maxX, q.maxX);
      b.maxY = Math.max(b.maxY, q.maxY);
    }
    if (!bboxIsEmpty(b)) {
      const pad = Math.max(b.maxX - b.minX, b.maxY - b.minY) * 0.6 + 20 * (doc.settings.symbolScale || 1);
      app.view.fit({ minX: b.minX - pad, minY: b.minY - pad, maxX: b.maxX + pad, maxY: b.maxY + pad }, 0.02);
    }
    // selected when that can be done here (highlights in PHA Prep, redlines elsewhere), else shown
    if (!app.active && ents.every((e) => app.scene.isSelectable(e))) app.select(ents.map((e) => e.id), false);
    if (!app.selection.size || store.reg.workspace === 'prep') flashBox(app, b);
  };

  // ---------------------------------------------------------------- UI
  let tab: 'items' | 'nodes' = 'items';
  let nodeFilter = '';
  const cursor = new Map<string, number>(); // repeated clicks cycle through an item's markups

  const tabs = h('div', { class: 'pha-tabs' });
  const filterSel = h('select', { class: 'pha-filter', title: 'Filter by node', onchange: () => ((nodeFilter = filterSel.value), render()) }) as HTMLSelectElement;
  const tools = h('div', { class: 'pha-ptools' });
  const list = h('div', { class: 'pha-list' });
  const el = h('div', { class: 'pha-panel' }, tabs, h('div', { class: 'pha-pbar' }, filterSel, tools), list);

  const allMarkups = () => [...index.sheets.values()].flatMap((s) => [...s.markups.values()]);
  const markupsByRef = () => {
    const m = new Map<string, MarkupRef[]>();
    for (const x of allMarkups()) {
      const k = x.ref ?? '';
      let a = m.get(k);
      if (!a) m.set(k, (a = []));
      a.push(x);
    }
    return m;
  };
  const sheetsOf = (ms: MarkupRef[]) => [...new Set(ms.map((m) => pageName(m.page)))];

  const itemRow = (it: PhaItem, ms: MarkupRef[]) => {
    const node = store.node(it.node);
    const row = h(
      'div',
      { class: 'pha-item' + (ms.length ? '' : ' none'), title: ms.length ? 'Click to go to its markup' : 'No markup yet' },
      h('div', { class: 'pha-item-head' }, h('b', null, it.ref), it.priority ? h('span', { class: 'pha-prio p' + it.priority }, it.priority) : null, node ? h('span', { class: 'pha-chip', style: { borderColor: styleOf(node).color } }, node.id) : null, h('span', { class: 'pha-count' }, ms.length ? `${ms.length} markup${ms.length > 1 ? 's' : ''}` : '—')),
      h('div', { class: 'pha-item-text' }, it.text || h('i', null, 'no text')),
      ms.length ? h('div', { class: 'pha-item-sheets' }, sheetsOf(ms).join(', ')) : null,
    );
    row.addEventListener('click', () => {
      if (!ms.length) return;
      const i = (cursor.get(it.ref) ?? -1) + 1;
      cursor.set(it.ref, i % ms.length);
      const m = ms[i % ms.length];
      void jump(m.page, 'rl.id', [m.id]);
    });
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      contextMenu(e.clientX, e.clientY, [
        { label: 'Edit text…', action: async () => {
          const t = await promptText(`${it.ref}`, 'Text', it.text);
          if (t !== null) store.upsertItem({ ...it, text: t });
        } },
        ...(it.type === 'recommendation'
          ? (['H', 'M', 'L'] as const).map((p) => ({ label: `Priority ${p === 'H' ? 'High' : p === 'M' ? 'Medium' : 'Low'}`, action: () => void store.upsertItem({ ...it, priority: p }) }))
          : []),
        { label: 'Delete from the list', action: async () => {
          if (await confirmDialog('Delete', `Remove ${it.ref} from the list? Its markups stay on the drawing (untagged).`, 'Delete', true)) store.removeItem(it.ref);
        } },
      ]);
    });
    return row;
  };

  const renderItems = () => {
    const byRef = markupsByRef();
    const items = store.reg.items.filter((i) => !nodeFilter || i.node === nodeFilter);
    const section = (title: string, rows: HTMLElement[]) => (rows.length ? [h('div', { class: 'pha-sec' }, title, h('span', null, String(rows.length))), ...rows] : []);
    const recs = items.filter((i) => i.type === 'recommendation').sort((a, b) => cmpRef(a.ref, b.ref));
    const clars = items.filter((i) => i.type === 'clarification').sort((a, b) => cmpRef(a.ref, b.ref));
    const known = new Set(store.reg.items.map((i) => i.ref));
    const untagged = [...byRef.entries()].filter(([k]) => !k || !known.has(k)).flatMap(([, v]) => v);
    const untaggedRows = nodeFilter
      ? []
      : untagged.map((m) =>
          h('div', { class: 'pha-item untagged', title: 'Click to go there; RLTAG tags it', onclick: () => void jump(m.page, 'rl.id', [m.id]) }, h('div', { class: 'pha-item-head' }, h('b', null, m.ref ?? 'Untagged'), h('span', { class: 'pha-count' }, m.kind)), h('div', { class: 'pha-item-sheets' }, pageName(m.page))),
        );
    list.replaceChildren(
      ...section('Recommendations', recs.map((i) => itemRow(i, byRef.get(i.ref) ?? []))),
      ...section('Clarifications', clars.map((i) => itemRow(i, byRef.get(i.ref) ?? []))),
      ...section('Untagged markups', untaggedRows),
    );
    if (!list.childElementCount) list.append(h('div', { class: 'pha-empty' }, 'No recommendations yet. In PHA Update, add a valve, equipment, line, cloud, note or delete markup and tag it.'));
  };

  const renderNodes = () => {
    const graphics = new Map<string, { page: number; ids: string[] }[]>();
    for (const [page, s] of index.sheets) for (const [node, ids] of s.nodes) {
      let a = graphics.get(node);
      if (!a) graphics.set(node, (a = []));
      a.push({ page, ids: [...ids] });
    }
    const rows = store.reg.nodes.map((n) => {
      const st = styleOf(n);
      const g = graphics.get(n.id) ?? [];
      const row = h(
        'div',
        { class: 'pha-item node' + (store.reg.current.node === n.id ? ' current' : '') },
        h('div', { class: 'pha-item-head' }, h('span', { class: 'pha-swatch' }, styleSwatch(st, 30)), h('b', null, n.id), h('span', { class: 'pha-node-name' }, n.name), h('span', { class: 'pha-count' }, g.length ? `${g.length} sheet${g.length > 1 ? 's' : ''}` : '—')),
        g.length ? h('div', { class: 'pha-item-sheets' }, g.map((x) => pageName(x.page)).join(', ')) : null,
      );
      row.addEventListener('click', () => {
        // a live viewer only jumps to the node; the current node is the host's
        if (!store.readOnly) store.setCurrentNode(n.id);
        if (!g.length) return;
        const i = ((cursor.get(n.id) ?? -1) + 1) % g.length;
        cursor.set(n.id, i);
        void jump(g[i].page, 'pha.id', g[i].ids);
      });
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (store.readOnly) return;
        contextMenu(e.clientX, e.clientY, [
          { label: 'Rename…', action: async () => {
            const t = await promptText(n.id, 'Name', n.name);
            if (t !== null) store.renameNode(n.id, t);
          } },
          { label: 'Make current', action: () => store.setCurrentNode(n.id) },
          { label: 'Delete node', action: async () => {
            if (await confirmDialog('Delete node', `Delete ${n.id} ${n.name}? Its highlights stay on the drawings.`, 'Delete', true)) store.removeNode(n.id);
          } },
        ]);
      });
      return row;
    });
    list.replaceChildren(...rows);
    if (!rows.length) list.append(h('div', { class: 'pha-empty' }, 'No nodes yet. In PHA Prep, click New node, then highlight lines and areas.'));
    if (store.reg.nodes.length >= 60) list.append(h('div', { class: 'pha-empty' }, 'Maximum of 60 nodes reached.'));
  };

  /** Show the PHA panel on one tab (redrawn even when the panel is already showing). */
  const openTab = (next: 'items' | 'nodes') => {
    tab = next;
    render();
    shell.showPanel('pha');
  };

  const render = () => {
    tabs.replaceChildren(
      h('button', { class: 'pha-tab' + (tab === 'items' ? ' on' : ''), onclick: () => ((tab = 'items'), render()) }, `Recommendations (${store.reg.items.length})`),
      h('button', { class: 'pha-tab' + (tab === 'nodes' ? ' on' : ''), onclick: () => ((tab = 'nodes'), render()) }, `Nodes (${store.reg.nodes.length})`),
    );
    filterSel.replaceChildren(h('option', { value: '' }, 'All nodes'), ...store.reg.nodes.map((n) => h('option', { value: n.id }, `${n.id} ${n.name}`)));
    filterSel.value = nodeFilter;
    filterSel.style.display = tab === 'items' ? '' : 'none';
    tools.replaceChildren(
      tab === 'items'
        ? h('button', { class: 'btn small', title: 'Add a recommendation without a markup', onclick: () => void addItem() }, '+ Rec')
        : h('button', { class: 'btn small', onclick: () => void app.run('PHANODE') }, '+ Node'),
      h('button', { class: 'btn small', title: 'Export as CSV', onclick: () => void app.run(tab === 'items' ? 'PHACSV' : 'PHANODECSV') }, 'CSV'),
    );
    if (tab === 'items') renderItems();
    else renderNodes();
  };

  const addItem = async () => {
    const t = await promptText('New recommendation', `Text (${store.nextRef('recommendation')})`);
    if (t === null) return;
    store.upsertItem({ ref: store.nextRef('recommendation'), type: 'recommendation', text: t, node: store.reg.current.node });
  };

  shell.addPanel({ id: 'pha', title: 'PHA', side: 'right', el, order: 30 });

  // ---------------------------------------------------------------- updates
  // Pages whose index is stale. CURRENT = whatever sheet is active when the update runs (a sheet
  // switch swaps the drawing before the manager's active page changes). Other pages are re-read
  // from storage, where a sheet is persisted when it is switched away from.
  const CURRENT = -1;
  const stale = new Set<number>();
  let t = 0;
  let running: Promise<void> | null = null;
  const update = async () => {
    const pages = [...stale];
    stale.clear();
    const mgr = c.sheets();
    const cur = activePage();
    if (!mgr?.set) index.sheets.delete(0);
    for (const p of pages) {
      if (p === CURRENT || p === cur) continue;
      if (!mgr?.set || !p) continue;
      const json = await mgr.sheetJSON(p);
      if (json) {
        const d = new Drawing();
        d.load(json);
        index.sheets.set(p, indexDoc(d, p));
      } else index.sheets.delete(p);
    }
    if (mgr?.set) index.sheets.delete(0);
    refreshCurrent();
    render();
  };
  const schedule = (page: number) => {
    stale.add(page);
    clearTimeout(t);
    t = window.setTimeout(() => {
      running = (running ?? Promise.resolve()).then(update, update);
    }, 250);
  };
  app.doc.on('change', (ch: any) => schedule(ch.full ? CURRENT : activePage()));
  let ws = store.reg.workspace;
  store.on(() => {
    if (ws !== store.reg.workspace) {
      ws = store.reg.workspace;
      if (ws !== 'edit') tab = ws === 'prep' ? 'nodes' : 'items';
    }
    render();
  });
  const mgr = c.sheets();
  mgr?.on('set', () => void refreshAll());
  mgr?.on('active', () => schedule(CURRENT));
  void refreshAll();

  // ---------------------------------------------------------------- exports
  const sheetsByNode = () => {
    const m = new Map<string, string[]>();
    for (const [page, s] of index.sheets) for (const node of s.nodes.keys()) {
      let a = m.get(node);
      if (!a) m.set(node, (a = []));
      a.push(pageName(page));
    }
    return m;
  };
  const base = () => (c.sheets()?.set?.name ?? app.doc.info.fileName ?? 'PHA').replace(/\.[^.]+$/, '');
  app.commands.registerAll([
    { name: 'PHAPANEL', label: 'PHA list', icon: PHA_ICONS.panel, description: 'Show the PHA panel on its recommendations and clarifications.', transparent: true, run: () => openTab('items') },
    { name: 'PHANODES', label: 'Node list', icon: PHA_ICONS.panel, description: 'Show the PHA panel on its node list.', transparent: true, run: () => openTab('nodes') },
    {
      name: 'PHACSV',
      label: 'PHA recommendations (CSV)',
      icon: PHA_ICONS.panel,
      description: 'Export recommendations and clarifications with their markups and sheets as CSV.',
      run: async () => {
        await refreshAll();
        const m = new Map<string, { count: number; sheets: string[] }>();
        for (const [ref, ms] of markupsByRef()) if (ref) m.set(ref, { count: ms.length, sheets: sheetsOf(ms) });
        await app.saveBlob(new Blob(['﻿' + itemsCsv(store.reg, m)], { type: 'text/csv' }), `${base()} - PHA recommendations.csv`);
      },
    },
    {
      name: 'PHANODECSV',
      label: 'PHA node list (CSV)',
      icon: PHA_ICONS.panel,
      description: 'Export the node list (number, name, style, sheets) as CSV.',
      run: async () => {
        await refreshAll();
        await app.saveBlob(new Blob(['﻿' + nodesCsv(store.reg, sheetsByNode())], { type: 'text/csv' }), `${base()} - PHA nodes.csv`);
      },
    },
  ]);
  return { refreshAll, index };
}
