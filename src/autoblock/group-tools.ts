// Create Group: what is picked becomes one group, its texts attributes that can be edited.
// The Add and Remove buttons of a group. Add: pick things on the sheet, or make new ones, and they
// become part of the group. Remove: the group opens, and what is picked in it comes loose again.
// Other groups that look the same are never changed. Each is one undo step.

import type { App } from '../app/app';
import { CancelError, type CommandContext } from '../app/commands';
import type { Entity, InsertEnt } from '../core/types';
import type { Shell } from '../ui/shell';
import { TOOL_ICONS } from '../ui/tool-icons';
import { type BBox, type Vec2, bboxCenter, bboxUnion, matScaleFactor } from '../core/geom';
import { typeAt, usualHeight } from '../features/draw/cmd-text';
import { lineUp } from './align';
import { guideLines, partsAround } from './align-tools';
import { insertMatrix, ownDefinition } from '../pid/library/logic';
import { OPEN_GROUP, OPEN_PART, addToGroup, canJoin, closeOpenGroups, groupParts, isGroup, makeGroup, removeFromGroup } from './group';

/** What can be made on the spot, and which of the new objects are meant (a valve also cuts the pipe in two). */
const MAKE: Record<string, { cmd: string; is: (e: Entity) => boolean }> = {
  'Write text': { cmd: 'WRITE', is: (e) => e.type === 'text' || e.type === 'mtext' },
  'Draw line': { cmd: 'PIPE', is: (e) => e.type === 'line' || e.type === 'polyline' },
  Equipment: { cmd: 'ADDEQUIP', is: (e) => e.type === 'insert' },
  Valve: { cmd: 'ADDVALVE', is: (e) => e.type === 'insert' },
};

async function pickGroup(ctx: CommandContext, prompt: string): Promise<InsertEnt | null> {
  const sel = ctx.app.selectedEntities();
  if (sel.length === 1 && isGroup(sel[0])) return sel[0];
  const r = await ctx.getEntity({ prompt, filter: isGroup, allowEnter: true });
  return r.kind === 'entity' && isGroup(r.entity) ? r.entity : null;
}

/** A dashed box around the group that is being changed. */
function outline(app: App, b: BBox): Entity[] {
  const m = 8 / app.view.scale;
  const [x0, y0, x1, y1] = [b.minX - m, b.minY - m, b.maxX + m, b.maxY + m];
  return [{ id: '_group', type: 'polyline', layer: '0', color: '#2f7bf6', linetype: 'DASHED', closed: true, pts: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] }];
}

const colorIn = (app: App) => (e: Entity) => e.color ?? app.doc.layerOf(e).color;

async function create(ctx: CommandContext) {
  const { app, doc } = ctx;
  const ids = await ctx.getSelection({ prompt: 'Select objects to put in the new group', filter: (e) => canJoin(e) });
  const ents = ids.map((id) => doc.get(id)).filter((e): e is Entity => !!e);
  if (!ents.length) return;
  const at = bboxCenter(ents.map((e) => app.scene.bbox(e)).reduce((a, b) => bboxUnion(a, b)));
  const r = makeGroup(doc, ents, at, colorIn(app));
  let id = '';
  doc.tx('Create group', () => {
    doc.setBlock(r.def);
    doc.removeMany(ents.map((e) => e.id));
    id = doc.add({ ...r.ins, id: undefined }).id;
  });
  app.select([id], false);
  const n = r.ins.attribs.length;
  app.message(`Group made of ${ents.length}${n ? `, with ${n} text${n > 1 ? 's' : ''} you can edit` : ''}.`, 'success');
}

/** Things picked or made become part of the group. */
function join(app: App, id: string, ids: string[]): number {
  const doc = app.doc;
  const ins = doc.get(id);
  const def = isGroup(ins) ? doc.blocks.get(ins.block) : undefined;
  if (!isGroup(ins) || !def) return 0;
  const ents = ids.map((x) => doc.get(x)).filter((e): e is Entity => !!e && canJoin(e, ins));
  if (!ents.length) return 0;
  const r = addToGroup(ins, ownDefinition(doc, ins, def), ents, colorIn(app));
  doc.tx('Add to group', () => {
    doc.setBlock(r.def);
    doc.update(r.ins);
    doc.removeMany(ents.map((e) => e.id));
  });
  return ents.length;
}

