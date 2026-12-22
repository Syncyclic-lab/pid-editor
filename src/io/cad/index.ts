// AutoCAD file I/O: DXF / DWG import (open or insert) and DXF export.
//
// Commands
//   DXFIN     (DWGIN, OPENDWG)        open a DWG/DXF as the current drawing (asks which space when needed)
//   INSERTDWG (INSERTDXF, DWGINSERT)  insert a DWG/DXF into the current drawing as a block or exploded
//   DXFOUT    (EXPORTDXF, SAVEDXF)    export the drawing as DXF (R2000 default, R2004, R12)
//   CADPLACE                          internal: placement step for files dropped / imported via IMPORT

import type { App } from '../../app/app';
import { runExporter } from '../../app/builtin';
import { CancelError, type CommandContext } from '../../app/commands';
import { type Vec2, bboxIsEmpty, deg, rad } from '../../core/geom';
import type { Entity } from '../../core/types';
import { confirmDialog, formDialog, pickFile } from '../../ui/dialog';
import { hasWorkMarks } from '../../pha/work-marks';
import { h } from '../../ui/dom';
import type { Shell } from '../../ui/shell';
import './cad.css';
import type { DxfVersion } from './dxf-export';
import type { DxfImportResult, ImportSpace } from './dxf-import';
import { applyTables, bboxOutline, placeEntities, planMerge, uniqueBlockName, unitFactor } from './merge';

const ICON_OPEN_CAD =
  '<path d="M3 7h6l2 2h10v11H3z"/><path d="M3 7V5h6l2 2"/><path d="M7 17l3-5 3 3 2-3 2 5"/>';
const ICON_INSERT_CAD = '<rect x="3" y="3" width="11" height="11" rx="1"/><path d="M6 10l2-3 2 2 1-1"/><path d="M17 12v9M12.5 16.5h9"/>';
const ICON_EXPORT_DXF =
  '<path d="M6 3h8l4 4v6"/><path d="M6 3v18h6"/><path d="M14 3v4h4"/><path d="M15 18h7M19 15l3 3-3 3"/><path d="M9 9h4M9 12h3"/>';

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Raw file -> DXF bytes (DWG converted with libredwg). */
interface CadSource {
  name: string;
  dxf: Uint8Array;
  isDwg: boolean;
  dwgName?: string;
}

async function readCadSource(app: App, file: File): Promise<CadSource> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const lower = file.name.toLowerCase();
  const isDwg = lower.endsWith('.dwg') || (bytes[0] === 0x41 && bytes[1] === 0x43 && bytes[2] === 0x31 && !lower.endsWith('.dxf'));
  if (!isDwg) return { name: file.name, dxf: bytes, isDwg: false };
  const { dwgVersion, loadDwgEngine, dwgToDxf } = await import('./dwg');
  const info = dwgVersion(bytes);
  app.emit('busy', 'Loading DWG engine (first use downloads ~8 MB)…');
  const engine = await loadDwgEngine();
  app.emit('busy', `Converting ${info.name} DWG ${file.name}…`);
  await tick();
  const dxf = dwgToDxf(engine, bytes, info);
  return { name: file.name, dxf, isDwg: true, dwgName: info.name };
}

async function parseSource(src: CadSource, space: ImportSpace = 'auto'): Promise<DxfImportResult> {
  const { importDxf } = await import('./dxf-import');
  const r = importDxf(src.dxf, { fileName: src.name, source: src.isDwg ? 'dwg' : 'dxf', space });
  if (src.dwgName) r.versionName = src.dwgName + ' DWG';
  return r;
}

async function report(app: App, r: DxfImportResult) {
  const { importSummary } = await import('./dxf-import');
  app.message(importSummary(r));
  r.warnings.slice(0, 6).forEach((w) => app.message(w, 'warn'));
  if (r.warnings.length > 6) app.message(`… and ${r.warnings.length - 6} more warnings.`, 'warn');
}

