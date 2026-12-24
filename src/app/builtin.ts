// Core commands: undo/redo, erase, zoom/pan, selection, clipboard, layers,
// settings, inquiry and file commands.

import { entityLabel } from '../core/entity-utils';
import { type Vec2, angleOf, bboxFrom2, bboxIsEmpty, deg, dist, fmt } from '../core/geom';
import type { Entity } from '../core/types';
import { clearAutosave, resetFileHandle, saveProject } from '../io/project';
import { closeAllDialogs, confirmDialog, formDialog, openDialog, pickFile } from '../ui/dialog';
import { h } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { duplicate } from '../ui/keyboard';
import type { App } from './app';
import { copyToClipboard, paste } from './clipboard';
import type { CommandDef } from './commands';
import { ALL_SNAPS } from './snap';

export function registerBuiltins(app: App) {
  const cmds: CommandDef[] = [
    // ------------------------------------------------------------ edit
    {
      name: 'UNDO',
      aliases: ['U'],
      label: 'Undo',
      icon: ICONS.undo,
      shortcut: 'Ctrl+Z',
      repeatable: false,
      run: (ctx) => {
        const l = ctx.doc.undo();
        ctx.print(l ? `Undo: ${l}` : 'Nothing to undo.');
      },
    },
    {
      name: 'REDO',
      aliases: ['MREDO'],
      label: 'Redo',
      icon: ICONS.redo,
      shortcut: 'Ctrl+Y',
      repeatable: false,
      run: (ctx) => {
        const l = ctx.doc.redo();
        ctx.print(l ? `Redo: ${l}` : 'Nothing to redo.');
      },
    },
    {
      name: 'ERASE',
      aliases: ['E', 'DELETE'],
      label: 'Erase',
      icon: ICONS.erase,
      shortcut: 'Del',
      description: 'Delete selected objects',
      run: async (ctx) => {
        const ids = await ctx.getSelection({ prompt: 'Select objects to erase' });
        if (!ids.length) return;
        ctx.doc.removeMany(ids);
        ctx.print(`${ids.length} object(s) erased.`);
      },
    },
    { name: 'POINTER', label: 'Select', icon: ICONS.select, description: 'Pick things, and drag them to move them', repeatable: false, run: () => undefined },
    { name: 'DUPLICATE', aliases: ['DUP'], label: 'Duplicate', icon: ICONS.copy, shortcut: 'Ctrl+D', description: 'Copy what is picked, next to it', transparent: true, run: (ctx) => duplicate(ctx.app) },
    {
      name: 'OOPS',
      label: 'Restore erased',
      description: 'Undo the last erase',
      run: (ctx) => {
        if (ctx.doc.undoLabel() === 'Erase') ctx.doc.undo();
        else ctx.print('Nothing erased to restore.');
      },
    },
    // ------------------------------------------------------------ selection
    {
      name: 'SELECTALL',
      aliases: ['AI_SELALL'],
      label: 'Select All',
      icon: ICONS.selectall,
      shortcut: 'Ctrl+A',
      transparent: true,
      run: (ctx) => {
        const ids = [...ctx.doc.entities.values()].filter((e) => ctx.app.scene.isSelectable(e)).map((e) => e.id);
        ctx.app.select(ids, false);
        ctx.print(`${ids.length} object(s) selected.`);
      },
    },
    {
      name: 'SELECT',
      label: 'Select',
      icon: ICONS.select,
      run: async (ctx) => {
        const ids = await ctx.getSelection({ prompt: 'Select objects', usePreselection: false });
        ctx.clearHighlight();
        ctx.app.select(ids, false);
      },
    },
    {
      name: 'SELECTSIMILAR',
      label: 'Select Similar',
      description: 'Select all objects of the same type and layer (and group name) as the selection',
      run: async (ctx) => {
        const ids = await ctx.getSelection({ prompt: 'Select reference objects' });
        const refs = ids.map((id) => ctx.doc.get(id)!).filter(Boolean);
        const keys = new Set(refs.map(simKey));
        const res = [...ctx.doc.entities.values()].filter((e) => ctx.app.scene.isSelectable(e) && keys.has(simKey(e))).map((e) => e.id);
        ctx.clearHighlight();
        ctx.app.select(res, false);
        ctx.print(`${res.length} similar object(s) selected.`);
      },
    },
    {
      name: 'QSELECT',
      label: 'Quick Select',
      icon: ICONS.qselect,
      description: 'Select objects by type, layer, color, group name or text content',
      run: async (ctx) => {
        const doc = ctx.doc;
        const types = [...new Set([...doc.entities.values()].map((e) => e.type))].sort();
        const blocks = [...new Set([...doc.entities.values()].filter((e) => e.type === 'insert').map((e: any) => e.block as string))].sort();
        const r = await formDialog('Quick Select', [
          { key: 'type', label: 'Object type', type: 'select', value: '*', options: [{ label: 'Any', value: '*' }, ...types.map((t) => ({ label: t, value: t }))] },
          { key: 'layer', label: 'Layer', type: 'select', value: '*', options: [{ label: 'Any', value: '*' }, ...[...doc.layers.keys()].sort().map((l) => ({ label: l, value: l }))] },
          { key: 'block', label: 'Group name', type: 'select', value: '*', options: [{ label: 'Any', value: '*' }, ...blocks.map((b) => ({ label: b, value: b }))] },
          { key: 'text', label: 'Text / attribute contains', type: 'text', placeholder: 'e.g. FV-101' },
          { key: 'add', label: 'Append to current selection', type: 'checkbox', value: false },
        ]);
        if (!r) return;
        const q = String(r.text ?? '').trim().toLowerCase();
        const res = [...doc.entities.values()]
          .filter((e) => ctx.app.scene.isSelectable(e))
          .filter((e) => r.type === '*' || e.type === r.type)
          .filter((e) => r.layer === '*' || e.layer === r.layer)
          .filter((e) => r.block === '*' || (e.type === 'insert' && e.block === r.block))
          .filter((e) => !q || entitySearchText(e).toLowerCase().includes(q))
          .map((e) => e.id);
        ctx.app.select(res, !!r.add);
        ctx.print(`${res.length} object(s) selected.`);
      },
    },
    // ------------------------------------------------------------ view
    {
      name: 'ZOOM',
      aliases: ['Z'],
      label: 'Zoom',
      icon: ICONS.zoomwin,
      transparent: true,
      run: async (ctx) => {
        const r = await ctx.getPoint({ prompt: 'Specify corner of window', options: ['All', 'Extents', 'Previous', 'Window', 'In', 'Out'], noSnap: true });
        const v = ctx.app.view;
        if (r.kind === 'keyword') {
          if (r.value === 'All' || r.value === 'Extents') ctx.app.zoomExtents();
          else if (r.value === 'Previous') v.previous();
          else if (r.value === 'In') v.zoomAt({ x: v.width / 2, y: v.height / 2 }, 2);
          else if (r.value === 'Out') v.zoomAt({ x: v.width / 2, y: v.height / 2 }, 0.5);
          else if (r.value === 'Window') await zoomWindow(ctx);
          return;
        }
        if (r.kind === 'point') {
          const p2 = await ctx.getPoint({ prompt: 'Specify opposite corner', noSnap: true, preview: (p) => [boxPreview(r.p, p)] });
          if (p2.kind === 'point') v.fit(bboxFrom2(r.p, p2.p), 0);
        }
      },
    },
    { name: 'ZOOMEXTENTS', aliases: ['ZE'], label: 'Extents', icon: ICONS.zoomext, transparent: true, description: 'Zoom to drawing extents (double-click middle button)', run: (ctx) => ctx.app.zoomExtents() },
    { name: 'ZOOMWINDOW', aliases: ['ZW'], label: 'Window', icon: ICONS.zoomwin, transparent: true, run: (ctx) => zoomWindow(ctx) },
    { name: 'ZOOMPREVIOUS', aliases: ['ZP'], label: 'Previous', icon: ICONS.zoomprev, transparent: true, run: (ctx) => void ctx.app.view.previous() },
    { name: 'ZOOMIN', label: 'Zoom In', icon: ICONS.zoomin, transparent: true, run: (ctx) => ctx.app.view.zoomAt({ x: ctx.app.view.width / 2, y: ctx.app.view.height / 2 }, 1.6) },
    { name: 'ZOOMOUT', label: 'Zoom Out', icon: ICONS.zoomout, transparent: true, run: (ctx) => ctx.app.view.zoomAt({ x: ctx.app.view.width / 2, y: ctx.app.view.height / 2 }, 1 / 1.6) },
    {
      name: 'PAN',
      aliases: ['P'],
      label: 'View',
      icon: ICONS.pan,
      description: 'Look around without changing anything: drag to move, double-click to zoom in.',
      run: async (ctx) => {
        ctx.app.panMode = true;
        ctx.onCleanup(() => (ctx.app.panMode = false));
        ctx.app.input.updateCursorMode();
        await ctx.getString({ prompt: 'Drag to pan. Press Esc or Enter to exit', quiet: true });
      },
    },
    { name: 'REGEN', aliases: ['RE', 'REGENALL'], label: 'Regenerate', transparent: true, run: (ctx) => (ctx.app.scene.rebuild(), ctx.app.renderer.requestRender()) },
    // ------------------------------------------------------------ clipboard
    {
      name: 'COPYCLIP',
      label: 'Copy',
      icon: ICONS.copy,
      shortcut: 'Ctrl+C',
      repeatable: false,
      run: async (ctx) => {
        const ids = await ctx.getSelection({ prompt: 'Select objects to copy' });
        copyToClipboard(ctx.app, ids);
        ctx.app.select(ids, false);
      },
    },
    {
      name: 'COPYBASE',
      label: 'Copy with Base Point',
      icon: ICONS.copy,
      shortcut: 'Ctrl+Shift+C',
      repeatable: false,
      run: async (ctx) => {
        const ids = await ctx.getSelection({ prompt: 'Select objects to copy' });
        if (!ids.length) return;
        const base = await ctx.point('Specify base point');
        copyToClipboard(ctx.app, ids, base);
      },
    },
    {
      name: 'CUTCLIP',
      label: 'Cut',
      icon: ICONS.cut,
      shortcut: 'Ctrl+X',
      repeatable: false,
      run: async (ctx) => {
        const ids = await ctx.getSelection({ prompt: 'Select objects to cut' });
        if (!ids.length) return;
        copyToClipboard(ctx.app, ids);
        ctx.doc.removeMany(ids);
      },
    },
    { name: 'PASTECLIP', label: 'Paste', icon: ICONS.paste, shortcut: 'Ctrl+V', run: (ctx) => paste(ctx, 'normal') },
    { name: 'PASTEORIG', label: 'Paste to Original Coordinates', icon: ICONS.paste, run: (ctx) => paste(ctx, 'orig') },
    { name: 'PASTEBLOCK', label: 'Paste as Group', icon: ICONS.block, shortcut: 'Ctrl+Shift+V', run: (ctx) => paste(ctx, 'block') },
    // ------------------------------------------------------------ draw order
    {
      name: 'BRINGTOFRONT',
      aliases: ['DRAWORDER', 'DR'],
      label: 'Bring to Front',
      icon: ICONS.front,
      run: async (ctx) => {
        const ids = await ctx.getSelection({ prompt: 'Select objects to bring to front' });
        if (ids.length) ctx.doc.bringToFront(ids);
      },
    },
    {
      name: 'SENDTOBACK',
      label: 'Send to Back',
      icon: ICONS.back,
      run: async (ctx) => {
        const ids = await ctx.getSelection({ prompt: 'Select objects to send to back' });
        if (ids.length) ctx.doc.sendToBack(ids);
      },
    },
    // ------------------------------------------------------------ toggles / settings
    { name: 'ORTHO', label: 'Ortho', shortcut: 'F8', transparent: true, run: (ctx) => ctx.app.toggle('ortho') },
    { name: 'OSNAPTOGGLE', label: 'Object Snap On/Off', shortcut: 'F3', transparent: true, run: (ctx) => ctx.app.toggle('osnap') },
    { name: 'GRID', label: 'Grid', icon: ICONS.grid, shortcut: 'F7', transparent: true, run: (ctx) => ctx.app.toggle('grid') },
    { name: 'SNAP', aliases: ['SN'], label: 'Snap to Grid', icon: ICONS.snap, shortcut: 'F9', transparent: true, run: (ctx) => ctx.app.toggle('snapMode') },
    { name: 'POLAR', label: 'Polar Tracking', shortcut: 'F10', transparent: true, run: (ctx) => ctx.app.toggle('polar') },
    { name: 'LWDISPLAY', aliases: ['LWT'], label: 'Show Lineweights', transparent: true, run: (ctx) => ctx.app.toggle('lwDisplay') },
    {
      name: 'THEME',
      label: 'Light/Dark',
      icon: ICONS.theme,
      transparent: true,
      run: (ctx) => ctx.app.setSetting('theme', ctx.app.settings.theme === 'dark' ? 'light' : 'dark'),
    },
    {
      name: 'OSNAP',
      aliases: ['OS', 'DSETTINGS', 'DS', 'SE'],
      label: 'Drafting Settings',
      icon: ICONS.settings,
      transparent: true,
      description: 'Object snap modes, polar angle, grid and snap spacing',
      run: async (ctx) => {
        const app = ctx.app;
        const s = app.settings;
        const r = await formDialog(
          'Drafting Settings',
          [
            { key: 'osnap', label: 'Object snap on (F3)', type: 'checkbox', value: s.osnap },
            ...ALL_SNAPS.map((m) => ({ key: 'm_' + m, label: '  ' + m[0].toUpperCase() + m.slice(1), type: 'checkbox' as const, value: s.osnapModes.includes(m) })),
            { key: 'polarAngle', label: 'Polar increment angle (°)', type: 'number', value: s.polarAngle },
            { key: 'grid', label: 'Grid spacing', type: 'number', value: app.doc.settings.gridSpacing },
            { key: 'snap', label: 'Snap spacing', type: 'number', value: app.doc.settings.snapSpacing },
            { key: 'aperture', label: 'Snap aperture (px)', type: 'number', value: s.aperture },
            { key: 'pickbox', label: 'Pickbox (px)', type: 'number', value: app.renderer.pickbox },
            { key: 'pickAdd', label: 'Click adds to selection (PICKADD)', type: 'checkbox', value: s.pickAdd },
          ],
          { width: 380 },
        );
        if (!r) return;
        app.setSetting('osnap', r.osnap);
        app.setSetting('osnapModes', ALL_SNAPS.filter((m) => r['m_' + m]));
        if (r.polarAngle > 0) app.setSetting('polarAngle', r.polarAngle);
        if (r.aperture > 0) app.setSetting('aperture', r.aperture);
        if (r.pickbox > 0) app.renderer.pickbox = r.pickbox;
        app.setSetting('pickAdd', r.pickAdd);
        if (r.grid > 0 || r.snap > 0) app.doc.setSettings({ gridSpacing: r.grid > 0 ? r.grid : app.doc.settings.gridSpacing, snapSpacing: r.snap > 0 ? r.snap : app.doc.settings.snapSpacing });
      },
    },
    {
      name: 'LTSCALE',
      aliases: ['LTS'],
      label: 'Linetype Scale',
      run: async (ctx) => {
        const n = await ctx.getNumber({ prompt: 'Enter new linetype scale factor', default: ctx.doc.settings.ltscale });
        if (n && n > 0) ctx.doc.setSettings({ ltscale: n });
      },
    },
    {
      name: 'UNITS',
      aliases: ['UN', 'SYMSCALE', 'DWGSETTINGS'],
      label: 'Drawing Settings',
      icon: ICONS.settings,
      description: 'Units, symbol scale (drawing units per plotted mm), text height, linetype scale',
      run: async (ctx) => {
        const s = ctx.doc.settings;
        const r = await formDialog('Drawing Settings', [
          { key: 'units', label: 'Units', type: 'select', value: s.units, options: ['mm', 'in', 'ft', 'm', 'unitless'].map((u) => ({ label: u, value: u })) },
          { key: 'symbolScale', label: 'Symbol scale (drawing units per plotted mm)', type: 'number', value: s.symbolScale, help: 'Scales new symbols, text, arrows and paper linetypes. 1 for mm drawings at 1:1, 1/25.4 ≈ 0.03937 for inch drawings.' },
          { key: 'textHeight', label: 'Default text height (plotted mm)', type: 'number', value: s.textHeight },
          { key: 'arrowSize', label: 'Flow arrow size (plotted mm)', type: 'number', value: s.arrowSize },
          { key: 'ltscale', label: 'Global linetype scale', type: 'number', value: s.ltscale },
          { key: 'revision', label: 'Current revision', type: 'text', value: s.revision ?? '' },
        ]);
        if (!r) return;
        ctx.doc.setSettings({
          units: r.units,
          symbolScale: r.symbolScale > 0 ? r.symbolScale : s.symbolScale,
          textHeight: r.textHeight > 0 ? r.textHeight : s.textHeight,
          arrowSize: r.arrowSize > 0 ? r.arrowSize : s.arrowSize,
          ltscale: r.ltscale > 0 ? r.ltscale : s.ltscale,
          revision: r.revision,
        });
      },
    },
    // ------------------------------------------------------------ layers
    { name: 'LAYER', aliases: ['LA'], label: 'Layer Manager', icon: ICONS.layers, transparent: true, run: (ctx) => ctx.app.emit('show-panel', 'layers') },
    { name: 'PROPERTIES', aliases: ['PR', 'PROPS', 'CH', 'MO'], label: 'Properties', icon: ICONS.properties, shortcut: 'Ctrl+1', transparent: true, run: (ctx) => ctx.app.emit('show-panel', 'properties') },
    {
      name: 'LAYMCUR',
      label: 'Make Object\'s Layer Current',
      icon: ICONS.laymcur,
      run: async (ctx) => {
        const r = await ctx.getEntity({ prompt: 'Select object whose layer will become current' });
        if (r.kind === 'entity') {
          ctx.doc.setSettings({ currentLayer: r.entity.layer });
          ctx.print(`${r.entity.layer} is now the current layer.`);
        }
      },
    },
    {
      name: 'LAYOFF',
      label: 'Layer Off',
      icon: ICONS.layoff,
      run: async (ctx) => {
        for (;;) {
          const r = await ctx.getEntity({ prompt: 'Select an object on the layer to be turned off', allowEnter: true });
          if (r.kind !== 'entity') return;
          const l = ctx.doc.layerOf(r.entity);
          ctx.doc.setLayer({ ...l, on: false });
          ctx.print(`Layer "${l.name}" has been turned off.`);
        }
      },
    },
    {
      name: 'LAYFRZ',
      label: 'Layer Freeze',
      run: async (ctx) => {
        for (;;) {
          const r = await ctx.getEntity({ prompt: 'Select an object on the layer to be frozen', allowEnter: true });
          if (r.kind !== 'entity') return;
          const l = ctx.doc.layerOf(r.entity);
          if (l.name === ctx.doc.settings.currentLayer) {
            ctx.print('Cannot freeze the current layer.');
            continue;
          }
          ctx.doc.setLayer({ ...l, frozen: true });
          ctx.print(`Layer "${l.name}" has been frozen.`);
        }
      },
    },
    {
      name: 'LAYLCK',
      label: 'Layer Lock',
      run: async (ctx) => {
        const r = await ctx.getEntity({ prompt: 'Select an object on the layer to be locked' });
        if (r.kind === 'entity') ctx.doc.setLayer({ ...ctx.doc.layerOf(r.entity), locked: true });
      },
    },
    {
      name: 'LAYULK',
      label: 'Unlock All Layers',
      run: (ctx) => ctx.doc.tx('Unlock layers', () => [...ctx.doc.layers.values()].forEach((l) => l.locked && ctx.doc.setLayer({ ...l, locked: false }))),
    },
    {
      name: 'LAYON',
      aliases: ['LAYTHW'],
      label: 'All Layers On',
      icon: ICONS.layon,
      run: (ctx) => ctx.doc.tx('Layers on', () => [...ctx.doc.layers.values()].forEach((l) => (!l.on || l.frozen) && ctx.doc.setLayer({ ...l, on: true, frozen: false }))),
    },
    {
      name: 'LAYISO',
      label: 'Isolate Layers',
      icon: ICONS.layiso,
      description: 'Turn off all layers except those of the selected objects',
      run: async (ctx) => {
        const ids = await ctx.getSelection({ prompt: 'Select objects on the layer(s) to be isolated' });
        const keep = new Set(ids.map((id) => ctx.doc.get(id)?.layer));
        if (!keep.size) return;
        ctx.doc.tx('Isolate layers', () => {
          for (const l of ctx.doc.layers.values()) if (!keep.has(l.name) && l.on) ctx.doc.setLayer({ ...l, on: false });
          const first = [...keep][0];
          if (first) ctx.doc.setSettings({ currentLayer: first });
        });
        ctx.print(`Isolated ${keep.size} layer(s). Use LAYON to restore.`);
      },
    },
    // ------------------------------------------------------------ inquiry
    {
      name: 'DIST',
      aliases: ['DI', 'MEASUREGEOM', 'MEA'],
      label: 'Measure Distance',
      icon: ICONS.measure,
      run: async (ctx) => {
        const a = await ctx.point('Specify first point');
        const b = await ctx.point('Specify second point', a);
        const msg = `Distance = ${fmt(dist(a, b))},  Angle = ${fmt(((deg(angleOf(a, b)) % 360) + 360) % 360)}°,  ΔX = ${fmt(b.x - a.x)},  ΔY = ${fmt(b.y - a.y)}`;
        ctx.print(msg);
        ctx.app.message(msg, 'success');
      },
    },
    {
      name: 'ID',
      label: 'Point Coordinates',
      icon: ICONS.info,
      run: async (ctx) => {
        const p = await ctx.point('Specify point');
        ctx.print(`X = ${fmt(p.x)}   Y = ${fmt(p.y)}`);
        ctx.app.message(`X = ${fmt(p.x)}   Y = ${fmt(p.y)}`, 'success');
      },
    },
    {
      name: 'LIST',
      aliases: ['LI', 'LS'],
      label: 'List',
      icon: ICONS.list,
      run: async (ctx) => {
        const ids = await ctx.getSelection({ prompt: 'Select objects to list' });
        const rows = ids.slice(0, 200).map((id) => {
          const e = ctx.doc.get(id)!;
          const b = ctx.app.scene.bbox(e);
          return h('tr', null, h('td', null, entityLabel(e)), h('td', null, e.layer), h('td', null, `${fmt(b.minX, 2)}, ${fmt(b.minY, 2)} → ${fmt(b.maxX, 2)}, ${fmt(b.maxY, 2)}`), h('td', null, entitySearchText(e).slice(0, 80)));
        });
        await openDialog({
          title: `List (${ids.length} objects)`,
          width: 720,
          content: h('div', { class: 'scroll-table' }, h('table', { class: 'tbl' }, h('tr', null, h('th', null, 'Type'), h('th', null, 'Layer'), h('th', null, 'Extents'), h('th', null, 'Text / Data')), rows)),
        });
      },
    },
    {
      name: 'COUNT',
      label: 'Count Groups',
      description: 'Count groups by name',
      run: async (ctx) => {
        const counts = new Map<string, number>();
        for (const e of ctx.doc.entities.values()) if (e.type === 'insert') counts.set(e.block, (counts.get(e.block) ?? 0) + 1);
        const rows = [...counts].sort((a, b) => b[1] - a[1]).map(([n, c]) => h('tr', null, h('td', null, n), h('td', null, String(c))));
        await openDialog({ title: 'Group count', content: h('div', { class: 'scroll-table' }, h('table', { class: 'tbl' }, h('tr', null, h('th', null, 'Group'), h('th', null, 'Count')), rows)) });
      },
    },
    // ------------------------------------------------------------ files
    {
      name: 'NEW',
      label: 'New',
      icon: ICONS.new,
      shortcut: 'Ctrl+N',
      repeatable: false,
      run: async (ctx) => {
        if (ctx.doc.dirty && ctx.doc.entities.size && !(await confirmDialog('New drawing', 'Discard unsaved changes to the current drawing?', 'Discard', true))) return;
        ctx.doc.newDrawing();
        resetFileHandle();
        await clearAutosave();
        ctx.app.emit('new-drawing');
        ctx.app.zoomExtents();
      },
    },
    {
      name: 'OPEN',
      label: 'Open',
      icon: ICONS.open,
      shortcut: 'Ctrl+O',
      repeatable: false,
      description: 'Open a DWG, DXF, PDF or P&ID Studio project',
      run: async (ctx) => {
        if (ctx.doc.dirty && ctx.doc.entities.size) {
          if (!(await confirmDialog('Open drawing', 'Discard unsaved changes to the current drawing?', 'Discard', true))) return;
          ctx.app.discardConfirmed = ctx.doc.revision;
        }
        const accept = ctx.app.importers.flatMap((i) => i.exts).join(',');
        const [f] = await pickFile(accept);
        // not awaited: opening a sheet waits for the running command, which must not be this one
        if (f) void ctx.app.openFile(f, 'open');
      },
    },
    {
      name: 'IMPORT',
      aliases: ['IMP', 'INSERTFILE'],
      label: 'Import',
      icon: ICONS.import,
      repeatable: false,
      description: 'Merge a DXF/DWG/PDF into the current drawing',
      run: async (ctx) => {
        const accept = ctx.app.importers.filter((i) => i.insert).flatMap((i) => i.exts).join(',');
        const [f] = await pickFile(accept);
        if (f) await ctx.app.openFile(f, 'insert');
      },
    },
    { name: 'SAVE', aliases: ['QSAVE'], label: 'Save', icon: ICONS.save, shortcut: 'Ctrl+S', repeatable: false, run: (ctx) => void saveProject(ctx.app) },
    { name: 'SAVEAS', label: 'Save As', icon: ICONS.saveas, shortcut: 'Ctrl+Shift+S', repeatable: false, run: (ctx) => void saveProject(ctx.app, true) },
    {
      name: 'EXPORT',
      aliases: ['EXP'],
      label: 'Export',
      icon: ICONS.export,
      repeatable: false,
      description: 'Export to PDF, DXF, SVG, PNG or CSV reports',
      run: async (ctx) => {
        const app = ctx.app;
        if (!app.exporters.length) return ctx.print('No exporters available.');
        const r = await formDialog('Export', [{ key: 'fmt', label: 'Format', type: 'select', value: app.exporters[0].id, options: app.exporters.map((x) => ({ label: x.label, value: x.id })) }]);
        if (!r) return;
        await runExporter(app, r.fmt);
      },
    },
    {
      name: 'PLOT',
      aliases: ['PRINT', 'EXPORTPDF'],
      label: 'Plot / PDF',
      icon: ICONS.print,
      shortcut: 'Ctrl+P',
      repeatable: false,
      run: async (ctx) => {
        if (ctx.app.exporters.some((x) => x.id === 'pdf')) await runExporter(ctx.app, 'pdf');
        else ctx.print('PDF export is not available.');
      },
    },
    {
      name: 'HELP',
      aliases: ['COMMANDS'],
      label: 'Help',
      icon: ICONS.help,
      transparent: true,
      run: () => showHelp(app),
    },
  ];
  app.commands.registerAll(cmds);
}

