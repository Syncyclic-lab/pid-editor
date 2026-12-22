// What an empty window shows: how to begin, earlier drawings, and how to get around.

import type { App } from '../app/app';
import { h, svgIcon } from './dom';
import { ICONS } from './icons';
import type { Shell } from './shell';

const MOVES: [string, string, string][] = [
  ['Mouse', 'Wheel zooms', 'Hold the wheel or the space bar and drag to move'],
  ['Trackpad', 'Pinch zooms', 'Slide two fingers to move'],
  ['Touch', 'Pinch zooms', 'Drag with one finger to move'],
];

export function installStart(app: App, shell: Shell) {
  const el = h(
    'section',
    { class: 'start' },
    h(
      'div',
      { class: 'start-card' },
      h('h1', null, 'Open a P&ID to start'),
      h('p', { class: 'start-lead' }, 'PDF, DWG, DXF or a saved project. You can also drop the file anywhere on this page. It stays on this device.'),
      h(
        'div',
        { class: 'start-acts' },
        h('button', { class: 'btn primary big', onclick: () => app.run('OPEN') }, h('span', { html: svgIcon(ICONS.open, 22) }), 'Open a file'),
        h('button', { class: 'btn big', onclick: () => hide() }, 'Blank sheet'),
      ),
      shell.startSlot,
      h('dl', { class: 'start-moves' }, MOVES.map(([who, zoom, move]) => h('div', null, h('dt', null, who), h('dd', null, zoom), h('dd', null, move)))),
    ),
  );
  const show = () => {
    if (app.doc.entities.size || app.active) return;
    el.hidden = false;
    document.body.classList.add('starting');
  };
  const hide = () => {
    el.hidden = true;
    document.body.classList.remove('starting');
  };
  hide();
  shell.canvasHost.after(el);
  app.on('ready', show);
  app.on('set-closed', show);
  app.on('command-start', (def: { name: string }) => def.name !== 'OPEN' && hide());
  app.doc.on('change', () => app.doc.entities.size && hide());
  app.on('sheet-open', hide);
}
