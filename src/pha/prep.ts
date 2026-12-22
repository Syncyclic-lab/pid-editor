// What sets PHA Prep apart from the other workspaces: its tools stay on until another one (or
// Select) is chosen, and the drawing underneath is locked, so only highlights and boundaries can
// be picked (and the working checkboxes and notes, work.ts). In Edit and PHA Update it is the other way round: the highlights cannot be picked.

import type { PickScope } from '../app/app';
import type { CommandDef } from '../app/commands';
import type { HistoryEntry } from '../core/document';
import { entityGrips, moveGrip, translateEntity } from '../core/entity-utils';
import { type Vec2, sub } from '../core/geom';
import type { Entity } from '../core/types';
import { NODE_LAYER, type PhaCtx, WORK_LAYER, groupEntities, isCheck, isNodeGraphic, isPrepGraphic, isRedline, isRedlineSymbol, isWorkMark, paper } from './context';
import { PHA_ICONS } from './icons';
import { isNote, isNoteText, moveNoteGrip, noteGrips, withText } from './note';
import { moveWorkGrip, toggleCheck, workGrips, workMarkAt } from './work';

export const SELECT_TOOL = 'NODESELECT';
const TOOLS = new Set(['NODELINE', 'NODEAREA', 'NODEFLAG', 'NODELABEL', 'NODEERASE', 'WORKCHECK', 'WORKNOTE']);

/** Everything that runs in PHA Prep: its own tools, looking around, files and sheets. */
const PREP_COMMANDS = new Set([
  ...TOOLS, SELECT_TOOL, 'WORKNOTEEDIT', 'PHANODE', 'PHANODES', 'PHAPANEL', 'PHACSV', 'PHANODECSV', 'PHAPREP', 'PHAUPDATE', 'EDITMODE', 'WORKSPACE',
  // on highlights and boundaries only (the pick scope keeps the drawing out of reach)
  'SELECT', 'SELECTALL', 'ERASE', 'OOPS', 'MOVE', 'DUPLICATE', 'PROPERTIES', 'POINTER', 'UNDO', 'REDO', 'LIST',
  'ZOOM', 'ZOOMEXTENTS', 'ZOOMWINDOW', 'ZOOMPREVIOUS', 'ZOOMIN', 'ZOOMOUT', 'PAN', 'REGEN', 'FIND', 'DIST', 'ID', 'HELP',
  'THEME', 'GRID', 'SNAP', 'ORTHO', 'POLAR', 'OSNAP', 'OSNAPTOGGLE', 'LWDISPLAY', 'UNITS',
  'NEW', 'OPEN', 'SAVE', 'SAVEAS', 'EXPORT', 'PLOT', 'PRINTPREVIEW', 'PDFEXPORT', 'PNGEXPORT', 'SVGEXPORT', 'DXFOUT', 'BCLOSE',
  'SHEETS', 'SHEETOPEN', 'SHEETEXPORT', 'SHEETNEXT', 'SHEETPREV', 'SHEETGOTO', 'SHEETSETTINGS', 'SHEETCLOSE', 'LIVESHARE', 'LIVESTOP',
]);

/** The step only touched highlights and working marks, their layer or the drawing settings. */
const isPrepStep = (h: HistoryEntry) =>
  h.ops.every((o) => {
    if (o.k === 'ent') return [o.before, o.after].every((e) => !e || isPrepGraphic(e));
    return o.k === 'settings' || (o.k === 'layer' && (o.name === NODE_LAYER || o.name === WORK_LAYER) && !(o.before && o.after)); // created, not switched off
  });

/** Drag a grip of a highlight: an area keeps its fill and outline together, a boundary moves whole. */
export function movePart(parts: Entity[], e: Entity, index: number, p: Vec2): Entity[] {
  if (e.data?.['pha.kind'] === 'boundary') {
    const d = sub(p, entityGrips(e)[index]);
    return parts.map((x) => translateEntity(x, d));
  }
  const moved = moveGrip(e, index, p);
  const pts = moved.type === 'polyline' ? moved.pts : moved.type === 'hatch' ? moved.loops[0] : [];
  return parts.map((x) => (x.id === e.id ? moved : x.type === 'polyline' ? { ...x, pts } : x.type === 'hatch' ? { ...x, loops: [pts] } : x));
}

export interface PrepMode {
  /** Command of the tool that is on (Select when none). */
  readonly tool: string;
}

