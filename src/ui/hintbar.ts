// What to do next, in one line at the top of the sheet, with a button for every other answer.
// It takes the place of a command line: answers can still be typed (a length, a name).

import type { App, PromptState } from '../app/app';
import { contextMenu, toast } from './dialog';
import { clear, h } from './dom';
import { doneLabel, isChatter, plainOption, plainPrompt } from './hints';

export class HintBar {
  el: HTMLElement;
  field: HTMLInputElement;
  private log: HTMLElement;
  private text: HTMLElement;
  private opts: HTMLElement;
  private form: HTMLElement;
  private lengthBtn: HTMLButtonElement;
  private fingerBtn: HTMLButtonElement;
  private doneBtn: HTMLButtonElement;
  private cancelBtn: HTMLButtonElement;
  private prompt: PromptState | null = null;
  private said = new Map<string, number>();

  constructor(
    host: HTMLElement,
    private app: App,
  ) {
    this.text = h('span', { class: 'hint-text', 'aria-live': 'polite' });
    this.opts = h('span', { class: 'hint-opts' });
    this.field = h('input', { class: 'hint-field', type: 'text', spellcheck: false, autocomplete: 'off' });
    this.form = h('form', { class: 'hint-form' }, this.field, h('button', { class: 'hint-ok', type: 'submit' }, 'OK'));
    this.lengthBtn = h('button', { class: 'hint-btn', title: 'Type an exact length (or just start typing it)', onclick: () => this.type('') }, 'Exact length');
    this.fingerBtn = h('button', { class: 'hint-btn hint-finger', title: 'Off: only the pencil draws, and fingers move the sheet', onclick: () => app.setSetting('pencil', app.settings.pencil === 'both' ? 'only' : 'both') }, 'Draw with finger');
    this.doneBtn = h('button', { class: 'hint-btn done', title: 'Enter', onclick: () => app.input.enter() });
    this.cancelBtn = h('button', { class: 'hint-btn', title: 'Esc', onclick: () => app.escape() }, 'Cancel');
    this.log = h('div', { class: 'cmd-hist', role: 'log' });
    this.el = h('div', { class: 'hint', hidden: true }, this.text, this.opts, this.lengthBtn, this.fingerBtn, this.form, this.doneBtn, this.cancelBtn);
    host.append(this.el, this.log);
    // buttons must not take the keyboard away from the drawing
    this.el.addEventListener('mousedown', (e) => (e.target as HTMLElement).closest('button') && e.preventDefault());
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.submit();
    });
    this.field.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key !== 'Escape') return;
      e.preventDefault();
      if (this.prompt?.typed || !this.field.value) app.escape();
      else this.closeField();
    });
    app.on('prompt', (p: PromptState | null) => this.render(p));
    for (const ev of ['pointer', 'settings']) app.on(ev, () => this.prompt && this.render(this.prompt));
    app.on('message', (m: { text: string; kind: string }) => this.message(m.text, m.kind));
    app.on('contextmenu', (m: { x: number; y: number; items: any[] }) =>
      contextMenu(
        m.x,
        m.y,
        m.items.map((it) => ({ label: it.label, separator: it.separator, disabled: it.disabled, action: it.action ?? (it.cmd ? () => app.run(it.cmd) : undefined) })),
      ),
    );
    app.on('menu', (m: { x: number; y: number; items: any[] }) => contextMenu(m.x, m.y, m.items));
  }

  private message(text: string, kind: string) {
    this.log.append(h('div', { class: 'hl ' + kind }, text));
    while (this.log.childElementCount > 400) this.log.firstElementChild?.remove();
    if (kind === 'info' && isChatter(text)) return;
    const now = performance.now();
    if (now - (this.said.get(text) ?? -1e9) < 8000 && kind === 'info') return;
    this.said.set(text, now);
    toast(text, kind as 'info', kind === 'info' ? 3000 : 5000);
  }

  /** The latest messages, newest first (Recent messages in the menu). */
  recent(): string[] {
    return [...this.log.children].map((c) => c.textContent ?? '').filter((t) => !isChatter(t)).reverse().slice(0, 60);
  }

  private render(p: PromptState | null) {
    const same = !!p && !!this.prompt && p.text === this.prompt.text && p.kind === this.prompt.kind;
    this.prompt = p;
    this.el.hidden = !p;
    if (!p) {
      this.closeField();
      return;
    }
    this.text.textContent = plainPrompt(p.text, this.app.input.pointer === 'mouse' ? 'Click' : 'Tap');
    clear(this.opts);
    for (const o of p.options) this.opts.append(h('button', { class: 'hint-btn', 'data-opt': o, title: o, onclick: () => this.app.input.submitText(o) }, plainOption(o)));
    this.doneBtn.hidden = !p.done && p.typed === undefined && p.kind !== 'string';
    this.doneBtn.textContent = doneLabel(p);
    this.cancelBtn.hidden = this.app.panMode; // nothing to take back
    this.lengthBtn.hidden = p.kind !== 'point' || !p.base;
    const { pencil } = this.app.settings;
    this.fingerBtn.hidden = pencil === 'none' || this.app.panMode || (p.kind !== 'point' && p.kind !== 'stroke' && p.kind !== 'number');
    this.fingerBtn.setAttribute('aria-pressed', String(pencil === 'both'));
    if (p.typed) {
      this.doneBtn.hidden = p.def === undefined || p.def === '';
      this.form.hidden = false;
      this.lengthBtn.hidden = true;
      this.field.inputMode = p.typed === 'number' ? 'decimal' : 'text';
      this.field.placeholder = p.def ? String(p.def) : '';
      if (!same) this.field.value = '';
      // (a finger that is about to point does not want a keyboard over the sheet)
      if (p.typed === 'text' || !this.app.renderer.coarse) this.field.focus({ preventScroll: true });
    } else if (!same) this.closeField();
  }

  private closeField() {
    const had = document.activeElement === this.field;
    this.field.value = '';
    this.form.hidden = true;
    if (had) this.app.renderer.over.focus({ preventScroll: true });
  }

  /** Start typing an answer. */
  type(first: string) {
    this.form.hidden = false;
    this.field.inputMode = 'decimal';
    this.field.placeholder = this.prompt?.base ? 'Length' : 'x,y';
    this.field.focus({ preventScroll: true });
    this.field.value += first;
  }

  private submit() {
    const v = this.field.value;
    this.field.value = '';
    if (!this.prompt?.typed) this.closeField();
    this.app.input.submitText(v);
  }
}
