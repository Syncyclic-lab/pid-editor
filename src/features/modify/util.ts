// Shared helpers for the modify commands: selection, previews, step journal (in-command
// Undo), cutting-edge lookup and Shift tracking.

import type { App } from '../../app/app';
import type { CommandContext, NumberOpts } from '../../app/commands';
import type { Curve } from '../../core/entity-utils';
import { type BBox, type Mat, type Vec2, bboxEmpty, bboxExpand, bboxIsEmpty, bboxUnion, matTranslate } from '../../core/geom';
import type { Entity, NewEntity } from '../../core/types';
import { transformAny } from './geo/explode';
import { entityCurves } from './geo/curves';

// ------------------------------------------------------------------ shift tracking

let shift = false;
let shiftInstalled = false;

/** True while Shift is held (tracked from keyboard and pointer events). */
export function shiftHeld(): boolean {
  return shift;
}

export function installShiftTracking() {
  if (shiftInstalled || typeof window === 'undefined') return;
  shiftInstalled = true;
  const upd = (e: KeyboardEvent | PointerEvent | MouseEvent) => (shift = e.shiftKey);
  window.addEventListener('keydown', upd, true);
  window.addEventListener('keyup', upd, true);
  window.addEventListener('pointerdown', upd, true);
  window.addEventListener('pointermove', upd, true);
  window.addEventListener('blur', () => (shift = false));
}

// ------------------------------------------------------------------ previews

const MAX_PREVIEW = 1500;

/** Give transient preview entities unique ids. */
export function pv<T extends Entity | NewEntity>(list: T[], tag = 'm'): Entity[] {
  return list.slice(0, MAX_PREVIEW).map((e, i) => ({ ...(e as any), id: `_pv${tag}${i}` }) as Entity);
}

/** Transformed copies for previews. */
export function previewXform(ents: Entity[], m: Mat): Entity[] {
  return pv(ents.slice(0, MAX_PREVIEW).map((e) => transformAny(e, m)));
}

export function previewMove(ents: Entity[], d: Vec2): Entity[] {
  return previewXform(ents, matTranslate(d.x, d.y));
}

/** Set the overlay preview directly (for requests that have no preview callback). */
export function setPreview(app: App, ents: Entity[]) {
  app.renderer.overlay.preview = ents;
  app.renderer.requestOverlay();
}

/** Live preview driven by cursor movement during any request kind (number, entity, string). */
export async function withCursorPreview<T>(app: App, fn: (p: Vec2) => Entity[], run: () => Promise<T>): Promise<T> {
  const off = app.on('cursor', (p: Vec2) => {
    if (!app.input.pending) return;
    try {
      app.renderer.overlay.preview = fn(p);
    } catch (err) {
      console.warn(err);
      app.renderer.overlay.preview = [];
    }
  });
  try {
    return await run();
  } finally {
    off();
    app.renderer.overlay.preview = [];
    app.renderer.requestOverlay();
  }
}

/** Number input with optional live preview. Returns a number, a keyword or null (Enter, no default). */
export async function askNumber(ctx: CommandContext, opts: NumberOpts, preview?: (p: Vec2) => Entity[]): Promise<number | string | null> {
  const run = () => ctx.getNumber(opts) as Promise<number | string | null>;
  if (!preview) return run();
  return withCursorPreview(ctx.app, preview, run);
}

/** A temporary rubber-band line for previews. */
export function rubber(a: Vec2, b: Vec2, tag = 'r'): Entity {
  return { id: '_pvrb' + tag, type: 'line', layer: '0', p1: a, p2: b, color: '#8a94a6' } as Entity;
}

/** A temporary closed outline (window / polygon) for previews. */
export function outline(pts: Vec2[], color = '#4f8cff'): Entity {
  return { id: '_pvbox', type: 'polyline', layer: '0', pts, closed: true, color } as Entity;
}

// ------------------------------------------------------------------ selection

export async function selectObjects(ctx: CommandContext, prompt = 'Select objects', filter?: (e: Entity) => boolean): Promise<Entity[]> {
  const ids = await ctx.getSelection({ prompt, filter });
  const ents = ids.map((id) => ctx.doc.get(id)).filter((e): e is Entity => !!e && (!filter || filter(e)));
  if (!ents.length) ctx.print('No objects selected.');
  return ents;
}

