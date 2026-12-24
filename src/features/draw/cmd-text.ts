// Text commands: TEXT / DTEXT, MTEXT, TEXTEDIT (in-place editing), SCALETEXT, JUSTIFYTEXT.

import type { App } from '../../app/app';
import type { CommandContext, CommandDef } from '../../app/commands';
import type { Drawing } from '../../core/document';
import { type Vec2, add, deg, dist, fmt, rad, rotate, sub } from '../../core/geom';
import { textWidth } from '../../core/text-metrics';
import type { DimensionEnt, Entity, EntityBase, MTextEnt, NewEntity, TextEnt } from '../../core/types';
import { flattenRoot } from '../../render/flatten';
import { asPreview, boxPts, cssColor, curProps, fmtNum, isAnnotation, state, textHeightDefault } from './common';
import {
  JUSTIFY_OPTIONS,
  LINE_SPACING,
  alignToJustify,
  attachToJustify,
  dimMeasurement,
  justifyToAlign,
  justifyToAttach,
  realignMText,
  realignText,
  scaleTextEntity,
} from './geometry';
import { DRAW_ICONS } from './icons';
import { InlineEditor, readEditor } from './text-overlay';

const MTEXT_JUSTIFY = ['TL', 'TC', 'TR', 'ML', 'MC', 'MR', 'BL', 'BC', 'BR'];

// ------------------------------------------------------------------ TEXT / DTEXT

async function cmdDtext(ctx: CommandContext) {
  const app = ctx.app;
  const doc = ctx.doc;
  ctx.print(`Current text height: ${fmtNum(textHeightDefault(doc))}  Justify: ${state.textJustify}`);
  let p: Vec2 | null = null;
  while (!p) {
    const r = await ctx.getPoint({
      prompt: state.textJustify === 'Left' ? 'Specify start point of text' : `Specify ${state.textJustify} point of text`,
      options: ['Justify'],
    });
    if (r.kind === 'point') p = r.p;
    else if (r.kind === 'keyword') {
      const kw = await ctx.getKeyword(`Enter an option [${JUSTIFY_OPTIONS.join('/')}]`, JUSTIFY_OPTIONS, state.textJustify);
      if (kw) state.textJustify = kw;
    }
  }
  const h = await ctx.getNumber({ prompt: 'Specify height', default: Number(fmtNum(textHeightDefault(doc))), base: p });
  if (typeof h === 'number' && h > 0) state.textHeight = h;
  const height = textHeightDefault(doc);
  const a = await ctx.getNumber({ prompt: 'Specify rotation angle of text', default: Number(fmtNum(deg(state.textRot), 4)), base: p, mode: 'angle' });
  if (typeof a === 'number' && Number.isFinite(a)) state.textRot = rad(a);
  const rot = state.textRot;
  const { align, valign } = justifyToAlign(state.textJustify);
  const props = curProps(doc);
  const ed = new InlineEditor(app, { p, height, rot, align, valign, color: cssColor(app, props) }, 'line');
  ctx.onCleanup(() => ed.destroy());
  let pos = p;
  let count = 0;
  for (;;) {
    const r = await readEditor(ctx, ed, 'Enter text (Enter on an empty line to finish)', { relocate: true });
    if (r.kind === 'point') {
      // click elsewhere: keep the current line and continue at the clicked point
      if (ed.value) {
        addText(ed.value);
        ed.value = '';
      }
      pos = r.p;
      ed.setSpec({ p: pos });
      ed.focus();
      continue;
    }
    const v = r.value;
    if (v === '') break;
    addText(v);
    pos = add(pos, rotate({ x: 0, y: -height * LINE_SPACING }, rot));
    ed.value = '';
    ed.setSpec({ p: pos });
    ed.focus();
  }
  if (count) ctx.print(`${count} line(s) of text created.`);

  function addText(text: string) {
    const e: NewEntity = { type: 'text', ...props, p: { ...pos }, text, height, rot, align, valign };
    doc.tx('Text', () => doc.add(e));
    count++;
  }
}