async function add(ctx: CommandContext) {
  const { app, doc } = ctx;
  const group = await pickGroup(ctx, 'Select the group to add to');
  if (!group) return;
  if (!doc.blocks.has(group.block)) return ctx.print(`Group ${group.block} has no definition.`);
  const id = group.id;
  const options = Object.keys(MAKE).filter((o) => app.commands.get(MAKE[o].cmd) && !app.refuses(MAKE[o].cmd));
  let added = 0;
  let escaped = false;
  const off = app.on('escape', () => (escaped = true));
  try {
    for (;;) {
      const now = doc.get(id);
      if (!isGroup(now)) return;
      app.clearSelection();
      app.renderer.overlay.preview = outline(app, app.scene.bbox(now));
      app.renderer.requestOverlay();
      let make = '';
      const ids = await ctx.getSelection({ prompt: 'Select objects to add to the group', usePreselection: false, filter: (e) => canJoin(e, now), options, onOption: (o) => (make = o) });
      ctx.clearHighlight();
      added += join(app, id, ids);
      if (!make) return;
      const before = new Set(doc.entities.keys());
      escaped = false;
      try {
        await app.commands.get(MAKE[make].cmd)!.run(ctx);
      } catch (e) {
        // Esc puts the pen down; another tool or another sheet ends it all
        if (!(e instanceof CancelError) || !escaped) throw e;
        ctx.cancelled = false;
      } finally {
        ctx.cleanup();
        added += join(app, id, [...doc.entities.values()].filter((e) => !before.has(e.id) && MAKE[make].is(e)).map((e) => e.id));
      }
    }
  } finally {
    off();
    app.renderer.overlay.preview = [];
    if (doc.get(id)) app.select([id], false);
    if (added) app.message(`${added} added to the group.`, 'success');
  }
}

