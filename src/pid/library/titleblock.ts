// TITLEBLOCK: sheet border + title block + revision table, scaled by the symbol scale.

import type { App } from '../../app/app';
import { type Vec2, bboxEmpty, bboxUnion } from '../../core/geom';
import type { Entity, InsertEnt } from '../../core/types';
import { formDialog } from '../../ui/dialog';
import { ensureLayer } from '../layers';
import { buildAttribs, explodeInsert } from './logic';
import { SHEETS, TITLE_FIELDS, builtinSymbol } from './symbols';

export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function findSheets(app: App): InsertEnt[] {
  return [...app.doc.entities.values()].filter((e): e is InsertEnt => e.type === 'insert' && e.block.startsWith('PID_SHEET_'));
}

export function registerTitleBlock(app: App, icons: Record<string, string>) {
  app.register({
    name: 'TITLEBLOCK',
    aliases: ['TB', 'SHEET', 'DRAWINGSHEET'],
    label: 'Title Block',
    icon: icons.titleblock,
    description: 'Insert or update a sheet border with title block and revision table (ANSI D/B, ISO A1/A3), scaled by the symbol scale.',
    run: async (ctx) => {
      const doc = ctx.doc;
      const existing = findSheets(app)[0];
      const cur: Record<string, string> = {};
      for (const a of existing?.attribs ?? []) cur[a.tag] = a.value;
      const props = doc.info.props ?? {};
      const initial = (tag: string, def: string): string => {
        if (cur[tag] !== undefined) return cur[tag];
        const p = props[tag] ?? props[tag.toLowerCase()];
        if (p) return p;
        if (tag === 'TITLE' && doc.info.title && doc.info.title !== 'Untitled') return doc.info.title.replace(/\.[^.]+$/, '').toUpperCase();
        if (tag === 'DATE') return today();
        if (tag === 'REV' && doc.settings.revision) return doc.settings.revision;
        return def;
      };
      const ss = doc.settings.symbolScale || 1;
      const fields = [
        { key: '_sheet', label: 'Sheet size', type: 'select' as const, value: existing?.block ?? 'PID_SHEET_ANSI_D', options: SHEETS.map((s) => ({ label: s.label, value: s.name })) },
        {
          key: '_where',
          label: 'Insertion point',
          type: 'select' as const,
          value: existing ? 'keep' : 'origin',
          options: [
            ...(existing ? [{ label: 'Keep the current position (replace)', value: 'keep' }] : []),
            { label: existing ? 'Move lower-left to 0,0 (replace)' : 'Lower-left at 0,0', value: 'origin' },
            { label: existing ? 'Pick a new position (replace)' : 'Pick on screen', value: 'pick' },
            ...(existing ? [{ label: 'Add another sheet (pick position)', value: 'add' }] : []),
          ],
        },
        { key: '_info', label: `Plotted size × symbol scale ${Number(ss.toPrecision(4))} (drawing units per plotted mm).`, type: 'info' as const },
        ...TITLE_FIELDS.map((f) => ({ key: f.tag, label: f.prompt, type: 'text' as const, value: initial(f.tag, f.def) })),
        { key: '_zoom', label: 'Zoom to the sheet afterwards', type: 'checkbox' as const, value: true },
      ];
      const r = await formDialog(existing ? 'Update Title Block' : 'Insert Title Block', fields, { okLabel: existing ? 'Update' : 'Insert', width: 480 });
      if (!r) return;
      const spec = SHEETS.find((s) => s.name === r._sheet) ?? SHEETS[0];
      const def = builtinSymbol(spec.name);
      if (!def) return;
      const adding = r._where === 'add';
      const vals: Record<string, string> = adding ? {} : { ...cur };
      for (const f of TITLE_FIELDS) vals[f.tag] = String(r[f.tag] ?? '');
      let p: Vec2 = { x: 0, y: 0 };
      if (r._where === 'keep' && existing) p = existing.p;
      else if (r._where === 'pick' || adding) {
        const ghostIns = { sx: ss, sy: ss, rot: 0, layer: 'BORDER', attribs: [] };
        p = await ctx.point('Specify lower-left corner of the sheet', null, (q) => explodeInsert({ ...ghostIns, p: q }, def, { attribs: false }).map((e, i) => ({ ...(e as any), id: '_tb' + i }) as Entity));
      }
      const ins = { p, sx: ss, sy: ss, rot: 0 };
      let id = '';
      doc.tx('Title block', () => {
        ensureLayer(doc, 'BORDER');
        if (!doc.blocks.has(def.name)) doc.setBlock(structuredClone(def));
        if (existing && !adding) doc.remove(existing.id);
        id = doc.add({ type: 'insert', layer: 'BORDER', block: def.name, ...ins, attribs: buildAttribs(def, vals, ins) }).id;
      });
      ctx.print(`${spec.label} title block ${existing && !adding ? 'updated' : 'inserted'} at ${p.x.toFixed(1)}, ${p.y.toFixed(1)}.`);
      if (r._zoom) {
        const e = doc.get(id);
        if (e) app.view.fit(bboxUnion(bboxEmpty(), app.scene.bbox(e)), 0.03);
      }
    },
  });
}
