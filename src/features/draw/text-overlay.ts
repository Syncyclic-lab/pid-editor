// In-place text editors drawn over the canvas: a single-line <input> for TEXT / DTEXT /
// dimension text and a <textarea> for MTEXT. The element is positioned, rotated and scaled
// to match the CAD text at the current zoom, and follows pans / zooms while open.

import type { App } from '../../app/app';
import type { CommandContext } from '../../app/commands';
import type { Vec2 } from '../../core/geom';
import { CAP_RATIO, DEFAULT_FONT, textAnchorOffset, textWidth } from '../../core/text-metrics';
import type { HAlign, VAlign } from '../../core/types';
import type { OverlayHook } from '../../render/renderer';
import { LINE_SPACING, mtextLines } from './geometry';

/** Arial vertical metrics (em units) used to place the HTML baseline on the CAD baseline. */
const ASC = 0.905;
const DESC = 0.212;
const LINE_H = 1.3;
/** Readable range for the editor font size (px). */
const MIN_PX = 11;
const MAX_PX = 260;

export interface EditSpec {
  /** Alignment / insertion point (world). */
  p: Vec2;
  /** Cap height (world). */
  height: number;
  rot: number;
  font?: string;
  widthFactor?: number;
  color: string;
  /** Single-line text justification. */
  align?: HAlign;
  valign?: VAlign;
  /** MText wrap width (world; 0 = no wrap) and attachment 1..9. */
  width?: number;
  attach?: number;
  /** Minimum width (world) so the editor masks the text being edited. */
  minWidth?: number;
  /** Shown while a block is empty. */
  placeholder?: string;
  /** Smallest font size on screen (px), for text that must stay readable while it is typed. */
  minPx?: number;
  /** Enter finishes a block and Shift+Enter starts a new line (otherwise Ctrl+Enter finishes). */
  enterFinishes?: boolean;
  /** Opaque background (hide the original entity while editing). */
  opaque?: boolean;
}

export type EditKind = 'line' | 'block';

/** A DOM text editor glued to a world position. */
export class InlineEditor {
  el: HTMLInputElement | HTMLTextAreaElement;
  onEnter: (() => void) | null = null;
  onEscape: (() => void) | null = null;
  private hook: OverlayHook;
  private disposed = false;

  constructor(
    private app: App,
    public spec: EditSpec,
    public kind: EditKind,
    value = '',
  ) {
    const el = kind === 'line' ? document.createElement('input') : document.createElement('textarea');
    el.className = 'draw-inline-edit ' + (kind === 'line' ? 'line' : 'block');
    el.spellcheck = false;
    el.setAttribute('autocomplete', 'off');
    if (el instanceof HTMLTextAreaElement) el.rows = 1;
    if (spec.placeholder) el.placeholder = spec.placeholder;
    el.value = value;
    this.el = el;
    el.addEventListener('input', () => this.layout());
    el.addEventListener('keydown', (e) => this.onKey(e as KeyboardEvent));
    // keep pointer interaction inside the editor from reaching the canvas
    el.addEventListener('pointerdown', (e) => e.stopPropagation());
    el.addEventListener('wheel', (e) => {
      // let the canvas zoom while the cursor is over the editor
      e.preventDefault();
      app.renderer.over.dispatchEvent(new WheelEvent('wheel', e));
    });
    app.canvasHost.appendChild(el);
    this.hook = () => this.layout();
    app.renderer.hooks.push(this.hook);
    this.layout();
    this.focus(true);
  }

  get value(): string {
    return this.el.value;
  }

  set value(v: string) {
    this.el.value = v;
    this.layout();
  }

  focus(select = false) {
    if (this.disposed) return;
    this.el.focus({ preventScroll: true });
    if (select) this.el.select();
  }

  setSpec(patch: Partial<EditSpec>) {
    this.spec = { ...this.spec, ...patch };
    this.layout();
  }

