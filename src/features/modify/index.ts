import type { App } from '../../app/app';
import type { CommandDef } from '../../app/commands';
import type { Shell } from '../../ui/shell';
import { cornerCommands } from './cmd-corner';
import { miscCommands } from './cmd-misc';
import { trimCommands } from './cmd-trim';
import { xformCommands } from './cmd-xform';
import { installShiftTracking } from './util';

/** Every command list provided by this module (files are added as they are implemented). */
function allCommands(): CommandDef[] {
  return [...xformCommands, ...trimCommands, ...cornerCommands, ...miscCommands];
}

/** Ribbon layout for home/modify: [command, size, label?]. Missing commands are skipped.
 *  Less common commands (BREAKATPOINT, ALIGN, DIVIDE, MEASURE, ARRAYPOLAR, LAYMCH) stay command-line only to keep the ribbon compact. */
const RIBBON: [string, 'lg' | 'sm', string?][] = [
  ['MOVE', 'lg'],
  ['COPY', 'lg'],
  ['STRETCH', 'sm'],
  ['ROTATE', 'sm'],
  ['MIRROR', 'sm'],
  ['SCALE', 'sm'],
  ['TRIM', 'sm'],
  ['EXTEND', 'sm'],
  ['OFFSET', 'sm'],
  ['FILLET', 'sm'],
  ['CHAMFER', 'sm'],
  ['ARRAY', 'sm'],
  ['EXPLODE', 'sm'],
  ['BREAK', 'sm'],
  ['JOIN', 'sm'],
  ['LENGTHEN', 'sm'],
  ['MATCHPROP', 'sm', 'Match Props'],
  ['PEDIT', 'sm', 'Edit Pline'],
  ['REVERSE', 'sm'],
  ['OVERKILL', 'sm'],
];

/** Modify commands (MOVE, COPY, ROTATE, TRIM, ...). */
export function registerModify(app: App, shell: Shell) {
  installShiftTracking();
  for (const def of allCommands()) app.register(def);
  for (const [cmd, size, label] of RIBBON) {
    if (!app.commands.get(cmd)) continue;
    try {
      shell.addButton('home', 'modify', { cmd, size, ...(label ? { label } : {}) });
    } catch (e) {
      console.warn('modify: ribbon button failed', cmd, e);
    }
  }
}