async function loadResult(app: App, r: DxfImportResult) {
  app.emit('busy', `Building drawing (${r.json.entities.length} objects)…`);
  await tick();
  app.doc.load(await app.transformImport(r.json, { source: r.json.info?.source === 'dwg' ? 'dwg' : 'dxf' }));
  app.zoomExtents();
  await report(app, r);
}

// ------------------------------------------------------------------ insert (merge)

interface InsertOptions {
  mode: 'block' | 'explode';
  blockName: string;
  scale: number;
  rot: number;
  pick: boolean;
}

interface PendingInsert extends InsertOptions {
  res: DxfImportResult;
  fileName: string;
}

let pending: PendingInsert | null = null;

const LS_KEY = 'pid.cad.insert';

async function insertDialog(app: App, r: DxfImportResult, fileName: string): Promise<InsertOptions | null> {
  let last: Partial<InsertOptions> = {};
  try {
    last = JSON.parse(localStorage.getItem(LS_KEY) ?? '{}');
  } catch {
    /* ignore */
  }
  const k = unitFactor(r.units.units, app.doc.settings.units);
  const base = fileName.replace(/\.[^.]+$/, '');
  const n = r.json.entities.length;
  const res = await formDialog(
    `Insert ${fileName}`,
    [
      {
        key: 'info',
        label: h(
          'div',
          { class: 'cad-io-note' },
          h('b', null, n),
          ' objects, ',
          h('b', null, r.json.blocks.length),
          ` group definitions, ${r.json.layers.length} layers · ${r.versionName}`,
          h('br'),
          `Source units: ${r.units.units} (${r.units.how})`,
        ),
        type: 'info',
      },
      {
        key: 'mode',
        label: 'Insert as',
        type: 'select',
        value: last.mode ?? 'block',
        options: [
          { label: 'One group', value: 'block' },
          { label: 'Exploded objects', value: 'explode' },
        ],
      },
      { key: 'blockName', label: 'Group name', type: 'text', value: uniqueBlockName(app.doc, base) },
      { key: 'scale', label: 'Scale', type: 'number', value: Number(k.toPrecision(6)), help: k !== 1 ? `Unit conversion ${r.units.units} → ${app.doc.settings.units}` : undefined },
      { key: 'rot', label: 'Rotation (°)', type: 'number', value: 0 },
      { key: 'pick', label: 'Specify insertion point on screen', type: 'checkbox', value: last.pick ?? true },
    ],
    { okLabel: 'Insert', width: 460 },
  );
  if (!res) return null;
  const opts: InsertOptions = {
    mode: res.mode === 'explode' ? 'explode' : 'block',
    blockName: String(res.blockName || base).trim() || base,
    scale: Number.isFinite(res.scale) && res.scale !== 0 ? res.scale : 1,
    rot: rad(Number.isFinite(res.rot) ? res.rot : 0),
    pick: !!res.pick,
  };
  try {
    localStorage.setItem(LS_KEY, JSON.stringify({ mode: opts.mode, pick: opts.pick }));
  } catch {
    /* ignore */
  }
  return opts;
}

