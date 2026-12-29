import '@fontsource/barlow/latin-400.css';
import '@fontsource/barlow/latin-500.css';
import '@fontsource/barlow/latin-600.css';
import './styles.css';
import { App } from './app/app';
import { registerBuiltins } from './app/builtin';
import { parseLiveHash } from './live/protocol';
import { isImageFile } from './core/images';
import { clearAutosave, getAutosave, installAutosave, registerProjectIO } from './io/project';
import { confirmDialog, setBusy, toast } from './ui/dialog';
import { ContextBar } from './ui/context-bar';
import { h, svgIcon } from './ui/dom';
import { Finder } from './ui/finder';
import { HintBar } from './ui/hintbar';
import { installKeyboard } from './ui/keyboard';
import { LayersPanel, layerCombo } from './ui/layers';
import { installLoupe } from './ui/loupe';
import { installMenu } from './ui/menu';
import { Overview } from './ui/overview';
import { PropertiesPanel } from './ui/properties';
import { Shell } from './ui/shell';
import { installShortcuts } from './ui/shortcuts';
import { installStart } from './ui/start';
import { TOOL_ICONS } from './ui/tool-icons';
import { Toolbelt } from './ui/toolbelt';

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

  // All tools by subject, in display order. Feature modules add theirs to these.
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
    ['insert', 'block', 'Group'],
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

  const hint = new HintBar(shell.hintHost, app);
  const finder = new Finder(app, shell);
  const openTools = () => finder.open();
  const props = new PropertiesPanel(app);
  const layers = new LayersPanel(app);
  shell.addPanel({ id: 'properties', title: 'Details', side: 'right', el: props.el, order: 10 });
  shell.addPanel({ id: 'layers', title: 'Layers', side: 'right', el: layers.el, order: 20 });

  // Feature modules (each owns its own commands, tools and panels).
  // Loaded independently so a failure in one module does not take down the app.
  const modules: [string, () => Promise<(a: App, s: Shell, f: Finder) => void | Promise<void>>][] = [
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
      await res.value.reg(app, shell, finder);
    } catch (e) {
      console.error(`Module ${name} failed to register`, e);
      toast(`Module "${name}" failed to load: ${(e as Error).message}`, 'error', 8000);
    }
  }

  // Core tools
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
  shell.addButton('home', 'clipboard', { cmd: 'PASTEBLOCK', label: 'Paste as Group' });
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
  for (const p of [...shell.availablePanels()]) shell.addButton('view', 'panels', { label: p.title, icon: 'properties', onClick: () => shell.showPanel(p.id) });
  shell.addButton('view', 'panels', { cmd: 'HELP' });
  shell.addButton('output', 'export', { cmd: 'EXPORT', size: 'lg' });
  shell.addButton('output', 'export', { cmd: 'SAVE', size: 'lg' });
  shell.addButton('output', 'plot', { cmd: 'PLOT', size: 'lg' });

  // Always on screen: what to find, undo, and getting the result out
  const redo = shell.iconButton('redo', 'Redo (Ctrl+Y)', () => void app.run('REDO'), 'redo-btn');
  const undo = shell.iconButton('undo', 'Undo (Ctrl+Z)', () => app.undo());
  const canUndo = () => {
    undo.disabled = !app.doc.canUndo() && !app.active;
    redo.disabled = !app.doc.canRedo();
  };
  for (const ev of ['command-start', 'command-end']) app.on(ev, canUndo);
  app.doc.on('history', canUndo);
  canUndo();
  const theme = shell.iconButton(TOOL_ICONS.moon, '', () => app.setSetting('theme', app.settings.theme === 'dark' ? 'light' : 'dark'), 'theme-btn');
  const showTheme = () => {
    const dark = app.settings.theme === 'dark';
    theme.innerHTML = svgIcon(dark ? TOOL_ICONS.sun : TOOL_ICONS.moon, 20);
    theme.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
    theme.setAttribute('aria-label', theme.title);
  };
  app.on('settings', showTheme);
  showTheme();
  shell.topRight.append(
    h('button', { class: 'search-btn', title: 'Find a tool, a tag or a sheet ( / )', onclick: openTools }, h('span', { html: svgIcon(TOOL_ICONS.search, 18) }), h('span', null, 'Find a tool, tag or sheet')),
    undo,
    redo,
    shell.iconButton(TOOL_ICONS.keys, 'Shortcut index ( ? )', () => void app.run('SHORTCUTS'), 'keys-btn'),
    theme,
    ...(app.commands.get('LIVESHARE') ? [h('button', { class: 'text-btn', title: 'Let others watch this drawing live', onclick: () => app.run('LIVESHARE') }, 'Share')] : []),
    h('button', { class: 'text-btn primary', title: 'Export as PDF, DXF, SVG or PNG', onclick: () => app.run(app.sheetScope?.active() ? 'SHEETEXPORT' : 'EXPORT') }, 'Export'),
  );
  shell.hintHost.after(
    h('div', { class: 'zoom-ctl' }, shell.iconButton('zoomout', 'Zoom out (−)', () => void app.run('ZOOMOUT')), shell.iconButton('zoomext', 'Show the whole sheet (0)', () => app.zoomExtents()), shell.iconButton('zoomin', 'Zoom in (+)', () => void app.run('ZOOMIN'))),
  );

  shell.hintHost.after(new Overview(app).el);

  // Switches in the menu
  const st = app.settings;
  shell.aids = [
    { label: 'Snap to symbols and lines', get: () => st.osnap, toggle: () => app.toggle('osnap') },
    { label: 'Straight lines only', get: () => st.ortho, toggle: () => app.toggle('ortho') },
    { label: 'Show line thickness', get: () => st.lwDisplay, toggle: () => app.toggle('lwDisplay') },
    { label: 'Show grid', get: () => st.grid, toggle: () => app.toggle('grid') },
    { label: 'Snap to grid', get: () => st.snapMode, toggle: () => app.toggle('snapMode') },
  ];
  installMenu(app, shell, hint, openTools);
  const belt = new Toolbelt(app, shell, openTools);
  installShortcuts(app, shell, { tool: (k) => belt.key(k), openTools });
  installKeyboard(app, { hint, openTools, tool: (k) => belt.key(k) });
  new ContextBar(app);
  installLoupe(app);
  app.on('pointer', (p: string) => (app.renderer.coarse = p === 'touch' || (p === 'pen' && navigator.maxTouchPoints > 0)));

  // Safari zooms the whole page in a pinch over a bar, and leaves it pushed up when its keyboard closes
  for (const type of ['gesturestart', 'gesturechange']) document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
  document.addEventListener('focusout', () => setTimeout(() => !document.activeElement?.matches('input, textarea, select') && window.scrollTo(0, 0), 60));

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
    if (isImageFile(f)) {
      const r = app.canvasHost.getBoundingClientRect();
      const start = document.body.classList.contains('starting');
      await app.addImage(f, start ? undefined : app.view.toWorld({ x: e.clientX - r.left, y: e.clientY - r.top }));
      return;
    }
    const mode = app.doc.entities.size && !e.shiftKey ? ((await confirmDialog('Open file', `Open "${f.name}" as a new drawing? (Cancel to insert into the current drawing)`, 'Open')) ? 'open' : 'insert') : 'open';
    if (mode === 'open') app.discardConfirmed = app.doc.revision;
    await app.openFile(f, mode);
  });

  app.view.fit({ minX: 0, minY: 0, maxX: 841, maxY: 594 }, 0.04, false);
  if (viewer && live) {
    app.message('You are watching live. Changes appear as they are made.');
    await viewer.startViewer(app, shell, live);
    app.emit('ready');
    document.body.classList.add('ready');
    return;
  }
  installStart(app, shell);
  installAutosave(app);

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
