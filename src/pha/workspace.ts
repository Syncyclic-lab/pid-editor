// Workspace switch (Edit | PHA Prep | PHA Update) in the title bar, and the slim PHA toolbars
// that replace the ribbon in the two PHA workspaces.

import { h, svgIcon } from '../ui/dom';
import { NODE_LAYER, type PhaCtx, REDLINE_LAYER, ensureLayer } from './context';
import { PHA_ICONS } from './icons';
import { type Workspace, styleOf } from './register';
import { cssDash } from './styles';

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
      swatch.innerHTML = n ? `<svg width="26" height="10"><line x1="1" y1="5" x2="25" y2="5" stroke="${styleOf(n).color}" stroke-width="3" stroke-dasharray="${cssDash(styleOf(n).linetype)}"/></svg>` : '';
    };
    sel.addEventListener('change', () => {
      if (sel.value === '__new') {
        sel.value = store.reg.current.node ?? '';
        void app.run('PHANODE');
      } else store.setCurrentNode(sel.value || undefined);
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
        tool('NODELINE', 'Highlight line', PHA_ICONS.hline),
        tool('NODEAREA', 'Highlight area', PHA_ICONS.harea),
        tool('NODEFLAG', 'Boundary', PHA_ICONS.flag),
        tool('NODEERASE', 'Erase', PHA_ICONS.erase),
        sep(),
        tool('PHAPANEL', 'Node list', PHA_ICONS.panel, 'Show the node list'),
      );
    } else {
      const compact = (cmd: string, icon: string) => h('button', { class: 'pha-tool icon', 'data-cmd': cmd, title: app.commands.get(cmd)?.label ?? cmd, onclick: () => app.run(cmd), html: svgIcon(icon, 18) });
      bar.append(
        ns.el,
        compact('PHANODE', PHA_ICONS.node),
        compact('NODELINE', PHA_ICONS.hline),
        compact('NODEAREA', PHA_ICONS.harea),
        compact('NODEFLAG', PHA_ICONS.flag),
        sep(),
        tool('RLCLOUD', 'Cloud', PHA_ICONS.cloud),
        tool('RLADD', 'Add', PHA_ICONS.add),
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
  };

  // ---------------------------------------------------------------- applying a workspace
  let prevLayer: string | null = null;
  /** In PHA Update every drawing tool (and library symbol) draws on REDLINE; restored when leaving. */
  const syncLayer = () => {
    const doc = app.doc;
    if (doc.readOnly) return; // live view: the host's layers and settings arrive as they are
    const w = store.reg.workspace;
    if (w === 'update') {
      if (!doc.layers.has(REDLINE_LAYER)) {
        const clean = !doc.dirty;
        doc.tx('Redline layer', () => ensureLayer(doc, REDLINE_LAYER));
        if (clean) doc.savedRevision = doc.revision; // creating the layer alone is not an edit
      }
      if (doc.settings.currentLayer !== REDLINE_LAYER) {
        prevLayer = doc.settings.currentLayer;
        doc.settings.currentLayer = REDLINE_LAYER;
      }
    } else if (doc.settings.currentLayer === REDLINE_LAYER || doc.settings.currentLayer === NODE_LAYER) {
      doc.settings.currentLayer = prevLayer && doc.layers.has(prevLayer) ? prevLayer : '0';
      prevLayer = null;
    }
    app.emit('settings');
  };

  let shown: Workspace | null = null;
  const apply = () => {
    const w = store.reg.workspace;
    document.body.dataset.workspace = w;
    for (const [k, b] of btns) b.classList.toggle('on', k === w);
    if (shown !== w) {
      if (app.active) app.cancel();
      build(w);
      shown = w;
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