export async function runExporter(app: App, id: string) {
  const x = app.exporters.find((e) => e.id === id);
  if (!x) return;
  app.emit('busy', `Exporting ${x.label}…`);
  try {
    const blob = await x.export(app);
    if (blob) {
      await app.saveBlob(blob, app.baseName() + x.ext);
      app.message(`Exported ${app.baseName()}${x.ext}`, 'success');
    }
  } catch (e) {
    app.reportError(e);
  } finally {
    app.emit('busy', null);
  }
}

async function zoomWindow(ctx: import('./commands').CommandContext) {
  const a = await ctx.getPoint({ prompt: 'Specify first corner', noSnap: true });
  if (a.kind !== 'point') return;
  const b = await ctx.getPoint({ prompt: 'Specify opposite corner', noSnap: true, preview: (p) => [boxPreview(a.p, p)] });
  if (b.kind === 'point') {
    const bb = bboxFrom2(a.p, b.p);
    if (!bboxIsEmpty(bb)) ctx.app.view.fit(bb, 0);
  }
}

function boxPreview(a: Vec2, b: Vec2): Entity {
  return {
    id: '_zoom',
    type: 'polyline',
    layer: '0',
    color: '#4f8cff',
    linetype: 'CONTINUOUS',
    closed: true,
    pts: [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }],
  };
}

