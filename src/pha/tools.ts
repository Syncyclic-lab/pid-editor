// PHA commands: node highlighting (Prep) and redline markups tied to recommendations (Update).
// Every tool works by points/windows, so it works on scanned sheets too, and none of them
// touches entities outside the PHA layers.

import type { App } from '../app/app';
import { CancelError, type CommandContext, type CommandDef } from '../app/commands';
import type { Drawing } from '../core/document';
import { type Vec2, bboxExpand, dist } from '../core/geom';
import type { Entity, NewEntity } from '../core/types';
import { cloudFromPath, mtextBox } from '../features/draw/geometry';
import { type EditSpec, InlineEditor, readEditor } from '../features/draw/text-overlay';
import { formDialog, toast } from '../ui/dialog';
import {
  NODE_LAYER,
  type PhaCtx,
  REDLINE_COLOR,
  REDLINE_LAYER,
  bboxOfPts,
  ensureLayer,
  groupEntities,
  isNodeGraphic,
  isPrepGraphic,
  isRedline,
  isRedlineSymbol,
  newGroupId,
  paper,
  rectPts,
} from './context';
import { type PhaNode, styleOf } from './register';
import { type TagChoice, tagCard } from './tag-card';
import { PHA_ICONS } from './icons';
import { type NoteText, isNote, isNoteText, noteCorners, notePlace, rewrite, withText } from './note';
import { inkCommands } from './ink';
import { SELECT_TOOL } from './tool-lists';
import { drawingSize } from './symbol-picker';
import { symbolCommands } from './symbols';
import { workCommands } from './work';

let previewSeq = 0;
export const preview = (e: NewEntity): Entity => ({ ...(e as any), id: '_pha_prev_' + ++previewSeq }) as Entity;

// ------------------------------------------------------------------ nodes

/** Ask for a node when none is current (creates the first one). */
async function requireNode(c: PhaCtx): Promise<PhaNode | null> {
  const cur = c.store.currentNode;
  if (cur) return cur;
  return newNodeDialog(c);
}

export async function newNodeDialog(c: PhaCtx): Promise<PhaNode | null> {
  const s = c.store;
  if (s.reg.nodes.length >= 60) {
    toast('A PHA can have up to 60 nodes.', 'warn');
    return null;
  }
  const r = await formDialog('New PHA node', [
    { key: 'id', label: 'Number', type: 'text', value: s.nextNodeId() },
    { key: 'name', label: 'Name', type: 'text', value: '', placeholder: 'e.g. Cooling water supply' },
  ]);
  if (!r) return null;
  try {
    return s.addNode(String(r.name ?? ''), String(r.id ?? ''));
  } catch (e) {
    toast((e as Error).message, 'warn');
    return null;
  }
}

function nodeProps(doc: Drawing, node: PhaNode, kind: string, gid: string) {
  const st = styleOf(node);
  return { layer: NODE_LAYER, color: st.color, linetype: st.linetype, data: { 'pha.node': node.id, 'pha.kind': kind, 'pha.id': gid } };
}

async function pickPolyline(ctx: CommandContext, first: string, min: number, close: boolean, make: (pts: Vec2[]) => NewEntity[]): Promise<Vec2[] | null> {
  const pts: Vec2[] = [];
  for (;;) {
    const last = pts[pts.length - 1];
    const r = await ctx.getPoint({
      prompt: pts.length ? (pts.length >= min ? 'Next point (Enter to finish)' : 'Next point') : first,
      base: last ?? null,
      options: pts.length ? ['Undo'] : [],
      allowEnter: pts.length >= min,
      preview: (p) => (pts.length ? make([...pts, p]).map(preview) : []),
    });
    if (r.kind === 'enter') break;
    if (r.kind === 'keyword') {
      pts.pop();
      continue;
    }
    if (!last || dist(last, r.p) > 1e-9) pts.push(r.p);
  }
  if (pts.length < min) return null;
  if (close && pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < 1e-9) pts.pop();
  return pts;
}