export function pickTol(app: App): number {
  return app.view.px(app.renderer.pickbox + 1);
}

/** Entity under a world point (respecting layer lock / visibility). */
export function entityAt(app: App, p: Vec2, filter?: (e: Entity) => boolean): Entity | null {
  return app.scene.hitTest(p, pickTol(app), filter);
}

export function bboxOfEntities(app: App, ents: Entity[]): BBox {
  let b = bboxEmpty();
  for (const e of ents) {
    const eb = app.scene.bbox(e);
    if (!bboxIsEmpty(eb)) b = bboxUnion(b, eb);
  }
  return b;
}

// ------------------------------------------------------------------ cutting edges

/** Cutting / boundary curves near an entity (Quick mode: every visible object). */
export function edgesNear(app: App, e: Entity, region?: BBox): Curve[] {
  const b0 = region ?? app.scene.bbox(e);
  if (bboxIsEmpty(b0)) return [];
  const b = bboxExpand(b0, Math.max(1e-6, (b0.maxX - b0.minX + b0.maxY - b0.minY) * 1e-6));
  const out: Curve[] = [];
  for (const id of app.scene.query(b)) {
    if (id === e.id) continue;
    const o = app.doc.get(id);
    if (!o) continue;
    for (const c of entityCurves(app.doc, o)) out.push(c);
  }
  return out;
}

/** Curves of a fixed edge set (Standard mode), excluding the target itself. */
export function edgesFrom(app: App, ids: string[], exclude: string): Curve[] {
  const out: Curve[] = [];
  for (const id of ids) {
    if (id === exclude) continue;
    const o = app.doc.get(id);
    if (!o) continue;
    for (const c of entityCurves(app.doc, o)) out.push(c);
  }
  return out;
}

// ------------------------------------------------------------------ journal (in-command Undo)

interface Change {
  id: string;
  before: Entity | null;
}

/**
 * Records document edits per step so a command can offer its own "Undo" option
 * (doc.undo() cannot be used while the command's undo group is open).
 */
export class Journal {
  private steps: Change[][] = [];
  private cur: Change[] | null = null;

  constructor(private app: App) {}

  get size() {
    return this.steps.length;
  }

  /** Run fn as one undoable step (one doc transaction). */
  step<T>(label: string, fn: () => T): T {
    this.cur = [];
    try {
      return this.app.doc.tx(label, fn);
    } finally {
      if (this.cur.length) this.steps.push(this.cur);
      this.cur = null;
    }
  }

  add(e: NewEntity): Entity {
    const r = this.app.doc.add(e);
    this.cur?.push({ id: r.id, before: null });
    return r;
  }

  remove(id: string) {
    const cur = this.app.doc.get(id);
    if (!cur) return;
    this.cur?.push({ id, before: cur });
    this.app.doc.remove(id);
  }

  update(e: Entity) {
    const cur = this.app.doc.get(e.id);
    if (!cur) return;
    this.cur?.push({ id: e.id, before: cur });
    this.app.doc.update(e);
  }

  /** Revert the last step. Returns false when there is nothing to undo. */
  undo(): boolean {
    const st = this.steps.pop();
    if (!st) return false;
    const doc = this.app.doc;
    doc.tx('Undo', () => {
      for (let i = st.length - 1; i >= 0; i--) {
        const c = st[i];
        if (c.before === null) doc.remove(c.id);
        else if (doc.get(c.id)) doc.update(c.before);
        else doc.add(c.before);
      }
    });
    return true;
  }
}

// ------------------------------------------------------------------ misc

/** Properties copied to entities created from a source object. */
export function propsOf(e: Entity): Partial<Entity> {
  const o: any = { layer: e.layer };
  for (const k of ['color', 'linetype', 'lineweight', 'ltscale']) if ((e as any)[k] !== undefined) o[k] = (e as any)[k];
  return o;
}

export const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Ask Yes/No (returns boolean). */
export async function askYesNo(ctx: CommandContext, prompt: string, def: boolean): Promise<boolean> {
  const r = await ctx.getKeyword(prompt, ['Yes', 'No'], def ? 'Yes' : 'No');
  return r === 'Yes';
}
