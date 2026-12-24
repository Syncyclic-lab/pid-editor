// Block & attribute tools: BLOCK, BREDEFINE, RENAME, PURGE, ATTEDIT, EATTEDIT, ATTDISP,
// ATTSYNC, ATTDEF and the My Library commands (LIBSAVE, LIBEXPORT, LIBIMPORT, LIBIMPORTDWG, LIBIMPORTFILE).

import type { App } from '../../app/app';
import type { CommandContext } from '../../app/commands';
import { Drawing } from '../../core/document';
import { type BBox, type Vec2, bboxCenter, bboxEmpty, bboxIsEmpty, bboxUnion, matApply } from '../../core/geom';
import type { AttDef, AttribVal, BlockDef, Entity, InsertEnt, PidMeta } from '../../core/types';
import { drawPrims } from '../../render/canvas-draw';
import { DEFAULT_FONT } from '../../core/text-metrics';
import type { Prim } from '../../render/flatten';
import { readableRotation } from '../../render/flatten';
import { confirmDialog, formDialog, pickFile } from '../../ui/dialog';
import { PID_LAYERS, ensureLayer, layerForKind } from '../layers';
import { attributeDialog, blockDialog, pickBlocksDialog, purgeDialog, renameDialog } from './dialogs';
import {
  type LibEntry,
  attdefFromText,
  buildAttribs,
  mergeAttdefs,
  collectDeps,
  consumeValues,
  followTyped,
  hasAttribs,
  innerAttribs,
  setInnerAttribs,
  inlineMetaFromGeometry,
  insertMatrix,
  makeBlockDef,
  parseAttdefLines,
  parseLibrary,
  purgeAnalysis,
  referencesBlock,
  renameBlock,
  renameLayerEverywhere,
  serializeLibrary,
  syncAttribs,
  usedTagNumbers,
} from './logic';
import { drawingBlocks } from './place';
import { loadUserLib, putUserSymbols, userLibSync } from './store';
import { CATEGORY_ORDER, isBuiltinName } from './symbols';

const isInsert = (e: Entity): e is InsertEnt => e.type === 'insert';

/** Insert picked for the next ATTEDIT (double-click editor / context menu). */
let editTarget: string | null = null;
export function setEditTarget(id: string | null) {
  editTarget = id;
}

/** Selection-or-pick of a single block reference. */
async function pickInsert(ctx: CommandContext, prompt: string, filter: (e: InsertEnt) => boolean = () => true, options?: string[]): Promise<InsertEnt | string | null> {
  const app = ctx.app;
  if (editTarget) {
    const e = ctx.doc.get(editTarget);
    editTarget = null;
    if (e && isInsert(e) && filter(e)) return e;
  }
  const pre = [...app.selection].map((id) => ctx.doc.get(id)).filter((e): e is InsertEnt => !!e && isInsert(e) && filter(e));
  if (pre.length === 1 && app.selection.size === 1) {
    app.clearSelection();
    ctx.highlight([pre[0].id]);
    return pre[0];
  }
  for (;;) {
    const r = await ctx.getEntity({ prompt, filter: (e) => isInsert(e) && filter(e), options, allowEnter: true });
    if (r.kind === 'enter') return null;
    if (r.kind === 'keyword') return r.value;
    if (isInsert(r.entity)) {
      ctx.highlight([r.entity.id]);
      return r.entity;
    }
  }
}

function entsBBox(app: App, ents: Entity[]): BBox {
  let b = bboxEmpty();
  for (const e of ents) b = bboxUnion(b, app.scene.bbox(e));
  return b;
}

// ------------------------------------------------------------------ BLOCK / BREDEFINE