/** Rectangle by two corners, or a polygon (keyword). */
async function pickArea(ctx: CommandContext, make: (pts: Vec2[]) => NewEntity[], prompt = 'First corner'): Promise<Vec2[] | null> {
  const r0 = await ctx.getPoint({ prompt, options: ['Polygon'], dragStart: true });
  if (r0.kind === 'enter') return null;
  if (r0.kind === 'keyword') return pickPolyline(ctx, 'First point of the area', 3, true, (p) => make(p));
  const a = r0.p;
  const r1 = await ctx.getPoint({ prompt: 'Opposite corner', preview: (p) => (Math.abs(p.x - a.x) > 1e-9 && Math.abs(p.y - a.y) > 1e-9 ? make(rectPts(a, p)).map(preview) : []), rubber: false, drag: true });
  if (r1.kind !== 'point' || Math.abs(r1.p.x - a.x) < 1e-9 || Math.abs(r1.p.y - a.y) < 1e-9) return null;
  return rectPts(a, r1.p);
}

function lineHighlight(doc: Drawing, node: PhaNode, pts: Vec2[], gid: string): NewEntity[] {
  return [{ type: 'polyline', ...nodeProps(doc, node, 'line', gid), pts, closed: false, width: paper(doc, 3.5), ltscale: 3, opacity: 0.45 } as NewEntity];
}

function areaHighlight(doc: Drawing, node: PhaNode, pts: Vec2[], gid: string): NewEntity[] {
  return [
    { type: 'hatch', ...nodeProps(doc, node, 'area', gid), linetype: 'CONTINUOUS', loops: [pts], pattern: 'SOLID', opacity: 0.18 } as NewEntity,
    { type: 'polyline', ...nodeProps(doc, node, 'area', gid), pts, closed: true, width: paper(doc, 1.2), ltscale: 2, opacity: 0.85 } as NewEntity,
  ];
}

const boundaryProps = (doc: Drawing, node: PhaNode, gid: string) => ({ ...nodeProps(doc, node, 'boundary', gid), linetype: 'CONTINUOUS' });

/** Boundary box with the node number, centred on c. */
function boundaryBox(doc: Drawing, node: PhaNode, c: Vec2, gid: string): NewEntity[] {
  const k = paper(doc, 1);
  const w = boxWidth(node) * k;
  const props = boundaryProps(doc, node, gid);
  const box = rectPts({ x: c.x - w / 2, y: c.y + 3 * k }, { x: c.x + w / 2, y: c.y - 3 * k });
  return [
    { type: 'polyline', ...props, pts: box, closed: true, width: 0.5 * k } as NewEntity,
    { type: 'hatch', ...props, loops: [box], pattern: 'SOLID', opacity: 0.25 } as NewEntity,
    { type: 'text', ...props, p: c, text: node.id, height: 3 * k, rot: 0, align: 'center', valign: 'middle' } as NewEntity,
  ];
}
const boxWidth = (node: PhaNode) => node.id.length * 0.72 * 3 + 3;

/** Boundary without its line: only the box. It sits on the pipe, so the pipe is masked under the number. */
function boundaryLabel(doc: Drawing, node: PhaNode, c: Vec2, gid: string): NewEntity[] {
  const box = boundaryBox(doc, node, c, gid);
  return [{ type: 'wipeout', ...boundaryProps(doc, node, gid), pts: (box[0] as { pts: Vec2[] }).pts } as NewEntity, ...box];
}

/** Boundary flag: a line up from the point p on the pipe, with the box at its top. */
function boundaryFlag(doc: Drawing, node: PhaNode, p: Vec2, gid: string): NewEntity[] {
  const k = paper(doc, 1);
  const props = boundaryProps(doc, node, gid);
  return [
    { type: 'polyline', ...props, pts: [p, { x: p.x, y: p.y + 14 * k }], closed: false, width: 0.6 * k } as NewEntity,
    ...boundaryBox(doc, node, { x: p.x + (boxWidth(node) * k) / 2, y: p.y + 11 * k }, gid),
    { type: 'circle', ...props, c: p, r: 0.9 * k } as NewEntity,
  ];
}

/** The node already has a boundary box here (a double-click must not leave two on top of each other). */
function hasBoundaryAt(doc: Drawing, node: PhaNode, p: Vec2): boolean {
  for (const e of doc.entities.values()) if (e.type === 'text' && isNodeGraphic(e) && e.data!['pha.node'] === node.id && Math.abs(e.p.x - p.x) < paper(doc, boxWidth(node)) && Math.abs(e.p.y - p.y) < paper(doc, 6)) return true;
  return false;
}

