// Modal dialogs, forms, toasts and context menus.

import { h } from './dom';

export interface DialogButton {
  label: string;
  value: string;
  primary?: boolean;
  danger?: boolean;
}

export interface DialogOpts {
  title: string;
  /** A string is shown as plain text (file, block and tag names are not trusted); pass an element for markup. */
  content: HTMLElement | string;
  buttons?: DialogButton[];
  width?: number;
  /** Called before closing with a button value; return false to keep open. */
  validate?: (value: string) => boolean | Promise<boolean>;
}

let openCount = 0;
export const isDialogOpen = () => openCount > 0;
const openClosers = new Set<() => void>();
/** Dismiss every open modal dialog (each resolves as cancelled). Used when a command is cancelled. */
export function closeAllDialogs() {
  for (const c of [...openClosers]) c();
}

/** Show a modal dialog. Resolves with the clicked button value, or null when dismissed. */
export function openDialog(o: DialogOpts): Promise<string | null> {
  return new Promise((resolve) => {
    openCount++;
    const body = typeof o.content === 'string' ? h('div', { class: 'dlg-text' }, o.content) : o.content;
    const buttons = o.buttons ?? [{ label: 'OK', value: 'ok', primary: true }];
    let done = false;
    const close = async (v: string | null) => {
      if (done) return;
      if (v !== null && o.validate && !(await o.validate(v))) return;
      done = true;
      openCount--;
      openClosers.delete(dismiss);
      backdrop.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve(v);
    };
    const dismiss = () => void close(null);
    openClosers.add(dismiss);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        close(null);
      } else if (e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement) && !(e.target instanceof HTMLButtonElement)) {
        const prim = buttons.find((b) => b.primary);
        if (prim) {
          e.stopPropagation();
          e.preventDefault();
          close(prim.value);
        }
      }
      e.stopPropagation();
    };
    const dlg = h(
      'div',
      { class: 'dlg', role: 'dialog', 'aria-modal': 'true', style: o.width ? { width: o.width + 'px' } : undefined },
      h('div', { class: 'dlg-head' }, h('span', null, o.title), h('button', { class: 'dlg-x', title: 'Close', onclick: () => close(null), html: '&times;' })),
      h('div', { class: 'dlg-body' }, body),
      h(
        'div',
        { class: 'dlg-foot' },
        buttons.map((b) => h('button', { class: 'btn' + (b.primary ? ' primary' : '') + (b.danger ? ' danger' : ''), onclick: () => close(b.value) }, b.label)),
      ),
    );
    const backdrop = h('div', { class: 'dlg-backdrop', onmousedown: (e: MouseEvent) => e.target === backdrop && close(null) }, dlg);
    document.body.appendChild(backdrop);
    document.addEventListener('keydown', onKey, true);
    setTimeout(() => {
      const f = dlg.querySelector<HTMLElement>('[autofocus], input, select, textarea, button.primary');
      f?.focus();
      if (f instanceof HTMLInputElement) f.select();
    }, 0);
  });
}

export type FieldType = 'text' | 'number' | 'select' | 'checkbox' | 'textarea' | 'color' | 'file' | 'info';

export interface FormField {
  key: string;
  /** Strings are plain text. An info row can hold markup as an element. */
  label: string | HTMLElement;
  type: FieldType;
  value?: any;
  options?: { label: string; value: string }[];
  placeholder?: string;
  step?: number;
  min?: number;
  max?: number;
  help?: string;
  accept?: string;
}

/** Show a form dialog. Resolves with field values (by key) or null if cancelled. */
export async function formDialog(
  title: string,
  fields: FormField[],
  opts: { okLabel?: string; width?: number; intro?: string } = {},
): Promise<Record<string, any> | null> {
  const inputs = new Map<string, HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>();
  const rows = fields.map((f) => {
    let input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null = null;
    if (f.type === 'info') {
      return h('div', { class: 'form-info' }, f.label);
    }
    if (f.type === 'select') {
      const s = h('select', null, (f.options ?? []).map((o) => h('option', { value: o.value }, o.label)));
      if (f.value !== undefined) s.value = String(f.value);
      input = s;
    } else if (f.type === 'textarea') {
      input = h('textarea', { rows: 4, placeholder: f.placeholder ?? '' }, String(f.value ?? ''));
    } else if (f.type === 'checkbox') {
      input = h('input', { type: 'checkbox' });
      (input as HTMLInputElement).checked = !!f.value;
    } else if (f.type === 'file') {
      input = h('input', { type: 'file', accept: f.accept ?? '' });
    } else {
      input = h('input', {
        type: f.type === 'number' ? 'number' : f.type === 'color' ? 'color' : 'text',
        value: f.value !== undefined ? String(f.value) : '',
        placeholder: f.placeholder ?? '',
        step: f.step !== undefined ? String(f.step) : f.type === 'number' ? 'any' : undefined,
        min: f.min !== undefined ? String(f.min) : undefined,
        max: f.max !== undefined ? String(f.max) : undefined,
      });
    }
    inputs.set(f.key, input);
    const id = 'f_' + f.key + '_' + Math.random().toString(36).slice(2, 7);
    input.id = id;
    return h(
      'div',
      { class: 'form-row' + (f.type === 'checkbox' ? ' check' : '') },
      h('label', { for: id }, f.label),
      input,
      f.help ? h('div', { class: 'form-help' }, f.help) : null,
    );
  });
  const content = h('div', { class: 'form' }, opts.intro ? h('p', { class: 'form-intro' }, opts.intro) : null, rows);
  const r = await openDialog({
    title,
    content,
    width: opts.width ?? 420,
    buttons: [
      { label: 'Cancel', value: 'cancel' },
      { label: opts.okLabel ?? 'OK', value: 'ok', primary: true },
    ],
  });
  if (r !== 'ok') return null;
  const out: Record<string, any> = {};
  for (const f of fields) {
    const el = inputs.get(f.key);
    if (!el) continue;
    if (f.type === 'checkbox') out[f.key] = (el as HTMLInputElement).checked;
    else if (f.type === 'number') out[f.key] = parseFloat(el.value);
    else if (f.type === 'file') out[f.key] = (el as HTMLInputElement).files?.[0] ?? null;
    else out[f.key] = el.value;
  }
  return out;
}

