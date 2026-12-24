// Pointer / keyboard input. Routes events either to the pending command
// request (point, selection, entity, text, number) or to idle selection mode.

import { type BBox, type Vec2, angleOf, bboxContainsPt, bboxExpand, bboxFrom2, deg, dist, polar, rad } from '../core/geom';
import type { Entity } from '../core/types';
import type { Grip } from '../render/renderer';
import type { App } from './app';
import {
  CancelError,
  type EntityOpts,
  type NumberOpts,
  type PointOpts,
  type SelectOpts,
  type StringOpts,
  type StrokeOpts,
  matchKeyword,
} from './commands';
import { steady } from './drag-move';
import { PalmGuard } from './palm';
import type { SnapResult } from './snap';
import { WheelReader } from './wheel';

export type Req =
  | { kind: 'point'; opts: PointOpts }
  | { kind: 'stroke'; opts: StrokeOpts }
  | { kind: 'select'; opts: SelectOpts }
  | { kind: 'entity'; opts: EntityOpts }
  | { kind: 'string'; opts: StringOpts }
  | { kind: 'number'; opts: NumberOpts };

/** One finger or pencil, or the mouse on something it can drag, that is down and has not done anything yet. */
interface Press {
  sp: Vec2;
  /** What it does when it moves. 'aim' places a point where it is released. */
  mode: 'aim' | 'stroke' | 'pan' | 'grip' | 'grab' | 'window';
  moved?: boolean;
  grip?: Grip | null;
  grab?: Entity | null;
  /** Where it is now, while it aims. */
  at?: Vec2;
}

interface Pending {
  req: Req;
  resolve: (v: any) => void;
  reject: (e: any) => void;
  picked: Set<string>;
  removeMode?: boolean;
  firstPt?: Vec2;
}

