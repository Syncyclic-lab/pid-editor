// One place for everything that is not in the tool bar: all tools by subject, and a search over
// tools, tag numbers and text on the sheet, and the other sheets.

import type { App } from '../app/app';
import type { CommandDef } from '../app/commands';
import type { Entity } from '../core/types';
import { groupedSymbols } from '../pid/library/logic';
import { h, svgIcon } from './dom';
import type { Shell } from './shell';

interface Hit {
  label: string;
  /** What kind of thing it is, or what it does. */
  about: string;
  icon?: string;
  go: () => void;
}

/** Other things to search (the sheets of a drawing set). */
export type FinderSource = (query: string) => Hit[];

export class Finder {
  sources: FinderSource[] = [];
  private el: HTMLElement;
  private field: HTMLInputElement;
  private list: HTMLElement;
  private hits: Hit[] = [];
  private at = 0;

  constructor(
    private app: App,
    private shell: Shell,
  ) {
    this.field = h('input', { type: 'search', class: 'finder-field', placeholder: 'Find a tool, a tag or a sheet', spellcheck: false, autocomplete: 'off', 'aria-label': 'Find a tool, a tag or a sheet' });
    this.list = h('div', { class: 'finder-list', role: 'listbox' });
    const box = h(
      'div',
      { class: 'finder-box', role: 'dialog', 'aria-label': 'All tools and search' },
      h('div', { class: 'finder-head' }, h('span', { class: 'finder-ico', html: svgIcon('<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/>', 20) }), this.field, h('button', { class: 'dock-x', title: 'Close', 'aria-label': 'Close', onclick: () => this.close() }, '×')),
      this.list,
      h('div', { class: 'finder-tools' }, shell.toolTabs, shell.toolPanels),
    );
    this.el = h('div', { class: 'finder', hidden: true, onpointerdown: (e: Event) => e.target === this.el && this.close() }, box);
    document.body.append(this.el);
    this.field.addEventListener('input', () => this.search());
    this.el.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') this.close();
      else if (e.key === 'Enter' && e.target === this.field) this.pick(this.hits[this.at]);
      else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && this.hits.length) {
        this.at = (this.at + (e.key === 'ArrowDown' ? 1 : -1) + this.hits.length) % this.hits.length;
        this.mark();
      } else return;
      e.preventDefault();
    });
    app.on('tool-chosen', () => this.close());
  }

  open() {
    // tools this workspace does not have are not offered
    for (const b of this.shell.toolPanels.querySelectorAll<HTMLElement>('.rbtn[data-cmd]')) b.hidden = !!this.app.refuses(b.dataset.cmd!);
    for (const g of this.shell.toolPanels.querySelectorAll<HTMLElement>('.rgroup')) g.hidden = !g.querySelector('.rgroup-items > :not([hidden])');
    this.el.hidden = false;
    this.field.value = '';
    this.search();
    if (this.app.input.pointer !== 'touch') this.field.focus();
  }

  close() {
    if (this.el.hidden) return;
    this.el.hidden = true;
    this.app.renderer.over.focus({ preventScroll: true });
  }

  private pick(hit: Hit | undefined) {
    if (!hit) return;
    this.close();
    hit.go();
  }

  private search() {
    const q = this.field.value.trim();
    this.el.classList.toggle('searching', !!q);
    this.at = 0;
    this.hits = q ? [...this.tools(q).slice(0, 7), ...this.onSheet(q).slice(0, 8), ...this.sources.flatMap((s) => s(q)).slice(0, 8)] : [];
    this.list.replaceChildren(
      ...this.hits.map((x) => h('button', { class: 'finder-hit', role: 'option', onclick: () => this.pick(x) }, h('span', { class: 'ico', html: svgIcon(x.icon, 20) }), h('span', { class: 'finder-label' }, x.label), h('span', { class: 'finder-about' }, x.about))),
    );
    if (q && !this.hits.length) this.list.append(h('p', { class: 'finder-none' }, `Nothing matches "${q}" among the tools, this sheet or the other sheets.`));
    this.mark();
  }

  private mark() {
    [...this.list.children].forEach((c, i) => c.classList.toggle('sel', i === this.at && !!this.hits.length));
    this.list.children[this.at]?.scrollIntoView({ block: 'nearest' });
  }

  private tools(q: string): Hit[] {
    const words = q.toLowerCase().split(/\s+/);
    const typed = this.app.commands.complete(q, 5); // command names and their short forms still work
    const said = this.app.commands.all().filter((d) => words.every((w) => `${d.label} ${d.description ?? ''}`.toLowerCase().includes(w)));
    const rank = (d: CommandDef) => (this.app.commands.get(q) === d ? 0 : d.label.toLowerCase().startsWith(words[0]) ? 1 : d.label.toLowerCase().includes(words[0]) ? 2 : 3);
    return [...new Set([...typed, ...said])]
      .filter((d) => !this.app.refuses(d.name))
      .sort((a, b) => rank(a) - rank(b))
      .map((d) => ({ label: d.label, about: (d.description ?? '').split(/[.:(]/)[0], icon: d.icon, go: () => void this.app.run(d.name) }));
  }

  private onSheet(q: string): Hit[] {
    const want = q.toLowerCase();
    const out: { e: Entity; text: string }[] = [];
    for (const e of this.app.doc.entities.values()) {
      const texts = e.type === 'insert' ? [e, ...groupedSymbols((n) => this.app.doc.blocks.get(n), e)].flatMap((s) => s.attribs.map((a) => a.value)) : e.type === 'text' || e.type === 'mtext' ? [e.text] : [];
      // a bubble shows its letters and number as two attributes
      if (e.type === 'insert' && texts.length > 1) texts.push(texts.join('-'));
      const text = texts.find((t) => t.toLowerCase().includes(want));
      if (text) out.push({ e, text });
    }
    return out
      .sort((a, b) => a.text.length - b.text.length)
      .map(({ e, text }) => ({ label: text.replace(/\s*\n\s*/g, ' ').slice(0, 60), about: e.type === 'insert' ? 'Symbol on this sheet' : 'Text on this sheet', icon: '<circle cx="12" cy="10" r="3"/><path d="M12 21c-5-5.5-7-8.3-7-11a7 7 0 0114 0c0 2.7-2 5.5-7 11z"/>', go: () => this.show(e) }));
  }

  /** Bring something on the sheet into view and pick it. */
  private show(e: Entity) {
    const app = this.app;
    const b = app.scene.bbox(e);
    const pad = 60 * (app.doc.settings.symbolScale || 1);
    app.view.fit({ minX: b.minX - pad, minY: b.minY - pad, maxX: b.maxX + pad, maxY: b.maxY + pad });
    app.select([e.id], false);
  }
}
