// Symbol placement: INSERTSYMBOL (panel / drag & drop / typed name) and INSERT (dialog).

import type { App } from '../../app/app';
import type { CommandContext } from '../../app/commands';
import { type Vec2, deg, matApply, matInvert, rad } from '../../core/geom';
import type { BlockDef, Entity, NewEntity } from '../../core/types';
import { ensureLayer } from '../layers';
import { type PickItem, attributeDialog, insertDialog } from './dialogs';
import {
  type PlaceState,
  type Placement,
  autoValues,
  buildAttribs,
  computePlacement,
  consumeValues,
  explodeInsert,
  followTypedValues,
  insertMatrix,
  loopFor,
  usedTagNumbers,
} from './logic';
import { type SymRef, getPrefs, pushRecent, setPrefs, userLibSync } from './store';
import { CATEGORY_ORDER, alignModeOf, builtinSymbol, builtinSymbols, isBuiltinName, isDirectional, layerForSymbol } from './symbols';

export interface ResolvedSym {
  ref: SymRef;
  def: BlockDef;
  deps: BlockDef[];
  /** Insert scale for factor 1 (symbol scale for library symbols, 1 for drawing blocks). */
  baseScale: number;
}

/** Look up a symbol by reference. */
export function resolveSym(app: App, ref: SymRef): ResolvedSym | null {
  const doc = app.doc;
  const ss = doc.settings.symbolScale || 1;
  if (ref.source === 'builtin') {
    const def = builtinSymbol(ref.name);
    return def ? { ref, def, deps: [], baseScale: ss } : null;
  }
  if (ref.source === 'user') {
    const e = userLibSync().get(ref.name);
    return e ? { ref, def: e.def, deps: e.deps ?? [], baseScale: ss / (e.paperScale || 1) } : null;
  }
  const def = doc.blocks.get(ref.name);
  return def ? { ref, def, deps: [], baseScale: 1 } : null;
}

/** Find a symbol by typed name: drawing block, My Library, then built-in (case-insensitive). */
export function findByName(app: App, name: string): SymRef | null {
  const n = name.trim();
  if (!n) return null;
  const up = n.toUpperCase();
  for (const k of app.doc.blocks.keys()) if (k.toUpperCase() === up && !isBuiltinName(k)) return { source: 'drawing', name: k };
  for (const k of userLibSync().keys()) if (k.toUpperCase() === up) return { source: 'user', name: k };
  if (builtinSymbol(up)) return { source: 'builtin', name: up };
  if (builtinSymbol('PID_' + up)) return { source: 'builtin', name: 'PID_' + up };
  for (const k of app.doc.blocks.keys()) if (k.toUpperCase() === up) return { source: 'drawing', name: k };
  return null;
}

/** Drawing blocks worth listing (no anonymous, empty or built-in definitions). */
export function drawingBlocks(app: App): BlockDef[] {
  // auto-block makes one definition per object (GATE VALVE-1, GATE VALVE-2...): list one of each
  const autoSeen = new Set<string>();
  return [...app.doc.blocks.values()]
    .filter((b) => !b.name.startsWith('*') && !b.name.startsWith('_') && b.entities.length > 0 && !isBuiltinName(b.name))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    .filter((b) => {
      if (!b.auto) return true;
      const stem = b.name.replace(/-d+$/, '');
      if (autoSeen.has(stem)) return false;
      autoSeen.add(stem);
      return true;
    });
}

/** Everything that can be inserted, grouped for pickers. */
export function allPickItems(app: App): PickItem[] {
  const items: PickItem[] = [];
  for (const def of drawingBlocks(app)) items.push({ ref: { source: 'drawing', name: def.name }, def, deps: [], group: 'Drawing groups' });
  for (const e of [...userLibSync().values()].sort((a, b) => a.name.localeCompare(b.name)))
    items.push({ ref: { source: 'user', name: e.name }, def: e.def, deps: e.deps ?? [], group: `My Library${e.def.category ? ' · ' + e.def.category : ''}` });
  const builtins = [...builtinSymbols()].sort((a, b) => CATEGORY_ORDER.indexOf(a.category ?? '') - CATEGORY_ORDER.indexOf(b.category ?? ''));
  for (const def of builtins) items.push({ ref: { source: 'builtin', name: def.name }, def, deps: [], group: def.category ?? 'Symbols' });
  return items;
}

// ------------------------------------------------------------------ requests

export interface PlaceRequest {
  ref: SymRef;
  /** Place once at this point (drag & drop). */
  point?: Vec2;
  rotDeg?: number;
  scale?: number;
  explode?: boolean;
  promptAttrs?: boolean;
}

