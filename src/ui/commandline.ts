// AutoCAD-style command line with prompt options, history and autocomplete,
// plus global keyboard routing.

import type { App, PromptState } from '../app/app';
import type { CommandDef } from '../app/commands';
import { closeMenu, contextMenu, isDialogOpen, toast } from './dialog';
import { clear, h } from './dom';

export class CommandLine {
  el: HTMLElement;
  input: HTMLInputElement;
  private hist: HTMLElement;
  private promptEl: HTMLElement;
  private ac: HTMLElement;
  private acItems: CommandDef[] = [];
  private acIndex = -1;
  private typed: string[] = [];
  private typedIdx = -1;
  expanded = false;

  constructor(
    host: HTMLElement,
    private app: App,
  ) {
    this.hist = h('div', { class: 'cmd-hist' });
    this.promptEl = h('span', { class: 'cmd-prompt' });
    this.input = h('input', { class: 'cmd-input', spellcheck: false, autocomplete: 'off', placeholder: 'Type a command' });
    this.ac = h('div', { class: 'cmd-ac' });
    const line = h('div', { class: 'cmd-line' }, h('span', { class: 'cmd-caret', html: '&#x25B8;' }), this.promptEl, this.input);
    this.el = h('div', { class: 'cmdline' }, this.hist, line, this.ac);
    host.appendChild(this.el);
    app.on('prompt', (p: PromptState | null) => this.renderPrompt(p));
    app.on('message', (m: { text: string; kind: string }) => {
      this.log(m.text, m.kind);
      if (m.kind === 'error' || m.kind === 'success') toast(m.text, m.kind as any);
    });
    app.on('contextmenu', (m: { x: number; y: number; items: any[] }) =>
      contextMenu(
        m.x,
        m.y,
        m.items.map((it) => ({ label: it.label, separator: it.separator, disabled: it.disabled, action: it.action ?? (it.cmd ? () => app.run(it.cmd) : undefined) })),
      ),
    );
    app.on('menu', (m: { x: number; y: number; items: any[] }) => contextMenu(m.x, m.y, m.items));
    this.input.addEventListener('keydown', (e) => this.onKey(e));
    this.input.addEventListener('input', () => this.updateAutocomplete());
    this.input.addEventListener('blur', () => setTimeout(() => this.hideAc(), 150));
    this.hist.addEventListener('click', () => this.toggleExpand());
    this.renderPrompt(null);
    this.installGlobalKeys();
  }

  log(text: string, kind = 'info') {
    const line = h('div', { class: 'hl ' + kind }, text);
    this.hist.appendChild(line);
    while (this.hist.childElementCount > 400) this.hist.firstElementChild?.remove();
    this.hist.scrollTop = this.hist.scrollHeight;
  }

  toggleExpand() {
    this.expanded = !this.expanded;
    this.el.classList.toggle('expanded', this.expanded);
    this.hist.scrollTop = this.hist.scrollHeight;
  }

  private renderPrompt(p: PromptState | null) {
    clear(this.promptEl);
    if (!p) {
      this.input.placeholder = 'Type a command';
      return;
    }
    this.input.placeholder = '';
    this.promptEl.appendChild(document.createTextNode(p.text));
    if (p.options.length) {
      this.promptEl.appendChild(document.createTextNode(' ['));
      p.options.forEach((o, i) => {
        if (i) this.promptEl.appendChild(document.createTextNode('/'));
        this.promptEl.appendChild(
          h('a', {
            class: 'opt',
            href: '#',
            onclick: (e: Event) => {
              e.preventDefault();
              this.app.input.submitText(o);
            },
          }, o),
        );
      });
      this.promptEl.appendChild(document.createTextNode(']'));
    }
    if (p.def !== undefined && p.def !== '') this.promptEl.appendChild(document.createTextNode(` <${p.def}>`));
    this.promptEl.appendChild(document.createTextNode(':'));
  }

  private submit() {
    const v = this.input.value;
    this.input.value = '';
    this.hideAc();
    const p = this.app.prompt;
    if (v.trim()) {
      this.typed.push(v);
      if (this.typed.length > 100) this.typed.shift();
    }
    this.typedIdx = -1;
    if (p) this.log(`${p.text}: ${v}`, 'echo');
    this.app.input.submitText(v);
  }

