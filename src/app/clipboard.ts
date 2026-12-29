// Copy / cut / paste of entities (with referenced blocks and layers).

import { asNew, regroup, transformEntity } from '../core/entity-utils';
import { type Vec2, bboxEmpty, bboxUnion, matTranslate, sub } from '../core/geom';
import type { BlockDef, Entity, Layer, NewEntity } from '../core/types';
import type { App } from './app';
import type { CommandContext } from './commands';

export interface ClipData {
  format: 'pidx-clip';
  entities: Entity[];
  blocks: BlockDef[];
  layers: Layer[];
  /** Pictures of the images. */
  assets?: Record<string, string>;
  base: Vec2;
}

const KEY = 'pid-editor.clipboard.v1';
let memory: ClipData | null = null;

function collectBlocks(app: App, ents: Entity[], out = new Map<string, BlockDef>()): Map<string, BlockDef> {
  for (const e of ents) {
    if (e.type !== 'insert' || out.has(e.block)) continue;
    const def = app.doc.blocks.get(e.block);
    if (!def) continue;
    out.set(def.name, def);
    collectBlocks(app, def.entities, out);
  }
  return out;
}

function pictures(app: App, ents: Entity[]): Record<string, string> {
  const out: Record<string, string> = {};
  const parts = [...ents, ...[...collectBlocks(app, ents).values()].flatMap((b) => b.entities)];
  for (const e of parts) if (e.type === 'image' && app.doc.assets.has(e.asset)) out[e.asset] = app.doc.assets.get(e.asset)!;
  return out;
}

export function copyToClipboard(app: App, ids: string[], base?: Vec2) {
  const ents = ids.map((id) => app.doc.get(id)).filter(Boolean) as Entity[];
  if (!ents.length) return;
  let bb = bboxEmpty();
  for (const e of ents) bb = bboxUnion(bb, app.scene.bbox(e));
  const layers = [...new Set(ents.map((e) => e.layer))].map((n) => app.doc.layers.get(n)).filter(Boolean) as Layer[];
  const data: ClipData = {
    format: 'pidx-clip',
    entities: structuredClone(ents),
    blocks: structuredClone([...collectBlocks(app, ents).values()]),
    layers: structuredClone(layers),
    assets: pictures(app, ents),
    base: base ?? { x: bb.minX, y: bb.minY },
  };
  memory = data;
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
  } catch {
    /* too large for localStorage: memory only */
  }
  // a picture copied elsewhere before is no longer what Ctrl+V means
  void navigator.clipboard?.writeText(`${ents.length} object(s) of a P&ID`).catch(() => undefined);
  app.message(`${ents.length} object(s) copied to clipboard.`);
}

export function readClipboard(): ClipData | null {
  if (memory) return memory;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const d = JSON.parse(raw);
      if (d?.format === 'pidx-clip') return (memory = d);
    }
  } catch {
    /* ignore */
  }
  return null;
}

/** Make sure blocks and layers from clip data exist in the drawing. */
export function mergeDefs(app: App, data: { blocks: BlockDef[]; layers: Layer[]; assets?: Record<string, string> }) {
  for (const l of data.layers) if (!app.doc.layers.has(l.name)) app.doc.setLayer(l);
  for (const b of data.blocks) if (!app.doc.blocks.has(b.name)) app.doc.setBlock(b);
  for (const [k, v] of Object.entries(data.assets ?? {})) if (!app.doc.assets.has(k)) app.doc.setAsset(k, v);
}

export async function paste(ctx: CommandContext, mode: 'normal' | 'orig' | 'block') {
  const app = ctx.app;
  const data = readClipboard();
  if (!data || !data.entities.length) {
    app.message('Clipboard is empty.', 'warn');
    return;
  }
  const news: NewEntity[] = data.entities.map(asNew).map(regroup());
  if (mode === 'orig') {
    app.doc.tx('Paste', () => {
      mergeDefs(app, data);
      const added = news.map((e) => app.doc.add(e));
      app.select(added.map((e) => e.id), false);
    });
    return;
  }
  if (mode === 'block') {
    let n = 1;
    while (app.doc.blocks.has(`PASTED_${n}`)) n++;
    const name = `PASTED_${n}`;
    const def: BlockDef = {
      name,
      base: data.base,
      entities: data.entities.map((e) => structuredClone(e)),
      attdefs: [],
      description: 'Pasted as group',
      category: 'Pasted',
    };
    const preview = (p: Vec2): Entity[] => news.map((e) => transformEntity({ ...(e as any), id: '_p' }, matTranslate(p.x - data.base.x, p.y - data.base.y)) as Entity);
    const pt = await ctx.point('Specify insertion point', null, preview);
    app.doc.tx('Paste as group', () => {
      mergeDefs(app, data);
      app.doc.setBlock(def);
      app.doc.add({ type: 'insert', layer: app.doc.settings.currentLayer, block: name, p: pt, sx: 1, sy: 1, rot: 0, attribs: [] });
    });
    return;
  }
  const preview = (p: Vec2): Entity[] => {
    const d = sub(p, data.base);
    return news.map((e, i) => transformEntity({ ...(e as any), id: '_p' + i }, matTranslate(d.x, d.y)) as Entity);
  };
  // Pasted blocks must exist for the preview to draw them.
  const missing = data.blocks.filter((b) => !app.doc.blocks.has(b.name));
  const missingLayers = data.layers.filter((l) => !app.doc.layers.has(l.name));
  const missingPictures = Object.keys(data.assets ?? {}).some((k) => !app.doc.assets.has(k));
  if (missing.length || missingLayers.length || missingPictures) app.doc.tx('Paste definitions', () => mergeDefs(app, data));
  const pt = await ctx.point('Specify insertion point', null, preview);
  const d = sub(pt, data.base);
  app.doc.tx('Paste', () => {
    const added = news.map((e) => app.doc.add(transformEntity(e, matTranslate(d.x, d.y))));
    app.select(added.map((e) => e.id), false);
  });
}