/** Requests waiting for their INSERTSYMBOL run (FIFO: each app.run consumes one). */
const pendingReqs: PlaceRequest[] = [];
/** Last symbol placed (INSERTSYMBOL default). */
let lastSymbol: string | null = null;

/** Start placing a symbol (used by the panel, ribbon buttons and drops). */
export function requestPlacement(app: App, req: PlaceRequest) {
  pendingReqs.push(req);
  return app.run('INSERTSYMBOL');
}

const OPTIONS = ['Rotate', 'Angle', 'Scale', 'Flip', 'Mirror', 'Basepoint', 'aLign'];

/** World pick tolerance for pipe alignment. */
export function alignTol(app: App): number {
  return app.view.px(Math.max(10, app.settings.aperture + 4));
}

/** Effective definition: an existing drawing block wins over the library copy (AutoCAD rule). */
function effectiveDef(app: App, def: BlockDef): BlockDef {
  const cur = app.doc.blocks.get(def.name);
  if (!cur) return def;
  return cur.pid || !def.pid ? cur : { ...cur, pid: def.pid };
}

/** Transient preview / exploded entities for a placement. */
export function placementEntities(app: App, sym: ResolvedSym, def: BlockDef, pl: Placement, layer: string, values: Record<string, string>): NewEntity[] {
  const attribs = buildAttribs(def, values, pl);
  const deps = new Map(sym.deps.map((d) => [d.name, d]));
  return explodeInsert({ ...pl, layer, attribs }, def, { recurse: true, getBlock: (n) => app.doc.blocks.get(n) ?? deps.get(n) ?? builtinSymbol(n) });
}

/** Where placed symbols go when they are not ordinary drawing objects (PHA redlines). */
export interface PlaceTarget {
  layer: string;
  /** The library definition that sym.def was made from: name, alignment and flow sense come from it. */
  source: BlockDef;
  /** The objects near the cursor that a symbol may align to. */
  pipes(near: Entity[]): Entity[];
  /** Rotation to use for one taken from a pipe. */
  pipeRotation(rot: number): number;
  values(): Record<string, string>;
  commit(pl: Placement, values: Record<string, string>): void;
}

type PlaceRedirect = (ctx: CommandContext, sym: ResolvedSym, o: PlaceOptions) => Promise<number> | null;
let redirect: PlaceRedirect | null = null;
/** Lets another module take over symbols placed from the library, by any route (null: place as usual). */
export function setPlaceRedirect(fn: PlaceRedirect) {
  redirect = fn;
}

export interface PlaceOptions {
  target?: PlaceTarget;
  rotDeg?: number;
  scale?: number;
  explode?: boolean;
  promptAttrs?: boolean;
  point?: Vec2;
  /** Attribute values to use instead of the automatic ones. */
  values?: () => Record<string, string>;
  /** Called after each symbol. */
  onPlaced?: () => void;
}