function addAll(doc: Drawing, label: string, layer: string, ents: NewEntity[]) {
  doc.tx(label, () => {
    ensureLayer(doc, layer);
    for (const e of ents) doc.add(e);
  });
}

// ------------------------------------------------------------------ redlines

export const RL = (doc: Drawing) => ({ layer: REDLINE_LAYER, lineweight: 0.5 });

function cloudEnt(doc: Drawing, pts: Vec2[], data: Record<string, string>): NewEntity {
  const c = cloudFromPath(pts, true, paper(doc, 7));
  return { type: 'polyline', ...RL(doc), pts: c.pts, bulges: c.bulges, closed: true, cloud: true, data } as NewEntity;
}

export function markupData(c: PhaCtx, kind: string, id: string): Record<string, string> {
  const d: Record<string, string> = { 'rl.id': id, 'rl.kind': kind, 'rl.at': new Date().toISOString() };
  const node = c.store.reg.current.node;
  if (node) d['rl.node'] = node;
  return d;
}

/** Tag bubble (circle + ref) at the top-right corner of the markup. */
function bubble(doc: Drawing, pts: Vec2[], ref: string, data: Record<string, string>, size = 1): NewEntity[] {
  const b = bboxOfPts(pts);
  const k = paper(doc, size);
  const th = 2.8 * k;
  const r = Math.max(4.2 * k, (ref.length * 0.72 * 2.8 * k) / 2 + 1.4 * k);
  const c = { x: b.maxX + r * 0.6, y: b.maxY + r * 0.6 };
  const d = { ...data, 'rl.part': 'bubble' };
  return [
    { type: 'circle', ...RL(doc), c, r, data: d } as NewEntity,
    { type: 'text', ...RL(doc), p: c, text: ref, height: th, rot: 0, align: 'center', valign: 'middle', data: d } as NewEntity,
  ];
}

function applyTag(c: PhaCtx, choice: TagChoice) {
  const s = c.store;
  const existing = s.item(choice.ref);
  s.upsertItem({
    ref: choice.ref,
    type: choice.type,
    text: choice.text || existing?.text || '',
    priority: choice.type === 'recommendation' ? choice.priority ?? existing?.priority : undefined,
    node: choice.node ?? existing?.node,
  });
  s.setLast({ type: choice.type, ref: choice.ref });
}

/** Add a markup, ask for its tag, then tag it (one undo step: the command's group). */
async function commitMarkup(c: PhaCtx, ctx: CommandContext, label: string, kind: string, build: (data: Record<string, string>) => NewEntity[], extent?: Vec2[]) {
  const doc = ctx.doc;
  const id = newGroupId('m');
  const data = markupData(c, kind, id);
  addAll(doc, label, REDLINE_LAYER, build(data));
  // recommendations are PHA work; in Edit a cloud is just a cloud
  if (c.store.reg.workspace !== 'update') return c.app.select([...groupEntities(doc, 'rl.id', id)].map((e) => e.id), false);
  const choice = await tagCard(c.store);
  if (!choice) {
    ctx.print('Markup left untagged (RLTAG tags it later).');
    return;
  }
  tagGroup(c, doc, id, choice, extent);
  ctx.print(`Markup tagged ${choice.ref}.`);
}

/** Write the tag into every entity of a markup and (re)place its bubble. */
export function tagGroup(c: PhaCtx, doc: Drawing, id: string, choice: TagChoice, extent?: Vec2[]) {
  applyTag(c, choice);
  const ents = groupEntities(doc, 'rl.id', id);
  const body = ents.filter((e) => e.data?.['rl.part'] !== 'bubble');
  // the bubble of a symbol or note is as small as they are, on sheets with small symbols
  const unit = paper(doc, 1);
  const note = body.find(isNoteText);
  const size = note ? Math.min(1, Math.max(0.4, note.height / (3 * unit))) : Math.min(1, ...body.map((e) => (e.type === 'insert' && isRedlineSymbol(e) ? Math.max(0.4, Math.abs(e.sx) / unit) : 1)));
  const pts = extent ?? (note && noteCorners(note)) ?? body.flatMap((e) => {
    // (a symbol is small and often on a pipe: its bubble keeps clear of both)
    const b = bboxExpand(c.app.scene.bbox(e), isRedlineSymbol(e) ? paper(doc, 2.5 * size) : 0);
    return [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.maxY }];
  });
  doc.tx('Tag markup', () => {
    for (const e of ents) if (e.data?.['rl.part'] === 'bubble') doc.remove(e.id);
    let data: Record<string, string> = {};
    for (const e of body) {
      data = { ...e.data, 'rl.type': choice.type, 'rl.ref': choice.ref };
      if (choice.node) data['rl.node'] = choice.node;
      doc.modify(e.id, (x) => {
        x.data = { ...data, ...(x.data?.['rl.part'] ? { 'rl.part': x.data['rl.part'] } : {}) };
      });
    }
    if (pts.length) for (const e of bubble(doc, pts, choice.ref, data, size)) doc.add(e);
  });
}