function simKey(e: Entity): string {
  return `${e.type}|${e.layer}|${e.type === 'insert' ? e.block : ''}`;
}

/** Searchable text for an entity (text content, attributes, data). */
export function entitySearchText(e: Entity): string {
  const parts: string[] = [];
  if (e.type === 'text' || e.type === 'mtext') parts.push(e.text);
  if (e.type === 'insert') {
    parts.push(e.block);
    for (const a of e.attribs) parts.push(a.value);
  }
  if (e.data) parts.push(...Object.values(e.data));
  return parts.join(' ');
}

function showHelp(app: App) {
  const filter = h('input', { type: 'search', placeholder: 'Search commands…', class: 'help-filter' });
  const body = h('div', { class: 'scroll-table help-list' });
  const render = () => {
    const q = filter.value.trim().toUpperCase();
    body.innerHTML = '';
    const defs = app.commands
      .all()
      .filter((d) => d.name !== 'GRIPEDIT')
      .filter((d) => !q || d.name.includes(q) || d.label.toUpperCase().includes(q) || d.aliases?.some((a) => a.includes(q)) || (d.description ?? '').toUpperCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));
    const rows = defs.map((d) =>
      h(
        'tr',
        { class: 'help-row', title: 'Run ' + d.name, onclick: () => (closeAllDialogs(), app.run(d.name)) },
        h('td', null, h('b', null, d.name)),
        h('td', null, (d.aliases ?? []).join(', ')),
        h('td', null, d.label + (d.description ? ' — ' + d.description : '')),
        h('td', null, d.shortcut ?? ''),
      ),
    );
    body.appendChild(h('table', { class: 'tbl' }, h('tr', null, h('th', null, 'Command'), h('th', null, 'Alias'), h('th', null, 'Description'), h('th', null, 'Key')), rows));
  };
  filter.addEventListener('input', render);
  filter.addEventListener('keydown', (e) => e.stopPropagation());
  render();
  const row = (what: string, ...how: string[]) => h('tr', null, h('th', null, what), how.map((t) => h('td', null, t)));
  const tips = h(
    'table',
    { class: 'tbl help-moves' },
    h('tr', null, ['', 'Mouse', 'Trackpad', 'Fingers', 'Pencil', 'Keys'].map((t) => h('th', null, t))),
    row('Move the sheet', 'Drag with the wheel pressed, or space and drag', 'Two fingers', 'One finger, or two while drawing', 'View, then drag', 'Arrow keys'),
    row('Only look around', 'View, then drag; double-click zooms', 'View, then drag', 'View, then drag; tap twice to zoom', 'View, then drag; tap twice to zoom', 'H'),
    row('Zoom', 'Wheel', 'Pinch', 'Pinch', '', '+ and −, 0 shows all'),
    row('Pick', 'Click', 'Click', 'Tap', 'Tap', ''),
    row('Pick several', 'Shift and click, or drag a box', 'Shift and click, or drag a box', 'Hold still, then drag a box', 'Drag a box', 'Ctrl+A'),
    row('Move something', 'Drag it', 'Drag it', 'Tap it, then drag it', 'Drag it', 'Arrow keys'),
    row('Change its text', 'Double-click', 'Double-click', 'Tap twice', 'Tap twice', 'Enter'),
    row('More choices', 'Right click', 'Two-finger click', 'Hold still, then let go', 'Hold still, then lift', ''),
    row('Finish, cancel', 'Done, or right click', 'Done', 'Done', 'Done', 'Enter, Esc'),
    row('Undo, redo', '', '', '', '', 'Ctrl+Z, Ctrl+Y'),
    row('Find anything', '', '', '', '', '/ or Ctrl+K'),
  );
  openDialog({ title: 'Getting around', width: 860, content: h('div', null, tips, h('details', { class: 'help-all' }, h('summary', null, 'All commands'), h('p', null, 'Type a command or its short form in the search ( / ). While drawing, type a length, x,y for a position, or @dx,dy from the last point.'), filter, body)) });
}
