import type { App } from '../../app/app';
import type { Shell } from '../../ui/shell';
import './smart.css';
import { gapPointsOf, portsOf } from './common';
import { registerInline } from './inline';
import { registerJumps } from './jumps';
import { installStartupLayers, registerLines, SIGNAL_TYPES } from './lines';
import { registerLineTag } from './linetag';
import { installFlashHook } from './palette';
import { registerReports } from './reports';
import { registerRevisions } from './revisions';
import { registerTagging } from './tagging';

/** Smart P&ID tools: pipes, signal lines, line tags, inline breaks, line jumps, tagging, revisions, reports. */
export function registerPidSmart(app: App, shell: Shell) {
  const steps: [string, () => void][] = [
    ['flash', () => installFlashHook(app)],
    ['lines', () => registerLines(app)],
    ['startup-layers', () => installStartupLayers(app)],
    ['inline', () => registerInline(app)],
    ['jumps', () => registerJumps(app)],
    ['linetag', () => registerLineTag(app)],
    ['tagging', () => registerTagging(app)],
    ['revisions', () => registerRevisions(app)],
    ['reports', () => registerReports(app)],
  ];
  // each part is independent: one failing must not take the rest down
  for (const [name, fn] of steps) {
    try {
      fn();
    } catch (e) {
      console.error(`pid-smart: ${name} failed`, e);
    }
  }
  // pipes that end on these points stay connected when the symbol is dragged
  app.anchorsOf = (e) => (e.type === 'insert' ? [...portsOf(app.doc, e), ...(gapPointsOf(app.doc, e) ?? []), e.p] : []);
  try {
    buildRibbon(app, shell);
  } catch (e) {
    console.error('pid-smart: ribbon failed', e);
  }
}

function buildRibbon(app: App, shell: Shell) {
  const T = 'pid';
  const has = (cmd: string) => !!app.commands.get(cmd);
  const btn = (group: string, cmd: string, opts: { size?: 'lg' | 'sm'; label?: string } = {}) => {
    if (has(cmd)) shell.addButton(T, group, { cmd, ...opts });
  };

  shell.addGroup(T, 'lines', 'Lines');
  btn('lines', 'PIPE', { size: 'lg', label: 'Process Pipe' });
  btn('lines', 'PIPEMINOR', { label: 'Minor Pipe' });
  btn('lines', 'UTILITYLINE', { label: 'Utility' });
  btn('lines', 'SIGNAL', { label: 'Signal' });
  for (const t of SIGNAL_TYPES) btn('lines', t.cmd, { label: t.kw });

  shell.addGroup(T, 'edit', 'Edit');
  btn('edit', 'BREAKATSYMBOL', { label: 'Break at Symbol' });
  btn('edit', 'HEAL', { label: 'Heal' });
  btn('edit', 'LINEJUMP', { label: 'Line Jumps' });

  shell.addGroup(T, 'tagging', 'Tagging');
  btn('tagging', 'LINETAG', { size: 'lg', label: 'Line Tag' });
  btn('tagging', 'LINETAGUPDATE', { label: 'Update Tags' });
  btn('tagging', 'TAGNUMBER', { label: 'Tag Counters' });
  btn('tagging', 'AUTOTAG', { label: 'Auto Tag' });
  btn('tagging', 'RENUMBER', { label: 'Renumber' });
  btn('tagging', 'TAGCHECK', { label: 'Tag Check' });

  shell.addGroup(T, 'revisions', 'Revisions');
  btn('revisions', 'REVMARK', { size: 'lg', label: 'Rev Cloud' });
  btn('revisions', 'REVSET', { label: 'Set Rev' });
  btn('revisions', 'REVLIST', { label: 'Rev List' });
  btn('revisions', 'BASELINE', { label: 'Baseline' });
  btn('revisions', 'CHANGES', { label: 'Changes' });
  btn('revisions', 'AUTOCLOUD', { label: 'Auto Cloud' });

  shell.addGroup(T, 'reports', 'Reports');
  btn('reports', 'PIDCHECK', { size: 'lg', label: 'P&ID Check' });
  btn('reports', 'EQUIPLIST', { label: 'Equipment' });
  btn('reports', 'INSTINDEX', { label: 'Instruments' });
  btn('reports', 'VALVELIST', { label: 'Valves' });
  btn('reports', 'LINELIST', { label: 'Line List' });

  // PIDLAYERS sits with the core layer tools (added after them once the shell is complete)
  let added = false;
  const addLayers = () => {
    if (added || !has('PIDLAYERS')) return;
    added = true;
    shell.addButton('home', 'layers', { cmd: 'PIDLAYERS', label: 'P&ID Layers' });
  };
  app.on('ready', addLayers);
  if (document.body.classList.contains('ready')) addLayers();
}
