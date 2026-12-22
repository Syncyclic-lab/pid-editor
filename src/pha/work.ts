// Working marks of PHA Prep: checkboxes that are ticked off as the work goes on, and notes to
// oneself. They are saved with the drawing, but they are not part of it: exports leave them out
// unless asked (isWorkMark in io/pdf/layout.ts, work-marks.ts for whole drawings).

import type { App } from '../app/app';
import type { CommandDef } from '../app/commands';
import { scaleAbout } from '../app/box-grips';
import type { Drawing } from '../core/document';
import { type Vec2, dist, sub } from '../core/geom';
import type { Entity, HatchEnt, MTextEnt, NewEntity, PolylineEnt } from '../core/types';
import { mtextBox } from '../features/draw/geometry';
import type { Scene } from '../render/scene';
import { type PhaCtx, WORK_LAYER, bboxOfPts, ensureLayer, groupEntities, isCheck, isMemo, isWorkMark, newGroupId, paper, rectPts } from './context';
import { PHA_ICONS } from './icons';
import { noteCorners, scaleNote } from './note';
import { drawingSize } from './symbol-picker';
import { preview, typeNote } from './tools';

const OPEN = { line: '#b45309', fill: '#fffbeb' };
const DONE = { line: '#15803d', fill: '#dcfce7' };
// (paler than 60 levels between channels, or the light theme darkens it like a CAD color: inkOnPaper)
const MEMO = { line: '#ca8a04', fill: '#fef9c3', text: '#422006' };

type Data = Record<string, string>;
const isBox = (e: Entity): e is PolylineEnt => e.type === 'polyline' && e.closed;
export const isMemoText = (e: Entity): e is MTextEnt => isMemo(e) && e.type === 'mtext';
export const isDone = (e: Entity) => e.data?.['pha.done'] === '1';

const markData = (kind: 'check' | 'memo'): Data => ({ 'pha.id': newGroupId('w'), 'pha.kind': kind, 'pha.at': new Date().toISOString() });

/** The mark that covers p. It comes before a highlight or pipe it was put on. */
export function workMarkAt(scene: Scene, p: Vec2): Entity | null {
  let top: Entity | null = null;
  for (const e of scene.near(p, 0)) if (isWorkMark(e) && (!top || (e.z ?? 0) > (top.z ?? 0))) top = e;
  return top;
}

// ------------------------------------------------------------------ checkboxes

function tick(box: Vec2[], data: Data): NewEntity {
  const b = bboxOfPts(box);
  const s = b.maxX - b.minX;
  const at = (x: number, y: number): Vec2 => ({ x: b.minX + x * s, y: b.minY + y * s });
  return { type: 'polyline', layer: WORK_LAYER, color: DONE.line, pts: [at(0.2, 0.52), at(0.42, 0.26), at(0.82, 0.78)], closed: false, width: 0.13 * s, data } as NewEntity;
}

/** An open checkbox centered on c. */
export function checkbox(c: Vec2, size: number, data: Data = markData('check')): NewEntity[] {
  const r = size / 2;
  const pts = rectPts({ x: c.x - r, y: c.y - r }, { x: c.x + r, y: c.y + r });
  return [
    { type: 'hatch', layer: WORK_LAYER, color: OPEN.fill, loops: [pts], pattern: 'SOLID', opacity: 0.9, data } as NewEntity,
    { type: 'polyline', layer: WORK_LAYER, color: OPEN.line, pts, closed: true, width: 0.09 * size, data } as NewEntity,
  ];
}

/** Tick a checkbox, or take the tick away (one undo step). */
export function toggleCheck(doc: Drawing, id: string) {
  const parts = groupEntities(doc, 'pha.id', id);
  const box = parts.find(isBox);
  if (!box) return;
  const done = !isDone(box);
  const look = done ? DONE : OPEN;
  const { 'pha.done': _was, ...rest } = box.data!;
  const data: Data = done ? { ...rest, 'pha.done': '1' } : rest;
  doc.tx(done ? 'Tick checkbox' : 'Untick checkbox', () => {
    for (const e of parts) {
      if (e.type === 'hatch') doc.update({ ...e, color: look.fill, data });
      else if (isBox(e)) doc.update({ ...e, color: look.line, data });
      else doc.remove(e.id);
    }
    if (done) doc.add(tick(box.pts, data));
  });
}

// ------------------------------------------------------------------ notes

/** The parts of a note around its text, or `parts` with that text in it. */
export function withMemoText(parts: Entity[], text: MTextEnt): Entity[] {
  const pts = noteCorners(text);
  return parts.map((e) => (e.type === 'hatch' ? ({ ...e, loops: [pts] } as HatchEnt) : e.type === 'polyline' ? { ...e, pts } : text));
}

export function memo(text: Omit<NewEntity & MTextEnt, 'id' | 'layer' | 'type' | 'data' | 'color'>, unit: number, data: Data = markData('memo')): NewEntity[] {
  const t = { ...text, type: 'mtext', layer: WORK_LAYER, color: MEMO.text, data } as NewEntity;
  const pts = noteCorners(t as MTextEnt);
  return [
    { type: 'hatch', layer: WORK_LAYER, color: MEMO.fill, loops: [pts], pattern: 'SOLID', opacity: 0.92, data } as NewEntity,
    { type: 'polyline', layer: WORK_LAYER, color: MEMO.line, pts, closed: true, width: 0.25 * unit, data } as NewEntity,
    t,
  ];
}