/** Interactive placement loop shared by INSERTSYMBOL and INSERT. Returns the number placed. */
export async function placeSymbol(ctx: CommandContext, sym: ResolvedSym, o: PlaceOptions = {}): Promise<number> {
  const target = o.target;
  const redirected = target ? null : redirect?.(ctx, sym, o);
  if (redirected) return redirected;
  const app = ctx.app;
  const doc = app.doc;
  const def = effectiveDef(app, sym.def);
  const source = target?.source ?? def;
  const prefs = getPrefs();
  const st: PlaceState = { rot: rad(o.rotDeg ?? 0), scale: sym.baseScale * (o.scale ?? 1), flipX: false, flipY: false, baseLocal: null, align: prefs.autoAlign };
  const mode = alignModeOf(source);
  const directional = isDirectional(source);
  const layer = target ? target.layer : def.pid ? layerForSymbol(def) : def.category === 'Sheets' ? 'BORDER' : doc.settings.currentLayer || '0';
  const used = usedTagNumbers(doc);
  const promptAttrs = !target && (o.promptAttrs ?? prefs.promptAttrs);
  const editable = def.attdefs.some((a) => !a.constant);
  const label = def.description ? `${def.description} (${source.name})` : source.name;
  const nextValues = () => (target ? target.values() : { ...autoValues(doc, def, used), ...o.values?.() });
  let lastCursor: Vec2 | null = app.input.cursorWorld ?? null;

  const near = (cur: Vec2) => {
    const ents = [...app.scene.near(cur, alignTol(app))];
    return target ? target.pipes(ents) : ents;
  };
  const placeAt = (cur: Vec2): Placement => {
    const pl = computePlacement(def, cur, st, near(cur), alignTol(app), mode, directional);
    return target && pl.aligned ? { ...pl, rot: target.pipeRotation(pl.rot) } : pl;
  };
  const preview = (cur: Vec2): Entity[] => {
    lastCursor = cur;
    const pl = placeAt(cur);
    return placementEntities(app, sym, def, pl, layer, nextValues()).map((e, i) => ({ ...(e as any), id: '_lib' + i }) as Entity);
  };
  const status = () => {
    const bits = [`rot ${Number(deg(st.rot).toFixed(1))}°`, `scale ${Number((st.scale / sym.baseScale).toPrecision(4))}`];
    if (st.flipX) bits.push('flipped');
    if (st.flipY) bits.push('mirrored');
    if (mode !== 'none') bits.push(st.align ? 'auto-align on' : 'auto-align off');
    return bits.join(', ');
  };

  let placed = 0;
  for (;;) {
    let pt: Vec2;
    if (o.point && placed === 0) pt = o.point;
    else {
      const r = await ctx.getPoint({
        prompt: placed ? `Next insertion point for ${source.name} or Enter to finish (${status()})` : `Specify insertion point for ${label} (${status()})`,
        options: mode === 'none' ? OPTIONS.slice(0, 6) : OPTIONS,
        allowEnter: true,
        preview,
      });
      if (r.kind === 'enter') break;
      if (r.kind === 'keyword') {
        await handleKeyword(ctx, r.value, st, sym, def, () => (lastCursor ? placeAt(lastCursor) : null), mode);
        continue;
      }
      pt = r.p;
    }
    const pl = placeAt(pt);
    let values = nextValues();
    if (promptAttrs && editable) {
      app.renderer.overlay.preview = preview(pt);
      app.renderer.requestOverlay();
      const res = await attributeDialog(def, values, {
        title: 'Edit Attributes',
        intro: placed ? undefined : 'Values for the new symbol. Turn off "Prompt for attributes" in the Library panel to place with defaults.',
        loopFor: (f) => loopFor(doc, f, used),
        thumbDeps: sym.deps,
        okLabel: 'Place',
      });
      app.renderer.overlay.preview = [];
      app.renderer.requestOverlay();
      if (ctx.cancelled) break;
      if (!res) {
        if (o.point) break;
        continue;
      }
      values = res.values;
    }
    if (target) {
      target.commit(pl, values);
      pushRecent(sym.ref);
      placed++;
      if (o.point) break;
      continue;
    }
    const id = commitPlacement(app, sym, def, pl, layer, values, used, !!o.explode);
    placed++;
    pushRecent(sym.ref);
    if (id) app.emit('symbol-inserted', { id, block: doc.blocks.get(def.name) ?? def });
    o.onPlaced?.();
    if (o.point) break;
  }
  if (placed) ctx.print(`${placed} ${source.name} placed.`);
  return placed;
}

/** Add the block (and its dependencies) and the insert in one transaction. Returns the insert id. */
export function commitPlacement(app: App, sym: ResolvedSym, def: BlockDef, pl: Placement, layer: string, values: Record<string, string>, used: Map<string, Set<number>>, explode = false): string | null {
  const doc = app.doc;
  let id: string | null = null;
  doc.tx(`Insert ${def.name}`, () => {
    ensureLayer(doc, layer);
    for (const d of [...sym.deps, sym.def]) if (!doc.blocks.has(d.name)) doc.setBlock(structuredClone(d));
    const stored = doc.blocks.get(def.name) ?? def;
    if (explode) {
      for (const e of placementEntities(app, sym, stored, pl, layer, values)) doc.add(e);
      return;
    }
    const ins = doc.add({ type: 'insert', layer, block: def.name, p: pl.p, sx: pl.sx, sy: pl.sy, rot: pl.rot, attribs: buildAttribs(def, values, pl) });
    const auto = autoValues(doc, def, used);
    consumeValues(doc, def, values, used);
    followTypedValues(doc, def, auto, values); // (does nothing when the automatic tag was kept)
    id = ins.id;
  });
  return id;
}

