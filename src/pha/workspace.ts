// Workspace switch (Edit | PHA Prep | PHA Update) in the top bar, and the tool bars of the two
// PHA workspaces, which take the place of the one for editing.

import { h, svgIcon } from '../ui/dom';
import { NODE_LAYER, type PhaCtx, REDLINE_LAYER, WORK_LAYER, ensureLayer } from './context';
import { PHA_ICONS } from './icons';
import { SELECT_TOOL, installPrep } from './prep';
import { type Workspace, styleOf } from './register';
import { styleSwatch } from './styles';
import { TOOL_ICONS } from '../ui/tool-icons';
import { beltButton } from '../ui/toolbelt';

const LAST_WS = 'pid-editor.pha.workspace';
export const lastWorkspace = (): Workspace => {
  const v = localStorage.getItem(LAST_WS);
  return v === 'prep' || v === 'update' ? v : 'edit';
};

const LABEL: Record<Workspace, string> = { edit: 'Edit', prep: 'PHA Prep', update: 'PHA Update' };

export function installWorkspace(c: PhaCtx) {
  const { app, shell, store } = c;

  // ---------------------------------------------------------------- switch
  const seg = h('div', { class: 'ws-switch', role: 'tablist', title: 'Workspace' });
  const btns = new Map<Workspace, HTMLButtonElement>();
  for (const w of ['edit', 'prep', 'update'] as Workspace[]) {
    const b = h('button', { class: 'ws-btn', role: 'tab', 'data-ws': w, onclick: () => app.run(w === 'edit' ? 'EDITMODE' : w === 'prep' ? 'PHAPREP' : 'PHAUPDATE') }, h('span', { class: 'ico', html: svgIcon(PHA_ICONS[w], 18) }), h('span', null, LABEL[w]));
    btns.set(w, b);
    seg.appendChild(b);
  }
  shell.where.after(seg);

  // ---------------------------------------------------------------- toolbar
  const bar = h('nav', { class: 'belt pha-toolbar', 'aria-label': 'PHA tools' });
  // the node being worked on, and what the next markup is linked to
  const about = h('div', { class: 'tray pha-about' });
  shell.beltHost.append(about, bar);

  const tool = (cmd: string, label: string, icon: string, key?: string) => {
    const tip = app.commands.get(cmd)?.description ?? label;
    const b = beltButton(label, icon, key ? `${tip} (${key.toUpperCase()})` : tip, () => void app.run(cmd), { 'data-cmd': cmd, ...(key && { 'data-key': key }) });
    b.classList.add('pha-tool');
    return b;
  };
  const sep = () => h('span', { class: 'belt-sep' });

  const nodeSelect = () => {
    const sel = h('select', { class: 'pha-node-sel', title: 'Current node' }) as HTMLSelectElement;
    const swatch = h('span', { class: 'pha-swatch' });
    const fill = () => {
      const reg = store.reg;
      sel.replaceChildren(
        ...(reg.nodes.length ? [] : [h('option', { value: '' }, 'No nodes yet')]),
        ...reg.nodes.map((n) => h('option', { value: n.id }, `${n.id}  ${n.name}`)),
        h('option', { value: '__new' }, '+ New node…'),
      );
      sel.value = reg.current.node ?? '';
      const n = store.currentNode;
      swatch.style.setProperty('--c', n ? styleOf(n).color : 'transparent');
      swatch.dataset.dash = n ? styleOf(n).linetype : '';
      swatch.replaceChildren(...(n ? [styleSwatch(styleOf(n), 26)] : []));
    };
    sel.addEventListener('change', () => {
      if (sel.value === '__new') {
        sel.value = store.reg.current.node ?? '';
        void app.run('PHANODE');
      } else if (!store.readOnly) store.setCurrentNode(sel.value || undefined);
      sel.blur(); // Enter, Esc and Ctrl+Z go to the running tool again
    });
    fill();
    return { el: h('label', { class: 'pha-node' }, h('span', null, 'Node'), swatch, sel), fill };
  };

  let refill: (() => void) | null = null;
  const nextRef = h('button', { class: 'pha-next', title: 'Recommendations and clarifications (PHA panel)', onclick: () => shell.showPanel('pha') });
  const fillNext = () => {
    const last = store.reg.current.last;
    nextRef.textContent = last ? `Last linked to ${last.ref}` : `Next is ${store.nextRef('recommendation')}`;
  };

  const build = (w: Workspace) => {
    bar.replaceChildren();
    about.replaceChildren();
    refill = null;
    if (w === 'edit') return;
    const ns = nodeSelect();
    refill = () => {
      ns.fill();
      fillNext();
    };
    if (w === 'prep') {
      about.append(ns.el, h('button', { class: 'tray-btn', title: 'Create a node; it becomes the current one', onclick: () => app.run('PHANODE') }, 'New node'));
      bar.append(
        tool(SELECT_TOOL, 'Select', TOOL_ICONS.select, 'v'),
        tool('PAN', 'View', TOOL_ICONS.hand, 'h'),
        tool('NODELINE', 'Highlight line', PHA_ICONS.hline, 'l'),
        tool('NODEAREA', 'Highlight area', PHA_ICONS.harea, 'a'),
        tool('NODEFLAG', 'Boundary', PHA_ICONS.flag, 'b'),
        tool('NODELABEL', 'Boundary, no line', PHA_ICONS.label, 'n'),
        sep(),
        tool('WORKCHECK', 'Checkbox', PHA_ICONS.check, 'c'),
        tool('WORKNOTE', 'Working note', PHA_ICONS.memo, 't'),
        sep(),
        tool('NODEERASE', 'Erase', TOOL_ICONS.eraser, 'x'),
        tool('PHANODES', 'Node list', PHA_ICONS.panel),
      );
    } else {
      about.append(ns.el, nextRef);
      bar.append(
        tool('POINTER', 'Select', TOOL_ICONS.select, 'v'),
        tool('PAN', 'View', TOOL_ICONS.hand, 'h'),
        tool('RLPEN', 'Pen', TOOL_ICONS.markup, 'p'),
        tool('RLCLOUD', 'Cloud', PHA_ICONS.cloud, 'c'),
        tool('RLNOTE', 'Note', PHA_ICONS.note, 'n'),
        tool('RLADD', 'Add line', PHA_ICONS.add, 'l'),
        tool('RLVALVE', 'Valve', TOOL_ICONS.valve, 'a'),
        tool('RLINST', 'Instrument', TOOL_ICONS.instrument, 'i'),
        tool('RLEQUIP', 'Equipment', TOOL_ICONS.equipment, 'e'),
        tool('RLDELETE', 'Cross out', PHA_ICONS.del, 'd'),
        tool('ERASER', 'Eraser', TOOL_ICONS.eraser, 'x'),
        tool('RLTAG', 'Link', PHA_ICONS.tag, 't'),
        sep(),
        tool('PHAPANEL', 'PHA list', PHA_ICONS.panel),
      );
    }
    refill();
    paint();
  };

  /** Show which tool is on. */
  const paint = () => {
    const on = store.reg.workspace === 'prep' && app.active?.def.name !== 'PAN' ? prep.tool : app.active?.def.name ?? 'POINTER';
    for (const b of bar.querySelectorAll<HTMLElement>('.pha-tool')) b.classList.toggle('running', b.dataset.cmd === on);
  };
  const prep = installPrep(c, paint);
  app.on('command-start', paint);
  app.on('command-end', paint);

  // ---------------------------------------------------------------- applying a workspace
  let prevLayer: string | null = null;
  /**
   * In PHA Update every drawing tool draws on REDLINE (library symbols: symbols.ts); restored when leaving.
   * In PHA Prep the highlights and working marks must be visible and editable.
   */
  const syncLayer = () => {
    const doc = app.doc;
    if (doc.readOnly) return; // live view: the host's layers and settings arrive as they are
    const w = store.reg.workspace;
    if (w === 'update') {
      if (!doc.layers.has(REDLINE_LAYER)) doc.silently(() => ensureLayer(doc, REDLINE_LAYER));
      if (doc.settings.currentLayer !== REDLINE_LAYER) {
        prevLayer = doc.settings.currentLayer;
        doc.setSettingsSilent({ currentLayer: REDLINE_LAYER });
      }
    } else if (doc.settings.currentLayer === REDLINE_LAYER || doc.settings.currentLayer === NODE_LAYER) {
      doc.setSettingsSilent({ currentLayer: prevLayer && doc.layers.has(prevLayer) ? prevLayer : '0' });
      prevLayer = null;
    }
    for (const name of w === 'prep' ? [NODE_LAYER, WORK_LAYER] : []) {
      const l = doc.layers.get(name);
      if (l && (!l.on || l.frozen || l.locked)) doc.silently(() => doc.setLayer({ ...l, on: true, frozen: false, locked: false }), true);
    }
  };

  let shown: Workspace | null = null;
  const apply = () => {
    const w = store.reg.workspace;
    document.body.dataset.workspace = w;
    for (const [k, b] of btns) b.classList.toggle('on', k === w);
    if (shown !== w) {
      // (a node tool typed in another workspace brings PHA Prep up and goes on there)
      if (app.active && !(w === 'prep' && app.active.def.name === prep.tool)) app.cancel();
      app.clearSelection();
      build(w);
      shown = w;
      shell.limitPanels(w === 'prep' && !store.readOnly ? ['sheets', 'pha'] : null);
      app.renderer?.requestOverlay?.();
      shell.updateInsets();
    } else refill?.();
    syncLayer();
  };
  store.on((why) => {
    if (why === 'workspace' || why === 'load') apply();
    else refill?.();
    if (why === 'workspace') localStorage.setItem(LAST_WS, store.reg.workspace);
  });
  app.doc.on('change', (ch: any) => {
    if (ch.full) queueMicrotask(syncLayer);
  });
  apply();

  const set = (w: Workspace) => () => {
    store.setWorkspace(w);
    app.message(`Workspace: ${LABEL[w]}`);
  };
  app.commands.registerAll([
    { name: 'PHAPREP', label: 'PHA Prep', icon: PHA_ICONS.prep, description: 'PHA Prep workspace: nodes, highlighting, working checkboxes and notes.', transparent: true, repeatable: false, run: set('prep') },
    { name: 'PHAUPDATE', label: 'PHA Update', icon: PHA_ICONS.update, description: 'PHA Update workspace: live redlining tied to recommendations, nodes, live view.', transparent: true, repeatable: false, run: set('update') },
    { name: 'EDITMODE', aliases: ['EDITWS'], label: 'Edit', icon: PHA_ICONS.edit, description: 'Edit workspace: the full drafting feature set.', transparent: true, repeatable: false, run: set('edit') },
    {
      name: 'WORKSPACE',
      aliases: ['WS'],
      label: 'Workspace',
      description: 'Switch workspace: Edit, PHA Prep or PHA Update.',
      repeatable: false,
      run: async (ctx) => {
        const k = await ctx.getKeyword('Workspace [Edit/Prep/Update]', ['Edit', 'Prep', 'Update'], LABEL[store.reg.workspace].replace('PHA ', ''));
        set(k === 'Prep' ? 'prep' : k === 'Update' ? 'update' : 'edit')();
      },
    },
  ]);
}
