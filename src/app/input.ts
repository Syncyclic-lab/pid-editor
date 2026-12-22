// Pointer / keyboard input. Routes events either to the pending command
// request (point, selection, entity, text, number) or to idle selection mode.

import { type Vec2, angleOf, bboxFrom2, deg, dist, polar, rad } from '../core/geom';
import type { Entity } from '../core/types';
import type { App } from './app';
import {
  CancelError,
  type EntityOpts,
  type NumberOpts,
  type PointOpts,
  type SelectOpts,
  type StringOpts,
  matchKeyword,
} from './commands';
import type { SnapResult } from './snap';

export type Req =
  | { kind: 'point'; opts: PointOpts }
  | { kind: 'select'; opts: SelectOpts }
  | { kind: 'entity'; opts: EntityOpts }
  | { kind: 'string'; opts: StringOpts }
  | { kind: 'number'; opts: NumberOpts };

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
  private win: { start: Vec2; startScreen: Vec2; clickMode: boolean; shift: boolean; moved: boolean } | null = null;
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
    this.app.setPrompt({ text, options, def });
  }

  private updateCursorMode() {
    const o = this.app.renderer.overlay;
    const p = this.pending;
    if (!p) o.cursorMode = 'select';
    else if (p.req.kind === 'point' || p.req.kind === 'number' || p.req.kind === 'string') o.cursorMode = 'point';
    else o.cursorMode = 'pick';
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

  // ------------------------------------------------------------ mouse
  attach(el: HTMLElement) {
    this.el = el;
    const invalidateRect = () => {
      this.rect = null;
    };
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(invalidateRect).observe(el);
    window.addEventListener('resize', invalidateRect, { passive: true });
    window.addEventListener('scroll', invalidateRect, { passive: true, capture: true });
    el.addEventListener('pointermove', (e) => this.onMove(e));
    el.addEventListener('pointerdown', (e) => this.onDown(e));
    el.addEventListener('pointerup', (e) => this.onUp(e));
    el.addEventListener('pointerleave', () => {
      this.cursorScreen = null;
      this.app.renderer.overlay.cursor = null;
      this.app.renderer.requestOverlay();
    });
    el.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (this.pending) this.enter();
      else this.app.showContextMenu(e.clientX, e.clientY);
    });
    el.addEventListener('dblclick', (e) => this.onDblClick(e));
  }

  private screenPt(e: MouseEvent): Vec2 {
    const r = this.rect ?? (this.rect = this.el!.getBoundingClientRect());
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private tolWorld(): number {
    return this.app.view.px(this.app.renderer.pickbox + 1);
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    const sp = this.screenPt(e);
    const v = this.app.view;
    const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
    if (!e.ctrlKey && Math.abs(e.deltaX) > 0.5 && Math.abs(e.deltaY) < 40) {
      v.panBy(-e.deltaX * unit, -e.deltaY * unit);
    } else {
      const k = e.ctrlKey ? 0.01 : 0.0015;
      v.zoomAt(sp, Math.exp(-e.deltaY * unit * k));
    }
    this.onMoveAt(sp, e.shiftKey);
  }

  private onDown(e: PointerEvent) {
    this.rect = this.el!.getBoundingClientRect();
    const sp = this.screenPt(e);
    this.el!.focus?.();
    if (e.button === 1 || (e.button === 0 && this.app.panMode)) {
      e.preventDefault();
      const now = performance.now();
      if (e.button === 1 && now - this.lastMiddleDown < 350) this.app.zoomExtents();
      this.lastMiddleDown = now;
      this.pan = { x: e.clientX, y: e.clientY };
      this.el!.setPointerCapture(e.pointerId);
      this.el!.style.cursor = 'grabbing';
      return;
    }
    if (e.button !== 0) return;
    this.el!.setPointerCapture(e.pointerId);
    const p = this.pending;
    const w = this.app.view.toWorld(sp);
    if (p && (p.req.kind === 'point' || p.req.kind === 'number')) {
      const snap = this.app.snap.snap(sp, this.currentBase(), { noSnap: p.req.kind === 'point' && p.req.opts.noSnap });
      if (p.req.kind === 'point') {
        this.lastPoint = snap.p;
        this.cornerDown = sp;
        this.settle({ kind: 'point', p: snap.p });
      } else {
        const base = p.firstPt ?? p.req.opts.base;
        if (base) {
          const val = p.req.opts.mode === 'angle' ? deg(angleOf(base, snap.p)) : dist(base, snap.p);
          this.settle(val);
        } else {
          p.firstPt = snap.p;
          this.updatePrompt();
          this.updateCursorMode();
        }
      }
      return;
    }
    if (p && p.req.kind === 'entity') {
      const hit = this.app.scene.hitTest(w, this.tolWorld(), p.req.opts.filter);
      if (hit) this.settle({ kind: 'entity', entity: hit, p: w });
      else this.app.message('Nothing found at that point.', 'warn');
      return;
    }
    if (p && p.req.kind === 'string') return;

    // idle or select-objects mode
    if (this.win?.clickMode) {
      this.finishWindow(w, e.shiftKey);
      return;
    }
    if (!p) {
      const g = this.gripAt(sp);
      if (g) {
        this.cornerDown = sp;
        this.app.startGripEdit(g);
        return;
      }
    }
    const filter = p?.req.kind === 'select' ? p.req.opts.filter : undefined;
    const hit = this.app.scene.hitTest(w, this.tolWorld(), filter);
    if (hit) {
      this.pickEntity(hit, e.shiftKey);
      return;
    }
    this.win = { start: w, startScreen: sp, clickMode: false, shift: e.shiftKey, moved: false };
  }

  private onUp(e: PointerEvent) {
    try {
      this.el!.releasePointerCapture(e.pointerId);
    } catch {
      /* not captured */
    }
    if (this.pan) {
      this.pan = null;
      this.el!.style.cursor = '';
      return;
    }
    if (e.button !== 0) return;
    const sp = this.screenPt(e);
    const req = this.pending?.req;
    if (this.cornerDown && req?.kind === 'point' && req.opts.drag && dist(sp, this.cornerDown) > 4) {
      const snap = this.app.snap.snap(sp, this.currentBase(), { noSnap: req.opts.noSnap });
      this.lastPoint = snap.p;
      this.settle({ kind: 'point', p: snap.p });
    }
    this.cornerDown = null;
    if (!this.win) return;
    if (dist(sp, this.win.startScreen) > 4) this.finishWindow(this.app.view.toWorld(sp), e.shiftKey || this.win.shift);
    else if (!this.app.active && !this.win.shift && this.app.selection.size) {
      // a click on blank space leaves the selection; only a drag or a Shift click windows on from it
      this.cancelWindow();
      this.app.clearSelection();
    } else if (this.app.dragOnly) this.cancelWindow();
    else this.win.clickMode = true;
  }

  private onMove(e: PointerEvent) {
    if (this.pan) {
      this.app.view.panBy(e.clientX - this.pan.x, e.clientY - this.pan.y);
      this.pan = { x: e.clientX, y: e.clientY };
      return;
    }
    this.onMoveAt(this.screenPt(e), e.shiftKey);
  }

  private onMoveAt(sp: Vec2, _shift: boolean) {
    const app = this.app;
    const o = app.renderer.overlay;
    this.cursorScreen = sp;
    o.cursor = sp;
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
        if (!this.win.moved && dist(sp, this.win.startScreen) > 4) this.win.moved = true;
        if (this.win.moved || this.win.clickMode) {
          const crossing = this.cursorWorld.x < this.win.start.x;
          o.box = { a: this.win.start, b: this.cursorWorld, crossing };
        }
      } else {
        o.box = null;
      }
      this.refreshHover();
    }
    app.renderer.requestOverlay();
  }

  refreshHover() {
    const app = this.app;
    const o = app.renderer.overlay;
    const p = this.pending;
    o.hover = null;
    o.hotGrip = null;
    if (!this.cursorScreen || this.win) return;
    if (p && p.req.kind !== 'select' && p.req.kind !== 'entity') return;
    if (!p) {
      const g = this.gripAt(this.cursorScreen);
      if (g) {
        o.hotGrip = g;
        return;
      }
    }
    if (p?.req.kind === 'entity' && p.req.opts.hover === false) return;
    const filter = p?.req.kind === 'select' ? p.req.opts.filter : p?.req.kind === 'entity' ? p.req.opts.filter : undefined;
    const hit = app.scene.hitTest(this.cursorWorld, this.tolWorld(), filter);
    o.hover = hit?.id ?? null;
  }

  private gripAt(sp: Vec2) {
    for (const g of this.app.renderer.grips) {
      const s = this.app.view.toScreen(g.p);
      if (Math.abs(s.x - sp.x) <= 6 && Math.abs(s.y - sp.y) <= 6) return g;
    }
    return null;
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
    if (remove) app.deselect([hit.id]);
    else if (app.settings.pickAdd) app.select([hit.id], true);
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
    } else if (remove) this.app.deselect(ids);
    else this.app.select(ids, true);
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

  private async onDblClick(e: MouseEvent) {
    // the second press may have landed on a grip of the object the first one selected
    if (this.app.active?.def.name === 'GRIPEDIT' && !this.app.active.answered) {
      this.app.cancel();
      await this.app.idle();
    }
    if (this.pending) return;
    const w = this.app.view.toWorld(this.screenPt(e));
    const hit = this.app.scene.hitTest(w, this.tolWorld());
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