/** Merge an imported drawing into the current one (inside a running command). */
async function placeImport(ctx: CommandContext, p: PendingInsert) {
  const app = ctx.app;
  const doc = ctx.doc;
  const r = p.res;
  if (!r.json.entities.length) {
    ctx.print(`${p.fileName} has no objects to insert.`);
    return;
  }
  const plan = planMerge(doc, r.json);
  const base = r.insbase;
  let scale = p.scale;
  let rot = p.rot;
  let target: Vec2 = { ...base };
  const layer = doc.settings.currentLayer || '0';
  const ext = r.extents && !bboxIsEmpty(r.extents) ? r.extents : null;
  let blockName = '';
  const addedLayers = plan.layers.map((l) => l.name);
  const addedBlocks = plan.blocks.map((b) => b.name);
  // tables first so the preview can show the real geometry
  doc.tx('Insert tables', () => {
    applyTables(doc, plan);
    if (p.mode === 'block') {
      blockName = uniqueBlockName(doc, p.blockName);
      doc.setBlock({
        name: blockName,
        base,
        entities: plan.entities.map((e, i) => ({ ...(e as any), id: 'i' + (i + 1).toString(36), z: i + 1 }) as Entity),
        attdefs: [],
        description: `Inserted from ${p.fileName}`,
      });
    }
  });
  const undoTables = () =>
    doc.tx('Cancel insert', () => {
      if (blockName) doc.deleteBlock(blockName);
      for (const b of addedBlocks) doc.deleteBlock(b);
      for (const l of addedLayers) doc.deleteLayer(l);
    });
  const big = plan.entities.length > 3000;
  const preview = (pt: Vec2): Entity[] => {
    if (p.mode === 'block' && !big) return [{ id: '_cadprev', type: 'insert', layer, block: blockName, p: pt, sx: scale, sy: scale, rot, attribs: [] }];
    if (p.mode === 'explode' && plan.entities.length <= 400) {
      return placeEntities(plan.entities, base, pt, scale, rot).map((e, i) => ({ ...(e as any), id: '_cadprev' + i }) as Entity);
    }
    const out = ext ? bboxOutline(ext, base, pt, scale, rot) : [];
    return out.length ? [{ id: '_cadprev', type: 'polyline', layer, pts: out, closed: true, color: '#00bfff' }] : [];
  };
  if (p.pick) {
    try {
      for (;;) {
        const res = await ctx.getPoint({ prompt: `Specify insertion point for ${p.fileName}`, options: ['Scale', 'Rotate', 'Origin'], preview });
        if (res.kind === 'point') {
          target = res.p;
          break;
        }
        if (res.kind === 'enter') continue;
        if (res.value === 'Scale') {
          const s = await ctx.getNumber({ prompt: 'Specify scale factor', default: scale });
          if (s !== null && Number.isFinite(s) && s !== 0) scale = s;
        } else if (res.value === 'Rotate') {
          const a = await ctx.getNumber({ prompt: 'Specify rotation angle', default: deg(rot), mode: 'angle' });
          if (a !== null && Number.isFinite(a)) rot = rad(a);
        } else if (res.value === 'Origin') {
          target = { ...base };
          break;
        }
      }
    } catch (e) {
      undoTables();
      throw e;
    }
  }
  let count = 0;
  doc.tx(`Insert ${p.fileName}`, () => {
    if (p.mode === 'block') {
      doc.add({ type: 'insert', layer, block: blockName, p: target, sx: scale, sy: scale, rot, attribs: [] });
      count = 1;
    } else {
      const ents = placeEntities(plan.entities, base, target, scale, rot);
      for (const e of ents) doc.add(e);
      count = ents.length;
    }
  });
  const extra = plan.renamed.size ? ` ${plan.renamed.size} conflicting group name(s) renamed (${[...plan.renamed.values()].slice(0, 4).join(', ')}).` : '';
  const reused = plan.reused.length ? ` ${plan.reused.length} identical group(s) reused.` : '';
  app.message(
    p.mode === 'block'
      ? `Inserted ${p.fileName} as group "${blockName}" (${plan.entities.length} objects).${extra}${reused}`
      : `Inserted ${count} objects from ${p.fileName}.${extra}${reused}`,
    'success',
  );
}

// ------------------------------------------------------------------ DXF export options

const LS_EXPORT = 'pid.cad.export';