async function blockCommand(ctx: CommandContext, redefine: boolean) {
  const app = ctx.app;
  const doc = ctx.doc;
  let target: string | undefined;
  if (redefine) {
    const r = await pickInsert(ctx, 'Select a group to redefine [Name]', () => true, ['Name']);
    if (r === null) return;
    if (r === 'Name') {
      const n = (await ctx.getString({ prompt: 'Enter group name to redefine', spaces: true })).trim();
      if (!n) return;
      const found = [...doc.blocks.keys()].find((k) => k.toUpperCase() === n.toUpperCase());
      if (!found) return ctx.print(`Group "${n}" not found.`);
      target = found;
    } else if (typeof r !== 'string') target = r.block;
    if (!target) return;
    ctx.clearHighlight();
    ctx.print(`Redefining group ${target}: select the new objects.`);
  }
  const ids = await ctx.getSelection({ prompt: redefine ? `Select objects for the new ${target} definition` : 'Select objects for the group' });
  const ents = ids.map((id) => doc.get(id)).filter(Boolean) as Entity[];
  if (!ents.length) return ctx.print('Nothing selected.');
  const existing = target ? doc.blocks.get(target) : undefined;
  const attdefCount = ents.filter((e) => attdefFromText(e)).length;
  const categories = [...new Set([...CATEGORY_ORDER, 'My Symbols', ...[...doc.blocks.values()].map((b) => b.category ?? ''), ...[...userLibSync().values()].map((e) => e.def.category ?? '')].filter(Boolean))];
  let suggestion = target ?? '';
  if (!suggestion) {
    let i = 1;
    while (doc.blocks.has(`BLOCK${i}`)) i++;
    suggestion = `BLOCK${i}`;
  }
  const res = await blockDialog({
    title: redefine ? `Redefine Group ${target}` : 'Create Symbol',
    count: ents.length,
    attdefCount,
    existing: drawingBlocks(app).map((b) => b.name),
    categories,
    name: suggestion,
    description: existing?.description ?? '',
    category: existing?.category ?? 'My Symbols',
    kind: existing?.pid?.kind ?? '',
    tagPrefix: existing?.pid?.tagPrefix ?? '',
    inline: !!existing?.pid?.inline,
    objects: redefine ? 'delete' : 'convert',
    lockName: redefine,
  });
  if (!res) return;
  const name = res.name;
  const prior = doc.blocks.get(name);
  if (prior && !redefine && !(await confirmDialog('Redefine group', `Group "${name}" already exists. Redefine it? All its references will update.`, 'Redefine'))) return;
  const getBlock = (n: string) => doc.blocks.get(n);
  if (referencesBlock(getBlock, ents, name)) {
    ctx.print(`Group "${name}" cannot reference itself.`);
    return;
  }
  const bb = entsBBox(app, ents);
  let base: Vec2;
  switch (res.baseMode) {
    case 'center':
      base = bboxIsEmpty(bb) ? { x: 0, y: 0 } : bboxCenter(bb);
      break;
    case 'lowerleft':
      base = bboxIsEmpty(bb) ? { x: 0, y: 0 } : { x: bb.minX, y: bb.minY };
      break;
    case 'origin':
      base = { x: 0, y: 0 };
      break;
    default:
      ctx.highlight(ids);
      base = await ctx.point('Specify insertion base point');
  }
  const th = (doc.settings.textHeight || 2.5) * (doc.settings.symbolScale || 1);
  const extra = parseAttdefLines(res.attdefs, { x: bboxIsEmpty(bb) ? base.x : (bb.minX + bb.maxX) / 2, y: (bboxIsEmpty(bb) ? base.y : bb.minY) - th * 0.6 }, th);
  const def = makeBlockDef(ents, {
    name,
    base,
    description: res.description,
    category: res.category,
    toLayer0: res.toLayer0,
    // extra attribute rows were laid out in world coordinates below the objects
    extraAttdefs: extra.map((a) => ({ ...a, p: { x: a.p.x - base.x, y: a.p.y - base.y } })),
  });
  // Redefinition keeps the block's attributes (tags, loop numbers...) and adds / replaces the
  // ones defined by the new selection, so references never lose their values.
  const keepFrom = existing ?? prior;
  if (keepFrom?.attdefs.length) def.attdefs = mergeAttdefs(keepFrom.attdefs, def.attdefs);
  if (res.kind) {
    let pid: PidMeta = res.inline ? inlineMetaFromGeometry(def, res.kind, res.tagPrefix || undefined) : { kind: res.kind };
    if (!res.inline && res.tagPrefix) pid.tagPrefix = res.tagPrefix;
    if (existing?.pid?.ports && !res.inline && existing.pid.kind === res.kind) pid = { ...pid, ports: existing.pid.ports };
    def.pid = pid;
  }
  const layer = res.kind ? layerForKind(res.kind) : doc.settings.currentLayer || '0';
  let synced = 0;
  doc.tx(redefine ? 'Redefine group' : 'Create group', () => {
    doc.setBlock(def);
    if (res.objects !== 'retain') for (const e of ents) doc.remove(e.id);
    if (res.objects === 'convert') {
      ensureLayer(doc, layer);
      const ins = { p: base, sx: 1, sy: 1, rot: 0 };
      const vals: Record<string, string> = {};
      for (const a of def.attdefs) vals[a.tag] = a.value;
      doc.add({ type: 'insert', layer, block: name, ...ins, attribs: buildAttribs(def, vals, ins) });
    }
    if (prior || existing) {
      for (const e of [...doc.entities.values()]) {
        if (!isInsert(e) || e.block !== name) continue;
        const sameTags = e.attribs.map((a) => a.tag).join('|') === def.attdefs.map((a) => a.tag).join('|');
        if (!sameTags) {
          doc.update({ ...e, attribs: syncAttribs(def, e) });
          synced++;
        }
      }
    }
  });
  ctx.clearHighlight();
  ctx.print(`Group "${name}" ${prior || existing ? 'redefined' : 'created'}: ${def.entities.length} object(s), ${def.attdefs.length} attribute(s)${synced ? `, ${synced} reference(s) synchronized` : ''}.`);
  if (res.addToLibrary) {
    await putUserSymbols([{ name, def: doc.blocks.get(name)!, deps: collectDeps(getBlock, def), paperScale: doc.settings.symbolScale || 1 }]);
    ctx.print(`"${name}" added to My Library.`);
  }
}

