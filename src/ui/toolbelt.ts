// The tool bar at the bottom of the sheet, in reach of a thumb. The PHA workspaces bring their
// own (pha/workspace.ts); this is the one for Edit, plus what they share: line tools stay on
// until another tool is chosen, since a line seldom comes alone.

import type { App } from '../app/app';
import type { CommandContext, CommandDef } from '../app/commands';
import { h, svgIcon } from './dom';
import type { Shell } from './shell';
import { TOOL_ICONS } from './tool-icons';

export interface Tool {
  label: string;
  icon: string;
  key?: string;
  /** What it does, for the tooltip. */
  tip: string;
  /** Commands of the tool; with several, a tray above the bar offers them. */
  cmds: { cmd: string; label?: string }[];
}

const LINES = ['PIPE', 'PIPEMINOR', 'UTILITYLINE', 'SIGELEC', 'SIGPNEU', 'SIGSOFT', 'SIGCAP', 'SIGHYD', 'SIGEM', 'SIGMECH'];
/** The tools of Edit, in the order of the bar. */
export const EDIT_TOOLS: Tool[] = [
  { label: 'Select', icon: TOOL_ICONS.select, key: 'v', tip: 'Pick things, drag them to move them', cmds: [{ cmd: 'POINTER' }] },
  { label: 'View', icon: TOOL_ICONS.hand, key: 'h', tip: 'Look around without changing anything: drag to move, double-click to zoom in', cmds: [{ cmd: 'PAN' }] },
  { label: 'Line', icon: TOOL_ICONS.pipe, key: 'p', tip: 'Draw pipes and signal lines', cmds: LINES.map((cmd) => ({ cmd })) },
  { label: 'Valve', icon: TOOL_ICONS.valve, key: 'a', tip: 'Add a valve or fitting. On a pipe it cuts the pipe for you', cmds: [{ cmd: 'ADDVALVE' }] },
  { label: 'Instrument', icon: TOOL_ICONS.instrument, key: 'i', tip: 'Add an instrument bubble', cmds: [{ cmd: 'ADDINST' }] },
  { label: 'Equipment', icon: TOOL_ICONS.equipment, key: 'e', tip: 'Add a pump, vessel, exchanger and so on', cmds: [{ cmd: 'ADDEQUIP' }] },
  { label: 'Text', icon: TOOL_ICONS.text, key: 't', tip: 'Click a spot and type', cmds: [{ cmd: 'WRITE' }] },
  { label: 'Image', icon: TOOL_ICONS.image, key: 'g', tip: 'Add a picture: a logo, a seal, a photo', cmds: [{ cmd: 'IMAGEATTACH' }] },
  { label: 'Markup', icon: TOOL_ICONS.markup, key: 'm', tip: 'Red pen, clouds and notes', cmds: [{ cmd: 'RLPEN', label: 'Pen' }, { cmd: 'RLCLOUD', label: 'Cloud' }, { cmd: 'RLNOTE', label: 'Note' }, { cmd: 'RLADD', label: 'Straight line' }, { cmd: 'RLDELETE', label: 'Cross out' }] },
  { label: 'Eraser', icon: TOOL_ICONS.eraser, key: 'x', tip: 'Rub over things to remove them', cmds: [{ cmd: 'ERASER' }] },
];
/** These may run in between without ending a tool that stays on. */
const PASSING = new Set(['UNDO', 'REDO', 'SAVE', 'SAVEAS', 'SHEETNEXT', 'SHEETPREV']);

export class Toolbelt {
  el: HTMLElement;
  private tray: HTMLElement;
  private tools: Tool[];
  private last = new Map<Tool, string>();
  /** The line tool that starts again by itself. */
  private staying: string | null = null;
  private running: CommandContext | null = null;

