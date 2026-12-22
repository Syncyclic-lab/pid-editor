// PHA module: Edit / PHA Prep / PHA Update workspaces, node highlighting, redlines tied to
// recommendations, and the PHA panel.

import type { App } from '../app/app';
import type { SheetManager } from '../sheets/manager';
import type { Shell } from '../ui/shell';
import type { PhaCtx } from './context';
import { installPanel } from './panel';
import { installPersistence } from './persistence';
import { PhaStore } from './register';
import { noteEditor, phaCommands } from './tools';
import { memoEditor } from './work';
import { installWorkspace } from './workspace';
import './pha.css';

export function registerPha(app: App, shell: Shell) {
  const store = new PhaStore();
  const c: PhaCtx = { app, shell, store, sheets: () => (window as any).sheets as SheetManager | undefined };
  (window as any).pha = store;
  app.commands.registerAll(phaCommands(c));
  app.editors.unshift(noteEditor);
  installPanel(c);
  installPersistence(c);
  installWorkspace(c);
  app.editors.unshift(memoEditor); // (before PHA Prep, which has no editor for highlights)
  shell.addGroup('pid', 'pha', 'PHA');
  for (const [cmd, size] of [['PHAPREP', 'lg'], ['PHAUPDATE', 'lg'], ['RLCLOUD', 'sm'], ['RLNOTE', 'sm'], ['RLTAG', 'sm'], ['PHAPANEL', 'sm'], ['PHANODES', 'sm']] as const) {
    shell.addButton('pid', 'pha', { cmd, size });
  }
  shell.addButton('output', 'export', { cmd: 'PHACSV', size: 'sm' });
  shell.addButton('output', 'export', { cmd: 'PHANODECSV', size: 'sm' });
}
