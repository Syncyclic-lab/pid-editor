// Workspace switch (Edit | PHA Prep | PHA Update) in the title bar, and the slim PHA toolbars
// that replace the ribbon in the two PHA workspaces.

import { h, svgIcon } from '../ui/dom';
import { NODE_LAYER, type PhaCtx, REDLINE_LAYER, ensureLayer } from './context';
import { PHA_ICONS } from './icons';
import { SELECT_TOOL, installPrep } from './prep';
import { type Workspace, styleOf } from './register';
import { styleSwatch } from './styles';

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
    const b = h('button', { class: 'ws-btn', role: 'tab', 'data-ws': w, onclick: () => app.run(w === 'edit' ? 'EDITMODE' : w === 'prep' ? 'PHAPREP' : 'PHAUPDATE') }, h('span', { html: svgIcon(PHA_ICONS[w], 15) }), LABEL[w]);
    btns.set(w, b);
    seg.appendChild(b);
  }
  shell.quick.after(seg);

  // ---------------------------------------------------------------- toolbar
  const bar = h('div', { class: 'pha-toolbar' });
  shell.root.querySelector('nav.ribbon')!.after(bar);

  const tool = (cmd: string, label: string, icon: string, title?: string) =>
    h('button', { class: 'pha-tool', 'data-cmd': cmd, title: title ?? app.commands.get(cmd)?.description ?? label, onclick: () => app.run(cmd) }, h('span', { html: svgIcon(icon, 18) }), h('span', { class: 'lbl' }, label));
  const sep = () => h('span', { class: 'pha-sep' });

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
    nextRef.textContent = last ? `Last: ${last.ref}` : `Next: ${store.nextRef('recommendation')}`;
  };

  const build = (w: Workspace) => {
    bar.replaceChildren();
    refill = null;
    if (w === 'edit') return;
    const ns = nodeSelect();
    refill = () => {
      ns.fill();
      fillNext();
    };
    if (w === 'prep') {
      bar.append(
        ns.el,
        tool('PHANODE', 'New node', PHA_ICONS.node),
        sep(),
        tool(SELECT_TOOL, 'Select', PHA_ICONS.select),
        tool('NODELINE', 'Highlight line', PHA_ICONS.hline),
        tool('NODEAREA', 'Highlight area', PHA_ICONS.harea),
        tool('NODEFLAG', 'Boundary', PHA_ICONS.flag),
        tool('NODELABEL', 'Boundary, no line', PHA_ICONS.label),
        tool('NODEERASE', 'Erase', PHA_ICONS.erase),
        sep(),
        tool('PHANODES', 'Node list', PHA_ICONS.panel, 'Show the node list'),
      );
    } else {
      bar.append(
        ns.el,
        sep(),
        tool('RLCLOUD', 'Cloud', PHA_ICONS.cloud),
        tool('RLVALVE', 'Valve', PHA_ICONS.valve),
        tool('RLEQUIP', 'Equipment', PHA_ICONS.equip),
        tool('RLINST', 'Instrument', PHA_ICONS.inst),
        tool('RLADD', 'Add line', PHA_ICONS.add),
        tool('RLDELETE', 'Delete', PHA_ICONS.del),
        tool('RLNOTE', 'Note', PHA_ICONS.note),
        tool('RLTAG', 'Tag', PHA_ICONS.tag),
        sep(),
        nextRef,
        tool('PHAPANEL', 'PHA list', PHA_ICONS.panel, 'Show recommendations and clarifications'),
        h('span', { class: 'pha-grow' }),
      );
      if (app.commands.get('LIVESHARE')) bar.append(tool('LIVESHARE', 'Share live', PHA_ICONS.share, 'Share a live view of this drawing with a link'));
    }
    refill();
    paint();
  };

  /** Show which tool is on. */
  const paint = () => {
    const on = store.reg.workspace === 'prep' ? prep.tool : app.active?.def.name;
    for (const b of bar.querySelectorAll<HTMLElement>('.pha-tool')) b.classList.toggle('running', b.dataset.cmd === on);
  };
  const prep = installPrep(c, paint);
  app.on('command-start', paint);
  app.on('command-end', paint);

  // ---------------------------------------------------------------- applying a workspace
  let prevLayer: string | null = null;
  /**
   * In PHA Update every drawing tool draws on REDLINE (library symbols: symbols.ts); restored when leaving.
   * In PHA Prep the highlights must be visible and editable.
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
    const nodes = doc.layers.get(NODE_LAYER);
    if (w === 'prep' && nodes && (!nodes.on || nodes.frozen || nodes.locked)) doc.silently(() => doc.setLayer({ ...nodes, on: true, frozen: false, locked: false }), true);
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
      window.dispatchEvent(new Event('resize'));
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
    { name: 'PHAPREP', label: 'PHA Prep', icon: PHA_ICONS.prep, description: 'PHA Prep workspace: nodes and highlighting.', transparent: true, repeatable: false, run: set('prep') },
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
