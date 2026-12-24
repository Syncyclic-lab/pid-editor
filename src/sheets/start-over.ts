// "Start over": delete all work on a drawing set and keep its PDF, after asking.

import type { App } from '../app/app';
import { openDialog } from '../ui/dialog';
import type { SheetManager } from './manager';
import type { SetMeta } from './store';

/** Ask, then start the set over. Returns true when its work was deleted. */
export async function startOver(app: App, mgr: SheetManager, set: SetMeta): Promise<boolean> {
  const edited = set.sheets.filter((s) => s.status === 'edited').length;
  const answer = await openDialog({
    title: 'Start over',
    content:
      `Delete all your work on "${set.name}"? ` +
      (edited ? `That is ${edited} edited ${edited === 1 ? 'sheet' : 'sheets'}, with any flags and PHA nodes, recommendations and notes. ` : 'That includes any flags and PHA nodes, recommendations and notes. ') +
      'The drawing goes back to how it was when you first opened the file. This cannot be undone, so export first if you want a copy.',
    // Cancel is the default, so Enter never deletes
    buttons: [
      { label: 'Cancel', value: 'cancel', primary: true },
      { label: 'Delete my work', value: 'delete', danger: true },
    ],
  });
  if (answer !== 'delete') return false;
  try {
    await mgr.startOver(set.id);
  } catch (e) {
    app.reportError(e);
    return false;
  }
  app.message(`Started over with ${set.name}. All earlier work on it is deleted.`, 'success');
  return true;
}