export async function promptText(title: string, label: string, value = ''): Promise<string | null> {
  const r = await formDialog(title, [{ key: 'v', label, type: 'text', value }]);
  return r ? String(r.v) : null;
}

export async function confirmDialog(title: string, message: string, okLabel = 'OK', danger = false): Promise<boolean> {
  const r = await openDialog({
    title,
    content: h('div', { class: 'dlg-text' }, message),
    buttons: [
      { label: 'Cancel', value: 'cancel' },
      { label: okLabel, value: 'ok', primary: true, danger },
    ],
  });
  return r === 'ok';
}

export function alertDialog(title: string, message: string | HTMLElement): Promise<string | null> {
  return openDialog({ title, content: typeof message === 'string' ? h('div', { class: 'dlg-text' }, message) : message });
}

// ------------------------------------------------------------------ toast

let toastHost: HTMLElement | null = null;

export function toast(text: string, kind: 'info' | 'warn' | 'error' | 'success' = 'info', ms = 3500) {
  if (!toastHost) {
    toastHost = h('div', { class: 'toasts' });
    document.body.appendChild(toastHost);
  }
  while (toastHost.childElementCount > 2) toastHost.firstElementChild!.remove();
  const t = h('div', { class: 'toast ' + kind, role: 'status' }, text);
  toastHost.appendChild(t);
  setTimeout(() => {
    t.classList.add('out');
    setTimeout(() => t.remove(), 300);
  }, ms);
}

// ------------------------------------------------------------ context menu

export interface MenuItem {
  label: string;
  action?: () => void;
  disabled?: boolean;
  separator?: boolean;
  shortcut?: string;
}

let menuEl: HTMLElement | null = null;

/** Close the open context menu; false when there is none. */
export function closeMenu(): boolean {
  const open = !!menuEl;
  menuEl?.remove();
  menuEl = null;
  return open;
}

export function contextMenu(x: number, y: number, items: MenuItem[]) {
  closeMenu();
  const cleaned: MenuItem[] = [];
  for (const it of items) {
    if (it.separator && (!cleaned.length || cleaned[cleaned.length - 1].separator)) continue;
    cleaned.push(it);
  }
  while (cleaned.length && cleaned[cleaned.length - 1].separator) cleaned.pop();
  const m = h(
    'div',
    { class: 'ctxmenu' },
    cleaned.map((it) =>
      it.separator
        ? h('div', { class: 'sep' })
        : h(
            'button',
            {
              class: 'item',
              disabled: it.disabled,
              onclick: () => {
                closeMenu();
                it.action?.();
              },
            },
            h('span', null, it.label),
            it.shortcut ? h('span', { class: 'sc' }, it.shortcut) : null,
          ),
    ),
  );
  document.body.appendChild(m);
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, window.innerWidth - r.width - 4) + 'px';
  m.style.top = Math.min(y, window.innerHeight - r.height - 4) + 'px';
  menuEl = m;
  const off = (e: Event) => {
    if (menuEl && !menuEl.contains(e.target as Node)) {
      closeMenu();
      document.removeEventListener('pointerdown', off, true);
    }
  };
  setTimeout(() => document.addEventListener('pointerdown', off, true), 0);
}

// ------------------------------------------------------------------- busy

let busyEl: HTMLElement | null = null;

export function setBusy(text: string | null) {
  if (!text) {
    busyEl?.remove();
    busyEl = null;
    return;
  }
  if (!busyEl) {
    busyEl = h('div', { class: 'busy' }, h('div', { class: 'spinner' }), h('span', { class: 'busy-text' }));
    document.body.appendChild(busyEl);
  }
  busyEl.querySelector('.busy-text')!.textContent = text;
}

/** Pick a file with the browser file dialog. */
export function pickFile(accept: string, multiple = false): Promise<File[]> {
  return new Promise((resolve) => {
    const inp = h('input', { type: 'file', accept, multiple, style: 'display:none' });
    inp.addEventListener('change', () => {
      resolve([...(inp.files ?? [])]);
      inp.remove();
    });
    // cancel detection
    window.addEventListener(
      'focus',
      () =>
        setTimeout(() => {
          if (!inp.files?.length) {
            resolve([]);
            inp.remove();
          }
        }, 800),
      { once: true },
    );
    document.body.appendChild(inp);
    inp.click();
  });
}
