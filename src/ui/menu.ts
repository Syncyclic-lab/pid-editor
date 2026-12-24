// The menu behind the button at the top left: files, panels, and how the app behaves.

import type { App } from '../app/app';
import { WHEEL_MODES, type WheelMode } from '../app/wheel';
import { openDialog } from './dialog';
import { h, svgIcon } from './dom';
import type { HintBar } from './hintbar';
import { ICONS } from './icons';
import type { Shell } from './shell';
import { TOOL_ICONS } from './tool-icons';

const FILE: [string, string][] = [['OPEN', 'Open'], ['NEW', 'New blank sheet'], ['SAVE', 'Save project'], ['EXPORT', 'Export'], ['SHEETEXPORT', 'Export the whole set'], ['PLOT', 'Print to PDF'], ['SHEETRESET', 'Start over'], ['SHEETCLOSE', 'Close the set']];

export function installMenu(app: App, shell: Shell, hint: HintBar, openTools: () => void) {
  let el: HTMLElement | null = null;
  const close = () => {
    el?.remove();
    el = null;
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', away, true);
    document.removeEventListener('keydown', esc, true);
  };
  const away = (e: Event) => !el?.contains(e.target as Node) && !btn.contains(e.target as Node) && close();
  const esc = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    close();
  };
  const item = (label: string, action: () => void, o: { icon?: string; key?: string } = {}) =>
    h('button', { class: 'menu-item', onclick: () => (close(), action()) }, h('span', { class: 'ico', html: o.icon ? svgIcon(o.icon, 20) : '' }), h('span', { class: 'grow' }, label), o.key ? h('kbd', null, o.key) : null);
  const check = (label: string, get: () => boolean, set: () => void) => {
    const box = h('input', { type: 'checkbox', checked: get() });
    box.addEventListener('change', () => {
      set();
      box.checked = get();
    });
    return h('label', { class: 'menu-item' }, box, h('span', { class: 'grow' }, label));
  };
  const section = (title: string, ...items: (HTMLElement | null)[]) => h('section', null, h('h3', null, title), items);

  const open = () => {
    const can = (cmd: string) => !!app.commands.get(cmd) && !app.refuses(cmd) && (!cmd.startsWith('SHEET') || !!app.sheetScope?.active());
    const wheel = h('select', { class: 'menu-select' }, (Object.entries(WHEEL_MODES) as [WheelMode, string][]).map(([v, label]) => h('option', { value: v }, label)));
    wheel.value = app.settings.wheel;
    wheel.addEventListener('change', () => app.setSetting('wheel', wheel.value as WheelMode));
    el = h(
      'div',
      { class: 'menu', role: 'dialog', 'aria-label': 'Menu' },
      section('File', ...FILE.filter(([c]) => can(c)).map(([c, label]) => {
        const def = app.commands.get(c)!;
        return item(label, () => void app.run(c), { icon: def.icon, key: def.shortcut });
      })),
      section('Panels', ...shell.availablePanels().map((p) => check(p.title, () => shell.panelOpen(p.id), () => shell.togglePanel(p.id)))),
      section(
        'Screen',
        check('Dark mode', () => app.settings.theme === 'dark', () => void app.run('THEME')),
        check('Map of the sheet when zoomed in', () => app.settings.overview, () => app.setSetting('overview', !app.settings.overview)),
        app.settings.pencil === 'none' ? null : check('Draw with a finger too, not only the pencil', () => app.settings.pencil === 'both', () => app.setSetting('pencil', app.settings.pencil === 'both' ? 'only' : 'both')),
        h('label', { class: 'menu-item' }, h('span', { class: 'grow' }, 'Scrolling'), wheel),
      ),
      section('Drawing help', ...shell.aids.map((a) => check(a.label, a.get, a.toggle)), item('More drawing settings', () => void app.run('OSNAP')), item('Units and symbol size', () => void app.run('UNITS'))),
      section(
        'Help',
        item('All tools and search', openTools, { icon: TOOL_ICONS.search, key: '/' }),
        item('Shortcut index', () => void app.run('SHORTCUTS'), { icon: TOOL_ICONS.keys, key: '?' }),
        item('Getting around', () => void app.run('HELP'), { icon: ICONS.help, key: 'F1' }),
        item('Recent messages', () => void openDialog({ title: 'Recent messages', content: h('div', { class: 'recent' }, hint.recent().map((t) => h('p', null, t))) })),
      ),
    );
    document.body.append(el);
    btn.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', esc, true);
  };
  const btn = shell.iconButton(TOOL_ICONS.menu, 'Menu', () => (el ? close() : open()), 'menu-btn');
  shell.topbar.prepend(btn);
}