// ------------------------------------------------------------------ WRITE

/** The text height used most in the drawing, so that new text looks like it belongs there. */
export function usualHeight(doc: Drawing): number {
  const count = new Map<number, number>();
  for (const e of doc.entities.values()) if (e.type === 'text' || e.type === 'mtext') count.set(e.height, (count.get(e.height) ?? 0) + 1);
  const [most] = [...count].sort((a, b) => b[1] - a[1]);
  return most && most[1] > 2 ? most[0] : textHeightDefault(doc);
}

/** Click a spot and type. Size and place are changed afterwards, with the handles. */
async function cmdWrite(ctx: CommandContext) {
  const { app, doc } = ctx;
  const r = await ctx.getPoint({ prompt: 'Specify start point of text', noSnap: true });
  if (r.kind !== 'point') return;
  const e = await typeAt(ctx, r.p, usualHeight(doc), curProps(doc));
  if (!e) return;
  let id = '';
  doc.tx('Text', () => (id = doc.add(e).id));
  app.select([id], false);
}

/** Type a text on the sheet. `attach`: which part of it is at p, like that of an mtext. Null when nothing was typed. */
export async function typeAt(ctx: CommandContext, p: Vec2, height: number, props: Pick<EntityBase, 'layer' | 'color'>, attach = 7): Promise<Omit<TextEnt, 'id'> | Omit<MTextEnt, 'id'> | null> {
  const ed = new InlineEditor(ctx.app, { p, height, rot: 0, width: 0, attach, color: cssColor(ctx.app, props), placeholder: 'Type here', minPx: 16, enterFinishes: true, opaque: true }, 'block');
  ctx.onCleanup(() => ed.destroy());
  const done = await readEditor(ctx, ed, 'Enter text', { clickAway: true });
  ed.destroy();
  const text = done.kind === 'text' ? done.value.trimEnd() : '';
  if (!text.trim()) return null;
  if (text.includes('\n')) return { type: 'mtext', ...props, p, text, height, rot: 0, width: 0, attach };
  const { align, valign } = justifyToAlign(attachToJustify(attach));
  return { type: 'text', ...props, p, text, height, rot: 0, align, valign: valign === 'bottom' ? 'baseline' : valign };
}

// ------------------------------------------------------------------ MTEXT