const NUM = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?`;
const RE_XY = new RegExp(`^(@)?\\s*(${NUM})\\s*[,;]\\s*(${NUM})$`);
const RE_POLAR = new RegExp(`^(@)?\\s*(${NUM})\\s*<\\s*(${NUM})$`);
const RE_NUM = new RegExp(`^(${NUM})$`);

export class InputManager {
  pending: Pending | null = null;
  cursorScreen: Vec2 | null = null;
  cursorWorld: Vec2 = { x: 0, y: 0 };
  lastSnap: SnapResult | null = null;
  /** Last point entered (for '@' when the request has no base). */
  lastPoint: Vec2 | null = null;
  excludeFromSnap = new Set<string>();

  /** Where the mouse went down for the last point, until it is released. */
  private cornerDown: Vec2 | null = null;
  private win: { start: Vec2; startScreen: Vec2; shift: boolean; moved: boolean; hit: Entity | null } | null = null;
  private press: Press | null = null;
  private stroke: Vec2[] | null = null;
  private move: { hit: Entity; start: Vec2; next: Entity[] | null } | null = null;
  private touches = new Map<number, Vec2>();
  private pinch: { d: number; c: Vec2 } | null = null;
  private lastTap: { t: number; sp: Vec2 } | null = null;
  private wheel = new WheelReader();
  /** What the drawing was last touched with. */
  pointer: 'mouse' | 'pen' | 'touch' = 'mouse';
  /** The pen since it came down: a tap, or held still for the menu. */
  private pen: { sp: Vec2; moved: boolean; held: boolean } | null = null;
  /** The last moves of a finger that slides the sheet, and the sheet gliding on after it. */
  private slid: { t: number; dx: number; dy: number }[] = [];
  private glide = 0;
  /** The space bar is down: the mouse moves the sheet. */
  private spaceHeld = false;
  private spacePanned = false;
  private pan: { x: number; y: number } | null = null;
  private lastMiddleDown = 0;
  private el: HTMLElement | null = null;
  private rect: DOMRect | null = null;

  constructor(private app: App) {}

  // ------------------------------------------------------------ requests
  request(req: Req): Promise<any> {
    if (this.pending) {
      const p = this.pending;
      this.pending = null;
      p.reject(new CancelError());
    }
    return new Promise((resolve, reject) => {
      this.pending = { req, resolve, reject, picked: new Set() };
      this.excludeFromSnap = new Set(req.kind === 'point' ? req.opts.excludeSnap ?? [] : []);
      this.updatePrompt();
      this.updateCursorMode();
      this.refreshHover();
    });
  }

  private settle(value: any) {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    if (this.app.active) this.app.active.answered = true;
    const o = this.app.renderer.overlay;
    o.preview = [];
    o.rubber = null;
    o.tracking = null;
    o.snap = null;
    o.tooltip = null;
    o.box = null;
    this.win = null;
    this.excludeFromSnap.clear();
    if (p.picked.size) {
      for (const id of p.picked) o.highlight.delete(id);
      this.app.renderer.invalidateSelection();
    }
    this.app.setPrompt(null);
    this.updateCursorMode();
    this.app.renderer.requestOverlay();
    p.resolve(value);
  }

  cancelPending() {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    const o = this.app.renderer.overlay;
    o.preview = [];
    o.rubber = null;
    o.tracking = null;
    o.snap = null;
    o.tooltip = null;
    o.box = null;
    this.win = null;
    if (p.picked.size) {
      for (const id of p.picked) o.highlight.delete(id);
      this.app.renderer.invalidateSelection();
    }
    this.excludeFromSnap.clear();
    this.app.setPrompt(null);
    this.updateCursorMode();
    this.app.renderer.requestOverlay();
    p.reject(new CancelError());
  }

  updatePrompt() {
    const p = this.pending;
    if (!p) {
      this.app.setPrompt(null);
      return;
    }
    const r = p.req;
    let text = '';
    let options: string[] = [];
    let def: string | undefined;
    switch (r.kind) {
      case 'point':
        text = r.opts.prompt;
        options = r.opts.options ?? [];
        break;
      case 'stroke':
        text = r.opts.prompt;
        options = r.opts.options ?? [];
        break;
      case 'select':
        text = p.picked.size ? `${r.opts.prompt ?? 'Select objects'} (${p.picked.size} found)` : r.opts.prompt ?? 'Select objects';
        options = r.opts.options ?? [];
        break;
      case 'entity':
        text = r.opts.prompt;
        options = r.opts.options ?? [];
        break;
      case 'string':
        text = r.opts.prompt;
        options = r.opts.options ?? [];
        def = r.opts.default;
        break;
      case 'number':
        text = p.firstPt ? 'Specify second point' : r.opts.prompt;
        options = r.opts.options ?? [];
        def = r.opts.default !== undefined ? String(r.opts.default) : undefined;
        break;
    }
    // which answers make sense: Done, a typed value
    const done = r.kind === 'point' ? r.opts.allowEnter !== false : r.kind === 'select' ? !r.opts.single : r.kind === 'entity' ? !!r.opts.allowEnter : r.kind === 'stroke';
    const typed = r.kind === 'number' ? 'number' : r.kind === 'string' ? (r.opts.quiet || r.opts.options?.length ? undefined : 'text') : undefined;
    this.app.setPrompt({ text, options, def, kind: r.kind, done, typed, base: !!this.currentBase(), count: p.picked.size });
  }

  get spaceDown(): boolean {
    return this.spaceHeld;
  }

  /** Space bar down / up. Returns whether the sheet was moved with it. */
  holdSpace(on: boolean): boolean {
    if (on && !this.spaceHeld) this.spacePanned = false;
    this.spaceHeld = on;
    this.updateCursorMode();
    return this.spacePanned;
  }

  /** The pointer over the drawing says what a press would do. */
  private paintCursor() {
    if (!this.el) return;
    const o = this.app.renderer.overlay;
    const c = this.pan ? 'grabbing' : this.app.panMode || this.spaceHeld ? 'grab' : this.move ? 'move' : o.cursorMode === 'point' ? 'none' : o.hotGrip ? o.hotGrip.cursor ?? 'move' : this.hoverGrab ? 'move' : o.cursorMode === 'pick' || o.hover ? 'pointer' : 'default';
    if (this.el.style.cursor !== c) this.el.style.cursor = c;
  }
  private hoverGrab = false;

  updateCursorMode() {
    const o = this.app.renderer.overlay;
    const p = this.pending;
    if (!p) o.cursorMode = 'select';
    else if (p.req.kind === 'point' || p.req.kind === 'number' || p.req.kind === 'stroke') o.cursorMode = 'point';
    else o.cursorMode = p.req.kind === 'string' ? 'select' : 'pick';
    this.paintCursor();
    this.app.renderer.requestOverlay();
  }

  /** Base point of the current point/number request. */
  private currentBase(): Vec2 | null {
    const p = this.pending;
    if (!p) return null;
    if (p.req.kind === 'point') return p.req.opts.base ?? null;
    if (p.req.kind === 'number') return p.firstPt ?? p.req.opts.base ?? null;
    return null;
  }

  private wantsSnap(): boolean {
    const p = this.pending;
    return !!p && (p.req.kind === 'point' || p.req.kind === 'number');
  }

  // ------------------------------------------------------------ typed input
  /** Handle text submitted from the command line. Returns true if consumed. */
  submitText(raw: string): boolean {
    const text = raw.trim();
    const p = this.pending;
    const app = this.app;
    if (!p) {
      if (!text) {
        if (app.lastCommand) app.run(app.lastCommand);
        return true;
      }
      if (text.startsWith('(')) {
        app.message('Expressions are not supported.');
        return true;
      }
      app.run(text);
      return true;
    }
    const r = p.req;
    switch (r.kind) {
      case 'point': {
        if (!text) {
          if (r.opts.allowEnter !== false) this.settle({ kind: 'enter' });
          return true;
        }
        const kw = matchKeyword(text, r.opts.options);
        if (kw) {
          this.settle({ kind: 'keyword', value: kw });
          return true;
        }
        const pt = this.parsePoint(text, r.opts.base ?? this.lastPoint);
        if (pt) {
          this.lastPoint = pt;
          this.settle({ kind: 'point', p: pt });
        } else app.message(`Invalid point or option: "${text}"`, 'warn');
        return true;
      }
      case 'stroke': {
        if (!text) this.settle({ kind: 'enter' });
        else {
          const kw = matchKeyword(text, r.opts.options);
          if (kw) this.settle({ kind: 'keyword', value: kw });
        }
        return true;
      }
      case 'select': {
        if (!text) {
          this.settle([...p.picked]);
          return true;
        }
        const kw = matchKeyword(text, ['ALL', 'Last', 'Previous', 'Remove', 'Add', ...(r.opts.options ?? [])]);
        if (kw === 'ALL') {
          for (const e of app.doc.entities.values()) if (app.scene.isSelectable(e) && (!r.opts.filter || r.opts.filter(e))) p.picked.add(e.id);
          this.syncPickedHighlight();
        } else if (kw === 'Previous') {
          for (const id of app.pickable(app.previousSelection)) p.picked.add(id);
          this.syncPickedHighlight();
        } else if (kw === 'Last') {
          const last = app.doc.sorted().filter((e) => app.scene.isSelectable(e)).at(-1);
          if (last) for (const id of app.pickable([last.id])) p.picked.add(id);
          this.syncPickedHighlight();
        } else if (kw === 'Remove') {
          p.removeMode = true;
          app.message('Remove objects mode (type Add to switch back).');
        } else if (kw === 'Add') {
          p.removeMode = false;
          app.message('Add objects mode.');
        } else if (kw && r.opts.options?.includes(kw)) {
          r.opts.onOption?.(kw);
          this.settle([...p.picked]);
        } else app.message(`Unknown option "${text}"`, 'warn');
        return true;
      }
      case 'entity': {
        if (!text) {
          if (r.opts.allowEnter) this.settle({ kind: 'enter' });
          return true;
        }
        const kw = matchKeyword(text, r.opts.options);
        if (kw) this.settle({ kind: 'keyword', value: kw });
        else app.message(`Invalid option "${text}"`, 'warn');
        return true;
      }
      case 'string': {
        this.settle(raw === '' && r.opts.default !== undefined ? r.opts.default : r.opts.spaces ? raw : text);
        return true;
      }
      case 'number': {
        if (!text) {
          this.settle(r.opts.default ?? null);
          return true;
        }
        const kw = matchKeyword(text, r.opts.options);
        if (kw) {
          this.settle(kw as any);
          return true;
        }
        const n = evalNumber(text);
        if (n === null) app.message(`Requires a number: "${text}"`, 'warn');
        else this.settle(n);
        return true;
      }
    }
  }

  /** Enter key / right click with an empty command line. */
  enter() {
    this.submitText('');
  }

  private parsePoint(text: string, base: Vec2 | null): Vec2 | null {
    const t = text.replace(/\s+/g, '');
    let m = RE_XY.exec(t);
    if (m) {
      const x = parseFloat(m[2]);
      const y = parseFloat(m[3]);
      if (m[1]) return base ? { x: base.x + x, y: base.y + y } : null;
      return { x, y };
    }
    m = RE_POLAR.exec(t);
    if (m) {
      const d = parseFloat(m[2]);
      const a = rad(parseFloat(m[3]));
      const origin = m[1] ? base : { x: 0, y: 0 };
      return origin ? polar(origin, a, d) : null;
    }
    const n = evalNumber(t);
    if (n !== null && base) {
      // direct distance entry along the current cursor direction
      const cur = this.lastSnap?.p ?? this.cursorWorld;
      const ang = dist(base, cur) > 1e-12 ? angleOf(base, cur) : 0;
      return polar(base, ang, n);
    }
    return null;
  }

  // ------------------------------------------------------------ mouse, pen and fingers
  attach(el: HTMLElement) {
    this.el = el;
    new PalmGuard(
      el,
      () => this.app.settings.pencil !== 'none',
      () => {
        if (this.app.settings.pencil !== 'none' || !navigator.maxTouchPoints) return;
        this.app.setSetting('pencil', 'only');
        this.app.message('Pencil found: it draws, and fingers move the sheet.');
      },
    );
    // Safari holds back or drops short pencil strokes (it looks for handwriting) unless this is refused
    for (const type of ['touchstart', 'touchmove'] as const) el.addEventListener(type, (e) => e.preventDefault(), { passive: false });
    const invalidateRect = () => {
      this.rect = null;
    };
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(invalidateRect).observe(el);
    window.addEventListener('resize', invalidateRect, { passive: true });
    window.addEventListener('scroll', invalidateRect, { passive: true, capture: true });
    el.addEventListener('pointermove', (e) => (e.pointerType === 'touch' ? this.onTouchMove(e) : this.onMove(e)));
    el.addEventListener('pointerdown', (e) => (e.pointerType === 'touch' ? this.onTouchDown(e) : this.onDown(e)));
    el.addEventListener('pointerup', (e) => (e.pointerType === 'touch' ? this.onTouchUp(e) : this.onUp(e)));
    el.addEventListener('pointercancel', (e) => (e.pointerType === 'touch' ? this.onTouchCancel(e) : this.onCancel()));
    el.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'touch') return;
      this.cursorScreen = null;
      this.app.renderer.overlay.cursor = null;
      this.app.renderer.requestOverlay();
    });
    el.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (this.pointer === 'touch' || this.pen) return; // a long press has its own meaning (onTouchDown, onDown)
      if (this.pending) this.enter();
      else this.menuAt(this.screenPt(e), e.clientX, e.clientY);
    });
    el.addEventListener('dblclick', (e) => {
      if (this.pointer === 'mouse') void this.openAt(this.screenPt(e)); // (else: twiceAt)
    });
  }

  /** Right click or long press: what is under it is picked first, so the menu is about that. */
  private menuAt(sp: Vec2, x: number, y: number) {
    const app = this.app;
    const hit = this.hitAt(sp);
    if (hit && !app.selection.has(hit.id)) app.select([hit.id], false);
    app.showContextMenu(x, y);
  }

  private screenPt(e: MouseEvent): Vec2 {
    const r = this.rect ?? (this.rect = this.el!.getBoundingClientRect());
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /** How far (px) from a thing still counts as on it: a fingertip is less exact than a mouse. */
  get reach(): number {
    return this.pointer === 'touch' ? 16 : this.app.renderer.pickbox + (this.pointer === 'pen' ? 5 : 1);
  }

  /** How far (px) a press may move and still be a click. */
  private get slop(): number {
    return this.pointer === 'pen' ? 7 : 4;
  }

  /** With a pencil in use, fingers move the sheet and leave the drawing to it. */
  private get fingersDraw(): boolean {
    return this.app.settings.pencil !== 'only';
  }

  private tolWorld(): number {
    return this.app.view.px(this.reach);
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    cancelAnimationFrame(this.glide);
    this.setPointer('mouse');
    const sp = this.screenPt(e);
    const v = this.app.view;
    const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
    const as = this.wheel.read(e, this.app.settings.wheel);
    if (as === 'pan') {
      const sideways = e.shiftKey && !e.deltaX;
      v.panBy(-(sideways ? e.deltaY : e.deltaX) * unit, sideways ? 0 : -e.deltaY * unit);
    } else v.zoomAt(sp, Math.exp(-e.deltaY * unit * (as === 'pinch' ? 0.01 : 0.0015)));
    this.onMoveAt(sp, e.shiftKey);
  }

  private setPointer(p: 'mouse' | 'pen' | 'touch') {
    if (this.pointer === p) return;
    this.pointer = p;
    this.app.emit('pointer', p);
    this.updateCursorMode();
  }

  // --- answers to a running command

  /** A press at sp answers the point or number that is asked for. */
  private givePoint(sp: Vec2) {
    const p = this.pending;
    if (!p || (p.req.kind !== 'point' && p.req.kind !== 'number')) return;
    const snap = this.app.snap.snap(sp, this.currentBase(), { noSnap: p.req.kind === 'point' && p.req.opts.noSnap });
    if (p.req.kind === 'point') {
      this.lastPoint = snap.p;
      this.settle({ kind: 'point', p: snap.p });
      return;
    }
    const base = p.firstPt ?? p.req.opts.base;
    if (base) this.settle(p.req.opts.mode === 'angle' ? deg(angleOf(base, snap.p)) : dist(base, snap.p));
    else {
      p.firstPt = snap.p;
      this.updatePrompt();
      this.updateCursorMode();
    }
  }

  private giveEntity(w: Vec2) {
    const p = this.pending;
    if (p?.req.kind !== 'entity') return;
    const hit = this.app.scene.hitTest(w, this.tolWorld(), p.req.opts.filter);
    if (hit) this.settle({ kind: 'entity', entity: hit, p: w });
    else this.app.message('Nothing there. Try closer to the line.', 'warn');
  }

  /** Released at sp after a drag that began with the press for the previous point. */
  private giveDragEnd(sp: Vec2) {
    const req = this.pending?.req;
    if (this.cornerDown && req?.kind === 'point' && req.opts.drag && dist(sp, this.cornerDown) > this.slop) this.givePoint(sp);
    this.cornerDown = null;
  }

  // --- freehand

  private strokeTo(sp: Vec2) {
    const p = this.pending;
    if (!this.stroke || p?.req.kind !== 'stroke') return;
    const w = this.app.view.toWorld(sp);
    this.stroke.push(w);
    p.req.opts.move?.(w);
    this.app.renderer.overlay.preview = p.req.opts.preview?.(this.stroke) ?? [];
    this.app.renderer.requestOverlay();
  }

  private strokeEnd() {
    const pts = this.stroke;
    this.stroke = null;
    if (pts && this.pending?.req.kind === 'stroke') this.settle({ kind: 'stroke', pts });
  }

  // --- dragging things

  /** What a click at sp means: the line or text it is on, else the small symbol it is inside of. */
  private hitAt(sp: Vec2): Entity | null {
    const app = this.app;
    const w = app.view.toWorld(sp);
    const tol = this.tolWorld();
    const hit = app.scene.hitTest(w, tol);
    if (hit) return hit;
    const area = (b: BBox) => (b.maxX - b.minX) * (b.maxY - b.minY);
    const inside = app.scene
      .near(w, 0)
      .filter((e) => e.type === 'insert' && app.scene.isSelectable(e) && app.canGrab(e) && area(app.scene.bbox(e)) < 0.04 * area(app.scene.getExtents()))
      .sort((a, b) => area(app.scene.bbox(a)) - area(app.scene.bbox(b)));
    return inside[0] ?? null;
  }

  /** The selected thing under sp, or one that can be dragged off without being selected first. */
  private grabAt(sp: Vec2, unselected: boolean): Entity | null {
    const app = this.app;
    if (app.doc.readOnly) return null;
    const w = app.view.toWorld(sp);
    const tol = this.tolWorld();
    const on = app.scene.hitTest(w, tol, (e) => app.selection.has(e.id) && app.canGrab(e));
    if (on) return on;
    // anywhere inside a selected symbol or text, not just on its lines
    for (const id of app.selection) {
      const e = app.doc.entities.get(id);
      if (!e || (e.type !== 'insert' && e.type !== 'text' && e.type !== 'mtext') || !app.canGrab(e)) continue;
      if (bboxContainsPt(bboxExpand(app.scene.bbox(e), tol * 0.5), w)) return e;
    }
    if (!unselected) return null;
    const hit = this.hitAt(sp);
    const solid = !!hit && ((hit.type !== 'line' && hit.type !== 'polyline' && hit.type !== 'hatch' && hit.type !== 'image') || !!app.clickAction(hit));
    return solid && app.canGrab(hit) ? hit : null;
  }

  private startMove(hit: Entity, sp: Vec2) {
    const app = this.app;
    if (!app.selection.has(hit.id)) app.select([hit.id], false);
    this.move = { hit, start: app.view.toWorld(sp), next: null };
    app.renderer.hidden = new Set(app.selection);
    app.renderer.grips = [];
    app.renderer.overlay.hover = null;
    app.emit('dragging', true);
    app.renderer.requestRender();
  }

  private moveTo(sp: Vec2, shift: boolean) {
    const m = this.move;
    if (!m) return;
    const app = this.app;
    const w = app.view.toWorld(sp);
    const straight = steady({ x: w.x - m.start.x, y: w.y - m.start.y }, app.view.px(7), shift);
    const lined = shift ? null : (app.guide?.(app.selectedEntities(), straight) ?? null);
    m.next = app.dragged(m.hit, lined?.d ?? straight);
    if (lined) m.next = m.next.map((e) => lined.settle(e));
    const hidden = new Set([...app.selection, ...m.next.map((e) => e.id)]);
    if (hidden.size !== app.renderer.hidden?.size) app.renderer.requestRender();
    app.renderer.hidden = hidden;
    // (parts of the selection that stay where they are, like the arrow of a note, are drawn too)
    const changed = new Set(m.next.map((e) => e.id));
    app.renderer.overlay.preview = [...app.selectedEntities().filter((e) => !changed.has(e.id)), ...m.next, ...(lined?.show ?? [])];
    app.renderer.requestOverlay();
  }

  private endMove(keep: boolean) {
    const m = this.move;
    if (!m) return;
    this.move = null;
    const app = this.app;
    app.renderer.hidden = null;
    app.renderer.overlay.preview = [];
    if (keep && m.next?.length) app.doc.tx('Move', () => m.next!.forEach((e) => app.doc.update(e)));
    app.emit('dragging', false);
    app.updateGrips();
    app.renderer.requestRender();
  }

  /** Forget the gesture that is going on (a second finger came down, the browser took over). */
  private dropGesture() {
    this.endMove(false);
    this.press = null;
    this.stroke = null;
    this.pan = null;
    this.cornerDown = null;
    this.cancelWindow();
    if (this.pending?.req.kind === 'stroke') this.app.renderer.overlay.preview = [];
    this.app.emit('loupe', null);
  }

  // --- mouse and pen

  private onDown(e: PointerEvent) {
    const pen = e.pointerType === 'pen';
    this.setPointer(pen ? 'pen' : 'mouse');
    cancelAnimationFrame(this.glide);
    this.rect = this.el!.getBoundingClientRect();
    const sp = this.screenPt(e);
    this.pen = pen && e.button === 0 ? { sp, moved: false, held: false } : null;
    this.el!.focus?.();
    if (e.button === 1 || (e.button === 0 && (this.app.panMode || this.spaceHeld))) {
      e.preventDefault();
      const now = performance.now();
      if (e.button === 1 && now - this.lastMiddleDown < 350) this.app.zoomExtents();
      this.lastMiddleDown = now;
      this.pan = { x: e.clientX, y: e.clientY };
      this.spacePanned = true;
      this.el!.setPointerCapture(e.pointerId);
      this.updateCursorMode();
      return;
    }
    if (e.button !== 0) return;
    this.el!.setPointerCapture(e.pointerId);
    const p = this.pending;
    const w = this.app.view.toWorld(sp);
    if (p && (p.req.kind === 'point' || p.req.kind === 'number')) {
      if (pen) {
        // most pencils do not show the spot before they touch: the point is where it is lifted
        this.press = { sp, mode: 'aim' };
        return this.aim(sp);
      }
      if (p.req.kind === 'point') this.cornerDown = sp;
      this.givePoint(sp);
      return;
    }
    if (p?.req.kind === 'stroke') {
      this.stroke = [];
      this.strokeTo(sp);
      return;
    }
    if (p?.req.kind === 'entity') return this.giveEntity(w);
    if (p?.req.kind === 'string') return;

    // nothing running, or picking things for a command
    const shift = e.shiftKey;
    if (!p) {
      if (pen) this.holdForMenu();
      const g = this.gripAt(sp);
      if (g && pen) {
        this.press = { sp, mode: 'grip', grip: g };
        return;
      }
      if (g) {
        this.cornerDown = sp;
        this.app.startGripEdit(g);
        return;
      }
      const grab = shift ? null : this.grabAt(sp, true);
      if (grab) {
        this.press = { sp, mode: 'grab', grab };
        return;
      }
    }
    const filter = p?.req.kind === 'select' ? p.req.opts.filter : undefined;
    const hit = this.app.scene.hitTest(w, this.tolWorld(), filter);
    // released in place it picks the hit; dragged, it draws a selection window
    this.win = { start: w, startScreen: sp, shift, moved: false, hit };
  }

  /** Held still, the pencil opens the menu when it is lifted (the mouse has a button for it). */
  private holdForMenu() {
    const mine = this.pen!;
    window.setTimeout(() => {
      if (this.pen !== mine || mine.moved) return;
      mine.held = true;
      this.app.renderer.overlay.hold = mine.sp;
      this.app.renderer.requestOverlay();
    }, 500);
  }

  private onUp(e: PointerEvent) {
    const pen = this.pen;
    if (!pen || e.button !== 0) return this.release(e);
    const sp = this.screenPt(e);
    this.pen = null;
    this.app.renderer.overlay.hold = null;
    if (pen.held && !pen.moved) {
      this.dropGesture();
      this.menuAt(sp, e.clientX, e.clientY);
      return;
    }
    this.release(e);
    if (!pen.moved && this.twiceAt(sp, e.timeStamp)) void this.openAt(sp);
  }

  /** Taken away by the system. What the pencil has drawn so far stays. */
  private onCancel() {
    this.pen = null;
    this.app.renderer.overlay.hold = null;
    if (this.stroke && this.stroke.length > 1) this.strokeEnd();
    this.dropGesture();
  }

  private release(e: PointerEvent) {
    try {
      this.el!.releasePointerCapture(e.pointerId);
    } catch {
      /* not captured */
    }
    if (this.pan) {
      this.pan = null;
      this.updateCursorMode();
      return;
    }
    if (e.button !== 0) return;
    const sp = this.screenPt(e);
    if (this.stroke) return this.strokeEnd();
    if (this.move) {
      this.moveTo(sp, e.shiftKey);
      this.press = null;
      return this.endMove(true);
    }
    if (this.press) {
      const pr = this.press;
      this.press = null;
      if (pr.mode === 'aim' || (pr.mode === 'grip' && pr.moved)) {
        this.cornerDown = null;
        return this.givePoint(sp);
      }
      this.clickAt(sp, e.shiftKey);
      return;
    }
    this.giveDragEnd(sp);
    const win = this.win;
    if (!win) return;
    if (dist(sp, win.startScreen) > this.slop) this.finishWindow(this.app.view.toWorld(sp), e.shiftKey || win.shift);
    else {
      this.cancelWindow();
      if (win.hit) this.pickEntity(win.hit, win.shift);
      // a click on blank space leaves the selection
      else if (!this.pending && !win.shift) this.app.clearSelection();
    }
  }

  private onMove(e: PointerEvent) {
    if (e.pointerType === 'pen' && this.pointer !== 'pen') this.setPointer('pen');
    if (e.pointerType === 'mouse' && this.pointer !== 'mouse') this.setPointer('mouse');
    const sp = this.screenPt(e);
    if (this.pen && !this.pen.moved && dist(sp, this.pen.sp) > this.slop) {
      this.pen.moved = true;
      this.app.renderer.overlay.hold = null;
    }
    if (this.pan) {
      this.app.view.panBy(e.clientX - this.pan.x, e.clientY - this.pan.y);
      this.pan = { x: e.clientX, y: e.clientY };
      return;
    }
    if (this.stroke) {
      const all = e.getCoalescedEvents?.() ?? [];
      for (const c of all.length ? all : [e]) this.strokeTo(this.screenPt(c));
      this.onMoveAt(sp, e.shiftKey);
      return;
    }
    if (this.press?.mode === 'aim' || this.press?.mode === 'grip') {
      if (this.pen?.moved) this.aimFrom(this.press, sp);
      else if (this.press.mode === 'aim') this.aim(sp);
      return;
    }
    if (this.press?.grab && !this.move && dist(sp, this.press.sp) > this.slop) this.startMove(this.press.grab, this.press.sp);
    if (this.move) return this.moveTo(sp, e.shiftKey);
    this.onMoveAt(sp, e.shiftKey);
  }

  /** An aiming finger or pencil has moved to sp; the first time, that may give the point it came down on. */
  private aimFrom(pr: Press, sp: Vec2) {
    const first = !pr.at;
    pr.at = sp;
    if (first && pr.mode === 'grip') {
      this.cornerDown = pr.sp;
      pr.moved = true;
      this.app.startGripEdit(pr.grip!);
    } else if (first && this.pending?.req.kind === 'point' && this.pending.req.opts.dragStart) {
      this.cornerDown = pr.sp;
      this.givePoint(pr.sp);
      // the next point is asked for in a moment
      queueMicrotask(() => setTimeout(() => this.press === pr && this.aim(pr.at!), 0));
      return;
    }
    this.aim(sp);
  }

  /** Whether this tap is the second one at the same spot. */
  private twiceAt(sp: Vec2, t: number): boolean {
    const twice = !!this.lastTap && t - this.lastTap.t < 350 && dist(sp, this.lastTap.sp) < 24;
    this.lastTap = twice ? null : { t, sp };
    return twice;
  }

  /** A click or tap with nothing running: pick what is there, or nothing. */
  private clickAt(sp: Vec2, shift: boolean) {
    const hit = this.hitAt(sp) ?? this.grabAt(sp, false);
    const act = hit && !shift && this.app.clickAction(hit);
    if (act) return act();
    if (hit) this.pickEntity(hit, shift);
    else if (!shift) this.app.clearSelection();
  }

  // --- fingers: one points, picks or slides the sheet; two always move and zoom the sheet

  private onTouchDown(e: PointerEvent) {
    e.preventDefault();
    cancelAnimationFrame(this.glide);
    this.slid = [];
    this.setPointer('touch');
    this.rect = this.el!.getBoundingClientRect();
    const sp = this.screenPt(e);
    (document.activeElement as HTMLElement | null)?.blur?.();
    this.el!.setPointerCapture(e.pointerId);
    this.touches.set(e.pointerId, sp);
    if (this.touches.size > 1) {
      if (!this.pinch) {
        this.dropGesture();
        this.app.renderer.overlay.hold = null;
      }
      this.pinch = this.pinchState();
      this.app.renderer.overlay.cursor = null;
      return;
    }
    const app = this.app;
    const req = this.pending?.req;
    if (app.panMode) this.press = { sp, mode: 'pan' };
    else if (this.fingersDraw && (req?.kind === 'point' || req?.kind === 'number')) {
      this.press = { sp, mode: 'aim' };
      this.aim(sp);
    } else if (req?.kind === 'stroke') this.press = { sp, mode: this.fingersDraw ? 'stroke' : 'pan' };
    else if (req) this.press = { sp, mode: 'pan' };
    else {
      const grip = this.gripAt(sp);
      const grab = grip ? null : this.grabAt(sp, false);
      this.press = { sp, mode: grip ? 'grip' : grab ? 'grab' : 'pan', grip, grab };
    }
    // held still, one finger draws a selection window; let go in place, it opens the menu
    const mine = this.press;
    if (!req || req.kind === 'select')
      window.setTimeout(() => {
        if (this.press !== mine || mine.moved || this.touches.size !== 1 || app.active?.def.name === 'PAN') return;
        mine.mode = 'window';
        navigator.vibrate?.(12);
        this.win = { start: app.view.toWorld(sp), startScreen: sp, shift: false, moved: false, hit: null };
        app.renderer.overlay.hold = sp;
        app.renderer.requestOverlay();
      }, 420);
  }

  private onTouchMove(e: PointerEvent) {
    const before = this.touches.get(e.pointerId);
    if (!before) return;
    const sp = this.screenPt(e);
    this.touches.set(e.pointerId, sp);
    if (this.pinch) {
      const now = this.pinchState();
      if (!now) return;
      this.app.view.panBy(now.c.x - this.pinch.c.x, now.c.y - this.pinch.c.y);
      if (this.pinch.d > 10 && now.d > 10) this.app.view.zoomAt(now.c, now.d / this.pinch.d);
      this.pinch = now;
      return;
    }
    const pr = this.press;
    if (!pr) return;
    if (!pr.moved && dist(sp, pr.sp) < 8) {
      if (pr.mode === 'aim') this.aim(sp);
      return;
    }
    const first = !pr.moved;
    pr.moved = true;
    switch (pr.mode) {
      case 'aim':
      case 'grip':
        return this.aimFrom(pr, sp);
      case 'grab':
        if (first) this.startMove(pr.grab!, pr.sp);
        return this.moveTo(sp, false);
      case 'stroke':
        if (first) {
          this.stroke = [];
          this.strokeTo(pr.sp);
        }
        for (const c of e.getCoalescedEvents?.() ?? []) this.strokeTo(this.screenPt(c));
        return this.strokeTo(sp);
      case 'window':
        this.app.renderer.overlay.hold = null;
        return this.onMoveAt(sp, false);
      case 'pan':
        this.app.view.panBy(sp.x - before.x, sp.y - before.y);
        this.slid.push({ t: e.timeStamp, dx: sp.x - before.x, dy: sp.y - before.y });
    }
  }

  private onTouchUp(e: PointerEvent) {
    if (!this.touches.delete(e.pointerId)) return;
    const sp = this.screenPt(e);
    const o = this.app.renderer.overlay;
    o.hold = null;
    if (this.pinch) {
      if (!this.touches.size) this.pinch = null;
      else this.pinch = this.touches.size > 1 ? this.pinchState() : { d: 0, c: [...this.touches.values()][0] };
      return;
    }
    const pr = this.press;
    this.press = null;
    this.app.emit('loupe', null);
    if (!pr) return;
    if (this.move) {
      this.moveTo(sp, false);
      this.endMove(true);
    } else if (pr.mode === 'stroke') {
      if (!this.stroke) {
        this.stroke = [];
        this.strokeTo(sp);
      }
      this.strokeEnd();
    } else if (pr.mode === 'aim' || (pr.mode === 'grip' && pr.moved)) {
      // the point goes where the finger lets go, so it can be put exactly right first
      this.cornerDown = null;
      this.givePoint(sp);
    } else if (pr.mode === 'window') {
      if (pr.moved) this.finishWindow(this.app.view.toWorld(sp), false);
      else {
        this.cancelWindow();
        if (!this.pending) this.menuAt(sp, e.clientX, e.clientY);
      }
    } else if (!pr.moved) this.tap(sp, e.timeStamp);
    else this.glideOn(e.timeStamp);
    o.cursor = null;
    this.cursorScreen = null;
    o.hover = null;
    this.app.renderer.requestOverlay();
  }

  /** Let go of in a swing, the sheet glides on and slows down. */
  private glideOn(t: number) {
    const swing = this.slid.filter((s) => t - s.t < 80);
    this.slid = [];
    if (swing.length < 2 || t - swing[swing.length - 1].t > 32 || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const time = Math.max(16, t - swing[0].t);
    let vx = swing.reduce((n, s) => n + s.dx, 0) / time;
    let vy = swing.reduce((n, s) => n + s.dy, 0) / time;
    if (Math.hypot(vx, vy) < 0.3) return;
    let last = performance.now();
    const step = (now: number) => {
      const dt = Math.max(0, Math.min(40, now - last));
      last = now;
      this.app.view.panBy(vx * dt, vy * dt);
      const slower = Math.exp(-dt / 220);
      vx *= slower;
      vy *= slower;
      if (Math.hypot(vx, vy) > 0.03) this.glide = requestAnimationFrame(step);
    };
    this.glide = requestAnimationFrame(step);
  }

  private tap(sp: Vec2, t: number) {
    const w = this.app.view.toWorld(sp);
    const req = this.pending?.req;
    if (!this.fingersDraw && !this.app.panMode && (req?.kind === 'stroke' || req?.kind === 'point' || req?.kind === 'number'))
      return this.app.message('Fingers move the sheet while you use a pencil. To change that, tap Draw with finger.');
    if (req?.kind === 'stroke') {
      this.stroke = [];
      this.strokeTo(sp);
      return this.strokeEnd();
    }
    if (req?.kind === 'entity') return this.giveEntity(w);
    if (req?.kind === 'select') {
      const hit = this.app.scene.hitTest(w, this.tolWorld(), req.opts.filter);
      if (hit) this.pickEntity(hit, this.pending!.picked.has(hit.id));
      return;
    }
    if (req && !this.app.panMode) return;
    if (this.twiceAt(sp, t) && (this.app.panMode || this.hitAt(sp))) return void this.openAt(sp);
    if (req) return;
    this.clickAt(sp, this.app.addMode);
  }

  private onTouchCancel(e: PointerEvent) {
    if (!this.touches.delete(e.pointerId)) return;
    this.dropGesture();
    if (!this.touches.size) this.pinch = null;
    this.app.renderer.overlay.hold = null;
  }

  private pinchState(): { d: number; c: Vec2 } | null {
    const [a, b] = [...this.touches.values()];
    return b ? { d: dist(a, b), c: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } } : null;
  }

  /** Show where the point would go, with a magnifier beside a finger. */
  private aim(sp: Vec2) {
    this.onMoveAt(sp, false);
    if (this.pointer === 'touch') this.app.emit('loupe', { finger: sp, at: this.lastSnap ? this.app.view.toScreen(this.lastSnap.p) : sp });
  }

  private onMoveAt(sp: Vec2, _shift: boolean) {
    const app = this.app;
    const o = app.renderer.overlay;
    this.cursorScreen = sp;
    // (the tip of a pencil shows where it draws)
    o.cursor = this.stroke && this.pointer === 'pen' ? null : sp;
    this.cursorWorld = app.view.toWorld(sp);
    const p = this.pending;
    o.tooltip = null;
    if (this.wantsSnap()) {
      const base = this.currentBase();
      const snap = app.snap.snap(sp, base, { noSnap: p!.req.kind === 'point' && p!.req.opts.noSnap });
      this.lastSnap = snap;
      o.snap = snap.kind ? { p: snap.p, kind: snap.kind } : null;
      o.tracking = snap.tracking ?? null;
      if (p!.req.kind === 'point') {
        const opts = p!.req.opts;
        o.rubber = base && opts.rubber !== false && !opts.preview ? { a: base, b: snap.p } : null;
        if (opts.preview) {
          try {
            o.preview = opts.preview(snap.p);
          } catch (err) {
            console.warn(err);
            o.preview = [];
          }
        }
      } else {
        o.rubber = base ? { a: base, b: snap.p } : null;
      }
      if (base && app.settings.dynInput) {
        const d = dist(base, snap.p);
        const a = ((deg(angleOf(base, snap.p)) % 360) + 360) % 360;
        o.tooltip = `${fmt(d)} < ${fmt(a)}°`;
      }
      app.emitCursor(snap.p);
    } else {
      o.snap = null;
      o.tracking = null;
      app.emitCursor(this.cursorWorld);
      if (this.win) {
        if (!this.win.moved && dist(sp, this.win.startScreen) > this.slop) this.win.moved = true;
        if (this.win.moved && !(this.win.hit && this.app.doc.readOnly)) {
          const crossing = this.cursorWorld.x < this.win.start.x;
          o.box = { a: this.win.start, b: this.cursorWorld, crossing };
        }
      } else {
        o.box = null;
      }
      this.refreshHover();
    }
    this.paintCursor();
    app.renderer.requestOverlay();
  }

  refreshHover() {
    const app = this.app;
    const o = app.renderer.overlay;
    const p = this.pending;
    o.hover = null;
    o.hotGrip = null;
    this.hoverGrab = false;
    if (!this.cursorScreen || this.win || this.pointer === 'touch') return;
    if (p && p.req.kind !== 'select' && p.req.kind !== 'entity') return;
    if (!p) {
      const g = this.gripAt(this.cursorScreen);
      if (g) {
        o.hotGrip = g;
        return;
      }
      this.hoverGrab = !!this.app.selection.size && !!this.grabAt(this.cursorScreen, false);
    }
    if (p?.req.kind === 'entity' && p.req.opts.hover === false) return;
    const filter = p?.req.kind === 'select' ? p.req.opts.filter : p?.req.kind === 'entity' ? p.req.opts.filter : undefined;
    const hit = app.scene.hitTest(this.cursorWorld, this.tolWorld(), filter);
    o.hover = hit?.id ?? null;
  }

  private gripAt(sp: Vec2) {
    const reach = this.pointer === 'touch' ? 22 : this.pointer === 'pen' ? 14 : 8;
    let best: Grip | null = null;
    let bestD = reach;
    for (const g of this.app.renderer.grips) {
      const s = this.app.view.toScreen(g.p);
      const d = Math.max(Math.abs(s.x + (g.dx ?? 0) - sp.x), Math.abs(s.y + (g.dy ?? 0) - sp.y));
      if (d < bestD) {
        best = g;
        bestD = d;
      }
    }
    return best;
  }

  private pickEntity(hit: Entity, remove: boolean) {
    const p = this.pending;
    const app = this.app;
    if (p && p.req.kind === 'select') {
      const rem = p.removeMode ? !remove : remove;
      for (const id of app.pickable([hit.id])) rem ? p.picked.delete(id) : p.picked.add(id);
      this.syncPickedHighlight();
      if (p.req.opts.single && p.picked.size) this.settle([...p.picked]);
      return;
    }
    // Shift adds, or takes away what was already picked
    if (remove && app.selection.has(hit.id)) app.deselect([hit.id]);
    else if (remove || app.settings.pickAdd) app.select([hit.id], true);
    else app.select([hit.id], false);
  }

  private finishWindow(w: Vec2, remove: boolean) {
    const win = this.win;
    this.win = null;
    const o = this.app.renderer.overlay;
    o.box = null;
    if (!win) return;
    const crossing = w.x < win.start.x;
    const b = bboxFrom2(win.start, w);
    const p = this.pending;
    const filter = p?.req.kind === 'select' ? p.req.opts.filter : undefined;
    const ids = this.app.pickable(this.app.scene.windowSelect(b, crossing, filter));
    if (p && p.req.kind === 'select') {
      const rem = p.removeMode ? !remove : remove;
      for (const id of ids) rem ? p.picked.delete(id) : p.picked.add(id);
      this.syncPickedHighlight();
      if (p.req.opts.single && p.picked.size) this.settle([...p.picked].slice(0, 1));
    } else this.app.select(ids, remove || this.app.addMode || this.app.settings.pickAdd);
    this.app.renderer.requestOverlay();
  }

  private syncPickedHighlight() {
    const p = this.pending;
    if (!p) return;
    const o = this.app.renderer.overlay;
    o.highlight.clear();
    for (const id of p.picked) o.highlight.add(id);
    this.updatePrompt();
    this.app.renderer.invalidateSelection();
  }

  /** Double click or double tap: change the words of what is there. */
  private async openAt(sp: Vec2) {
    // the second press may have landed on a grip of the object the first one selected
    if (this.app.active?.def.name === 'GRIPEDIT' && !this.app.active.answered) {
      this.app.cancel();
      await this.app.idle();
    }
    if (this.app.panMode) return this.app.lookCloser(sp);
    if (this.pending) return;
    const hit = this.hitAt(sp);
    if (hit) await this.app.editEntity(hit);
  }

  /** Cancel window selection in progress. */
  cancelWindow() {
    if (this.win) {
      this.win = null;
      this.app.renderer.overlay.box = null;
      this.app.renderer.requestOverlay();
      return true;
    }
    return false;
  }
}

function fmt(n: number) {
  return Number(n.toFixed(3)).toString();
}

/** Parse a number, allowing simple arithmetic like 10/2 or 3*4.5 (CSP-safe). */
export function evalNumber(t: string): number | null {
  const s = t.trim();
  if (!s) return null;
  if (RE_NUM.test(s)) return parseFloat(s);
  let pos = 0;
  const skip = () => {
    while (pos < s.length && s[pos] <= ' ') pos++;
  };
  const parseExpr = (): number => {
    let v = parseTerm();
    for (;;) {
      skip();
      const ch = s[pos];
      if (ch === '+' || ch === '-') {
        pos++;
        const r = parseTerm();
        v = ch === '+' ? v + r : v - r;
      } else break;
    }
    return v;
  };
  const parseTerm = (): number => {
    let v = parseUnary();
    for (;;) {
      skip();
      const ch = s[pos];
      if (ch === '*' || ch === '/') {
        pos++;
        const r = parseUnary();
        v = ch === '*' ? v * r : v / r;
      } else break;
    }
    return v;
  };
  const parseUnary = (): number => {
    skip();
    if (s[pos] === '+') {
      pos++;
      return parseUnary();
    }
    if (s[pos] === '-') {
      pos++;
      return -parseUnary();
    }
    return parsePrimary();
  };
  const parsePrimary = (): number => {
    skip();
    if (s[pos] === '(') {
      pos++;
      const v = parseExpr();
      skip();
      if (s[pos] !== ')') return NaN;
      pos++;
      return v;
    }
    const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(s.slice(pos));
    if (!m) return NaN;
    pos += m[0].length;
    return parseFloat(m[0]);
  };
  const v = parseExpr();
  skip();
  return pos === s.length && Number.isFinite(v) ? v : null;
}