async function handleKeyword(ctx: CommandContext, kw: string, st: PlaceState, sym: ResolvedSym, def: BlockDef, current: () => Placement | null, mode: string) {
  switch (kw) {
    case 'Rotate':
      st.rot += Math.PI / 2;
      break;
    case 'Angle': {
      const n = await ctx.getNumber({ prompt: mode === 'none' ? 'Specify rotation angle' : 'Specify rotation angle (relative to the pipe when aligned)', default: Number(deg(st.rot).toFixed(4)), mode: 'angle' });
      if (typeof n === 'number' && Number.isFinite(n)) st.rot = rad(n);
      break;
    }
    case 'Scale': {
      const n = await ctx.getNumber({ prompt: 'Specify scale factor', default: Number((st.scale / sym.baseScale).toPrecision(6)) });
      if (typeof n === 'number' && Number.isFinite(n) && n > 0) st.scale = sym.baseScale * n;
      else if (n !== null) ctx.print('Scale must be greater than zero.');
      break;
    }
    case 'Flip':
      st.flipX = !st.flipX;
      break;
    case 'Mirror':
      st.flipY = !st.flipY;
      break;
    case 'Basepoint': {
      const pl = current();
      if (!pl) {
        ctx.print('Move the cursor over the drawing first.');
        break;
      }
      const ghost = placementEntities(ctx.app, sym, def, pl, '0', autoValues(ctx.doc, def, new Map())).map((e, i) => ({ ...(e as any), id: '_libb' + i }) as Entity);
      const r = await ctx.getPoint({ prompt: 'Specify new base point on the symbol', preview: () => ghost, allowEnter: true });
      if (r.kind === 'point') {
        const Mi = matInvert(insertMatrix(pl, def));
        st.baseLocal = matApply(Mi, r.p);
      } else if (r.kind === 'enter') st.baseLocal = null;
      break;
    }
    case 'aLign':
      st.align = !st.align;
      setPrefs({ autoAlign: st.align });
      ctx.print(`Auto-align to pipes ${st.align ? 'on' : 'off'}.`);
      break;
  }
}

// ------------------------------------------------------------------ commands

export function registerPlacement(app: App, icons: Record<string, string>) {
  app.register({
    name: 'INSERTSYMBOL',
    aliases: ['SYM', 'SYMBOL', 'PIDSYM'],
    label: 'Place Symbol',
    icon: icons.symbol,
    description: 'Place a P&ID symbol or group: follows the cursor, aligns to pipes, R rotates 90°, F flips, Enter finishes.',
    run: async (ctx) => {
      let req = pendingReqs.shift() ?? null;
      if (!req) {
        const s = await ctx.getString({ prompt: 'Enter symbol or group name [?=browse]', default: lastSymbol ?? '' });
        const t = s.trim();
        if (!t) return;
        if (t === '?' || t === '~') {
          await insertWithDialog(ctx);
          return;
        }
        const ref = findByName(app, t);
        if (!ref) {
          ctx.print(`Symbol "${t}" not found. Type ? to browse the library.`);
          return;
        }
        req = { ref };
      }
      const sym = resolveSym(app, req.ref);
      if (!sym) {
        ctx.print(`Symbol "${req.ref.name}" is not available.`);
        return;
      }
      lastSymbol = sym.def.name;
      await placeSymbol(ctx, sym, { point: req.point, rotDeg: req.rotDeg, scale: req.scale, explode: req.explode, promptAttrs: req.promptAttrs });
    },
  });

  app.register({
    name: 'INSERT',
    aliases: ['I', 'DDINSERT', 'CLASSICINSERT'],
    label: 'Insert',
    icon: icons.insert,
    description: 'Insert a group or library symbol: search, preview, scale, rotation, explode.',
    run: (ctx) => insertWithDialog(ctx),
  });
}

let lastInsert: { ref?: SymRef; scale: number; rotDeg: number; explode: boolean } = { scale: 1, rotDeg: 0, explode: false };

async function insertWithDialog(ctx: CommandContext) {
  const app = ctx.app;
  const items = allPickItems(app);
  const r = await insertDialog(items, { selected: lastInsert.ref, scale: lastInsert.scale, rotDeg: lastInsert.rotDeg, explode: lastInsert.explode, promptAttrs: getPrefs().promptAttrs });
  if (!r) return;
  lastInsert = { ref: r.item.ref, scale: r.scale, rotDeg: r.rotDeg, explode: r.explode };
  if (r.promptAttrs !== getPrefs().promptAttrs) setPrefs({ promptAttrs: r.promptAttrs });
  const sym = resolveSym(app, r.item.ref);
  if (!sym) return;
  lastSymbol = sym.def.name;
  await placeSymbol(ctx, sym, { rotDeg: r.rotDeg, scale: r.scale, explode: r.explode, promptAttrs: r.promptAttrs });
}
