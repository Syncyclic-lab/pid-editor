// The shortcut index: every key and every typed short form, by workspace. A click runs it, in the
// workspace it is listed under. Built from the lists the keys themselves come from.

import type { App } from '../app/app';
import type { CommandDef } from '../app/commands';
import type { Workspace } from '../pha/register';
import { PREP_COMMANDS, PREP_TOOLS, UPDATE_TOOLS, WORKSPACE_LABEL } from '../pha/tool-lists';
import { closeAllDialogs, openDialog } from './dialog';
import { h } from './dom';
import { CTRL, CTRL_SHIFT, FKEYS } from './keyboard';
import type { Shell } from './shell';
import { TOOL_ICONS } from './tool-icons';
import { EDIT_TOOLS } from './toolbelt';

const WORKSPACES: Workspace[] = ['edit', 'prep', 'update'];
const SWITCH: Record<Workspace, string> = { edit: 'EDITMODE', prep: 'PHAPREP', update: 'PHAUPDATE' };

export interface Shortcut {
  label: string;
  /** Pressed together, or the word to type. */
  keys: string[];
  title?: string;
  /** What a click runs; without any it is only something to know. */
  cmd?: string;
  /** Letter of a tool on the bar (it is started from there, so that it stays on). */
  tool?: string;
}
export interface Section {
  title: string;
  items: Shortcut[];
}

const FIND = 'FINDER';
const key = (label: string, cmd: string, ...keys: string[]): Shortcut => ({ label, cmd, keys });
const info = (label: string, ...keys: string[]): Shortcut => ({ label, keys });

/** Keys that are the same in every workspace, as far as their command runs there. */
export const COMMON: Section[] = [
  {
    title: 'Change',
    items: [
      key('Undo', 'UNDO', 'Ctrl', 'Z'),
      key('Redo', 'REDO', 'Ctrl', 'Y'),
      key('Redo', 'REDO', 'Ctrl', 'Shift', 'Z'),
      key('Delete what is picked', 'ERASE', 'Delete'),
      key('Duplicate', 'DUPLICATE', 'Ctrl', 'D'),
      key('Copy', 'COPYCLIP', 'Ctrl', 'C'),
      key('Cut', 'CUTCLIP', 'Ctrl', 'X'),
      key('Paste', 'PASTECLIP', 'Ctrl', 'V'),
      key('Copy with base point', 'COPYBASE', 'Ctrl', 'Shift', 'C'),
      key('Paste as group', 'PASTEBLOCK', 'Ctrl', 'Shift', 'V'),
      key('Create group', 'GROUP', 'Ctrl', 'G'),
      key('Pick everything', 'SELECTALL', 'Ctrl', 'A'),
      key('Find and replace text', 'FIND', 'Ctrl', 'F'),
    ],
  },
  {
    title: 'Look around',
    items: [
      key('Find a tool, a tag or a sheet', FIND, '/'),
      key('Find a tool, a tag or a sheet', FIND, 'Ctrl', 'K'),
      key('Show the whole sheet', 'ZOOMEXTENTS', '0'),
      key('Zoom in', 'ZOOMIN', '+'),
      key('Zoom out', 'ZOOMOUT', '−'),
      key('Next sheet', 'SHEETNEXT', 'Page Down'),
      key('Previous sheet', 'SHEETPREV', 'Page Up'),
    ],
  },
  {
    title: 'Files and panels',
    items: [
      key('Open', 'OPEN', 'Ctrl', 'O'),
      key('New blank sheet', 'NEW', 'Ctrl', 'N'),
      key('Save', 'SAVE', 'Ctrl', 'S'),
      key('Save as', 'SAVEAS', 'Ctrl', 'Shift', 'S'),
      key('Print to PDF', 'PLOT', 'Ctrl', 'P'),
      key('Details of what is picked', 'PROPERTIES', 'Ctrl', '1'),
      key('Getting around', 'HELP', 'F1'),
      key('This index', 'SHORTCUTS', '?'),
    ],
  },
  {
    title: 'Drawing help, on or off',
    items: [
      key('Snap to symbols and lines', 'OSNAPTOGGLE', 'F3'),
      key('Show grid', 'GRID', 'F7'),
      key('Straight lines only', 'ORTHO', 'F8'),
      key('Snap to grid', 'SNAP', 'F9'),
      key('Snap to angles', 'POLAR', 'F10'),
    ],
  },
  {
    title: 'On the sheet',
    items: [
      info('Finish, or change the text of what is picked', 'Enter'),
      info('Cancel, or pick nothing', 'Esc'),
      info('Move the sheet: hold and drag', 'Space'),
      info('Move the sheet, or what is picked', 'Arrows'),
      info('Move what is picked further', 'Shift', 'Arrows'),
      info('Next or previous open sheet tab', 'Ctrl', 'Page Down / Up'),
    ],
  },
];

