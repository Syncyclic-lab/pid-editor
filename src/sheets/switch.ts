// The sheet on screen, in the top bar: its name opens the list of sheets, the arrows step
// through them.

import { h, svgIcon } from '../ui/dom';
import type { Shell } from '../ui/shell';
import { type SheetManager, shortName } from './manager';

export function sheetSwitch(shell: Shell, mgr: SheetManager, toggleList: () => void) {
  const step = (by: 1 | -1, label: string, path: string) => h('button', { class: 'tbtn sheet-step', title: `${label} (Page ${by > 0 ? 'Down' : 'Up'})`, 'aria-label': label, html: svgIcon(path, 20), onclick: () => void mgr.step(by) });
  const prev = step(-1, 'Previous sheet', '<path d="M14.5 5.5L8 12l6.5 6.5"/>');
  const next = step(1, 'Next sheet', '<path d="M9.5 5.5L16 12l-6.5 6.5"/>');
  const count = h('span', { class: 'sheet-count' });
  const open = h('button', { class: 'sheet-open', title: 'All sheets', onclick: toggleList }, shell.titleEl, count, h('span', { class: 'sheet-caret', html: svgIcon('<path d="M7 10l5 5 5-5"/>', 16) }));
  shell.sheetTitle = () => {
    const s = mgr.set && mgr.attached ? mgr.sheet(mgr.active) : undefined;
    return s && shortName(s);
  };
  const render = () => {
    shell.updateTitle();
    const set = mgr.set;
    if (!set) {
      shell.where.replaceChildren(shell.titleEl);
      return;
    }
    if (!open.contains(shell.titleEl)) open.prepend(shell.titleEl);
    const many = set.pages > 1;
    shell.where.replaceChildren(...(many ? [prev, open, next] : [open]));
    count.textContent = many && mgr.attached ? `${mgr.active} of ${set.pages}` : '';
    prev.disabled = mgr.active <= 1;
    next.disabled = mgr.active >= set.pages;
  };
  for (const ev of ['set', 'meta', 'active'] as const) mgr.on(ev, render);
  render();
}
