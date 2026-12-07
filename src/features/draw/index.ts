import type { App } from '../../app/app';
import type { CommandDef } from '../../app/commands';
import type { Shell } from '../../ui/shell';
import { AREA_COMMANDS } from './cmd-hatch';
import { DIM_COMMANDS } from './cmd-dim';
import { FIND_COMMANDS, findPanel } from './cmd-find';
import { SHAPE_COMMANDS } from './cmd-shapes';
import { TEXT_COMMANDS, annotationEditor } from './cmd-text';
import { resetDrawingState } from './common';
import './draw.css';

export const DRAW_COMMANDS: CommandDef[] = [...SHAPE_COMMANDS, ...AREA_COMMANDS, ...TEXT_COMMANDS, ...DIM_COMMANDS, ...FIND_COMMANDS];

/** Drawing commands (LINE, PLINE, CIRCLE, TEXT, ...). */
export function registerDraw(app: App, shell: Shell) {
  for (const def of DRAW_COMMANDS) app.register(def);

  // double-click editing of text, mtext and dimension text (inserts are handled by the P&ID library)
  app.editors.push((e, a) => annotationEditor(e, a));

  app.on('new-drawing', () => resetDrawingState());

  // Ctrl+F opens Find & Replace (when not typing in a field)
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'f') return;
    const t = e.target as HTMLElement | null;
    if (t?.closest?.('.draw-find')) {
      // already in the Find panel: just refocus its search box
      e.preventDefault();
      findPanel(app).open();
      return;
    }
    const inField = !!t && (t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable || (t.tagName === 'INPUT' && !t.classList.contains('cmd-input')));
    if (inField || document.querySelector('.dlg-backdrop')) return;
    e.preventDefault();
    void app.run('FIND');
  });

  const btn = (tab: string, group: string, cmd: string, size: 'lg' | 'sm' = 'sm', label?: string) => {
    if (app.commands.get(cmd)) shell.addButton(tab, group, { cmd, size, label });
  };

  // Home / Draw
  btn('home', 'draw', 'LINE', 'lg');
  btn('home', 'draw', 'PLINE', 'lg');
  btn('home', 'draw', 'CIRCLE');
  btn('home', 'draw', 'ARC');
  btn('home', 'draw', 'RECTANG');
  btn('home', 'draw', 'POLYGON');
  btn('home', 'draw', 'ELLIPSE');
  btn('home', 'draw', 'SPLINE');
  btn('home', 'draw', 'HATCH');
  btn('home', 'draw', 'POINT');

  // Home / Annotation
  btn('home', 'annotation', 'TEXT', 'lg');
  btn('home', 'annotation', 'MTEXT');
  btn('home', 'annotation', 'DIMLINEAR');
  btn('home', 'annotation', 'MLEADER');
  btn('home', 'annotation', 'REVCLOUD');
  btn('home', 'annotation', 'WIPEOUT');
  btn('home', 'annotation', 'FIND');

  // Annotate tab
  btn('annotate', 'text', 'MTEXT', 'lg');
  btn('annotate', 'text', 'TEXT', 'lg', 'Single Line');
  btn('annotate', 'text', 'TEXTEDIT');
  btn('annotate', 'text', 'SCALETEXT');
  btn('annotate', 'text', 'JUSTIFYTEXT');
  btn('annotate', 'text', 'FIND');

  btn('annotate', 'dimensions', 'DIMLINEAR', 'lg');
  btn('annotate', 'dimensions', 'DIMALIGNED');
  btn('annotate', 'dimensions', 'MLEADER');
  btn('annotate', 'dimensions', 'LEADER');

  btn('annotate', 'markup', 'REVCLOUD', 'lg');
  btn('annotate', 'markup', 'WIPEOUT');
  btn('annotate', 'markup', 'FIND');
}
