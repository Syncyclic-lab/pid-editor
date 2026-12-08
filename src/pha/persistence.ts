// Where the PHA register lives: with the open drawing set (IndexedDB set metadata, and pha.json in
// exported packages), otherwise inside the drawing (info.props.pha, saved in .pidx / autosave).

import type { PhaCtx } from './context';
import { type PhaRegister, emptyRegister, normalizeRegister } from './register';
import { lastWorkspace } from './workspace';

export const PHA_PROP = 'pha';

export function installPersistence(c: PhaCtx) {
  const { app, store } = c;
  let applying = false;

  const load = () => {
    const mgr = c.sheets();
    applying = true;
    try {
      if (mgr?.set) {
        const reg = mgr.set.pha as PhaRegister | undefined;
        // a set opened for the first time starts in the workspace used last
        store.load(reg ?? { ...emptyRegister(), workspace: lastWorkspace() });
      } else {
        const raw = app.doc.info.props?.[PHA_PROP];
        let reg: PhaRegister | null = null;
        try {
          reg = raw ? normalizeRegister(JSON.parse(raw)) : null;
        } catch {
          reg = null;
        }
        // a drawing without PHA data keeps the current workspace
        store.load(reg ?? { ...emptyRegister(), workspace: store.reg.workspace });
      }
    } finally {
      applying = false;
    }
  };

  const save = () => {
    if (applying) return;
    const mgr = c.sheets();
    const json = store.toJSON();
    if (mgr?.set) {
      mgr.set.pha = json;
      mgr.saveMetaSoon();
      return;
    }
    const empty = !json.nodes.length && !json.items.length;
    const props = { ...(app.doc.info.props ?? {}) };
    if (empty && !props[PHA_PROP]) return;
    props[PHA_PROP] = JSON.stringify(json);
    // metadata only: not an undoable edit, but it is a change autosave must store
    app.doc.setInfoSilent({ props });
  };

  store.on((why) => {
    if (why !== 'load') save();
  });
  c.sheets()?.on('set', load);
  app.doc.on('change', (ch: any) => {
    // a sheet switch inside a set keeps the set's register
    if (ch.full && !c.sheets()?.set) load();
  });
  load();
}
