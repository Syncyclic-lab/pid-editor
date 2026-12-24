// In-place block editor (BEDIT / BCLOSE). The picked reference is swapped for its definition's
// geometry, drawn where the reference sits, with the rest of the drawing faded. Attributes become
// editable texts showing the reference's values, where they are in this reference. Saving rebuilds
// the definition (in block space) and restores the reference with the same id. Other references
// that look the same do not change: this one gets a definition of its own.

import { registerAlignTools, textGuide } from './align-tools';
import { addToGroup } from './group';
import type { App } from '../app/app';
import type { CommandContext } from '../app/commands';
import type { Drawing } from '../core/document';
import { transformEntity } from '../core/entity-utils';
import { type Mat, matApply, matApplyVec, matInvert, matScaleFactor } from '../core/geom';
import type { AttDef, AttribVal, BlockDef, Entity, InsertEnt, TextEnt } from '../core/types';
import { readableRotation } from '../render/flatten';
import { confirmDialog } from '../ui/dialog';
import { h } from '../ui/dom';
import { TOOL_ICONS } from '../ui/tool-icons';
import type { Shell } from '../ui/shell';
import { insertMatrix, ownDefinition } from '../pid/library/logic';

const TAG = 'bedit';
const L0 = 'bedit.l0';

interface Session {
  id: string;
  ins: InsertEnt;
  def: BlockDef;
  M: Mat;
  /** Entity ids that existed (outside the editor) when the session opened. */
  before: Set<string>;
}

let session: Session | null = null;
/** Choice made by the banner buttons for the next BCLOSE. */
let pending: 'save' | 'discard' | null = null;

const isTemp = (e: Entity, sid: string) => e.data?.[TAG] === sid;
const tempsOf = (doc: Drawing, sid: string) => [...doc.entities.values()].filter((e) => isTemp(e, sid));

/** Geometry of the definition placed like the reference, plus attribute texts. */
export function openEntities(ins: InsertEnt, def: BlockDef, sid: string): Omit<Entity, 'id'>[] {
  const M = insertMatrix(ins, def);
  const k = matScaleFactor(M);
  const out: any[] = [];
  for (const be of def.entities) {
    const e: any = transformEntity(structuredClone(be), M);
    delete e.id;
    delete e.z;
    e.data = { ...(e.data ?? {}), [TAG]: sid };
    if (be.layer === '0') {
      e.layer = ins.layer;
      e.data[L0] = '1';
    }
    out.push(e);
  }
  const here = new Map(ins.attribs.map((a) => [a.tag.toUpperCase(), a]));
  const defs = new Map(def.attdefs.map((a) => [a.tag.toUpperCase(), a]));
  for (const tag of new Set([...defs.keys(), ...here.keys()])) {
    const own = here.get(tag);
    const of = defs.get(tag);
    const ad = { ...of, ...own } as AttDef & AttribVal;
    if (!own?.color) delete ad.color;
    if (of?.color && !own) ad.color = of.color;
    if (own && !own.invisible) delete ad.invisible;
    const value = of?.value ?? '';
    const t: Omit<TextEnt, 'id'> = {
      type: 'text',
      layer: ins.layer,
      p: matApply(M, ad.p),
      text: (of?.constant ? value : own ? own.value : value) || `{${ad.tag}}`,
      height: ad.height * k,
      rot: readableRotation(M, ad.rot),
      align: ad.align,
      valign: ad.valign,
      ...(ad.widthFactor && ad.widthFactor !== 1 ? { widthFactor: ad.widthFactor } : {}),
      ...(ad.color ? { color: ad.color } : {}),
      data: { [TAG]: sid, attdef: ad.tag, default: value, prompt: ad.prompt ?? ad.tag, ...(ad.invisible ? { invisible: '1' } : {}), ...(ad.constant ? { constant: '1' } : {}) },
    };
    out.push(t);
  }
  return out;
}