async function cmdMtext(ctx: CommandContext) {
  const app = ctx.app;
  const doc = ctx.doc;
  let rot = 0;
  let attach = state.mtextAttach;
  ctx.print(`Current text height: ${fmtNum(textHeightDefault(doc))}  Justify: ${attachToJustify(attach)}`);
  const p1 = await ctx.point('Specify first corner');
  let p2: Vec2 | null = null;
  let fixedWidth: number | null = null;
  const pvBox = (p: Vec2) => (dist(p1, p) > 1e-9 ? [asPreview({ type: 'polyline', layer: doc.settings.currentLayer || '0', color: '#4f8cff', linetype: 'CONTINUOUS', pts: boxPts(p1, p, rot), closed: true })] : []);
  for (;;) {
    const r = await ctx.getPoint({ prompt: 'Specify opposite corner', options: ['Height', 'Justify', 'Rotation', 'Width'], preview: pvBox });
    if (r.kind === 'point') {
      p2 = r.p;
      break;
    }
    if (r.kind === 'enter') {
      fixedWidth = 0;
      break;
    }
    if (r.value === 'Height') {
      const v = await ctx.getNumber({ prompt: 'Specify height', default: Number(fmtNum(textHeightDefault(doc))), base: p1 });
      if (typeof v === 'number' && v > 0) state.textHeight = v;
    } else if (r.value === 'Justify') {
      const kw = await ctx.getKeyword(`Enter justification [${MTEXT_JUSTIFY.join('/')}]`, MTEXT_JUSTIFY, attachToJustify(attach));
      if (kw) attach = state.mtextAttach = justifyToAttach(kw);
    } else if (r.value === 'Rotation') {
      const v = await ctx.getNumber({ prompt: 'Specify rotation angle', default: Number(fmtNum(deg(rot), 4)), base: p1, mode: 'angle' });
      if (typeof v === 'number' && Number.isFinite(v)) rot = rad(v);
    } else if (r.value === 'Width') {
      const v = await ctx.getNumber({ prompt: 'Specify width (0 = no wrapping)', default: 0, base: p1 });
      if (typeof v === 'number' && v >= 0) {
        fixedWidth = v;
        break;
      }
    }
  }
  const height = textHeightDefault(doc);
  // box in the text's own (rotated) frame, relative to p1
  let minX = 0;
  let maxY = 0;
  let w: number;
  let boxH: number;
  if (p2) {
    const l = rotate(sub(p2, p1), -rot);
    minX = Math.min(0, l.x);
    maxY = Math.max(0, l.y);
    w = Math.abs(l.x);
    boxH = Math.abs(l.y);
  } else {
    w = fixedWidth ?? 0;
    boxH = height;
  }
  const col = (attach - 1) % 3;
  const row = Math.floor((attach - 1) / 3);
  const local = { x: minX + (col / 2) * w, y: maxY - (row / 2) * boxH };
  const p = add(p1, rotate(local, rot));
  const props = curProps(doc);
  const ed = new InlineEditor(app, { p, height, rot, width: w, attach, color: cssColor(app, props) }, 'block');
  ctx.onCleanup(() => ed.destroy());
  const r = await readEditor(ctx, ed, 'Enter text (Ctrl+Enter or click outside to finish; \\P = new line)', { clickAway: true });
  const text = r.kind === 'text' ? r.value.replace(/\s+$/, '') : '';
  if (!text.trim()) {
    ctx.print('Empty text: nothing created.');
    return;
  }
  doc.tx('MText', () => doc.add({ type: 'mtext', ...props, p, text, height, rot, width: w, attach }));
}

// ------------------------------------------------------------------ TEXTEDIT

/** Entity id to edit directly (set by the double-click editor). */
let directEdit: string | null = null;

function dimTextPrim(app: App, e: DimensionEnt) {
  return flattenRoot(app.doc, e).find((p) => p.k === 'text') as Extract<ReturnType<typeof flattenRoot>[number], { k: 'text' }> | undefined;
}

/** Edit one annotation entity in place. Returns true when it was changed. */
export async function editAnnotation(ctx: CommandContext, e: Entity): Promise<boolean> {
  const app = ctx.app;
  const doc = ctx.doc;
  if (e.type === 'text') {
    const minWidth = textWidth(e.text, e.height, e.font, e.widthFactor ?? 1);
    const ed = new InlineEditor(app, { p: e.p, height: e.height, rot: e.rot, align: e.align, valign: e.valign, font: e.font, widthFactor: e.widthFactor, color: cssColor(app, e), minWidth, opaque: true }, 'line', e.text);
    try {
      const r = await readEditor(ctx, ed, 'Edit text (Enter to accept, Esc to cancel)');
      if (r.kind !== 'text' || r.value === e.text) return false;
      const cur = doc.get(e.id);
      if (!cur) return false;
      if (r.value.trim() === '') {
        doc.tx('Edit text', () => doc.remove(e.id));
        ctx.print('Empty text: object erased.');
      } else doc.tx('Edit text', () => doc.update({ ...(cur as TextEnt), text: r.value }));
      return true;
    } finally {
      ed.destroy();
    }
  }
  if (e.type === 'mtext') {
    const ed = new InlineEditor(app, { p: e.p, height: e.height, rot: e.rot, width: e.width, attach: e.attach, font: e.font, color: cssColor(app, e), opaque: true }, 'block', e.text);
    try {
      const r = await readEditor(ctx, ed, 'Edit text (Ctrl+Enter or click outside to accept, Esc to cancel)', { clickAway: true });
      const v = r.kind === 'text' ? r.value.replace(/\s+$/, '') : e.text;
      if (v === e.text) return false;
      const cur = doc.get(e.id);
      if (!cur) return false;
      if (!v.trim()) {
        doc.tx('Edit text', () => doc.remove(e.id));
        ctx.print('Empty text: object erased.');
      } else doc.tx('Edit text', () => doc.update({ ...(cur as MTextEnt), text: v }));
      return true;
    } finally {
      ed.destroy();
    }
  }
  if (e.type === 'dimension') {
    const tp = dimTextPrim(app, e);
    const measured = fmt(dimMeasurement(e.kind, e.p1, e.p2), 2);
    const value = e.text ?? measured;
    const spec = tp
      ? { p: tp.p, height: tp.h, rot: tp.rot, align: tp.align, valign: tp.valign }
      : { p: e.pos, height: textHeightDefault(doc), rot: 0, align: 'center' as const, valign: 'bottom' as const };
    const minWidth = tp ? textWidth(tp.text, tp.h) : 0;
    const ed = new InlineEditor(app, { ...spec, color: cssColor(app, e), minWidth, opaque: true }, 'line', value);
    try {
      const r = await readEditor(ctx, ed, `Edit dimension text (<> = measured value ${measured}; empty = measured)`);
      if (r.kind !== 'text') return false;
      const v = r.value.trim();
      const next = v === '' || v === '<>' || v === measured ? undefined : r.value;
      if (next === e.text) return false;
      const cur = doc.get(e.id) as DimensionEnt | undefined;
      if (!cur) return false;
      const upd: DimensionEnt = { ...cur };
      if (next === undefined) delete upd.text;
      else upd.text = next;
      doc.tx('Edit dimension text', () => doc.update(upd));
      return true;
    } finally {
      ed.destroy();
    }
  }
  return false;
}