// ------------------------------------------------------------------ attributes

function attdefsForInsert(def: BlockDef | undefined, ins: InsertEnt): AttDef[] {
  const byTag = new Map((def?.attdefs ?? []).map((a) => [a.tag.toUpperCase(), a]));
  return ins.attribs.map((a) => {
    const ad = byTag.get(a.tag.toUpperCase());
    return ad ? { ...ad, tag: a.tag } : { tag: a.tag, prompt: a.tag, value: '', p: a.p, height: a.height, rot: a.rot, align: a.align, valign: a.valign };
  });
}

async function attEdit(ctx: CommandContext, enhanced: boolean) {
  const doc = ctx.doc;
  const r = await pickInsert(ctx, 'Select group', (e) => hasAttribs((n) => doc.blocks.get(n), e));
  if (!r || typeof r === 'string') return;
  const ins = r;
  const def = doc.blocks.get(ins.block);
  const fake: BlockDef = { ...(def ?? { name: ins.block, base: { x: 0, y: 0 }, entities: [] }), attdefs: attdefsForInsert(def, ins) };
  const values: Record<string, string> = {};
  const heights: Record<string, number> = {};
  const invisible: Record<string, boolean> = {};
  for (const a of ins.attribs) {
    values[a.tag] = a.value;
    heights[a.tag] = a.height;
    invisible[a.tag] = !!a.invisible;
  }
  // tags of the symbols that were put in the group
  const inner = enhanced ? [] : innerAttribs((n) => doc.blocks.get(n), ins);
  for (const { key, attrib, of } of inner) {
    fake.attdefs.push({ ...attrib, tag: key, prompt: of.description || of.name });
    values[key] = attrib.value;
  }
  // (GROUPTEXT is not everywhere: a markup of the PHA register is no group)
  const adder = !enhanced && !Object.keys(ins.data ?? {}).some((k) => /^(rl|pha)\./.test(k)) && !ctx.app.refuses('GROUPTEXT') ? ctx.app.commands.get('GROUPTEXT') : undefined;
  const res = await attributeDialog(fake, values, { canAdd: !!adder, thumbDeps: def ? collectDeps((n) => doc.blocks.get(n), def) : [], title: enhanced ? `Enhanced Attribute Editor — ${ins.block}` : `Edit Attributes — ${ins.block}`, enhanced, heights, invisible });
  ctx.clearHighlight();
  if (!res) return;
  const cur = doc.get(ins.id);
  if (!cur || !isInsert(cur)) return;
  const attribs: AttribVal[] = cur.attribs.map((a) => {
    const n: AttribVal = { ...a, value: res.values[a.tag] ?? a.value };
    if (enhanced) {
      if (res.heights[a.tag]) n.height = res.heights[a.tag];
      if (res.invisible[a.tag]) n.invisible = true;
      else delete n.invisible;
    }
    return n;
  });
  const changed = Object.fromEntries(inner.filter((x) => (res.values[x.key] ?? x.attrib.value) !== x.attrib.value).map((x) => [x.key, res.values[x.key]]));
  doc.tx('Edit attributes', () => {
    const next = { ...setInnerAttribs(doc, cur, changed), attribs };
    doc.update(next);
    if (def) {
      const vals: Record<string, string> = {};
      for (const a of attribs) vals[a.tag] = a.value;
      consumeValues(doc, def, vals, usedTagNumbers(doc));
      followTyped(doc, cur, next);
    }
  });
  ctx.print(`Attributes of ${ins.block} updated.`);
  if (res.add) {
    ctx.app.select([ins.id], false);
    await adder!.run(ctx);
  }
}