/** Definition rebuilt from the edited world entities, plus the attributes of the reference, exactly where they are drawn. */
export function closeDefinition(def: BlockDef, ins: InsertEnt, ents: Entity[]): { def: BlockDef; attribs: AttribVal[] } {
  const M = insertMatrix(ins, def);
  const Mi = matInvert(M);
  const k = matScaleFactor(M) || 1;
  const entities: Entity[] = [];
  const attdefs: AttDef[] = [];
  const attribs: AttribVal[] = [];
  let i = 0;
  for (const src of ents) {
    const tag = src.data?.attdef;
    if (tag && (src.type === 'text' || src.type === 'mtext')) {
      const T = tag.toUpperCase();
      if (attdefs.some((a) => a.tag === T)) continue;
      const dir = matApplyVec(Mi, { x: Math.cos(src.rot), y: Math.sin(src.rot) });
      const old = def.attdefs.find((a) => a.tag === T);
      const ad: AttDef = {
        ...(old ?? { prompt: src.data?.prompt || T }),
        tag: T,
        value: src.data?.default ?? old?.value ?? '',
        p: matApply(Mi, src.p),
        height: src.height / k,
        rot: Math.atan2(dir.y, dir.x),
        align: src.type === 'text' ? src.align : 'left',
        valign: src.type === 'text' ? src.valign : 'top',
      } as AttDef;
      if (src.data?.invisible === '1') ad.invisible = true;
      else delete ad.invisible;
      if (src.color) ad.color = src.color;
      else delete ad.color;
      if (src.data?.constant === '1') ad.constant = true;
      attdefs.push(ad);
      const v = src.text === `{${T}}` ? '' : src.text;
      if (ad.constant) ad.value = v;
      attribs.push({
        tag: T,
        value: v,
        p: ad.p,
        height: ad.height,
        rot: ad.rot,
        align: ad.align,
        valign: ad.valign,
        ...(ad.invisible ? { invisible: true } : {}),
        ...(src.type === 'text' && src.widthFactor && src.widthFactor !== 1 ? { widthFactor: src.widthFactor } : {}),
        ...(src.color ? { color: src.color } : {}),
      });
      continue;
    }
    const e: any = transformEntity(structuredClone(src), Mi);
    e.id = 'e' + ++i;
    delete e.z;
    if (e.data) {
      if (e.data[L0]) e.layer = '0';
      delete e.data[TAG];
      delete e.data[L0];
      if (!Object.keys(e.data).length) delete e.data;
    }
    entities.push(e);
  }
  return { def: { ...structuredClone(def), entities, attdefs }, attribs };
}

