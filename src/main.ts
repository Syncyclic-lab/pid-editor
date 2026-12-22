import './styles.css';
import { App } from './app/app';
import { registerBuiltins } from './app/builtin';
import { parseLiveHash } from './live/protocol';
import { clearAutosave, getAutosave, installAutosave, registerProjectIO } from './io/project';
import { CommandLine } from './ui/commandline';
import { confirmDialog, setBusy, toast } from './ui/dialog';
import { h } from './ui/dom';
import { LayersPanel, layerCombo } from './ui/layers';
import { PropertiesPanel } from './ui/properties';
import { Shell } from './ui/shell';

declare global {
  interface Window {
    app: App;
    shell: Shell;
  }
}

async function boot() {
  const shell = new Shell(document.getElementById('root')!);
  const app = new App(shell.canvasHost);
  shell.bind(app);
  window.app = app;
  window.shell = shell;
  // a #live=<room>.<key>.<host> link opens a read-only live view of someone else's drawing
  const live = parseLiveHash(location.hash);
  const viewer = live ? await import('./live/viewer') : null;
  viewer?.prepareViewer(app);
  window.addEventListener('hashchange', () => {
    const next = parseLiveHash(location.hash);
    if (next ? next.room !== live?.room || next.key !== live?.key || next.host !== live?.host : live) location.reload();
  });

  // Ribbon skeleton (tabs and groups in display order). Feature modules add buttons to these.
  shell.addTab('home', 'Home', 10);
  shell.addTab('pid', 'P&ID', 20);
  shell.addTab('insert', 'Insert', 30);
  shell.addTab('annotate', 'Annotate', 40);
  shell.addTab('view', 'View', 50);
  shell.addTab('output', 'Output', 60);
  for (const [tab, id, label] of [
    ['home', 'draw', 'Draw'],
    ['home', 'modify', 'Modify'],
    ['home', 'annotation', 'Annotation'],
    ['home', 'layers', 'Layers'],
    ['home', 'clipboard', 'Clipboard'],
    ['home', 'utilities', 'Utilities'],
    ['insert', 'block', 'Block'],
    ['insert', 'import', 'Import'],
    ['insert', 'reference', 'Reference'],
    ['annotate', 'text', 'Text'],
    ['annotate', 'dimensions', 'Dimensions'],
    ['annotate', 'markup', 'Markup'],
    ['view', 'navigate', 'Navigate'],
    ['view', 'display', 'Display'],
    ['view', 'panels', 'Panels'],
    ['output', 'export', 'Export'],
    ['output', 'plot', 'Plot'],
  ] as const)
    shell.addGroup(tab, id, label);

  registerBuiltins(app);
  registerProjectIO(app);

  const cmdline = new CommandLine(shell.cmdHost, app);
  const props = new PropertiesPanel(app);
  const layers = new LayersPanel(app);
  shell.addPanel({ id: 'properties', title: 'Properties', side: 'right', el: props.el, order: 10 });
  shell.addPanel({ id: 'layers', title: 'Layers', side: 'right', el: layers.el, order: 20 });

  // Feature modules (each owns its own commands, ribbon buttons and panels).
  // Loaded independently so a failure in one module does not take down the app.
  const modules: [string, () => Promise<(a: App, s: Shell) => void | Promise<void>>][] = [
    ['draw', async () => (await import('./features/draw')).registerDraw],
    ['modify', async () => (await import('./features/modify')).registerModify],
    ['cad-io', async () => (await import('./io/cad')).registerCadIO],
    ['pdf-io', async () => (await import('./io/pdf')).registerPdfIO],
    ['pid', async () => (await import('./pid')).registerPid],
    // after pdf-io: drawing sets take over opening PDFs
    ['sheets', async () => (await import('./sheets')).registerSheets],
    // before pha: the PHA Update toolbar offers Share live
    ['live', async () => (await import('./live')).registerLive],
    // after sheets: the PHA register follows the open drawing set
    ['pha', async () => (await import('./pha')).registerPha],
    // after pid (block library) and sheets (drawing-set imports run its import transform)
    ['autoblock', async () => (await import('./autoblock')).registerAutoBlock],
  ].filter(([name]) => !(live && (name === 'sheets' || name === 'live' || name === 'autoblock'))) as typeof modules;
  // Fetch all module chunks in parallel, then register in deterministic order.
  const loaded = await Promise.allSettled(modules.map(async ([name, load]) => ({ name, reg: await load() })));
  for (let i = 0; i < loaded.length; i++) {
    const res = loaded[i];
    const name = modules[i][0];
    if (res.status === 'rejected') {
      console.error(`Module ${name} failed to load`, res.reason);
      toast(`Module "${name}" failed to load: ${(res.reason as Error)?.message ?? res.reason}`, 'error', 8000);
      continue;
    }
    try {
      await res.value.reg(app, shell);
    } catch (e) {
      console.error(`Module ${name} failed to register`, e);
      toast(`Module "${name}" failed to load: ${(e as Error).message}`, 'error', 8000);
    }
  }

  // Core ribbon buttons
  shell.addButton('home', 'layers', { el: layerCombo(app) });
  shell.addButton('home', 'layers', { cmd: 'LAYER', size: 'sm' });
  shell.addButton('home', 'layers', { cmd: 'LAYMCUR', label: 'Make Current' });
  shell.addButton('home', 'layers', { cmd: 'LAYISO', label: 'Isolate' });
  shell.addButton('home', 'layers', { cmd: 'LAYOFF', label: 'Off' });
  shell.addButton('home', 'layers', { cmd: 'LAYON', label: 'All On' });
  shell.addButton('home', 'clipboard', { cmd: 'PASTECLIP', size: 'lg' });
  shell.addButton('home', 'clipboard', { cmd: 'COPYCLIP' });
  shell.addButton('home', 'clipboard', { cmd: 'CUTCLIP' });
  shell.addButton('home', 'clipboard', { cmd: 'COPYBASE', label: 'Copy w/ Base' });
  shell.addButton('home', 'clipboard', { cmd: 'PASTEBLOCK', label: 'Paste as Block' });
  shell.addButton('home', 'clipboard', { cmd: 'PASTEORIG', label: 'Paste Orig' });
  shell.addButton('home', 'utilities', { cmd: 'DIST', label: 'Measure' });
  shell.addButton('home', 'utilities', { cmd: 'ID', label: 'ID Point' });
  shell.addButton('home', 'utilities', { cmd: 'LIST' });
  shell.addButton('home', 'utilities', { cmd: 'QSELECT' });
  shell.addButton('home', 'utilities', { cmd: 'SELECTALL' });
  shell.addButton('home', 'utilities', { cmd: 'SELECTSIMILAR', label: 'Similar' });
  shell.addButton('insert', 'import', { cmd: 'OPEN', size: 'lg', label: 'Open' });
  shell.addButton('insert', 'import', { cmd: 'IMPORT', size: 'lg' });
  shell.addButton('view', 'navigate', { cmd: 'ZOOMEXTENTS', size: 'lg' });
  shell.addButton('view', 'navigate', { cmd: 'ZOOMWINDOW' });
  shell.addButton('view', 'navigate', { cmd: 'ZOOMPREVIOUS' });
  shell.addButton('view', 'navigate', { cmd: 'PAN' });
  shell.addButton('view', 'navigate', { cmd: 'ZOOMIN' });
  shell.addButton('view', 'navigate', { cmd: 'ZOOMOUT' });
  shell.addButton('view', 'display', { cmd: 'THEME', size: 'lg' });
  shell.addButton('view', 'display', { cmd: 'GRID', active: () => app.settings.grid });
  shell.addButton('view', 'display', { cmd: 'LWDISPLAY', label: 'Lineweights', icon: 'layers', active: () => app.settings.lwDisplay });
  shell.addButton('view', 'display', { cmd: 'REGEN', label: 'Regen', icon: 'zoomext' });
  shell.addButton('view', 'display', { cmd: 'OSNAP', label: 'Drafting Settings' });
  shell.addButton('view', 'display', { cmd: 'UNITS', label: 'Drawing Settings' });
  shell.addButton('view', 'panels', { label: 'Left Panel', icon: 'properties', onClick: () => shell.toggleDock('left') });
  shell.addButton('view', 'panels', { label: 'Right Panel', icon: 'properties', onClick: () => shell.toggleDock('right') });
  shell.addButton('view', 'panels', { label: 'Command History', icon: 'list', onClick: () => cmdline.toggleExpand() });
  shell.addButton('view', 'panels', { cmd: 'HELP', size: 'lg' });
  shell.addButton('output', 'export', { cmd: 'EXPORT', size: 'lg' });
  shell.addButton('output', 'export', { cmd: 'SAVE', size: 'lg' });
  shell.addButton('output', 'plot', { cmd: 'PLOT', size: 'lg' });

  for (const [cmd, icon, title] of [
    ['NEW', 'new', 'New (Ctrl+N)'],
    ['OPEN', 'open', 'Open DWG / DXF / PDF / project (Ctrl+O)'],
    ['SAVE', 'save', 'Save project (Ctrl+S)'],
    ['EXPORT', 'export', 'Export PDF / DXF / SVG / PNG'],
    ['PLOT', 'print', 'Plot to PDF (Ctrl+P)'],
    ['UNDO', 'undo', 'Undo (Ctrl+Z)'],
    ['REDO', 'redo', 'Redo (Ctrl+Y)'],
  ] as const)
    shell.addQuick(cmd, icon, title);
  document.getElementById('top-right')!.append(
    h('button', { class: 'qbtn', title: 'Commands & help (F1)', onclick: () => app.run('HELP'), html: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 114 2c-1 .7-1.5 1.2-1.5 2.5M12 17v.5"/></svg>' }),
  );

  // Status bar toggles
  const st = app.settings;
  shell.addToggle({ id: 'grid', label: 'GRID', title: 'Grid display (F7)', get: () => st.grid, toggle: () => app.toggle('grid') });
  shell.addToggle({ id: 'snap', label: 'SNAP', title: 'Snap to grid (F9)', get: () => st.snapMode, toggle: () => app.toggle('snapMode') });
  shell.addToggle({ id: 'ortho', label: 'ORTHO', title: 'Ortho mode (F8)', get: () => st.ortho, toggle: () => app.toggle('ortho') });
  shell.addToggle({
    id: 'polar',
    label: 'POLAR',
    title: 'Polar tracking (F10). Right-click for angle.',
    get: () => st.polar,
    toggle: () => app.toggle('polar'),
    menu: () => [15, 30, 45, 90].map((a) => ({ label: `${a}°`, checked: st.polarAngle === a, action: () => app.setSetting('polarAngle', a) })),
  });
  shell.addToggle({
    id: 'osnap',
    label: 'OSNAP',
    title: 'Object snap (F3). Right-click to choose snap modes.',
    get: () => st.osnap,
    toggle: () => app.toggle('osnap'),
    menu: () => [
      ...(['endpoint', 'midpoint', 'center', 'quadrant', 'intersection', 'perpendicular', 'nearest', 'insertion', 'node', 'port'] as const).map((m) => ({
        label: m[0].toUpperCase() + m.slice(1),
        checked: st.osnapModes.includes(m),
        action: () => app.setSetting('osnapModes', st.osnapModes.includes(m) ? st.osnapModes.filter((x) => x !== m) : [...st.osnapModes, m]),
      })),
      { label: 'Settings…', action: () => app.run('OSNAP') },
    ],
  });
  shell.addToggle({ id: 'dyn', label: 'DYN', title: 'Dynamic input tooltip (F12)', get: () => st.dynInput, toggle: () => app.toggle('dynInput') });
  shell.addToggle({ id: 'lwt', label: 'LWT', title: 'Show lineweights', get: () => st.lwDisplay, toggle: () => app.toggle('lwDisplay') });
  const scaleEl = h('button', { class: 'stoggle info', title: 'Drawing settings (units / symbol scale)', onclick: () => app.run('UNITS') });
  const updScale = () => (scaleEl.textContent = `${app.doc.settings.units} · sym ${Number(app.doc.settings.symbolScale.toPrecision(4))}`);
  app.doc.on('change', (ch) => (ch.settings || ch.full) && updScale());
  updScale();
  shell.addStatusItem(scaleEl);

  app.on('busy', (t: string | null) => setBusy(t));

  // Drag & drop files onto the window
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    document.body.classList.add('dragging');
  });
  window.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget) document.body.classList.remove('dragging');
  });
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    document.body.classList.remove('dragging');
    const f = e.dataTransfer?.files?.[0];
    if (!f || live) return;
    // let modules handle custom drops (e.g. library symbols) first
    if (e.defaultPrevented && (e as any).handled) return;
    const mode = app.doc.entities.size && !e.shiftKey ? ((await confirmDialog('Open file', `Open "${f.name}" as a new drawing? (Cancel to insert into the current drawing)`, 'Open')) ? 'open' : 'insert') : 'open';
    if (mode === 'open') app.discardConfirmed = app.doc.revision;
    await app.openFile(f, mode);
  });

  app.view.fit({ minX: 0, minY: 0, maxX: 841, maxY: 594 }, 0.04, false);
  if (viewer && live) {
    app.message('Live view (read-only). You see the host’s changes as they happen.');
    await viewer.startViewer(app, shell, live);
    app.emit('ready');
    document.body.classList.add('ready');
    return;
  }
  installAutosave(app);
  app.message('Welcome to P&ID Studio. Open a DWG/DXF/PDF (Ctrl+O), or start drawing. Type HELP or press F1 for commands.');

  const saved = await getAutosave();
  if (saved?.data?.entities?.length) {
    const when = new Date(saved.time).toLocaleString();
    if (await confirmDialog('Recover drawing', `An autosaved drawing "${saved.name}" from ${when} was found. Recover it?`, 'Recover')) {
      app.doc.load(app.transformOpened(saved.data));
      app.doc.savedRevision = -1;
      app.zoomExtents();
    } else await clearAutosave();
  }
  app.emit('ready');
  document.body.classList.add('ready');
}

boot().catch((e) => {
  console.error(e);
  const pre = document.createElement('pre');
  pre.style.cssText = 'color:#f66;padding:20px';
  pre.textContent = `Failed to start: ${String(e?.stack ?? e)}`;
  document.body.replaceChildren(pre);
});