  private onKey(e: KeyboardEvent) {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      this.onEscape?.();
      return;
    }
    if (e.key === 'Enter') {
      if (this.kind === 'line' || e.ctrlKey || e.metaKey || (this.spec.enterFinishes && !e.shiftKey && !e.isComposing)) {
        e.preventDefault();
        this.onEnter?.();
      }
    }
  }

  /** Position / size the element for the current view. */
  layout() {
    if (this.disposed) return;
    const s = this.spec;
    const view = this.app.view;
    const font = s.font || DEFAULT_FONT;
    const wf = s.widthFactor ?? 1;
    const truePx = (s.height / CAP_RATIO) * view.scale;
    const px = Math.max(s.minPx ?? MIN_PX, Math.min(MAX_PX, truePx));
    // screen px per world unit for the editor (differs from the view scale when clamped)
    const k = (px * CAP_RATIO) / s.height;
    const capPx = px * CAP_RATIO;
    const A = view.toScreen(s.p);
    const st = this.el.style;
    st.font = `${px}px ${font}`;
    st.color = s.color;
    st.background = s.opaque ? this.app.renderer.colors.bg : '';
    st.transformOrigin = '0 0';
    const rotDeg = (-s.rot * 180) / Math.PI;
    if (this.kind === 'line') {
      const text = this.el.value;
      const w = textWidth(text, capPx, font, wf);
      const minW = (s.minWidth ?? 0) * k;
      const { dx, dy } = textAnchorOffset(w, capPx, s.align ?? 'left', s.valign ?? 'baseline');
      const pad = Math.max(4, px * 0.35);
      const lh = px * LINE_H;
      const baseFromTop = ((LINE_H - ASC - DESC) / 2 + ASC) * px;
      const boxW = Math.max(w, minW) + 2 * pad;
      // element-local position of the baseline-left start relative to the anchor
      const left = dx - pad - (minW > w ? (minW - w) * (s.align === 'center' ? 0.5 : s.align === 'right' ? 1 : 0) : 0);
      st.width = boxW / wf + 'px';
      st.height = lh + 'px';
      st.lineHeight = lh + 'px';
      st.paddingLeft = pad / wf + 'px';
      st.paddingRight = pad / wf + 'px';
      st.textAlign = minW > w ? (s.align ?? 'left') : 'left';
      // translate so that (local x=left, y=-dy - baseFromTop) sits at the anchor, then rotate about it
      st.left = A.x + 'px';
      st.top = A.y + 'px';
      st.transform = `rotate(${rotDeg}deg) translate(${left}px, ${-dy - baseFromTop}px) scaleX(${wf})`;
    } else {
      const text = this.el.value || s.placeholder;
      const lh = s.height * LINE_SPACING * k;
      const lines = mtextLines({ text: text || ' ', width: s.width ?? 0, height: s.height, font });
      const wrapW = (s.width ?? 0) * k;
      const natural = Math.max(...lines.map((l) => textWidth(l, capPx, font)), capPx * 2, (s.minWidth ?? 0) * k);
      const pad = Math.max(3, px * 0.2);
      const w = wrapW > 0 ? wrapW : natural;
      const nLines = Math.max(1, lines.length);
      const boxH = capPx + (nLines - 1) * lh;
      const attach = Math.max(1, Math.min(9, s.attach || 1));
      const col = (attach - 1) % 3;
      const row = Math.floor((attach - 1) / 3);
      // top-left of the text box relative to the insertion point (screen, unrotated, y down)
      const tlx = -(col / 2) * w;
      const tly = -(row / 2) * boxH;
      // first baseline is capPx below the box top; the textarea's first baseline is at:
      const baseFromTop = ((lh / px - ASC - DESC) / 2 + ASC) * px;
      const offY = tly + capPx - baseFromTop;
      st.width = w + 2 * pad + 'px';
      st.lineHeight = lh + 'px';
      st.paddingLeft = pad + 'px';
      st.paddingRight = pad + 'px';
      st.whiteSpace = wrapW > 0 ? 'pre-wrap' : 'pre';
      st.textAlign = col === 0 ? 'left' : col === 1 ? 'center' : 'right';
      st.height = nLines * lh + Math.max(4, lh * 0.25) + 'px';
      st.left = A.x + 'px';
      st.top = A.y + 'px';
      st.transform = `rotate(${rotDeg}deg) translate(${tlx - pad}px, ${offY}px)`;
      // the browser may wrap differently from the CAD layout; grow to fit its content
      const el = this.el as HTMLTextAreaElement;
      if (el.scrollHeight > el.clientHeight + 1) st.height = el.scrollHeight + 'px';
    }
  }

  destroy() {
    if (this.disposed) return;
    this.disposed = true;
    const i = this.app.renderer.hooks.indexOf(this.hook);
    if (i >= 0) this.app.renderer.hooks.splice(i, 1);
    this.el.remove();
    this.app.renderer.requestOverlay();
  }
}

export type ReadResult = { kind: 'text'; value: string } | { kind: 'point'; p: Vec2 };

/**
 * Wait for the user to finish the editor's text. Text can be typed in the editor (Enter /
 * Ctrl+Enter) or on the command line. Esc cancels the command (CancelError).
 * With `relocate`, a left click on the canvas returns the clicked point instead.
 * With `clickAway` (MTEXT), a left click outside the editor finishes the text.
 */
export async function readEditor(
  ctx: CommandContext,
  ed: InlineEditor,
  prompt: string,
  opts: { relocate?: boolean; clickAway?: boolean } = {},
): Promise<ReadResult> {
  const app = ctx.app;
  const canvas = app.renderer.over;
  let resolveExtra!: (r: ReadResult) => void;
  const extra = new Promise<ReadResult>((res) => (resolveExtra = res));
  ed.onEnter = () => {
    if (app.input.pending?.req.kind === 'string') app.input.submitText(ed.value === '' ? '' : ed.value);
  };
  ed.onEscape = () => app.cancel();
  const strP = ctx.getString({ prompt, spaces: true, quiet: true });
  strP.catch(() => undefined);
  const onDown = (ev: PointerEvent) => {
    if (ev.button !== 0) return;
    if (opts.relocate) {
      const r = canvas.getBoundingClientRect();
      const snap = app.snap.snap({ x: ev.clientX - r.left, y: ev.clientY - r.top }, null);
      resolveExtra({ kind: 'point', p: snap.p });
    } else if (opts.clickAway) {
      resolveExtra({ kind: 'text', value: ed.value });
    }
  };
  const onDocDown = (ev: PointerEvent) => {
    if (ev.button !== 0 || ev.target === ed.el || ev.target === canvas) return;
    const t = ev.target as HTMLElement | null;
    // Done and Cancel in the hint bar decide for themselves
    if (t?.closest?.('.cmdline-host')) return;
    // clicking other UI (ribbon, panels) keeps what was typed
    if (opts.clickAway || ed.value !== '') resolveExtra({ kind: 'text', value: ed.value });
  };
  const refocus = () => setTimeout(() => ed.focus(), 0);
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerup', refocus);
  document.addEventListener('pointerdown', onDocDown, true);
  try {
    const r = await Promise.race([strP.then((v): ReadResult => ({ kind: 'text', value: v === '' ? ed.value : v.replace(/\\P/g, '\n') })), extra]);
    if (app.input.pending?.req.kind === 'string') app.input.cancelPending();
    return r;
  } finally {
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointerup', refocus);
    document.removeEventListener('pointerdown', onDocDown, true);
    ed.onEnter = null;
    ed.onEscape = null;
  }
}