async function exportOptions(app: App): Promise<{ version: DxfVersion; wipeouts: 'entity' | 'hatch' | 'skip'; marks: 'explode' | 'linetype'; workMarks: boolean } | null> {
  let last: any = {};
  try {
    last = JSON.parse(localStorage.getItem(LS_EXPORT) ?? '{}');
  } catch {
    /* ignore */
  }
  const r = await formDialog(
    'Export DXF',
    [
      {
        key: 'version',
        label: 'DXF version',
        type: 'select',
        value: last.version ?? 'R2000',
        options: [
          { label: 'AutoCAD 2000 (AC1015) — recommended', value: 'R2000' },
          { label: 'AutoCAD 2004 (AC1018) — 24-bit colours', value: 'R2004' },
          { label: 'AutoCAD R12 (AC1009) — legacy', value: 'R12' },
        ],
      },
      {
        key: 'wipeouts',
        label: 'Wipeouts',
        type: 'select',
        value: last.wipeouts ?? 'entity',
        options: [
          { label: 'WIPEOUT objects', value: 'entity' },
          { label: 'White solid fill', value: 'hatch' },
          { label: 'Skip', value: 'skip' },
        ],
      },
      {
        key: 'marks',
        label: 'ISA signal line symbols',
        type: 'select',
        value: last.marks ?? 'explode',
        options: [
          { label: 'Draw symbols as geometry', value: 'explode' },
          { label: 'Linetype only (plain dashes)', value: 'linetype' },
        ],
      },
      ...(hasWorkMarks(app.doc) ? [{ key: 'workMarks', label: 'Include PHA working checkboxes and notes', type: 'checkbox' as const, value: false }] : []),
      {
        key: 'note',
        label: h(
          'div',
          { class: 'cad-io-note' },
          'Flow arrows are written as SOLIDs, dimensions with their *D blocks, data fields as XDATA (PIDSTUDIO) so the file re-imports losslessly. Raster images are not embedded.',
        ),
        type: 'info',
      },
    ],
    { okLabel: 'Export', width: 480 },
  );
  if (!r) return null;
  const o = { version: r.version as DxfVersion, wipeouts: r.wipeouts, marks: r.marks };
  try {
    localStorage.setItem(LS_EXPORT, JSON.stringify(o));
  } catch {
    /* ignore */
  }
  // (asked every time: left out unless chosen for this export)
  return { ...o, workMarks: !!r.workMarks };
}

// ------------------------------------------------------------------ registration

export function registerCadIO(app: App, shell: Shell) {
  app.registerImporter({
    id: 'dxf',
    label: 'AutoCAD DXF',
    exts: ['.dxf'],
    open: async (file, a) => {
      const src = await readCadSource(a, file);
      a.emit('busy', `Reading ${file.name}…`);
      await tick();
      await loadResult(a, await parseSource(src));
    },
    insert: (file, a) => queueInsert(a, file),
  });
  app.registerImporter({
    id: 'dwg',
    label: 'AutoCAD DWG',
    exts: ['.dwg'],
    open: async (file, a) => {
      const src = await readCadSource(a, file);
      a.emit('busy', `Reading ${file.name}…`);
      await tick();
      await loadResult(a, await parseSource(src));
    },
    insert: (file, a) => queueInsert(a, file),
  });

  app.registerExporter({
    id: 'dxf',
    label: 'AutoCAD DXF (.dxf)',
    ext: '.dxf',
    export: async (a) => {
      a.emit('busy', null);
      const o = await exportOptions(a);
      if (!o) return null;
      a.emit('busy', 'Writing DXF…');
      await tick();
      const { exportDxf, exportSummary } = await import('./dxf-export');
      const res = exportDxf(a.doc, o);
      a.message(exportSummary(res, o.version));
      res.warnings.slice(0, 5).forEach((w) => a.message(w, 'warn'));
      return new Blob([res.text], { type: 'application/dxf' });
    },
  });

  app.register({
    name: 'DXFIN',
    aliases: ['DWGIN', 'OPENDWG', 'OPENDXF'],
    label: 'Open DWG/DXF',
    icon: ICON_OPEN_CAD,
    repeatable: false,
    description: 'Open an AutoCAD DWG or DXF file as the current drawing (choose model space or a layout).',
    run: async (ctx) => {
      if (ctx.doc.dirty && ctx.doc.entities.size && !(await confirmDialog('Open DWG/DXF', 'Discard unsaved changes to the current drawing?', 'Discard', true))) return;
      const [f] = await pickFile('.dwg,.dxf');
      if (!f) return ctx.print('No file selected.');
      await openWithSpaceChoice(ctx, f);
    },
  });

  app.register({
    name: 'INSERTDWG',
    aliases: ['INSERTDXF', 'DWGINSERT', 'DXFINSERT'],
    label: 'Insert DWG/DXF',
    icon: ICON_INSERT_CAD,
    repeatable: false,
    description: 'Insert an AutoCAD DWG or DXF into the current drawing as one group or as exploded objects. Conflicting group names are renamed.',
    run: async (ctx) => {
      const [f] = await pickFile('.dwg,.dxf');
      if (!f) return ctx.print('No file selected.');
      const r = await busyRead(ctx.app, f);
      const opts = await insertDialog(ctx.app, r, f.name);
      if (!opts) throw new CancelError();
      await placeImport(ctx, { ...opts, res: r, fileName: f.name });
    },
  });

  app.register({
    name: 'CADPLACE',
    label: 'Place inserted DWG/DXF',
    repeatable: false,
    run: async (ctx) => {
      const p = pending;
      pending = null;
      if (!p) return ctx.print('Nothing to place.');
      await placeImport(ctx, p);
    },
  });

  app.register({
    name: 'DXFOUT',
    aliases: ['EXPORTDXF', 'SAVEDXF', 'DXFEXPORT'],
    label: 'Export DXF',
    icon: ICON_EXPORT_DXF,
    repeatable: false,
    description: 'Export the drawing to AutoCAD DXF (R2000 / R2004 / R12).',
    run: async (ctx) => {
      if (!ctx.doc.entities.size && !(await confirmDialog('Export DXF', 'The drawing is empty. Export anyway?', 'Export'))) return;
      await runExporter(ctx.app, 'dxf');
    },
  });

  shell.addButton('insert', 'import', { cmd: 'DXFIN', size: 'lg', label: 'Open DWG/DXF' });
  shell.addButton('insert', 'import', { cmd: 'INSERTDWG', size: 'lg', label: 'Insert DWG/DXF' });
  shell.addButton('output', 'export', { cmd: 'DXFOUT', size: 'lg', label: 'Export DXF' });
}