async function cmdTextedit(ctx: CommandContext) {
  const doc = ctx.doc;
  const direct = directEdit;
  directEdit = null;
  if (direct) {
    const e = doc.get(direct);
    if (e) await editAnnotation(ctx, e);
    return;
  }
  const history: Entity[] = [];
  for (;;) {
    const r = await ctx.getEntity({ prompt: 'Select an annotation object', filter: isAnnotation, options: ['Undo'], allowEnter: true });
    if (r.kind === 'enter') return;
    if (r.kind === 'keyword') {
      const prev = history.pop();
      if (!prev) {
        ctx.print('Nothing to undo.');
        continue;
      }
      doc.tx('Undo text edit', () => (doc.get(prev.id) ? doc.update(prev) : doc.add(prev)));
      continue;
    }
    const before = doc.get(r.entity.id);
    if (!before) continue;
    if (await editAnnotation(ctx, before)) history.push(before);
  }
}

/** Double-click handler: edit text, mtext and dimension text in place. */
export function annotationEditor(e: Entity, app: App): boolean {
  if (!isAnnotation(e)) return false;
  directEdit = e.id;
  app.clearSelection();
  void app.run('TEXTEDIT');
  return true;
}

// ------------------------------------------------------------------ SCALETEXT / JUSTIFYTEXT

const BASE_OPTIONS = ['Existing', 'Left', 'Center', 'Middle', 'Right', 'TL', 'TC', 'TR', 'ML', 'MC', 'MR', 'BL', 'BC', 'BR'];