  constructor(
    private app: App,
    shell: Shell,
    openTools: () => void,
  ) {
    const has = (c: { cmd: string }) => !!app.commands.get(c.cmd);
    this.tools = EDIT_TOOLS.map((t) => ({ ...t, cmds: t.cmds.filter(has) })).filter((t) => t.cmds.length);

    this.tray = h('div', { class: 'tray edit-tray', hidden: true });
    this.el = h(
      'nav',
      { class: 'belt edit-belt', 'aria-label': 'Tools' },
      this.tools.map((t) => beltButton(t.label, t.icon, `${t.tip}${t.key ? ` (${t.key.toUpperCase()})` : ''}`, () => this.choose(t), { 'data-tool': t.cmds[0].cmd })),
      h('span', { class: 'belt-sep' }),
      beltButton('All tools', TOOL_ICONS.all, 'Every tool, and search ( / )', openTools),
    );
    // keep the keyboard on the drawing
    shell.beltHost.addEventListener('mousedown', (e) => (e.target as HTMLElement).closest('button') && e.preventDefault());
    shell.beltHost.append(this.tray, this.el);
    app.on('command-start', (def: CommandDef) => {
      this.running = app.active;
      if (this.staying && def.name !== this.staying && !PASSING.has(def.name)) this.staying = null;
      this.paint();
    });
    app.on('command-end', (def: CommandDef) => void this.ended(def));
    // Esc drops a half-drawn line; with nothing drawn it puts the tool down
    app.on('escape', () => {
      if (!app.active?.answered) this.staying = null;
    });
    this.paint();
  }

  /** Start the tool with this letter in the workspace that is showing. */
  key(letter: string): boolean {
    if (document.body.dataset.workspace && document.body.dataset.workspace !== 'edit') {
      const b = document.querySelector<HTMLElement>(`.pha-toolbar [data-key="${CSS.escape(letter)}"]`);
      b?.click();
      return !!b;
    }
    const t = this.tools.find((x) => x.key === letter);
    if (t) this.choose(t);
    return !!t;
  }

  private choose(t: Tool) {
    this.start(this.last.get(t) ?? t.cmds[0].cmd);
  }

  private start(cmd: string) {
    this.app.renderer.over.focus({ preventScroll: true });
    this.staying = LINES.includes(cmd) ? cmd : null;
    void this.app.run(cmd);
  }

  private async ended(def: CommandDef) {
    const idle = def.name === this.staying && !this.running?.answered && !this.running?.cancelled;
    // Done with nothing drawn: enough lines
    if (idle) this.staying = null;
    this.paint();
    const again = this.staying;
    if (!again) return;
    await this.app.idle();
    if (this.staying !== again || this.app.active) return;
    // (the workspace may have changed)
    if (!this.app.refuses(again)) return void this.app.run(again);
    this.staying = null;
    this.paint();
  }

  /** Show which tool is on, and its variants. */
  private paint() {
    const on = this.app.active?.def.name ?? this.staying;
    const tool = this.tools.find((t) => t.cmds.some((c) => c.cmd === on)) ?? (on ? null : this.tools[0]);
    if (tool && on) this.last.set(tool, on);
    this.el.querySelectorAll<HTMLElement>('[data-tool]').forEach((b, i) => {
      b.classList.toggle('running', this.tools[i] === tool);
      b.setAttribute('aria-pressed', String(this.tools[i] === tool));
    });
    const variants = tool && tool.cmds.length > 1 ? tool.cmds : [];
    this.tray.hidden = !variants.length;
    this.tray.replaceChildren(
      ...variants.map(({ cmd, label }) => {
        const def = this.app.commands.get(cmd)!;
        return h('button', { class: 'tray-btn' + (cmd === on ? ' running' : ''), title: def.description ?? def.label, 'data-cmd': cmd, onclick: () => this.start(cmd) }, h('span', { html: svgIcon(def.icon, 20) }), label ?? def.label);
      }),
    );
  }
}

export function beltButton(label: string, icon: string, title: string, action: () => void, attrs: Record<string, string> = {}): HTMLButtonElement {
  return h('button', { class: 'belt-btn', title, onclick: action, ...attrs }, h('span', { class: 'ico', html: svgIcon(icon, 24) }), h('span', { class: 'lbl' }, label));
}