async function busyRead(app: App, f: File, space: ImportSpace = 'auto'): Promise<DxfImportResult> {
  app.emit('busy', `Reading ${f.name}…`);
  try {
    await tick();
    const src = await readCadSource(app, f);
    app.emit('busy', `Reading ${f.name}…`);
    await tick();
    return await parseSource(src, space);
  } finally {
    app.emit('busy', null);
  }
}

async function openWithSpaceChoice(ctx: CommandContext, f: File) {
  const app = ctx.app;
  app.emit('busy', `Reading ${f.name}…`);
  let src: CadSource;
  let r: DxfImportResult;
  try {
    await tick();
    src = await readCadSource(app, f);
    app.emit('busy', `Reading ${f.name}…`);
    await tick();
    r = await parseSource(src);
  } finally {
    app.emit('busy', null);
  }
  if (r.modelCount && r.paperCount) {
    const c = await formDialog(
      `Open ${f.name}`,
      [
        { key: 'info', type: 'info', label: h('div', { class: 'cad-io-note' }, 'Model space: ', h('b', null, r.modelCount), ' objects · Layout (paper space): ', h('b', null, r.paperCount), ' objects') },
        {
          key: 'space',
          label: 'Import',
          type: 'select',
          value: 'model',
          options: [
            { label: 'Model space', value: 'model' },
            { label: 'Layout (paper space) only', value: 'paper' },
            { label: 'Layout with model space through its main viewport', value: 'both' },
          ],
        },
      ],
      { okLabel: 'Open' },
    );
    if (!c) throw new CancelError();
    if (c.space !== 'model') r = await parseSource(src, c.space as ImportSpace);
  }
  try {
    await loadResult(app, r);
  } finally {
    app.emit('busy', null);
  }
  app.message(`Opened ${f.name}`, 'success');
}

/** Importer.insert: read + options dialog now, placement as a regular command afterwards. */
async function queueInsert(app: App, file: File) {
  const src = await readCadSource(app, file);
  app.emit('busy', `Reading ${file.name}…`);
  await tick();
  const r = await parseSource(src);
  app.emit('busy', null);
  const opts = await insertDialog(app, r, file.name);
  if (!opts) {
    app.message('Insert cancelled.');
    return;
  }
  pending = { ...opts, res: r, fileName: file.name };
  // queued after the command that triggered the import (IMPORT / drag & drop) has finished
  void app.run('CADPLACE');
}