async function cmdScaletext(ctx: CommandContext) {
  const doc = ctx.doc;
  const ids = await ctx.getSelection({ prompt: 'Select text objects to scale', filter: (e) => e.type === 'text' || e.type === 'mtext' });
  if (!ids.length) {
    ctx.print('Nothing selected.');
    return;
  }
  const base = await ctx.getKeyword('Enter a base point option for scaling', BASE_OPTIONS, 'Existing');
  const first = doc.get(ids[0]) as TextEnt | MTextEnt;
  const r = await ctx.getNumber({ prompt: 'Specify new model height', options: ['Match object', 'Scale factor'], default: Number(fmtNum(first.height)) });
  let heightFor: (e: TextEnt | MTextEnt) => number;
  if (r === ('Match object' as any)) {
    const m = await ctx.getEntity({ prompt: 'Select a text object with the desired height', filter: (e) => e.type === 'text' || e.type === 'mtext' });
    if (m.kind !== 'entity') return;
    const h = (m.entity as TextEnt).height;
    heightFor = () => h;
  } else if (r === ('Scale factor' as any)) {
    const f = await ctx.getNumber({ prompt: 'Specify scale factor', default: 1 });
    if (typeof f !== 'number' || !(f > 0)) return;
    heightFor = (e) => e.height * f;
  } else {
    if (typeof r !== 'number' || !(r > 0)) {
      ctx.print('Requires a positive height.');
      return;
    }
    heightFor = () => r;
  }
  doc.tx('Scale text', () => {
    for (const id of ids) {
      const e = doc.get(id);
      if (!e || (e.type !== 'text' && e.type !== 'mtext')) continue;
      doc.update(scaleTextEntity(e, heightFor(e), base === 'Existing' ? null : base));
    }
  });
  ctx.print(`${ids.length} object(s) changed.`);
}

async function cmdJustifytext(ctx: CommandContext) {
  const doc = ctx.doc;
  const ids = await ctx.getSelection({ prompt: 'Select text objects', filter: (e) => e.type === 'text' || e.type === 'mtext' });
  if (!ids.length) {
    ctx.print('Nothing selected.');
    return;
  }
  const first = doc.get(ids[0]);
  const cur = first?.type === 'text' ? alignToJustify(first.align, first.valign) : first?.type === 'mtext' ? attachToJustify(first.attach) : 'Left';
  const kw = await ctx.getKeyword(`Enter a justification option [${JUSTIFY_OPTIONS.join('/')}]`, JUSTIFY_OPTIONS, cur);
  if (!kw) return;
  doc.tx('Justify text', () => {
    for (const id of ids) {
      const e = doc.get(id);
      if (!e) continue;
      if (e.type === 'text') {
        const { align, valign } = justifyToAlign(kw);
        doc.update(realignText(e, align, valign));
      } else if (e.type === 'mtext') {
        // baseline justifications map to the top row for paragraph text
        const k = kw === 'Left' ? 'TL' : kw === 'Center' ? 'TC' : kw === 'Right' ? 'TR' : kw === 'Middle' ? 'MC' : kw;
        doc.update(realignMText(e, justifyToAttach(k)));
      }
    }
  });
  ctx.print(`${ids.length} object(s) justified ${kw}.`);
}

export const TEXT_COMMANDS: CommandDef[] = [
  { name: 'WRITE', label: 'Write', icon: DRAW_ICONS.text, description: 'Click a spot and type. Enter finishes, Shift+Enter starts a new line.', repeatable: false, run: cmdWrite },
  {
    name: 'TEXT',
    aliases: ['DTEXT', 'DT'],
    label: 'Text',
    icon: DRAW_ICONS.text,
    description: 'Single-line text typed directly on the drawing. Enter starts a new line, Enter on an empty line finishes, click elsewhere to move. Option: Justify.',
    run: cmdDtext,
  },
  {
    name: 'MTEXT',
    aliases: ['T', 'MT'],
    label: 'Multiline Text',
    icon: DRAW_ICONS.mtext,
    description: 'Paragraph text in a box (two corners set the wrap width). Ctrl+Enter or click outside to finish. Options: Height, Justify, Rotation, Width.',
    run: cmdMtext,
  },
  {
    name: 'TEXTEDIT',
    aliases: ['DDEDIT', 'ED'],
    label: 'Edit Text',
    icon: DRAW_ICONS.textedit,
    description: 'Edit text, multiline text or dimension text in place (also: double-click).',
    run: cmdTextedit,
  },
  { name: 'SCALETEXT', label: 'Scale Text', icon: DRAW_ICONS.scaletext, description: 'Change the height of text objects, keeping a base point fixed.', run: cmdScaletext },
  { name: 'JUSTIFYTEXT', label: 'Justify Text', icon: DRAW_ICONS.justifytext, description: 'Change the justification of text objects without moving them.', run: cmdJustifytext },
];