/** Commands the keys above should cover, from the lists the keyboard goes by. */
export const boundKeys = (): { cmd: string; keys: string[] }[] => {
  const name = (k: string) => (k.length === 1 ? k.toUpperCase() : k);
  const of = (map: Record<string, string>, ...first: string[]) => Object.entries(map).map(([k, cmd]) => ({ cmd, keys: [...first, name(k)] }));
  return [...of(CTRL, 'Ctrl'), ...of(CTRL_SHIFT, 'Ctrl', 'Shift'), ...of(FKEYS)];
};

/** Steps of other commands; nobody starts them by name. */
const INTERNAL = new Set(['GRIPEDIT', 'CADPLACE', 'WORKNOTEEDIT', 'RLNOTEEDIT']);

const OWN: Record<Exclude<Workspace, 'edit'>, string[]> = {
  prep: [...PREP_TOOLS.flatMap((t) => (t && t.cmd !== 'PAN' ? [t.cmd] : [])), 'PHANODE', 'PHANODECSV'],
  update: [...UPDATE_TOOLS.flatMap((t) => (t && t.cmd !== 'PAN' && t.cmd !== 'POINTER' ? [t.cmd] : [])), 'PHACSV'],
};
const SWITCHES = ['EDITMODE', 'PHAPREP', 'PHAUPDATE', 'WORKSPACE'];

/** The letters of the tool bar. */
export function toolKeys(w: Workspace): Section {
  const tools = w === 'edit' ? EDIT_TOOLS : (w === 'prep' ? PREP_TOOLS : UPDATE_TOOLS).filter((t) => !!t);
  return { title: 'Tools', items: tools.flatMap((t) => (t.key ? [{ label: t.label, keys: [t.key.toUpperCase()], tool: t.key }] : [])) };
}

export const commonKeys = (w: Workspace): Section[] =>
  COMMON.map((s) => ({ ...s, items: s.items.filter((i) => w !== 'prep' || !i.cmd || i.cmd === FIND || PREP_COMMANDS.has(i.cmd)) })).filter((s) => s.items.length);

/** What to type in the search for a command: its shortest form. */
export const shortForm = (d: Pick<CommandDef, 'name' | 'aliases'>): string => [d.name, ...(d.aliases ?? [])].reduce((a, b) => (b.length < a.length ? b : a));

/** The typed forms. `subjects`: commands by subject, as "All tools" shows them. */
export function typedForms(w: Workspace, all: CommandDef[], subjects: { title: string; cmds: string[] }[]): Section[] {
  const defs = new Map(all.filter((d) => !INTERNAL.has(d.name)).map((d) => [d.name, d]));
  const used = new Set<string>();
  const section = (title: string, cmds: string[], ok: (cmd: string) => boolean = () => true): Section => ({
    title,
    items: cmds.flatMap((c) => {
      const d = defs.get(c);
      if (!d || used.has(c) || !ok(c)) return [];
      used.add(c);
      return [{ label: d.label, keys: [shortForm(d)], title: d.description, cmd: c }];
    }),
  });
  const out: Section[] = [];
  if (w !== 'edit') out.push(section(WORKSPACE_LABEL[w], OWN[w]));
  out.push(section('Workspaces', SWITCHES));
  if (w !== 'update') {
    const pha = new Set([...OWN.prep, ...OWN.update]);
    const here = (c: string) => (w === 'prep' ? PREP_COMMANDS.has(c) : !pha.has(c) || c === 'ERASER');
    for (const s of subjects) out.push(section(s.title, s.cmds, here));
    out.push(section('More', [...defs.keys()], here));
  }
  return out.filter((s) => s.items.length);
}

