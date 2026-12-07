import type { App } from '../../app/app';
import type { Shell } from '../../ui/shell';
import { installAttDisp, registerBlockTools, setEditTarget } from './blocks';
import { LIB_ICONS } from './icons';
import './library.css';
import { LibraryPanel, installDrop } from './panel';
import { registerPlacement, requestPlacement } from './place';
import { loadUserLib } from './store';
import { registerTitleBlock } from './titleblock';

/** Symbol library: ISA symbols, library panel, block/attribute tools, title blocks. */
export function registerPidLibrary(app: App, shell: Shell) {
  registerPlacement(app, LIB_ICONS);
  registerBlockTools(app, LIB_ICONS);
  registerTitleBlock(app, LIB_ICONS);
  installAttDisp(app);

  const panel = new LibraryPanel(app);
  shell.addPanel({ id: 'library', title: 'Library', side: 'left', order: 10, el: panel.el });
  installDrop(app);
  loadUserLib()
    .then(() => panel.render())
    .catch((e) => console.warn('My Library could not be loaded', e));

  const libVisible = () => panel.el.style.display !== 'none' && !shell.left.classList.contains('collapsed');
  app.register({
    name: 'LIBRARY',
    aliases: ['LIB', 'SYMBOLS', 'TOOLPALETTES', 'TP'],
    label: 'Library',
    icon: LIB_ICONS.library,
    description: 'Show or hide the P&ID symbol library panel.',
    transparent: true,
    repeatable: false,
    run: () => {
      if (libVisible()) shell.toggleDock('left');
      else {
        shell.showPanel('library');
        app.renderer.resize();
        panel.focusSearch();
      }
      shell.refreshActive();
    },
  });

  // Double-click a symbol with attributes: edit its attributes.
  app.editors.push((e) => {
    if (e.type !== 'insert' || !e.attribs?.length) return false;
    setEditTarget(e.id);
    void app.run('ATTEDIT');
    return true;
  });

  // Right-click on a single selected block reference.
  app.contextMenuProviders.push((a) => {
    const sel = a.selectedEntities();
    if (sel.length !== 1 || sel[0].type !== 'insert') return [];
    const e = sel[0];
    const items = [];
    if (e.attribs.length) items.push({ label: 'Edit Attributes…', cmd: 'EATTEDIT' });
    items.push({ label: 'Synchronize Attributes', cmd: 'ATTSYNC' }, { label: 'Redefine Block…', cmd: 'BREDEFINE' }, { label: 'Rename Block…', cmd: 'RENAME' }, { label: 'Save Block to My Library', cmd: 'LIBSAVE' });
    return items;
  });

  // ---------------------------------------------------------------- ribbon
  shell.addGroup('pid', 'symbols', 'Symbols');
  shell.addButton('pid', 'symbols', { cmd: 'LIBRARY', size: 'lg', active: libVisible });
  shell.addButton('pid', 'symbols', { cmd: 'INSERT', size: 'lg' });
  const quick: [string, string, string][] = [
    ['PID_VALVE_GATE', 'Gate', 'gate'],
    ['PID_VALVE_GLOBE', 'Globe', 'globe'],
    ['PID_VALVE_CHECK', 'Check', 'check'],
    ['PID_VALVE_CONTROL', 'Control Valve', 'control'],
    ['PID_INST_FIELD', 'Instrument', 'bubble'],
    ['PID_EQ_PUMP_CENTRIFUGAL', 'Pump', 'pump'],
    ['PID_EQ_VESSEL_VERTICAL', 'Vessel', 'vessel'],
  ];
  for (const [name, label, icon] of quick) {
    shell.addButton('pid', 'symbols', {
      label,
      icon: LIB_ICONS[icon],
      title: `Place ${label.toLowerCase()} (${name}) — aligns to the pipe under the cursor; R rotates, F flips, Enter ends`,
      onClick: () => void requestPlacement(app, { ref: { source: 'builtin', name } }),
    });
  }
  shell.addGroup('pid', 'blocks', 'Blocks');
  shell.addButton('pid', 'blocks', { cmd: 'BLOCK', size: 'lg', label: 'Create Block' });
  shell.addButton('pid', 'blocks', { cmd: 'BREDEFINE', label: 'Redefine' });
  shell.addButton('pid', 'blocks', { cmd: 'ATTEDIT', label: 'Edit Attributes' });
  shell.addButton('pid', 'blocks', { cmd: 'PURGE' });
  shell.addGroup('pid', 'sheet', 'Sheet');
  shell.addButton('pid', 'sheet', { cmd: 'TITLEBLOCK', size: 'lg' });

  shell.addButton('insert', 'block', { cmd: 'INSERT', size: 'lg' });
  shell.addButton('insert', 'block', { cmd: 'BLOCK', size: 'lg', label: 'Create Block' });
  shell.addButton('insert', 'block', { cmd: 'ATTDEF', label: 'Define Attributes' });
  shell.addButton('insert', 'block', { cmd: 'EATTEDIT', label: 'Edit Attributes' });
  shell.addButton('insert', 'block', { cmd: 'ATTSYNC', label: 'Sync Attributes' });
  shell.addButton('insert', 'block', { cmd: 'BREDEFINE', label: 'Redefine' });
  shell.addButton('insert', 'block', { cmd: 'RENAME' });
  shell.addButton('insert', 'block', { cmd: 'PURGE' });
  shell.addButton('insert', 'block', { cmd: 'LIBSAVE', label: 'Save to Library' });
  shell.addButton('insert', 'block', { cmd: 'LIBIMPORT', label: 'Import Library' });
  shell.addButton('insert', 'block', { cmd: 'LIBIMPORTDWG', label: 'Drawing Blocks to Lib' });
  shell.addButton('insert', 'block', { cmd: 'LIBIMPORTFILE', label: 'Blocks from DWG File' });
  shell.addButton('insert', 'block', { cmd: 'LIBEXPORT', label: 'Export Library' });
}