// ------------------------------------------------------------------ handles

/** Corners to resize by; the rest of a mark has no handles of its own. */
export function workGrips(e: Entity): Vec2[] {
  if (isMemoText(e)) return noteCorners(e);
  return isCheck(e) && isBox(e) ? e.pts : [];
}

/** Every part of a mark after corner `index` of e was dragged to p. */
export function moveWorkGrip(parts: Entity[], e: Entity, index: number, p: Vec2, unit: number): Entity[] {
  if (isMemoText(e)) return withMemoText(parts, scaleNote(e, index, p, 0.5 * unit) as MTextEnt);
  const pts = workGrips(e);
  const fixed = pts[(index + 2) % 4];
  const diag = sub(pts[index], fixed);
  const to = sub(p, fixed);
  const size = dist(pts[0], pts[1]);
  const k = Math.max(unit / size, (to.x * diag.x + to.y * diag.y) / (diag.x ** 2 + diag.y ** 2));
  return parts.map((x) => {
    const s = scaleAbout(x, fixed, k);
    return s.type === 'polyline' && x.type === 'polyline' ? { ...s, width: (x.width ?? 0) * k } : s;
  });
}

// ------------------------------------------------------------------ commands

let memoToEdit: string | null = null;

/** Double-click on a working note: change its words in place. */
export function memoEditor(e: Entity, app: App): boolean {
  if (!isMemo(e)) return false;
  memoToEdit = e.data!['pha.id'];
  app.clearSelection();
  void app.run('WORKNOTEEDIT');
  return true;
}

export function workCommands(c: PhaCtx): CommandDef[] {
  const doc = () => c.app.doc;
  /** The mark of this kind used last on the sheet: the next one gets its size. */
  const last = <T extends Entity>(is: (e: Entity) => e is T): T | undefined => {
    let l: T | undefined;
    for (const e of doc().entities.values()) if (is(e) && (!l || e.data!['pha.at'] >= l.data!['pha.at'])) l = e;
    return l;
  };
  const scale = () => paper(doc(), Math.min(1, drawingSize(c.app)));
  const checkSize = () => {
    const l = last((e): e is PolylineEnt => isCheck(e) && isBox(e));
    return l ? dist(l.pts[0], l.pts[1]) : 5 * scale();
  };
  const add = (label: string, ents: NewEntity[]) =>
    doc().tx(label, () => {
      ensureLayer(doc(), WORK_LAYER);
      for (const e of ents) doc().add(e);
    });
  const say = { color: MEMO.line, placeholder: 'Type the note' };

  return [
    {
      name: 'WORKCHECK',
      label: 'Checkbox',
      icon: PHA_ICONS.check,
      description: 'Place working checkboxes. Click a checkbox to tick it, now or later. They are not printed or exported.',
      repeatable: false,
      run: async (ctx) => {
        const size = checkSize();
        const r = await ctx.getPoint({ prompt: 'Checkbox location', allowEnter: false, noSnap: true, preview: (p) => (workMarkAt(c.app.scene, p) ? [] : checkbox(p, size, {}).map(preview)) });
        if (r.kind !== 'point') return;
        const at = workMarkAt(c.app.scene, r.p);
        if (!at) add('Checkbox', checkbox(r.p, size));
        else if (isCheck(at)) toggleCheck(ctx.doc, at.data!['pha.id']);
      },
    },
    {
      name: 'WORKNOTE',
      label: 'Working note',
      icon: PHA_ICONS.memo,
      description: 'Place a working note and type it there. Double-click a note to change it. They are not printed or exported.',
      repeatable: false,
      run: async (ctx) => {
        const r = await ctx.getPoint({ prompt: 'Working note location', allowEnter: false, noSnap: true });
        if (r.kind !== 'point') return;
        const at = workMarkAt(c.app.scene, r.p);
        if (at && isMemo(at)) return editMemo(ctx, at.data!['pha.id']);
        const place = { p: r.p, height: last(isMemoText)?.height ?? 3 * scale(), rot: 0, width: 0, attach: 1 };
        const text = await typeNote(ctx, place, '', [], say);
        if (text) add('Working note', memo({ ...place, text }, paper(ctx.doc, 1)));
      },
    },
    {
      name: 'WORKNOTEEDIT',
      label: 'Edit working note',
      icon: PHA_ICONS.memo,
      description: 'Change the text of a working note (or double-click it).',
      repeatable: false,
      run: async (ctx) => {
        let id = memoToEdit ?? c.app.selectedEntities().find(isMemo)?.data!['pha.id'];
        memoToEdit = null;
        if (!id) {
          const r = await ctx.getEntity({ prompt: 'Pick a working note', filter: isMemo });
          if (r.kind !== 'entity') return;
          id = r.entity.data!['pha.id'];
        }
        await editMemo(ctx, id!);
      },
    },
  ];

  async function editMemo(ctx: Parameters<CommandDef['run']>[0], id: string) {
    const parts = groupEntities(ctx.doc, 'pha.id', id);
    const old = parts.find(isMemoText);
    if (!old) return;
    const text = await typeNote(ctx, { ...old, minWidth: mtextBox(old).w }, old.text, [], say);
    if (text === old.text) return;
    ctx.doc.tx('Edit working note', () => {
      if (text) for (const e of withMemoText(parts, { ...old, text })) ctx.doc.update(e);
      else for (const e of parts) ctx.doc.remove(e.id);
    });
    if (!text) ctx.print('Empty text: note erased.');
  }
}