// ------------------------------------------------------------------ notes

/** Text height of the next note: that of the last one on this sheet, else to suit the drawing's own symbols. */
function noteHeight(c: PhaCtx): number {
  let last: NoteText | undefined;
  for (const e of c.app.doc.entities.values()) if (isNoteText(e) && (!last || e.data!['rl.at'] >= last.data!['rl.at'])) last = e;
  return last?.height ?? paper(c.app.doc, 3 * Math.min(1, drawingSize(c.app)));
}

/** Type the words of a note where they are on the sheet. `show` stays in view meanwhile. */
export async function typeNote(ctx: CommandContext, at: Pick<EditSpec, 'p' | 'height' | 'rot' | 'width' | 'attach' | 'font' | 'minWidth'>, text: string, show: Entity[] = [], look: Partial<EditSpec> = {}): Promise<string> {
  const { p, height, rot, width, attach, font, minWidth } = at;
  const color = ctx.doc.layers.get(REDLINE_LAYER)?.color ?? REDLINE_COLOR;
  const ed = new InlineEditor(ctx.app, { p, height, rot, width, attach, font, minWidth, color, opaque: true, placeholder: 'Type the note', minPx: 16, enterFinishes: true, ...look }, 'block', text);
  try {
    const done = readEditor(ctx, ed, 'Type the note (Enter to finish, Shift+Enter for a new line, Esc to cancel)', { clickAway: true });
    ctx.app.renderer.overlay.preview = show;
    ctx.app.renderer.requestOverlay();
    const r = await done;
    return r.kind === 'text' ? r.value.trim() : text;
  } finally {
    ed.destroy();
  }
}

let noteToEdit: string | null = null;

/** Double-click on a note: change its words in place. */
export function noteEditor(e: Entity, app: App): boolean {
  if (!isNote(e)) return false;
  noteToEdit = e.data!['rl.id'];
  app.clearSelection();
  void app.run('RLNOTEEDIT');
  return true;
}

// ------------------------------------------------------------------ commands

