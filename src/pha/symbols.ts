// Redline valves, equipment and instruments: symbols from the library in red on the REDLINE layer.
// They lie on top of the drawing; no pipe is cut, so they work on PDF linework and scans as well.

import { CancelError, type CommandContext, type CommandDef } from '../app/commands';
import type { NewEntity } from '../core/types';
import { buildAttribs, collectDeps } from '../pid/library/logic';
import { type PlaceOptions, type ResolvedSym, placeSymbol, resolveSym, setPlaceRedirect } from '../pid/library/place';
import { type PhaCtx, REDLINE_LAYER, ensureLayer, isNodeGraphic, isRedline, newGroupId } from './context';
import { PHA_ICONS } from './icons';
import { freeName, pipesAmong, redlineDef, squareUp, tagValues } from './redline-symbol';
import { type Family, drawingSize, findItem, openPicker, pickerState } from './symbol-picker';
import { tagCard } from './tag-card';
import { markupData, tagGroup } from './tools';

/** Place a symbol as many times as wanted, then ask once which recommendation it belongs to. */
async function placeRedlines(c: PhaCtx, ctx: CommandContext, sym: ResolvedSym, o: PlaceOptions = {}): Promise<number> {
  const { app } = c;
  const doc = app.doc;
  const unit = doc.settings.symbolScale || 1;
  // a mask has the canvas color, which would show as a patch on the paper of a scan
  const scanned = [...doc.entities.values()].some((e) => e.type === 'image' && e.layer === 'UNDERLAY');
  const getBlock = (n: string) => sym.deps.find((d) => d.name === n) ?? doc.blocks.get(n);
  const def = freeName(doc.blocks, redlineDef(sym.def, sym.baseScale, unit, !scanned));
  const deps = collectDeps(getBlock, sym.def).map((d) => redlineDef(d, 1, unit));
  const ids: string[] = [];
  let tag = pickerState.tag;
  try {
    await placeSymbol(ctx, { ...sym, def, deps }, {
      point: o.point,
      rotDeg: o.rotDeg,
      // (the drawing's own blocks already have its size)
      scale: o.scale ?? (sym.ref.source === 'drawing' ? 1 : pickerState.size || drawingSize(app)),
      target: {
        layer: REDLINE_LAYER,
        source: sym.def,
        // pipes and new red lines, not highlights, clouds or note leaders
        pipes: (near) => pipesAmong(near.filter((e) => !isNodeGraphic(e) && (!isRedline(e) || e.data!['rl.kind'] === 'add')), unit),
        pipeRotation: squareUp,
        values: () => tagValues(def, tag),
        commit: (pl, values) => {
          const id = newGroupId('m');
          doc.tx('Redline symbol', () => {
            ensureLayer(doc, REDLINE_LAYER);
            for (const d of [...deps, def]) if (!doc.blocks.has(d.name)) doc.setBlock(d);
            doc.add({ type: 'insert', layer: REDLINE_LAYER, block: def.name, p: pl.p, sx: pl.sx, sy: pl.sy, rot: pl.rot, attribs: buildAttribs(def, values, pl), data: markupData(c, 'symbol', id) } as NewEntity);
          });
          ids.push(id);
          tag = pickerState.tag = ''; // a tag number belongs to one symbol
        },
      },
    });
  } catch (e) {
    if (e instanceof CancelError && ids.length) ctx.print(`${ids.length} symbol(s) left untagged (RLTAG tags them later).`);
    throw e;
  }
  if (!ids.length) return 0;
  if (c.store.reg.workspace !== 'update') return ids.length;
  const choice = await tagCard(c.store);
  if (choice) for (const id of ids) tagGroup(c, doc, id, choice);
  ctx.print(choice ? `${ids.length} symbol(s) tagged ${choice.ref}.` : `${ids.length} symbol(s) left untagged (RLTAG tags them later).`);
  return ids.length;
}

export function symbolCommands(c: PhaCtx): CommandDef[] {
  // the Library panel, INSERT and drag & drop: in PHA Update they propose, they do not edit
  setPlaceRedirect((ctx, sym, o) => (c.store.reg.workspace === 'update' ? placeRedlines(c, ctx, sym, o) : null));

  /** In Edit the same palette puts real symbols in the drawing: they cut the pipe and take the next tag number. */
  const placeReal = (ctx: CommandContext, sym: ResolvedSym) =>
    placeSymbol(ctx, sym, {
      scale: sym.ref.source === 'drawing' ? 1 : pickerState.size || drawingSize(c.app),
      promptAttrs: false,
      values: () => (pickerState.tag ? tagValues(sym.def, pickerState.tag) : {}),
      onPlaced: () => (pickerState.tag = ''),
    });

  const command = (f: Family, label: string, icon: string, description: string, place: (ctx: CommandContext, sym: ResolvedSym) => Promise<unknown> = (ctx, sym) => placeRedlines(c, ctx, sym)): CommandDef => ({
    name: f.cmd,
    label,
    icon,
    description,
    run: async (ctx) => {
      const close = openPicker(c.app, f);
      ctx.onCleanup(close);
      for (;;) {
        const text = await ctx.getString({ prompt: `Pick a ${f.what}, or type its name`, spaces: true, quiet: true });
        if (!text.trim()) return;
        const item = findItem(c.app, f, text);
        const sym = item && resolveSym(c.app, item.ref);
        if (sym) {
          close();
          await place(ctx, sym);
          return;
        }
        ctx.print(`No symbol matches "${text.trim()}".`);
      }
    },
  });
  const valves = { what: 'valve or fitting', categories: ['Valves', 'Piping'], kinds: ['valve', 'fitting'] } satisfies Omit<Family, 'cmd'>;
  const equipment = { what: 'piece of equipment', categories: ['Equipment'], kinds: ['equipment', 'pump'] } satisfies Omit<Family, 'cmd'>;
  const instruments = { what: 'instrument', categories: ['Instruments'], kinds: ['instrument'] } satisfies Omit<Family, 'cmd'>;
  return [
    command({ cmd: 'RLVALVE', ...valves }, 'Valve', PHA_ICONS.valve, 'Redline a new valve or fitting: pick it, then click on the pipe. The pipe is not cut.'),
    command({ cmd: 'RLEQUIP', ...equipment }, 'Equipment', PHA_ICONS.equip, 'Redline new equipment: pick a pump, vessel, exchanger..., then click where it goes.'),
    command({ cmd: 'RLINST', ...instruments }, 'Instrument', PHA_ICONS.inst, 'Redline a new instrument: pick it, then click where it goes.'),
    command({ cmd: 'ADDVALVE', ...valves }, 'Add valve', PHA_ICONS.valve, 'Add a valve or fitting: pick it, then click on the pipe, which is cut to fit.', placeReal),
    command({ cmd: 'ADDEQUIP', ...equipment }, 'Add equipment', PHA_ICONS.equip, 'Add equipment: pick a pump, vessel, exchanger..., then click where it goes.', placeReal),
    command({ cmd: 'ADDINST', ...instruments }, 'Add instrument', PHA_ICONS.inst, 'Add an instrument: pick it, then click where it goes.', placeReal),
  ];
}