/** Click a spot and type: the text is part of the group from the start. Goes on until Done. */
async function addText(ctx: CommandContext) {
  const { app, doc } = ctx;
  const group = await pickGroup(ctx, 'Select the group to write in');
  if (!group) return;
  const id = group.id;
  let added = 0;
  try {
    for (;;) {
      const ins = doc.get(id);
      const def = isGroup(ins) ? doc.blocks.get(ins.block) : undefined;
      if (!isGroup(ins) || !def) return;
      app.clearSelection();
      // it looks like the texts that are there
      const shown = ins.attribs.filter((a) => a.value && !a.invisible);
      const like = [...shown].sort((a, b) => a.height - b.height)[shown.length >> 1];
      const height = like ? like.height * matScaleFactor(insertMatrix(ins, def)) : usualHeight(doc);
      const color = like ? (like.color ?? ins.color) : ins.color;
      const near = partsAround(app, [ins], height);
      const lined = (p: Vec2) => lineUp(near, { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, app.view.px(8));
      const box = outline(app, app.scene.bbox(ins));
      const r = await ctx.getPoint({
        prompt: added ? 'Specify where the next text goes' : 'Specify where the new text goes',
        noSnap: true,
        preview: (p) => {
          const l = lined(p);
          return [...box, ...guideLines(l.show)];
        },
      });
      if (r.kind !== 'point') return;
      const l = lined(r.p);
      app.renderer.overlay.preview = box;
      // on a middle line it is written from the middle
      const e = await typeAt(ctx, { x: r.p.x + l.d.x, y: r.p.y + l.d.y }, height, { layer: ins.layer, ...(color ? { color } : {}) }, (l.y === 0 ? 3 : 6) + (l.x === 0 ? 2 : 1));
      if (!e) continue;
      const own = ownDefinition(doc, ins, def);
      const next = addToGroup(ins, own, [{ ...e, id: '_new' } as Entity], colorIn(app));
      doc.tx('Add text to group', () => {
        doc.setBlock(next.def);
        doc.update(next.ins);
      });
      added++;
    }
  } finally {
    app.renderer.overlay.preview = [];
    if (doc.get(id)) app.select([id], false);
    if (added) app.message(`${added} text${added > 1 ? 's' : ''} added to the group.`, 'success');
  }
}

async function remove(ctx: CommandContext) {
  const { app, doc } = ctx;
  const ins = await pickGroup(ctx, 'Select the group to remove from');
  if (!ins) return;
  const def = doc.blocks.get(ins.block);
  if (!def) return ctx.print(`Group ${ins.block} has no definition.`);
  const parts = groupParts(ins, def);
  if (!parts.length) return ctx.print('This group is empty.');
  app.clearSelection();
  const keyOf = new Map<string, number>();
  // (opening is not a change: no undo step, and nothing to save when nothing is taken out)
  doc.silently(() => {
    doc.remove(ins.id);
    parts.forEach(({ key, entity }, i) => {
      const data = { ...entity.data, [OPEN_PART]: key, ...(i ? {} : { [OPEN_GROUP]: JSON.stringify(ins) }) };
      keyOf.set(doc.add({ ...entity, data } as never).id, i);
    });
  });
  const isPart = (e: Entity) => keyOf.has(e.id);
  app.renderer.focus = isPart;
  app.renderer.requestRender();
  let out: number[] = [];
  try {
    const ids = await ctx.getSelection({ prompt: 'Select objects to remove from the group', usePreselection: false, filter: isPart });
    out = ids.map((id) => keyOf.get(id)!).filter((i) => i !== undefined);
  } finally {
    app.renderer.focus = null;
    app.renderer.requestRender();
    // (not when another drawing has taken its place)
    if ([...keyOf.keys()].some((id) => doc.get(id))) {
      doc.silently(() => {
        doc.removeMany(keyOf.keys());
        doc.add(ins);
      });
      const loose: string[] = [];
      const r = out.length ? removeFromGroup(ins, ownDefinition(doc, ins, def), new Set(out.map((i) => parts[i].key))) : null;
      doc.tx('Remove from group', () => {
        if (!out.length) return;
        if (r) {
          doc.setBlock(r.def);
          doc.update(r.ins);
        } else doc.remove(ins.id);
        for (const i of out) loose.push(doc.add(parts[i].entity).id);
      });
      // what came out is picked, ready to be moved or deleted
      app.select(out.length ? loose : [ins.id], false);
      if (out.length) app.message(r ? `${out.length} removed from the group.` : 'Everything was taken out, so the group is gone.', 'success');
    }
  }
}

export function registerGroupTools(app: App, shell: Shell) {
  app.register({
    name: 'GROUP',
    aliases: ['G'],
    label: 'Create Group',
    icon: TOOL_ICONS.group,
    shortcut: 'Ctrl+G',
    description: 'Make one group of what is picked. Its texts become attributes you can edit',
    repeatable: false,
    run: create,
  });
  app.register({
    name: 'GROUPADD',
    label: 'Add to Group',
    icon: TOOL_ICONS.groupAdd,
    description: 'Make text, lines or equipment part of a group',
    repeatable: false,
    run: add,
  });
  app.register({
    name: 'GROUPTEXT',
    label: 'Add Text to Group',
    icon: TOOL_ICONS.textAdd,
    description: 'Click a spot and type: the text becomes an attribute of the group',
    repeatable: false,
    run: addText,
  });
  app.register({
    name: 'GROUPREMOVE',
    label: 'Remove from Group',
    icon: TOOL_ICONS.groupRemove,
    description: 'Open a group and take things out of it',
    repeatable: false,
    run: remove,
  });
  shell.addButton('insert', 'block', { cmd: 'GROUP', size: 'lg' });
  shell.addButton('home', 'modify', { cmd: 'GROUP', size: 'sm' });
  app.contextMenuProviders.push((a) => (a.selection.size > 1 && a.selectedEntities().every((e) => canJoin(e)) ? [{ label: 'Create group', cmd: 'GROUP' }] : []));
  shell.addButton('insert', 'block', { cmd: 'GROUPADD', size: 'sm' });
  shell.addButton('insert', 'block', { cmd: 'GROUPREMOVE', size: 'sm' });
  shell.addButton('insert', 'block', { cmd: 'GROUPTEXT', size: 'sm' });
  shell.addButton('insert', 'block', { cmd: 'BEDIT', size: 'sm' });
  app.openTransforms.push(closeOpenGroups);
}
