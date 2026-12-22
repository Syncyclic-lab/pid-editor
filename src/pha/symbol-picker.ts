// The palette over the Valve / Equipment / Instrument buttons. It answers the command's prompt.

import type { App } from '../app/app';
import type { PidKind } from '../core/types';
import type { PickItem } from '../pid/library/dialogs';
import { allPickItems } from '../pid/library/place';
import { getPrefs, refKey } from '../pid/library/store';
import { shortLabel } from '../pid/library/symbols';
import { thumbSvg } from '../pid/library/thumbs';
import { h } from '../ui/dom';
import { isRedline } from './context';
import { SIZES, matches, sizeFromCircles } from './redline-symbol';

export interface Family {
  cmd: string;
  /** 'valve or fitting' */
  what: string;
  categories: string[];
  kinds: PidKind[];
}

/** Kept while the page is open. Size 0: like the drawing's own symbols. */
export const pickerState = { size: 0, tag: '' };

export function drawingSize(app: App): number {
  const unit = app.doc.settings.symbolScale || 1;
  const radii: number[] = [];
  for (const e of app.doc.entities.values()) {
    if (isRedline(e)) continue;
    for (const p of app.scene.prims(e)) if (p.k === 'arc' && p.full) radii.push(p.r / unit);
  }
  return sizeFromCircles(radii);
}

/** Symbols of a family: recently used first, then the catalogue, My Library and the drawing's own blocks. */
export function familyItems(app: App, f: Family): PickItem[] {
  const own = (i: PickItem) => (i.ref.source === 'builtin' ? f.categories.includes(i.def.category ?? '') : f.kinds.includes(i.def.pid?.kind ?? 'other'));
  const rank = { builtin: 0, user: 1, drawing: 2 };
  const items = allPickItems(app).filter(own).sort((a, b) => rank[a.ref.source] - rank[b.ref.source]);
  const recent = getPrefs().recent.map((k) => items.find((i) => refKey(i.ref) === k)).filter((i): i is PickItem => !!i).slice(0, 6);
  return [...recent, ...items.filter((i) => !recent.includes(i))];
}

/** What a typed answer means: a tile's key, else the first match in the family, else in the whole library. */
export function findItem(app: App, f: Family, text: string): PickItem | undefined {
  const all = allPickItems(app);
  const t = text.trim();
  if (!t) return;
  const exact = all.find((i) => refKey(i.ref) === t || i.def.name.toLowerCase() === t.toLowerCase());
  return exact ?? [...familyItems(app, f), ...all].find((i) => matches(i.def, t));
}

const percent = (s: number) => `${Math.round(s * 100)}%`;

/** Show the palette; returns what closes it. */
export function openPicker(app: App, f: Family): () => void {
  const search = h('input', { type: 'search', class: 'rls-search', placeholder: 'Search all symbols', spellcheck: false });
  const tag = h('input', { type: 'text', class: 'rls-tag', placeholder: 'optional', value: pickerState.tag, spellcheck: false });
  const size = h('select', { class: 'rls-size' }, h('option', { value: '0' }, `Auto (${percent(drawingSize(app))})`), SIZES.map((s) => h('option', { value: String(s) }, percent(s))));
  size.value = String(pickerState.size);
  const grid = h('div', { class: 'rls-grid' });
  const el = h(
    'div',
    { class: 'rls-picker' + (f.cmd.startsWith('RL') ? ' red' : ''), role: 'dialog', 'aria-label': `Pick a ${f.what}` },
    search,
    grid,
    h('div', { class: 'rls-foot' }, h('label', { title: 'Shown on the first symbol you place' }, 'Tag', tag), h('label', { title: 'Compared with the library symbols. Auto matches the instrument bubbles on this sheet.' }, 'Size', size)),
  );
  const pick = (key: string) => app.input.submitText(key);
  const fill = () => {
    const q = search.value.trim();
    const items = q ? [...new Map([...familyItems(app, f), ...allPickItems(app)].map((i) => [refKey(i.ref), i])).values()].filter((i) => matches(i.def, q)) : familyItems(app, f);
    grid.replaceChildren(
      ...items.map((i) =>
        h(
          'button',
          { class: 'rls-tile', type: 'button', title: i.def.description || i.def.name, 'data-key': refKey(i.ref), onclick: () => pick(refKey(i.ref)) },
          h('span', { class: 'rls-thumb', html: thumbSvg(i.def, i.deps) }),
          h('span', { class: 'rls-name' }, shortLabel(i.def)),
        ),
      ),
    );
    if (!items.length) grid.append(h('div', { class: 'pha-empty' }, 'No symbols match.'));
  };
  search.addEventListener('input', fill);
  tag.addEventListener('input', () => (pickerState.tag = tag.value));
  size.addEventListener('change', () => (pickerState.size = Number(size.value)));
  el.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') app.escape();
    else if (e.key === 'Enter' && (e.target === search || e.target === tag)) {
      e.preventDefault();
      grid.querySelector<HTMLElement>('.rls-tile')?.click();
    }
  });
  fill();
  document.body.append(el);
  // above its button in the tool bar
  const at = document.querySelector(`.belt-host :is([data-cmd="${f.cmd}"], [data-tool="${f.cmd}"])`)?.getBoundingClientRect();
  const host = app.canvasHost.getBoundingClientRect();
  const shown = !!at?.width;
  el.style.left = `${Math.max(8, Math.min(shown ? at.left + at.width / 2 - el.offsetWidth / 2 : host.left + 12, window.innerWidth - el.offsetWidth - 8))}px`;
  el.style.bottom = `${window.innerHeight - (shown ? at.top : host.bottom) + 12}px`;
  // (a keyboard would cover the symbols on a tablet)
  if (app.input.pointer !== 'touch') search.focus();
  return () => {
    el.remove();
    app.renderer.over.focus();
  };
}