export function installPrep(c: PhaCtx, changed: () => void): PrepMode {
  const { app, store } = c;
  const inPrep = () => store.reg.workspace === 'prep';

  // ---------------------------------------------------------------- what can be picked and run
  const refuses = (def: CommandDef): string | undefined => {
    if (store.readOnly || !inPrep()) return;
    if (!PREP_COMMANDS.has(def.name)) return `${def.label} is not available in PHA Prep (the drawing is locked here). Switch to ${def.name.startsWith('RL') ? 'PHA Update' : 'Edit'} to use it.`;
    const step = def.name === 'REDO' ? app.doc.peekRedo() : def.name === 'UNDO' || def.name === 'OOPS' ? app.doc.peekUndo() : undefined;
    if (step && !isPrepStep(step)) return `"${step.label}" changed the drawing, which is locked in PHA Prep. Switch to Edit to ${def.name === 'REDO' ? 'redo' : 'undo'} it.`;
  };
  const scope: PickScope = {
    picks: (e) => store.readOnly || isPrepGraphic(e) === inPrep(),
    group: (e) => (isPrepGraphic(e) ? e.data!['pha.id'] : isRedlineSymbol(e) || isNote(e) ? e.data!['rl.id'] : undefined),
    first: (p) => (inPrep() ? workMarkAt(app.scene, p) : null),
    click: (e) => (inPrep() && isCheck(e) ? () => toggleCheck(app.doc, e.data!['pha.id']) : undefined),
    grips: (e) => (isNote(e) ? noteGrips(e) : isWorkMark(e) ? workGrips(e) : undefined),
    moveGrip: (e, index, p) => {
      if (isNote(e)) return moveNoteGrip(groupEntities(app.doc, 'rl.id', e.data!['rl.id']), e, index, p, paper(app.doc, 0.5));
      if (isWorkMark(e)) return moveWorkGrip(groupEntities(app.doc, 'pha.id', e.data!['pha.id']), e, index, p, paper(app.doc, 1));
      if (isNodeGraphic(e)) return movePart(groupEntities(app.doc, 'pha.id', e.data!['pha.id']), e, index, p);
      // a proposed symbol takes its bubble along; the bubble can be moved by itself
      if (!isRedlineSymbol(e)) return;
      const d = sub(p, entityGrips(e)[index]);
      return groupEntities(app.doc, 'rl.id', e.data!['rl.id']).filter((x) => e.type === 'insert' || x.type !== 'insert').map((x) => translateEntity(x, d));
    },
    // in PHA Update the drawing stays as it is: only markups follow the pointer
    grabs: (e) => store.reg.workspace !== 'update' || isRedline(e),
    drag: (e, d) => {
      // the words of a note move, its arrow keeps pointing at the same thing
      if (!isNoteText(e) || app.pickable([e.id]).length !== app.selection.size) return;
      return withText(groupEntities(app.doc, 'rl.id', e.data!['rl.id']), { ...e, p: { x: e.p.x + d.x, y: e.p.y + d.y } });
    },
    dragOnly: () => !store.readOnly && inPrep(),
    refuses,
  };
  app.setScope(scope);
  // double-click would open the text editor or the Properties panel
  app.editors.unshift((e) => isPrepGraphic(e));

  // ---------------------------------------------------------------- tools stay on
  let tool: string | null = null;
  const choose = (next: string | null) => {
    if (next === tool) return;
    tool = next;
    changed();
  };
  const toolRunning = () => !!app.active && TOOLS.has(app.active.def.name);

  /** Commands and sheet switches asked for so far are done. */
  const quiet = async () => {
    for (;;) {
      const jobs = [app.idle(), c.sheets()?.settled()];
      await Promise.all(jobs);
      if (jobs[0] === app.idle() && jobs[1] === c.sheets()?.settled()) return;
    }
  };
  let resuming = false;
  // each highlight is a run (and an undo step) of its own; the next one starts by itself, also
  // after something else ran in between (undo, save, another sheet)
  app.on('command-end', async () => {
    if (!tool || resuming) return;
    resuming = true;
    await quiet();
    resuming = false;
    if (tool && !app.active) void app.run(tool);
  });
  app.on('command-start', (def: CommandDef) => {
    if (!TOOLS.has(def.name)) return;
    if (app.selection.size) app.clearSelection();
    choose(def.name);
    store.setWorkspace('prep');
  });
  // Esc drops a half-drawn highlight; with nothing drawn it leaves the tool
  app.on('escape', () => {
    if (!app.active || (toolRunning() && !app.active.answered)) choose(null);
  });
  store.on((why) => {
    const orphaned = why === 'nodes' && !store.reg.nodes.length; // the last node was deleted
    if (why === 'load' || !inPrep() || orphaned) {
      choose(null);
      if (toolRunning()) app.cancel();
    }
  });

  app.register({
    name: SELECT_TOOL,
    label: 'Select',
    icon: PHA_ICONS.select,
    description: 'Select highlights, boundaries and notes to move, reshape (grips) or delete them, and click checkboxes to tick them. The drawing itself is locked.',
    transparent: true,
    repeatable: false,
    run: () => {
      store.setWorkspace('prep');
      choose(null);
      if (app.active) app.cancel();
    },
  });

  return {
    get tool() {
      return tool ?? SELECT_TOOL;
    },
  };
}