// ATTDISP: show invisible attributes (display only).
let attDispOn = false;

export function installAttDisp(app: App) {
  app.renderer.mainHooks.push((cx) => {
    if (!attDispOn) return;
    const prims: Prim[] = [];
    const vis = app.view.visibleBBox();
    for (const e of app.scene.queryEntities(vis)) {
      if (!isInsert(e) || !e.attribs.some((a) => a.invisible && a.value)) continue;
      const def = app.doc.blocks.get(e.block);
      if (!def) continue;
      const M = insertMatrix(e, def);
      const s = Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2]));
      const layer = app.doc.layerOf(e);
      for (const a of e.attribs) {
        if (!a.invisible || !a.value) continue;
        prims.push({ k: 'text', p: matApply(M, a.p), text: a.value, h: a.height * s, rot: readableRotation(M, a.rot), align: a.align, valign: a.valign, wf: a.widthFactor ?? 1, oblique: 0, font: DEFAULT_FONT, color: e.color && e.color !== 'BYLAYER' && e.color !== 'BYBLOCK' ? e.color : layer.color });
      }
    }
    if (prims.length) drawPrims(cx, prims, app.view, { ...app.renderer.baseOpts(), alpha: 0.75 });
  });
}

// ------------------------------------------------------------------ library helpers

function libEntryFor(doc: Drawing, def: BlockDef): LibEntry {
  return { name: def.name, def: structuredClone(def), deps: structuredClone(collectDeps((n) => doc.blocks.get(n), def)), paperScale: doc.settings.symbolScale || 1 };
}

async function saveEntries(ctx: CommandContext, entries: LibEntry[]) {
  if (!entries.length) return ctx.print('Nothing to save.');
  const lib = await loadUserLib();
  const clash = entries.filter((e) => lib.has(e.name)).map((e) => e.name);
  if (clash.length && !(await confirmDialog('My Library', `Replace ${clash.length} existing symbol(s) in My Library (${clash.slice(0, 6).join(', ')}${clash.length > 6 ? '…' : ''})?`, 'Replace'))) return;
  await putUserSymbols(entries);
  ctx.app.message(`${entries.length} symbol(s) saved to My Library.`, 'success');
}