/** Keep what has all words of the query in its name, keys or description. */
export function filterSections(sections: Section[], query: string): Section[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (s: Section, i: Shortcut) => {
    const text = `${s.title} ${i.label} ${i.keys.join('+')} ${i.title ?? ''} ${i.cmd ?? ''}`.toLowerCase();
    return words.every((w) => text.includes(w));
  };
  return sections.map((s) => ({ ...s, items: s.items.filter((i) => hit(s, i)) })).filter((s) => s.items.length);
}

export function installShortcuts(app: App, shell: Shell, to: { tool(letter: string): boolean; openTools(): void }) {
  const here = (): Workspace => (WORKSPACES as string[]).includes(document.body.dataset.workspace ?? '') ? (document.body.dataset.workspace as Workspace) : 'edit';

  const go = async (w: Workspace, s: Shortcut) => {
    closeAllDialogs();
    if (here() !== w) await app.run(SWITCH[w]);
    app.renderer.over.focus({ preventScroll: true });
    if (s.tool) to.tool(s.tool);
    else if (s.cmd === FIND) to.openTools();
    else if (s.cmd) void app.run(s.cmd);
  };

  const show = () => {
    let at = here();
    const subjects = shell.subjects();
    const lists = Object.fromEntries(WORKSPACES.map((w) => [w, { keys: [toolKeys(w), ...commonKeys(w)], typed: typedForms(w, app.commands.all(), subjects) }])) as Record<Workspace, { keys: Section[]; typed: Section[] }>;
    const field = h('input', { type: 'search', placeholder: 'Search the shortcuts', 'aria-label': 'Search the shortcuts', autocomplete: 'off', spellcheck: false });
    const tabs = h('div', { class: 'keys-tabs', role: 'tablist' });
    const list = h('div', { class: 'keys-list', role: 'tabpanel' });
    const found = (w: Workspace) => ({ keys: filterSections(lists[w].keys, field.value), typed: filterSections(lists[w].typed, field.value) });

    const row = (s: Shortcut) => {
      const inside = [h('span', null, s.label), h('span', null, s.keys.map((k) => h('kbd', null, k)))];
      return s.cmd || s.tool ? h('button', { type: 'button', class: 'keys-row', title: s.title, 'data-cmd': s.cmd, 'data-key': s.tool, onclick: () => void go(at, s) }, inside) : h('div', { class: 'keys-row' }, inside);
    };
    const columns = (sections: Section[]) => h('div', { class: 'keys-cols' }, sections.map((s) => h('section', null, h('h4', null, s.title), s.items.map(row))));
    const render = () => {
      tabs.replaceChildren(
        ...WORKSPACES.map((w) => {
          const f = field.value.trim() ? found(w) : null;
          const n = f && [...f.keys, ...f.typed].reduce((sum, s) => sum + s.items.length, 0);
          return h('button', { type: 'button', class: 'keys-tab', role: 'tab', 'data-ws': w, 'aria-selected': String(w === at), onclick: () => ((at = w), render()) }, WORKSPACE_LABEL[w], n === null ? null : h('span', null, n));
        }),
      );
      const { keys, typed } = found(at);
      list.replaceChildren(
        ...(keys.length ? [h('h3', null, 'Keys'), columns(keys)] : []),
        ...(typed.length ? [h('h3', null, 'Typed shortcuts'), h('p', null, 'Press / and type one of these, then Enter.', at === 'update' ? ' The ones listed under Edit work here too.' : ''), columns(typed)] : []),
        ...(keys.length || typed.length ? [] : [h('p', null, `No shortcut in ${WORKSPACE_LABEL[at]} matches "${field.value.trim()}".`)]),
      );
    };
    field.addEventListener('input', render);
    render();
    // Enter in the search runs the first one found
    const first = (e: Event) => {
      e.preventDefault();
      if (field.value.trim()) list.querySelector<HTMLElement>('button.keys-row')?.click();
    };
    void openDialog({ title: 'Shortcut index', width: 980, content: h('form', { class: 'keys', onsubmit: first }, h('div', { class: 'keys-head' }, tabs, field), list), buttons: [{ label: 'Close', value: 'close' }] });
  };

  app.register({ name: 'SHORTCUTS', aliases: ['?', 'KEYS'], label: 'Shortcut index', icon: TOOL_ICONS.keys, shortcut: '?', description: 'Every shortcut of Edit, PHA Prep and PHA Update; click one to run it', transparent: true, repeatable: false, run: show });
  shell.addButton('view', 'panels', { cmd: 'SHORTCUTS' });
}
