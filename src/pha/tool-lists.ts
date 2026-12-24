// The tools of the PHA workspaces and their keys: for their tool bars (workspace.ts) and for the
// shortcut index (ui/shortcuts.ts).

import { TOOL_ICONS } from '../ui/tool-icons';
import { PHA_ICONS } from './icons';
import type { Workspace } from './register';

export const WORKSPACE_LABEL: Record<Workspace, string> = { edit: 'Edit', prep: 'PHA Prep', update: 'PHA Update' };

export interface PhaTool {
  cmd: string;
  label: string;
  icon: string;
  key?: string;
}

export const SELECT_TOOL = 'NODESELECT';
/** These stay on until another tool is chosen. */
export const STAYING_TOOLS = new Set(['NODELINE', 'NODEAREA', 'NODEFLAG', 'NODELABEL', 'NODEERASE', 'WORKCHECK', 'WORKNOTE']);

/** Everything that runs in PHA Prep: its own tools, looking around, files and sheets. */
export const PREP_COMMANDS = new Set([
  ...STAYING_TOOLS, SELECT_TOOL, 'WORKNOTEEDIT', 'PHANODE', 'PHANODES', 'PHAPANEL', 'PHACSV', 'PHANODECSV', 'PHAPREP', 'PHAUPDATE', 'EDITMODE', 'WORKSPACE',
  // on highlights and boundaries only (the pick scope keeps the drawing out of reach)
  'SELECT', 'SELECTALL', 'ERASE', 'OOPS', 'MOVE', 'DUPLICATE', 'PROPERTIES', 'POINTER', 'UNDO', 'REDO', 'LIST',
  'ZOOM', 'ZOOMEXTENTS', 'ZOOMWINDOW', 'ZOOMPREVIOUS', 'ZOOMIN', 'ZOOMOUT', 'PAN', 'REGEN', 'FIND', 'DIST', 'ID', 'HELP', 'SHORTCUTS',
  'THEME', 'GRID', 'SNAP', 'ORTHO', 'POLAR', 'OSNAP', 'OSNAPTOGGLE', 'LWDISPLAY', 'UNITS',
  'NEW', 'OPEN', 'SAVE', 'SAVEAS', 'EXPORT', 'PLOT', 'PRINTPREVIEW', 'PDFEXPORT', 'PNGEXPORT', 'SVGEXPORT', 'DXFOUT', 'BCLOSE',
  'SHEETS', 'SHEETOPEN', 'SHEETEXPORT', 'SHEETNEXT', 'SHEETPREV', 'SHEETGOTO', 'SHEETSETTINGS', 'SHEETRESET', 'SHEETCLOSE', 'LIVESHARE', 'LIVESTOP',
]);

/** In the order of the bar; null is a gap. */
export const PREP_TOOLS: (PhaTool | null)[] = [
  { cmd: SELECT_TOOL, label: 'Select', icon: TOOL_ICONS.select, key: 'v' },
  { cmd: 'PAN', label: 'View', icon: TOOL_ICONS.hand, key: 'h' },
  { cmd: 'NODELINE', label: 'Highlight line', icon: PHA_ICONS.hline, key: 'l' },
  { cmd: 'NODEAREA', label: 'Highlight area', icon: PHA_ICONS.harea, key: 'a' },
  { cmd: 'NODEFLAG', label: 'Boundary', icon: PHA_ICONS.flag, key: 'b' },
  { cmd: 'NODELABEL', label: 'Boundary, no line', icon: PHA_ICONS.label, key: 'n' },
  null,
  { cmd: 'WORKCHECK', label: 'Checkbox', icon: PHA_ICONS.check, key: 'c' },
  { cmd: 'WORKNOTE', label: 'Working note', icon: PHA_ICONS.memo, key: 't' },
  null,
  { cmd: 'NODEERASE', label: 'Erase', icon: TOOL_ICONS.eraser, key: 'x' },
  { cmd: 'PHANODES', label: 'Node list', icon: PHA_ICONS.panel },
];

export const UPDATE_TOOLS: (PhaTool | null)[] = [
  { cmd: 'POINTER', label: 'Select', icon: TOOL_ICONS.select, key: 'v' },
  { cmd: 'PAN', label: 'View', icon: TOOL_ICONS.hand, key: 'h' },
  { cmd: 'RLPEN', label: 'Pen', icon: TOOL_ICONS.markup, key: 'p' },
  { cmd: 'RLCLOUD', label: 'Cloud', icon: PHA_ICONS.cloud, key: 'c' },
  { cmd: 'RLNOTE', label: 'Note', icon: PHA_ICONS.note, key: 'n' },
  { cmd: 'RLADD', label: 'Add line', icon: PHA_ICONS.add, key: 'l' },
  { cmd: 'RLVALVE', label: 'Valve', icon: TOOL_ICONS.valve, key: 'a' },
  { cmd: 'RLINST', label: 'Instrument', icon: TOOL_ICONS.instrument, key: 'i' },
  { cmd: 'RLEQUIP', label: 'Equipment', icon: TOOL_ICONS.equipment, key: 'e' },
  { cmd: 'RLDELETE', label: 'Cross out', icon: PHA_ICONS.del, key: 'd' },
  { cmd: 'ERASER', label: 'Eraser', icon: TOOL_ICONS.eraser, key: 'x' },
  { cmd: 'RLTAG', label: 'Link', icon: PHA_ICONS.tag, key: 't' },
  null,
  { cmd: 'PHAPANEL', label: 'PHA list', icon: PHA_ICONS.panel },
];