/** Read the block definitions of a DWG / DXF file without touching the current drawing. */
async function readCadBlocks(app: App, file: File): Promise<{ blocks: BlockDef[]; scale: number }> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.dxf')) {
    try {
      const mod = await import('../../io/cad/dxf-import');
      const r = mod.importDxf(new Uint8Array(await file.arrayBuffer()), { fileName: file.name, source: 'dxf' });
      return { blocks: r.json.blocks ?? [], scale: r.json.settings?.symbolScale || 1 };
    } catch (e) {
      console.warn('Direct DXF read failed, trying the registered importer', e);
    }
  }
  const imp = app.findImporter(file.name);
  const open = imp?.open ?? imp?.insert;
  if (!open) throw new Error(`No importer for "${file.name}". Save it as DXF and try again.`);
  const tmp = new Drawing();
  // Run the importer against a scratch drawing: every property except `doc` is the real app.
  const proxy = new Proxy(app, {
    get(t, k) {
      if (k === 'doc') return tmp;
      const v = Reflect.get(t, k, t);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
  await open(file, proxy as App);
  return { blocks: [...tmp.blocks.values()], scale: tmp.settings.symbolScale || 1 };
}

/** Named, non-empty CAD blocks worth offering (no anonymous *U / *D, _ArchTick, A$C paste blocks). */
function usableCadBlock(b: BlockDef): boolean {
  return !b.name.startsWith('*') && !b.name.startsWith('_') && b.entities.length > 0 && !/^A\$C[0-9A-F]+$/i.test(b.name);
}

// ------------------------------------------------------------------ registration

export function registerBlockTools(app: App, icons: Record<string, string>) {
  app.register({
    name: 'BLOCK',
    aliases: ['B', 'BMAKE', 'BLOCKCREATE'],
    label: 'Create Symbol',
    icon: icons.block,
    description: 'Make a symbol to place again and again: name, base point, P&ID type, {TAG} texts become attributes.',
    run: (ctx) => blockCommand(ctx, false),
  });
  app.register({
    name: 'BREDEFINE',
    aliases: ['BREDEF', 'REDEFINE'],
    label: 'Redefine Group',
    icon: icons.bredefine,
    description: 'Replace the geometry of an existing group with selected objects; every reference updates.',
    run: (ctx) => blockCommand(ctx, true),
  });

  app.register({
    name: 'RENAME',
    aliases: ['REN'],
    label: 'Rename',
    icon: icons.rename,
    description: 'Rename a group or a layer (references are updated).',
    run: async (ctx) => {
      const doc = ctx.doc;
      const pre = [...app.selection].map((id) => doc.get(id)).find((e) => e && isInsert(e)) as InsertEnt | undefined;
      const blocks = [...doc.blocks.keys()].filter((n) => !n.startsWith('*')).sort();
      const layers = [...doc.layers.keys()].filter((n) => n !== '0').sort();
      if (!blocks.length && !layers.length) return ctx.print('Nothing to rename.');
      const res = await renameDialog(blocks, layers, { kind: pre ? 'block' : undefined, from: pre?.block });
      if (!res || res.from === res.to) return;
      if (res.kind === 'block') {
        let n = 0;
        doc.tx('Rename group', () => (n = renameBlock(doc, res.from, res.to)));
        ctx.print(`Group "${res.from}" renamed to "${res.to}" (${n} reference(s)).`);
      } else {
        let ok = false;
        doc.tx('Rename layer', () => (ok = renameLayerEverywhere(doc, res.from, res.to)));
        ctx.print(ok ? `Layer "${res.from}" renamed to "${res.to}".` : `Layer "${res.from}" could not be renamed.`);
      }
    },
  });

  app.register({
    name: 'PURGE',
    aliases: ['PU'],
    label: 'Purge',
    icon: icons.purge,
    description: 'Remove unused group definitions and empty layers.',
    run: async (ctx) => {
      const doc = ctx.doc;
      const info = purgeAnalysis(doc);
      if (!info.blocks.length && !info.layers.length) return ctx.print('Nothing to purge: every group is used and every layer holds objects.');
      const res = await purgeDialog(info.blocks, info.layers, new Set(PID_LAYERS.map((l) => l.name)));
      if (!res || (!res.blocks.length && !res.layers.length)) return;
      doc.tx('Purge', () => {
        for (const b of res.blocks) doc.deleteBlock(b);
        for (const l of res.layers) doc.deleteLayer(l);
      });
      ctx.app.message(`Purged ${res.blocks.length} group(s) and ${res.layers.length} layer(s).`, 'success');
    },
  });

  app.register({
    name: 'ATTEDIT',
    aliases: ['ATE', 'DDATTE', 'ATTE'],
    label: 'Edit Attributes',
    icon: icons.attedit,
    description: 'Edit the attribute values (tag, loop number, service…) of a symbol.',
    run: (ctx) => attEdit(ctx, false),
  });
  app.register({
    name: 'EATTEDIT',
    aliases: ['EATT'],
    label: 'Enhanced Attribute Editor',
    icon: icons.attedit,
    description: 'Edit attribute values, text heights and visibility of a symbol.',
    run: (ctx) => attEdit(ctx, true),
  });

  app.register({
    name: 'ATTDISP',
    aliases: ['ATTDISPLAY'],
    label: 'Attribute Display',
    icon: icons.attdisp,
    description: 'Normal: invisible attributes stay hidden. ON: show invisible attributes too.',
    run: async (ctx) => {
      const k = await ctx.getKeyword(`Enter attribute visibility setting [Normal/ON] <${attDispOn ? 'ON' : 'Normal'}>`, ['Normal', 'ON'], attDispOn ? 'ON' : 'Normal');
      attDispOn = k === 'ON';
      app.renderer.requestRender();
      ctx.print(`ATTDISP ${attDispOn ? 'ON: invisible attributes are shown' : 'Normal'}.`);
    },
  });

  app.register({
    name: 'ATTSYNC',
    aliases: ['ATTSYN'],
    label: 'Synchronize Attributes',
    icon: icons.attsync,
    description: 'Update the attributes of every reference of a group to match its definition (values are kept).',
    run: async (ctx) => {
      const doc = ctx.doc;
      const r = await pickInsert(ctx, 'Select a group [Name]', () => true, ['Name']);
      if (r === null) return;
      let name: string;
      if (typeof r === 'string') {
        const n = (await ctx.getString({ prompt: 'Enter group name', spaces: true })).trim();
        const found = [...doc.blocks.keys()].find((k) => k.toUpperCase() === n.toUpperCase());
        if (!found) return ctx.print(`Group "${n}" not found.`);
        name = found;
      } else name = r.block;
      const def = doc.blocks.get(name);
      if (!def) return ctx.print(`Group "${name}" has no definition.`);
      let n = 0;
      doc.tx('Synchronize attributes', () => {
        for (const e of [...doc.entities.values()]) {
          if (!isInsert(e) || e.block !== name) continue;
          doc.update({ ...e, attribs: syncAttribs(def, e) });
          n++;
        }
      });
      ctx.clearHighlight();
      ctx.print(`ATTSYNC: ${n} reference(s) of ${name} synchronized.`);
    },
  });

  app.register({
    name: 'ATTDEF',
    aliases: ['ATT', 'DDATTDEF'],
    label: 'Define Attribute',
    icon: icons.attdef,
    description: 'Create an attribute definition (shown as its tag) to include in a group with BLOCK.',
    run: async (ctx) => {
      const doc = ctx.doc;
      const r = await formDialog(
        'Attribute Definition',
        [
          { key: 'tag', label: 'Tag', type: 'text', value: 'TAG' },
          { key: 'prompt', label: 'Prompt', type: 'text', value: 'Tag number' },
          { key: 'def', label: 'Default', type: 'text', value: '' },
          { key: 'height', label: 'Text height (plotted mm)', type: 'number', value: doc.settings.textHeight || 2.5, min: 0.1 },
          {
            key: 'align',
            label: 'Justification',
            type: 'select',
            value: 'center',
            options: [
              { label: 'Left', value: 'left' },
              { label: 'Center', value: 'center' },
              { label: 'Right', value: 'right' },
            ],
          },
          { key: 'invisible', label: 'Invisible', type: 'checkbox', value: false },
          { key: 'constant', label: 'Constant', type: 'checkbox', value: false },
        ],
        { okLabel: 'Place', intro: 'The attribute shows as its tag until it is included in a group (BLOCK). You can also type texts like {TAG} or {TAG=Default}.' },
      );
      if (!r) return;
      const tag = String(r.tag ?? '').trim().toUpperCase().replace(/[^A-Z0-9_\-]/g, '_');
      if (!tag) return ctx.print('A tag is required.');
      const hgt = (Number(r.height) > 0 ? Number(r.height) : 2.5) * (doc.settings.symbolScale || 1);
      const p = await ctx.point('Specify start point');
      doc.tx('Attribute definition', () => {
        const data: Record<string, string> = { attdef: tag, prompt: String(r.prompt || tag), default: String(r.def ?? '') };
        if (r.invisible) data.invisible = '1';
        if (r.constant) data.constant = '1';
        doc.add({ type: 'text', layer: doc.settings.currentLayer || '0', p, text: tag, height: hgt, rot: 0, align: r.align, valign: 'middle', data });
      });
    },
  });

  app.register({
    name: 'LIBSAVE',
    aliases: ['WBLOCKLIB', 'ADDTOLIB'],
    label: 'Save to My Library',
    icon: icons.libsave,
    description: 'Save drawing groups to My Library so they can be placed in any drawing.',
    run: async (ctx) => {
      const doc = ctx.doc;
      const pre = [...new Set([...app.selection].map((id) => doc.get(id)).filter((e): e is InsertEnt => !!e && isInsert(e)).map((e) => e.block))];
      let names: string[] = pre;
      if (!names.length) {
        const r = await pickInsert(ctx, 'Select a group to save [All groups]', () => true, ['All']);
        if (r === null) return;
        if (r === 'All') {
          const picked = await pickBlocksDialog(
            'Save Groups to My Library',
            [...doc.blocks.values()].filter((b) => !b.name.startsWith('*') && b.entities.length).map((def) => ({ def, deps: [] })),
            { okLabel: 'Save', intro: 'Choose the group definitions to add to My Library.', checked: false },
          );
          if (!picked) return;
          names = picked.map((d) => d.name);
        } else if (typeof r !== 'string') names = [r.block];
      }
      ctx.clearHighlight();
      const entries = names.map((n) => doc.blocks.get(n)).filter((d): d is BlockDef => !!d).map((d) => libEntryFor(doc, d));
      await saveEntries(ctx, entries);
    },
  });

  app.register({
    name: 'LIBEXPORT',
    aliases: ['EXPORTLIB'],
    label: 'Export Library',
    icon: icons.libexport,
    description: 'Download My Library (and/or drawing groups) as a JSON symbol library file.',
    run: async (ctx) => {
      const doc = ctx.doc;
      const lib = await loadUserLib();
      const items: { def: BlockDef; deps: BlockDef[]; note?: string; entry: LibEntry }[] = [];
      for (const e of lib.values()) items.push({ def: e.def, deps: e.deps, note: 'My Library', entry: e });
      for (const d of drawingBlocks(app)) if (!lib.has(d.name)) items.push({ def: d, deps: [], note: 'drawing', entry: libEntryFor(doc, d) });
      if (!items.length) return ctx.print('My Library is empty and the drawing has no groups to export.');
      const picked = await pickBlocksDialog('Export Symbol Library', items, { okLabel: 'Export', intro: 'The file can be imported in any browser with LIBIMPORT.' });
      if (!picked?.length) return;
      const set = new Set(picked);
      const entries = items.filter((i) => set.has(i.def)).map((i) => i.entry);
      await app.saveBlob(new Blob([serializeLibrary(entries)], { type: 'application/json' }), 'pid-symbol-library.json');
      ctx.print(`${entries.length} symbol(s) exported.`);
    },
  });

  app.register({
    name: 'LIBIMPORT',
    aliases: ['IMPORTLIB'],
    label: 'Import Library',
    icon: icons.libimport,
    description: 'Add symbols from a JSON symbol library (or a .pidx project) to My Library.',
    run: async (ctx) => {
      const files = await pickFile('.json,.pidlib,.pidx', true);
      if (!files.length) return;
      const all: LibEntry[] = [];
      for (const f of files) {
        const { entries, errors } = parseLibrary(await f.text(), ctx.doc.settings.symbolScale || 1);
        if (errors.length) app.message(`${f.name}: ${errors.length} problem(s): ${errors.slice(0, 3).join('; ')}`, 'warn');
        all.push(...entries);
      }
      if (!all.length) return ctx.print('No symbols found in the selected file(s).');
      const picked = await pickBlocksDialog('Import Symbols', all.map((e) => ({ def: e.def, deps: e.deps })), { okLabel: 'Import', intro: `${all.length} symbol(s) found.` });
      if (!picked?.length) return;
      const set = new Set(picked);
      await saveEntries(ctx, all.filter((e) => set.has(e.def)));
    },
  });

  app.register({
    name: 'LIBIMPORTDWG',
    aliases: ['LIBDWG', 'LIBADDBLOCKS'],
    label: 'Drawing Groups to Library',
    icon: icons.libdwg,
    description: 'Add the group definitions of the current drawing (e.g. an opened client DWG/DXF) to My Library so they can be reused in any drawing.',
    run: async (ctx) => {
      const doc = ctx.doc;
      const usable = [...doc.blocks.values()].filter((b) => usableCadBlock(b) && !isBuiltinName(b.name));
      if (!usable.length) {
        ctx.print('The current drawing has no named group definitions. Open a DWG/DXF first, or use LIBIMPORTFILE to read groups from a file.');
        return;
      }
      const lib = await loadUserLib();
      const picked = await pickBlocksDialog(
        'Add Drawing Groups to My Library',
        usable.map((def) => ({ def, deps: collectDeps((n) => doc.blocks.get(n), def), note: lib.has(def.name) ? 'replaces existing' : undefined })),
        { okLabel: 'Add to My Library', intro: `${usable.length} group definition(s) in ${doc.info.fileName || doc.info.title || 'this drawing'}. Symbols keep their size relative to the drawing's symbol scale (${Number((doc.settings.symbolScale || 1).toPrecision(4))}).` },
      );
      if (!picked?.length) return;
      await saveEntries(ctx, picked.map((d) => libEntryFor(doc, d)));
    },
  });

  app.register({
    name: 'LIBIMPORTFILE',
    aliases: ['IMPORTBLOCKS', 'LIBFILE'],
    label: 'Groups from DWG/DXF File',
    icon: icons.libimport,
    description: 'Read the group definitions of a DWG or DXF file into My Library without opening it (the current drawing is not changed).',
    run: async (ctx) => {
      const files = await pickFile('.dwg,.dxf', false);
      const f = files[0];
      if (!f) return;
      app.emit('busy', `Reading groups from ${f.name}…`);
      let blocks: BlockDef[] = [];
      let scale = 1;
      try {
        ({ blocks, scale } = await readCadBlocks(app, f));
      } catch (e) {
        app.emit('busy', null);
        app.reportError(e);
        return;
      }
      app.emit('busy', null);
      const map = new Map(blocks.map((b) => [b.name, b]));
      const usable = blocks.filter(usableCadBlock);
      if (!usable.length) return ctx.print(`${f.name} contains no named group definitions.`);
      const entries: LibEntry[] = usable.map((def) => ({ name: def.name, def, deps: collectDeps((n) => map.get(n), def), paperScale: scale }));
      const picked = await pickBlocksDialog(`Groups in ${f.name}`, entries.map((e) => ({ def: e.def, deps: e.deps })), { okLabel: 'Add to My Library', intro: `${entries.length} group definition(s). Symbols keep their size relative to the source drawing's symbol scale (${Number(scale.toPrecision(4))}).` });
      if (!picked?.length) return;
      const set = new Set(picked);
      await saveEntries(ctx, entries.filter((e) => set.has(e.def)));
    },
  });
}
