// Bottom strip of open sheet tabs (like spreadsheet / layout tabs): the few sheets in active
// work stay one click (or Ctrl+PageUp / Ctrl+PageDown) away.

import { clear, h } from '../ui/dom';
import { type SheetManager, sheetName, shortName } from './manager';

export class SheetTabs {
  el: HTMLElement;
  private tabs: HTMLElement;
  private info: HTMLElement;

  constructor(
    private host: HTMLElement,
    private mgr: SheetManager,
    private showNavigator: () => void,
  ) {
    this.tabs = h('div', { class: 'st-tabs' });
    this.info = h('div', { class: 'st-info' });
    this.el = h(
      'div',
      { class: 'sheet-tabs' },
      h('button', { class: 'st-btn', title: 'Sheets panel', onclick: () => this.showNavigator(), html: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="4" y="3" width="13" height="16" rx="1"/><path d="M8 21h12V7"/></svg>' }),
      h('button', { class: 'st-btn', title: 'Previous sheet', onclick: () => this.mgr.step(-1) }, '‹'),
      h('button', { class: 'st-btn', title: 'Next sheet', onclick: () => this.mgr.step(1) }, '›'),
      this.tabs,
      this.info,
    );
    host.appendChild(this.el);
    for (const ev of ['set', 'meta', 'active'] as const) mgr.on(ev, () => this.render());
    this.render();
  }

  render() {
    const set = this.mgr.set;
    this.host.classList.toggle('with-sheet-tabs', !!set);
    this.el.style.display = set ? '' : 'none';
    clear(this.tabs);
    if (!set) return;
    for (const p of set.tabs) {
      const s = set.sheets[p - 1];
      if (!s) continue;
      const active = this.mgr.attached && this.mgr.active === p;
      const tab = h(
        'div',
        { class: 'st-tab' + (active ? ' active' : ''), title: `${sheetName(s)}\nPage ${p}${s.status === 'edited' ? ' · edited' : ''}` },
        s.status === 'edited' ? h('span', { class: 'st-dot', title: 'Edited' }) : null,
        h('span', { class: 'st-name' }, shortName(s)),
        set.tabs.length > 1
          ? h('button', {
              class: 'st-x',
              title: 'Close tab',
              onclick: (e: MouseEvent) => {
                e.stopPropagation();
                this.mgr.closeTab(p);
              },
            }, '×')
          : null,
      );
      tab.addEventListener('click', () => void this.mgr.openSheet(p));
      tab.addEventListener('auxclick', (e) => {
        if (e.button === 1) this.mgr.closeTab(p);
      });
      this.tabs.appendChild(tab);
    }
    const s = this.mgr.sheet(this.mgr.active);
    this.info.textContent = this.mgr.attached && s ? `Sheet ${s.page} of ${set.pages}` : `${set.pages} sheets`;
    this.tabs.querySelector('.st-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}