  private onKey(e: KeyboardEvent) {
    const pending = this.app.input.pending;
    const allowSpaces = pending?.req.kind === 'string' && pending.req.opts.spaces;
    if (e.key === 'Enter' || (e.key === ' ' && !allowSpaces)) {
      e.preventDefault();
      e.stopPropagation();
      if (this.acIndex >= 0 && this.acItems[this.acIndex] && !pending) this.input.value = this.acItems[this.acIndex].name;
      this.submit();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (this.input.value) {
        this.input.value = '';
        this.hideAc();
      } else {
        this.app.cancel();
        this.input.blur();
      }
      return;
    }
    if (e.key === 'Tab' && this.acItems.length) {
      e.preventDefault();
      this.input.value = this.acItems[Math.max(0, this.acIndex)].name;
      this.hideAc();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (this.acItems.length) {
        const n = this.acItems.length;
        this.acIndex = (this.acIndex + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
        this.renderAc();
      } else if (this.typed.length) {
        if (this.typedIdx < 0) this.typedIdx = this.typed.length;
        this.typedIdx = Math.max(0, Math.min(this.typed.length - 1, this.typedIdx + (e.key === 'ArrowUp' ? -1 : 1)));
        this.input.value = this.typed[this.typedIdx];
      }
      return;
    }
    if (e.key === 'Backspace' && !this.input.value) {
      e.preventDefault();
    }
  }

  private updateAutocomplete() {
    if (this.app.input.pending) {
      this.hideAc();
      return;
    }
    const v = this.input.value.trim();
    this.acItems = v ? this.app.commands.complete(v, 10) : [];
    this.acIndex = this.acItems.length ? 0 : -1;
    this.renderAc();
  }

  private renderAc() {
    clear(this.ac);
    if (!this.acItems.length) {
      this.ac.style.display = 'none';
      return;
    }
    this.ac.style.display = 'block';
    this.acItems.forEach((d, i) => {
      this.ac.appendChild(
        h(
          'div',
          {
            class: 'ac-item' + (i === this.acIndex ? ' sel' : ''),
            onmousedown: (e: Event) => {
              e.preventDefault();
              this.input.value = d.name;
              this.submit();
            },
          },
          h('b', null, d.name),
          h('span', null, ` ${d.label}${d.aliases?.length ? ' (' + d.aliases.join(', ') + ')' : ''}`),
        ),
      );
    });
  }

  private hideAc() {
    this.acItems = [];
    this.acIndex = -1;
    this.ac.style.display = 'none';
  }

  focus(initial?: string) {
    this.input.focus();
    if (initial !== undefined) {
      this.input.value += initial;
      this.updateAutocomplete();
    }
  }

  private installGlobalKeys() {
    const app = this.app;
    window.addEventListener('keydown', (e) => {
      if (isDialogOpen()) return;
      const t = e.target as HTMLElement | null;
      const isCmd = t === this.input;
      const inField = !!t && !isCmd && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      const k = e.key.toLowerCase();

      // function keys work everywhere
      const fkeys: Record<string, () => void> = {
        f1: () => app.run('HELP'),
        f2: () => this.toggleExpand(),
        f3: () => app.toggle('osnap'),
        f7: () => app.toggle('grid'),
        f8: () => app.toggle('ortho'),
        f9: () => app.toggle('snapMode'),
        f10: () => app.toggle('polar'),
        f12: () => app.toggle('dynInput'),
      };
      if (fkeys[k] && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        fkeys[k]();
        return;
      }

      if (e.ctrlKey || e.metaKey) {
        if (inField) return;
        if (isCmd && this.input.value && ['c', 'v', 'x', 'a', 'z', 'y'].includes(k)) return;
        const map: Record<string, string> = e.shiftKey
          ? { c: 'COPYBASE', v: 'PASTEBLOCK', s: 'SAVEAS', z: 'REDO' }
          : { z: 'UNDO', y: 'REDO', c: 'COPYCLIP', v: 'PASTECLIP', x: 'CUTCLIP', a: 'SELECTALL', s: 'SAVE', o: 'OPEN', n: 'NEW', p: 'PLOT', '1': 'PROPERTIES', '9': 'COMMANDLINE' };
        const cmd = map[k];
        if (cmd) {
          e.preventDefault();
          closeMenu();
          if (cmd === 'COMMANDLINE') this.toggleExpand();
          else app.run(cmd);
        }
        return;
      }
      if (inField || isCmd || e.altKey) return;
      if (e.key === 'Escape') {
        closeMenu();
        app.cancel();
        return;
      }
      if (e.key === 'Delete' && !app.input.pending && app.selection.size) {
        e.preventDefault();
        app.run('ERASE');
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        app.input.enter();
        return;
      }
      if (e.key.length === 1) {
        e.preventDefault();
        this.focus(e.key);
      }
    });
  }
}