export function registerBlockEditor(app: App, shell: Shell) {
  const doc = app.doc;
  const nameEl = h('b');
  const saveBtn = h('button', { class: 'btn primary', onclick: () => ((pending = 'save'), void app.run('BCLOSE')) }, 'Save group');
  const discardBtn = h('button', { class: 'btn', onclick: () => ((pending = 'discard'), void app.run('BCLOSE')) }, 'Discard');
  const banner = h('div', { class: 'ab-banner', hidden: true }, h('span', null, 'Editing group'), nameEl, h('span', { class: 'ab-sp' }), discardBtn, saveBtn);
  shell.canvasHost.append(banner);

  const focus = (e: Entity) => !!session && (isTemp(e, session.id) || !session.before.has(e.id));
  const show = () => {
    banner.hidden = !session;
    nameEl.textContent = session?.def.name ?? '';
    app.renderer.focus = session ? focus : null;
    app.guide = session ? textGuide(app, focus) : null;
    app.renderer.requestRender();
  };
  const end = () => {
    session = null;
    show();
  };
  // Undo of the opening step (or loading another drawing) ends the session.
  doc.on('change', () => {
    if (session && doc.get(session.ins.id) && !tempsOf(doc, session.id).length) end();
  });
  doc.on('beforeload', () => session && end());

  async function open(ctx: CommandContext) {
    if (session) return ctx.print(`Already editing group ${session.def.name}. Use BCLOSE to save or discard.`);
    let ins: InsertEnt | null = null;
    const sel = app.selectedEntities();
    if (sel.length === 1 && sel[0].type === 'insert') ins = sel[0];
    while (!ins) {
      const r = await ctx.getEntity({ prompt: 'Select a group to edit', filter: (e) => e.type === 'insert', allowEnter: true });
      if (r.kind === 'enter') return;
      if (r.kind === 'entity' && r.entity.type === 'insert') ins = r.entity;
    }
    const def = doc.blocks.get(ins.block);
    if (!def) return ctx.print(`Group ${ins.block} has no definition.`);
    app.clearSelection();
    const sid = Math.random().toString(36).slice(2, 8);
    const before = new Set(doc.entities.keys());
    before.delete(ins.id);
    const ents = openEntities(ins, def, sid);
    doc.tx(`Edit group ${def.name}`, () => {
      doc.remove(ins!.id);
      for (const e of ents) doc.add(e as any);
    });
    session = { id: sid, ins, def, M: insertMatrix(ins, def), before };
    show();
    ctx.print(`Editing group ${def.name}. Change, add or delete what is in it, then press Save group.`);
  }

  async function close(ctx: CommandContext) {
    const s = session;
    if (!s) return ctx.print('No group is being edited.');
    let mode: string = pending ?? '';
    pending = null;
    if (!mode) mode = (await ctx.getKeyword('Save changes to the group? [Save/Discard]', ['Save', 'Discard'], 'Save')).toLowerCase();
    const working = [...doc.entities.values()].filter((e) => isTemp(e, s.id) || !s.before.has(e.id));
    if (mode.startsWith('d')) {
      doc.tx(`Discard group edit ${s.def.name}`, () => {
        doc.removeMany(working.map((e) => e.id));
        doc.add(s.ins as any);
      });
      end();
      return ctx.print(`Group ${s.def.name} unchanged.`);
    }
    const geo = working.filter((e) => !e.data?.attdef);
    if (!geo.length && !(await confirmDialog('Empty group', `Group ${s.def.name} has no objects left. Save it anyway?`, 'Save'))) return;
    // text written while the group was open can be edited like the rest of its texts
    const written = working.filter((e) => !isTemp(e, s.id) && !e.data?.attdef && (e.type === 'text' || e.type === 'mtext'));
    const closed = closeDefinition(ownDefinition(doc, s.ins, s.def), s.ins, working.filter((e) => !written.includes(e)));
    const { def, ins } = addToGroup({ ...s.ins, attribs: closed.attribs }, closed.def, written, (e) => e.color ?? doc.layerOf(e).color);
    doc.tx(`Save group ${def.name}`, () => {
      doc.removeMany(working.map((e) => e.id));
      doc.setBlock(def);
      doc.add(ins);
    });
    end();
    ctx.print(`Group ${def.name} saved: ${def.entities.length} object(s), ${def.attdefs.length} attribute(s).`);
  }

  app.register({
    name: 'BEDIT',
    aliases: ['BE', 'EDITBLOCK'],
    label: 'Edit Group',
    icon: TOOL_ICONS.groupEdit,
    description: 'Open a group to move, resize, line up, write or delete what is in it',
    repeatable: false,
    run: (ctx) => open(ctx),
  });
  app.register({
    name: 'BCLOSE',
    label: 'Close Group Editor',
    description: 'Save or discard the group being edited',
    repeatable: false,
    run: (ctx) => close(ctx),
  });
  registerAlignTools(app, () => (session ? focus : null));
  app.contextMenuProviders.push((a) => {
    if (session) return [{ label: `Save group ${session.def.name}`, cmd: 'BCLOSE' }];
    const sel = a.selectedEntities();
    return sel.length === 1 && sel[0].type === 'insert' ? [{ label: 'Edit Group…', cmd: 'BEDIT' }] : [];
  });
  (window as any).blockEditor = { get session() { return session; } };
}
