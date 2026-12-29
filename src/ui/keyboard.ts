// Keys for the whole window. Nothing here is needed to use the app; it is the quick way.

import type { App } from '../app/app';
import { matchKeyword } from '../app/commands';
import { translateEntity } from '../core/entity-utils';
import { isImageFile } from '../core/images';
import { closeMenu, isDialogOpen } from './dialog';
import type { HintBar } from './hintbar';

export interface KeyTargets {
  hint: HintBar;
  /** Start the tool with this letter; false when there is none. */
  tool(letter: string): boolean;
  openTools(): void;
}

export const CTRL: Record<string, string> = { y: 'REDO', c: 'COPYCLIP', v: 'PASTECLIP', x: 'CUTCLIP', d: 'DUPLICATE', g: 'GROUP', a: 'SELECTALL', s: 'SAVE', o: 'OPEN', n: 'NEW', p: 'PLOT', '1': 'PROPERTIES' };
export const CTRL_SHIFT: Record<string, string> = { c: 'COPYBASE', v: 'PASTEBLOCK', s: 'SAVEAS', z: 'REDO' };
export const FKEYS: Record<string, string> = { F1: 'HELP', F3: 'OSNAPTOGGLE', F7: 'GRID', F8: 'ORTHO', F9: 'SNAP', F10: 'POLAR' };
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

export function installKeyboard(app: App, to: KeyTargets) {
  const inField = (t: EventTarget | null) => {
    const el = t as HTMLElement | null;
    return !!el?.tagName && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable);
  };

  let pasting = 0;
  window.addEventListener('paste', (e) => {
    if (isDialogOpen() || inField(e.target)) return;
    const f = [...(e.clipboardData?.files ?? [])].find(isImageFile);
    if (!f && !pasting) return;
    e.preventDefault();
    clearTimeout(pasting);
    pasting = 0;
    closeMenu();
    if (f) void app.addImage(f);
    else void app.run('PASTECLIP');
  });

  window.addEventListener('keydown', (e) => {
    if (isDialogOpen()) return;
    if (FKEYS[e.key] && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      void app.run(FKEYS[e.key]);
      return;
    }
    const k = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (k === 'k') {
        e.preventDefault();
        to.openTools();
        return;
      }
      if (k === 'z' && !e.shiftKey && !inField(e.target)) {
        e.preventDefault();
        app.undo();
        return;
      }
      const cmd = (e.shiftKey ? CTRL_SHIFT : CTRL)[k];
      if (inField(e.target) || !cmd) return;
      if (cmd === 'PASTECLIP') {
        // the browser says what is on the clipboard in the paste event that follows
        clearTimeout(pasting);
        pasting = window.setTimeout(() => {
          pasting = 0;
          void app.run(cmd);
        }, 150);
        return;
      }
      e.preventDefault();
      closeMenu();
      void app.run(cmd);
      return;
    }
    if (inField(e.target) || e.altKey) return;
    if (e.key === 'Escape') {
      if (!closeMenu()) app.escape();
      return;
    }
    if (handle(e, k)) e.preventDefault();
  });
  window.addEventListener('keyup', (e) => {
    if (e.key !== ' ' || !app.input.spaceDown) return;
    // pressed without moving the sheet, it is a big Enter key
    if (!app.input.holdSpace(false) && app.input.pending) app.input.enter();
  });
  window.addEventListener('blur', () => app.input.spaceDown && app.input.holdSpace(false));

  const handle = (e: KeyboardEvent, k: string): boolean => {
    const req = app.input.pending?.req;
    const v = app.view;
    const mid = { x: v.width / 2, y: v.height / 2 };
    if (e.key === ' ') {
      // (a focused button is pressed by the browser)
      if ((e.target as HTMLElement).tagName === 'BUTTON') return false;
      if (!e.repeat) app.input.holdSpace(true);
      return true;
    }
    if (e.key === 'Enter') {
      if ((e.target as HTMLElement).tagName === 'BUTTON') return false;
      if (req) app.input.enter();
      else if (app.selection.size === 1) void app.editEntity(app.selectedEntities()[0]);
      return true;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (req) {
        const undo = 'options' in req.opts && req.opts.options?.includes('Undo');
        if (undo) app.input.submitText('Undo');
      } else if (app.selection.size) void app.run('ERASE');
      return true;
    }
    if (ARROWS[e.key]) {
      const [x, y] = ARROWS[e.key];
      const parts = req ? [] : app.selectedEntities();
      if (!parts.length || !parts.every((p) => app.canGrab(p))) v.panBy(-x * 80, y * 80);
      else {
        const step = (app.doc.settings.symbolScale || 1) * (e.shiftKey ? 5 : 1);
        app.doc.tx('Nudge', () => app.dragged(parts[0], { x: x * step, y: y * step }).forEach((p) => app.doc.update(p)));
      }
      return true;
    }
    if (e.key === 'PageDown' || e.key === 'PageUp') {
      if (app.sheetScope?.active()) void app.run(e.key === 'PageDown' ? 'SHEETNEXT' : 'SHEETPREV');
      return true;
    }
    if (e.key.length !== 1) return false;
    if (req && !app.prompt?.typed) {
      // the first letter of an option chooses it, digits start a length
      if (/[\d.@,<-]/.test(k)) {
        if (req.kind === 'point' || req.kind === 'number') to.hint.type(e.key);
        return true;
      }
      const options = 'options' in req.opts ? req.opts.options : undefined;
      const kw = matchKeyword(k, options);
      if (kw) {
        app.input.submitText(kw);
        return true;
      }
    } else if (req) return false;
    if (k === '?') return void app.run('SHORTCUTS'), true;
    if (k === '/') return to.openTools(), true;
    if (k === '+' || k === '=') return v.zoomAt(mid, 1.4), true;
    if (k === '-') return v.zoomAt(mid, 1 / 1.4), true;
    if (k === '0') return app.zoomExtents(), true;
    return to.tool(k);
  };
}
/** Copies next to the originals, picked, ready to be dragged. Parts of one markup stay together. */
export function duplicate(app: App) {
  const step = 4 * (app.doc.settings.symbolScale || 1);
  const ids: string[] = [];
  const groups = new Map<string, string>();
  app.doc.tx('Duplicate', () => {
    for (const e of app.selectedEntities()) {
      const { id: _id, ...copy } = translateEntity(e, { x: step, y: -step });
      void _id;
      const data = copy.data && { ...copy.data };
      for (const key of ['rl.id', 'pha.id'])
        if (data?.[key]) {
          if (!groups.has(data[key])) groups.set(data[key], `${data[key]}c${Date.now().toString(36)}`);
          data[key] = groups.get(data[key])!;
        }
      ids.push(app.doc.add({ ...copy, data } as never).id);
    }
  });
  app.select(ids, false);
}