export function phaCommands(c: PhaCtx): CommandDef[] {
  // One highlight per run; PHA Prep starts the next one (prep.ts). The node is read when it is
  // needed: it can be changed in the toolbar while a tool is on.
  const nodeCmd = (name: string, label: string, icon: string, description: string, run: (ctx: CommandContext, node: () => PhaNode) => Promise<void>): CommandDef => ({
    name,
    label,
    icon,
    description,
    repeatable: false, // they stay on by themselves; Enter in Edit must not bring one back
    run: async (ctx) => {
      const first = await requireNode(c);
      if (!first) return c.app.run(SELECT_TOOL);
      ctx.print(`Node ${first.id} ${first.name}`);
      try {
        await run(ctx, () => c.store.currentNode ?? first);
      } catch (e) {
        if (!(e instanceof CancelError)) void c.app.run(SELECT_TOOL);
        throw e;
      }
    },
  });
  const boundaryCmd = (name: string, label: string, icon: string, description: string, prompt: string, make: typeof boundaryFlag) =>
    nodeCmd(name, label, icon, description, async (ctx, node) => {
      const gid = newGroupId('n');
      // snaps to the pipe, not to other boundaries: a second click in the same place means the same point
      const excludeSnap = [...ctx.doc.entities.values()].filter((e) => e.data?.['pha.kind'] === 'boundary').map((e) => e.id);
      const r = await ctx.getPoint({ prompt, allowEnter: false, excludeSnap, preview: (p) => make(ctx.doc, node(), p, gid).map(preview) });
      if (r.kind !== 'point') return;
      const ents = make(ctx.doc, node(), r.p, gid);
      const label = ents.find((e) => e.type === 'text');
      if (label?.type === 'text' && !hasBoundaryAt(ctx.doc, node(), label.p)) addAll(ctx.doc, 'Node boundary', NODE_LAYER, ents);
    });
  return [
    {
      name: 'PHANODE',
      aliases: ['NODE'],
      label: 'New node',
      icon: PHA_ICONS.node,
      description: 'Create a PHA node (number and name, up to 60 nodes); it becomes the current node.',
      repeatable: false,
      run: async () => {
        await newNodeDialog(c);
      },
    },
    nodeCmd('NODELINE', 'Highlight line', PHA_ICONS.hline, 'Highlight a pipe run in the current node style: click points along it, Enter to finish.', async (ctx, node) => {
      const gid = newGroupId('n');
      const pts = await pickPolyline(ctx, 'First point of the line to highlight', 2, false, (p) => lineHighlight(ctx.doc, node(), p, gid));
      if (pts) addAll(ctx.doc, 'Node highlight', NODE_LAYER, lineHighlight(ctx.doc, node(), pts, gid));
    }),
    nodeCmd('NODEAREA', 'Highlight area', PHA_ICONS.harea, 'Highlight equipment or a package: drag a rectangle, or Polygon to click its outline.', async (ctx, node) => {
      const gid = newGroupId('n');
      const pts = await pickArea(ctx, (p) => areaHighlight(ctx.doc, node(), p, gid));
      if (pts) addAll(ctx.doc, 'Node area', NODE_LAYER, areaHighlight(ctx.doc, node(), pts, gid));
    }),
    boundaryCmd('NODEFLAG', 'Boundary', PHA_ICONS.flag, 'Place a node boundary flag (start or end of the node).', 'Boundary point', boundaryFlag),
    boundaryCmd('NODELABEL', 'Boundary, no line', PHA_ICONS.label, 'Place a node boundary without its line: only the box with the node number, centered where you click (for crowded P&IDs).', 'Boundary location', boundaryLabel),
    {
      name: 'NODEERASE',
      label: 'Erase highlight',
      icon: PHA_ICONS.erase,
      description: 'Remove highlights, boundaries, checkboxes and working notes (never the drawing).',
      repeatable: false,
      run: async (ctx) => {
        const r = await ctx.getEntity({ prompt: 'Pick a highlight, boundary, checkbox or note to erase', filter: isPrepGraphic });
        if (r.kind === 'entity') ctx.doc.removeMany(c.app.pickable([r.entity.id]));
      },
    },
    {
      name: 'RLCLOUD',
      label: 'Cloud',
      icon: PHA_ICONS.cloud,
      description: 'Redline cloud: drag a rectangle (or Polygon), then tag it to a recommendation or clarification.',
      run: async (ctx) => {
        const pts = await pickArea(ctx, (p) => [cloudEnt(ctx.doc, p, {})]);
        if (pts) await commitMarkup(c, ctx, 'Redline cloud', 'cloud', (d) => [cloudEnt(ctx.doc, pts, d)], pts);
      },
    },
    {
      name: 'RLADD',
      label: 'Add line',
      icon: PHA_ICONS.add,
      description: 'Redline new linework (red polyline): click points, Enter to finish.',
      run: async (ctx) => {
        const make = (p: Vec2[]): NewEntity[] => [{ type: 'polyline', ...RL(ctx.doc), pts: p, closed: false } as NewEntity];
        const pts = await pickPolyline(ctx, 'First point of the new line', 2, false, make);
        if (pts) await commitMarkup(c, ctx, 'Redline add', 'add', (d) => make(pts).map((e) => ({ ...e, data: d }) as NewEntity), pts);
      },
    },
    ...workCommands(c),
    ...symbolCommands(c),
    ...inkCommands(c),
    {
      name: 'RLDELETE',
      label: 'Delete',
      icon: PHA_ICONS.del,
      description: 'Mark something for removal: drag a window; it gets a red cloud with an X (the drawing is not changed).',
      run: async (ctx) => {
        const make = (p: Vec2[], d: Record<string, string> = {}): NewEntity[] => {
          const b = bboxOfPts(p);
          return [
            cloudEnt(ctx.doc, p, d),
            { type: 'line', ...RL(ctx.doc), p1: { x: b.minX, y: b.minY }, p2: { x: b.maxX, y: b.maxY }, data: d } as NewEntity,
            { type: 'line', ...RL(ctx.doc), p1: { x: b.minX, y: b.maxY }, p2: { x: b.maxX, y: b.minY }, data: d } as NewEntity,
          ];
        };
        const pts = await pickArea(ctx, (p) => make(p), 'First corner of what to remove');
        if (pts) await commitMarkup(c, ctx, 'Redline delete', 'delete', (d) => make(pts, d), pts);
      },
    },
    {
      name: 'RLNOTE',
      label: 'Note',
      icon: PHA_ICONS.note,
      description: 'Redline note: pick the point it refers to, then where the text goes, and type the note there. Drag the corners of a note to resize it, double-click it to change the text.',
      run: async (ctx) => {
        const doc = ctx.doc;
        const r0 = await ctx.getPoint({ prompt: 'Point the note refers to', dragStart: true });
        if (r0.kind !== 'point') return;
        const tip = r0.p;
        const th = noteHeight(c);
        const leader = (p: Vec2, d: Record<string, string> = {}): NewEntity => ({ type: 'polyline', ...RL(doc), pts: [p, tip], closed: false, arrows: { end: true, size: Math.min(3, th / paper(doc, 1)) }, data: d }) as NewEntity;
        const r1 = await ctx.getPoint({ prompt: 'Text location', base: tip, rubber: false, drag: true, noSnap: true, preview: (p) => [preview(leader(p))] });
        if (r1.kind !== 'point') return;
        const at = r1.p;
        const place = { ...notePlace(at, tip, th), height: th, rot: 0, width: 0 };
        const text = await typeNote(ctx, place, '', [preview(leader(at))]);
        if (!text) return;
        await commitMarkup(c, ctx, 'Redline note', 'note', (d) => [leader(at, d), { type: 'mtext', ...RL(doc), ...place, text, data: d } as NewEntity]);
      },
    },
    {
      name: 'RLNOTEEDIT',
      label: 'Edit note',
      icon: PHA_ICONS.note,
      description: 'Change the text of a redline note (or double-click the note).',
      repeatable: false,
      run: async (ctx) => {
        const doc = ctx.doc;
        let id = noteToEdit;
        noteToEdit = null;
        if (!id) {
          const r = await ctx.getEntity({ prompt: 'Pick a redline note', filter: isNote });
          if (r.kind !== 'entity') return;
          id = r.entity.data!['rl.id'];
        }
        const parts = groupEntities(doc, 'rl.id', id);
        const old = parts.find(isNoteText);
        if (!old) return;
        const now = rewrite(old, old.text);
        const text = await typeNote(ctx, { ...now, minWidth: mtextBox(now).w }, old.text);
        if (text === old.text) return;
        doc.tx('Edit note', () => {
          if (text) for (const e of withText(parts, rewrite(old, text))) doc.update(e);
          else for (const e of parts) doc.remove(e.id);
        });
        if (!text) ctx.print('Empty text: note erased.');
      },
    },
    {
      name: 'RLTAG',
      label: 'Tag markup',
      icon: PHA_ICONS.tag,
      description: 'Tag (or re-tag) a redline markup to a recommendation or clarification.',
      run: async (ctx) => {
        // the markup that is picked already, or ask for one
        const picked = c.app.selectedEntities();
        const ids = new Set(picked.map((e) => e.data?.['rl.id']));
        let d = ids.size === 1 ? picked[0].data : undefined;
        if (!d?.['rl.id']) {
          const r = await ctx.getEntity({ prompt: 'Pick a redline markup', filter: isRedline });
          if (r.kind !== 'entity') return;
          d = r.entity.data!;
        }
        const initial = d['rl.ref'] && (d['rl.type'] === 'recommendation' || d['rl.type'] === 'clarification') ? { type: d['rl.type'] as 'recommendation' | 'clarification', ref: d['rl.ref'] } : undefined;
        const choice = await tagCard(c.store, { title: 'Tag markup', initial });
        if (choice) tagGroup(c, ctx.doc, d['rl.id'], choice);
      },
    },
  ];
}
