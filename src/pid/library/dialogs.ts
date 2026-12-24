// Dialogs of the symbol library: attribute entry, INSERT, BLOCK, PURGE, RENAME, block picker.

import type { AttDef, BlockDef, PidKind } from '../../core/types';
import { openDialog } from '../../ui/dialog';
import { clear, h } from '../../ui/dom';
import { attdefRoles } from './logic';
import type { SymRef } from './store';
import { thumbSvg } from './thumbs';

// ------------------------------------------------------------------ attributes

export interface AttrDialogOpts {
  title: string;
  intro?: string;
  /** Called when the function letters change; returns the loop number to suggest. */
  loopFor?: (func: string) => string;
  /** Show the thumbnail of this definition. */
  thumbDeps?: BlockDef[];
  /** Extra per-attribute columns (EATTEDIT). */
  enhanced?: boolean;
  heights?: Record<string, number>;
  invisible?: Record<string, boolean>;
  okLabel?: string;
  /** A button that keeps what was changed and goes on to add text. */
  canAdd?: boolean;
}

export interface AttrDialogResult {
  values: Record<string, string>;
  heights: Record<string, number>;
  invisible: Record<string, boolean>;
  /** Add text was pressed. */
  add?: boolean;
}

/** Edit attribute values of a block (placement prompt, ATTEDIT, EATTEDIT). */
export async function attributeDialog(def: BlockDef, values: Record<string, string>, o: AttrDialogOpts): Promise<AttrDialogResult | null> {
  const inputs = new Map<string, HTMLInputElement>();
  const hIn = new Map<string, HTMLInputElement>();
  const invIn = new Map<string, HTMLInputElement>();
  const roles = attdefRoles(def);
  let loopTouched = false;
  const tags = def.attdefs.length ? def.attdefs : Object.keys(values).map((t) => ({ tag: t, prompt: t, value: '', constant: false }) as AttDef);
  const rows = tags.map((ad) => {
    const inp = h('input', { type: 'text', value: values[ad.tag] ?? ad.value ?? '', disabled: !!ad.constant, 'data-tag': ad.tag, spellcheck: false });
    inputs.set(ad.tag, inp);
    if (roles.loop && ad.tag === roles.loop.tag) inp.addEventListener('input', () => (loopTouched = true));
    if (roles.func && ad.tag === roles.func.tag && o.loopFor) {
      inp.addEventListener('input', () => {
        const li = roles.loop && inputs.get(roles.loop.tag);
        if (li && !loopTouched) li.value = o.loopFor!(inp.value);
      });
    }
    const cells: HTMLElement[] = [h('label', { class: 'pidlib-att-label', title: ad.tag }, h('span', null, ad.prompt || ad.tag), h('small', null, ad.tag.split('|').pop())), inp];
    if (o.enhanced) {
      const hi = h('input', { type: 'number', step: '0.1', min: '0.1', value: String(o.heights?.[ad.tag] ?? (ad as AttDef).height ?? 2.5), class: 'pidlib-att-h', title: 'Text height' });
      const iv = h('input', { type: 'checkbox', title: 'Invisible' });
      iv.checked = !!o.invisible?.[ad.tag];
      hIn.set(ad.tag, hi);
      invIn.set(ad.tag, iv);
      cells.push(hi, h('label', { class: 'pidlib-att-inv' }, iv, 'Hide'));
    }
    return h('div', { class: 'pidlib-att-row' + (o.enhanced ? ' enh' : '') }, cells);
  });
  const head = h(
    'div',
    { class: 'pidlib-att-head' },
    h('div', { class: 'pidlib-att-thumb', html: thumbSvg(def, o.thumbDeps ?? [], 64) }),
    h('div', null, h('div', { class: 'pidlib-att-name' }, def.name), def.description ? h('div', { class: 'pidlib-muted' }, def.description) : null, o.intro ? h('div', { class: 'pidlib-muted' }, o.intro) : null),
  );
  const content = h(
    'div',
    { class: 'pidlib-att' },
    head,
    o.enhanced ? h('div', { class: 'pidlib-att-row enh hdr' }, h('span', null, 'Attribute'), h('span', null, 'Value'), h('span', null, 'Height'), h('span', null, '')) : null,
    rows.length ? rows : h('div', { class: 'pidlib-muted' }, 'This group has no attributes.'),
  );
  const r = await openDialog({
    title: o.title,
    content,
    width: o.enhanced ? 560 : 440,
    buttons: [
      ...(o.canAdd ? [{ label: 'Add text', value: 'add' }] : []),
      { label: 'Cancel', value: 'cancel' },
      { label: o.okLabel ?? 'OK', value: 'ok', primary: true },
    ],
  });
  if (r !== 'ok' && r !== 'add') return null;
  const out: AttrDialogResult = { values: {}, heights: {}, invisible: {}, add: r === 'add' };
  for (const [tag, inp] of inputs) out.values[tag] = inp.value;
  for (const [tag, inp] of hIn) {
    const v = parseFloat(inp.value);
    if (Number.isFinite(v) && v > 0) out.heights[tag] = v;
  }
  for (const [tag, inp] of invIn) out.invisible[tag] = inp.checked;
  return out;
}

// ------------------------------------------------------------------ INSERT

export interface PickItem {
  ref: SymRef;
  def: BlockDef;
  deps: BlockDef[];
  group: string;
}

export interface InsertDialogResult {
  item: PickItem;
  scale: number;
  rotDeg: number;
  explode: boolean;
  promptAttrs: boolean;
}

export async function insertDialog(items: PickItem[], init: { selected?: SymRef; scale?: number; rotDeg?: number; explode?: boolean; promptAttrs: boolean }): Promise<InsertDialogResult | null> {
  if (!items.length) return null;
  let current: PickItem | null = items.find((i) => init.selected && i.ref.source === init.selected.source && i.ref.name === init.selected.name) ?? null;
  const search = h('input', { type: 'search', placeholder: 'Search symbols and groups…', class: 'pidlib-ins-search', spellcheck: false });
  const list = h('div', { class: 'pidlib-ins-list', tabindex: '0' });
  const thumb = h('div', { class: 'pidlib-ins-thumb' });
  const name = h('div', { class: 'pidlib-att-name' });
  const desc = h('div', { class: 'pidlib-muted' });
  const scale = h('input', { type: 'number', step: 'any', min: '0', value: String(init.scale ?? 1) });
  const rot = h('input', { type: 'number', step: 'any', value: String(init.rotDeg ?? 0) });
  const explode = h('input', { type: 'checkbox' });
  explode.checked = !!init.explode;
  const prompt = h('input', { type: 'checkbox' });
  prompt.checked = init.promptAttrs;
  let okBtn: HTMLButtonElement | null = null;
  let rowsEls: { it: PickItem; el: HTMLElement }[] = [];

  const select = (it: PickItem | null, scroll = false) => {
    current = it;
    for (const r of rowsEls) r.el.classList.toggle('sel', r.it === it);
    thumb.innerHTML = it ? thumbSvg(it.def, it.deps, 150) : '';
    name.textContent = it ? it.def.name : 'No symbol selected';
    desc.textContent = it ? [it.def.description, it.group].filter(Boolean).join(' · ') : '';
    if (okBtn) okBtn.disabled = !it;
    if (scroll && it) rowsEls.find((r) => r.it === it)?.el.scrollIntoView({ block: 'nearest' });
  };
  let confirm: (() => void) | null = null;
  const render = () => {
    const q = search.value.trim().toLowerCase();
    clear(list);
    rowsEls = [];
    let group = '';
    for (const it of items) {
      const text = `${it.def.name} ${it.def.description ?? ''} ${it.group}`.toLowerCase();
      if (q && !q.split(/\s+/).every((w) => text.includes(w))) continue;
      if (it.group !== group) {
        group = it.group;
        list.appendChild(h('div', { class: 'pidlib-ins-group' }, group));
      }
      const el = h(
        'div',
        { class: 'pidlib-ins-row', title: it.def.description ?? it.def.name },
        h('span', { class: 'pidlib-ins-mini', html: thumbSvg(it.def, it.deps, 22) }),
        h('span', { class: 'pidlib-ins-label' }, it.def.description || it.def.name),
        h('span', { class: 'pidlib-ins-code' }, it.def.name),
      );
      el.addEventListener('click', () => select(it));
      el.addEventListener('dblclick', () => {
        select(it);
        confirm?.();
      });
      rowsEls.push({ it, el });
      list.appendChild(el);
    }
    if (!rowsEls.length) list.appendChild(h('div', { class: 'pidlib-muted pidlib-pad' }, 'No matches.'));
    if (!current || !rowsEls.some((r) => r.it === current)) select(rowsEls[0]?.it ?? null, true);
    else select(current, true);
  };
  search.addEventListener('input', render);
  search.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const i = rowsEls.findIndex((r) => r.it === current);
      const j = Math.max(0, Math.min(rowsEls.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
      if (rowsEls[j]) select(rowsEls[j].it, true);
    }
  });
  const content = h(
    'div',
    { class: 'pidlib-ins' },
    h('div', { class: 'pidlib-ins-left' }, search, list),
    h(
      'div',
      { class: 'pidlib-ins-right' },
      thumb,
      name,
      desc,
      h(
        'div',
        { class: 'form' },
        h('div', { class: 'form-row' }, h('label', null, 'Scale'), scale),
        h('div', { class: 'form-help' }, 'Library symbols are already sized for the drawing symbol scale; 1 = standard plotted size.'),
        h('div', { class: 'form-row' }, h('label', null, 'Rotation (°)'), rot),
        h('div', { class: 'form-row check' }, h('label', null, 'Prompt for attributes'), prompt),
        h('div', { class: 'form-row check' }, h('label', null, 'Explode after insertion'), explode),
      ),
    ),
  );
  render();
  const p = openDialog({
    title: 'Insert Symbol / Group',
    content,
    width: 720,
    buttons: [
      { label: 'Cancel', value: 'cancel' },
      { label: 'Insert', value: 'ok', primary: true },
    ],
    validate: (v) => v !== 'ok' || !!current,
  });
  okBtn = (content.closest('.dlg')?.querySelector('.btn.primary') as HTMLButtonElement) ?? null;
  confirm = () => (content.closest('.dlg')?.querySelector('.btn.primary') as HTMLButtonElement | null)?.click();
  if (okBtn) okBtn.disabled = !current;
  setTimeout(() => search.focus(), 0);
  const r = await p;
  if (r !== 'ok' || !current) return null;
  const sc = parseFloat(scale.value);
  const rd = parseFloat(rot.value);
  return { item: current, scale: Number.isFinite(sc) && sc > 0 ? sc : 1, rotDeg: Number.isFinite(rd) ? rd : 0, explode: explode.checked, promptAttrs: prompt.checked };
}

// ------------------------------------------------------------------ BLOCK

export type ObjMode = 'retain' | 'convert' | 'delete';
export type BaseMode = 'pick' | 'center' | 'lowerleft' | 'origin';

export interface BlockDialogResult {
  name: string;
  description: string;
  category: string;
  kind: PidKind | '';
  tagPrefix: string;
  inline: boolean;
  objects: ObjMode;
  baseMode: BaseMode;
  toLayer0: boolean;
  addToLibrary: boolean;
  attdefs: string;
}

const KINDS: { value: PidKind | ''; label: string }[] = [
  { value: '', label: '(none — plain group)' },
  { value: 'valve', label: 'Valve' },
  { value: 'fitting', label: 'Piping component / fitting' },
  { value: 'instrument', label: 'Instrument' },
  { value: 'equipment', label: 'Equipment' },
  { value: 'pump', label: 'Pump / compressor' },
  { value: 'line', label: 'Line symbol / connector' },
  { value: 'annotation', label: 'Annotation' },
  { value: 'other', label: 'Other' },
];

export async function blockDialog(init: Partial<BlockDialogResult> & { title: string; count: number; attdefCount: number; existing: string[]; categories: string[]; lockName?: boolean }): Promise<BlockDialogResult | null> {
  const field = (label: string, el: HTMLElement, help?: string) => [h('div', { class: 'form-row' }, h('label', null, label), el), help ? h('div', { class: 'form-help' }, help) : null];
  const name = h('input', { type: 'text', value: init.name ?? '', disabled: !!init.lockName, spellcheck: false, list: 'pidlib-blocknames' });
  const names = h('datalist', { id: 'pidlib-blocknames' }, init.existing.map((n) => h('option', { value: n })));
  const desc = h('input', { type: 'text', value: init.description ?? '' });
  const cat = h('input', { type: 'text', value: init.category ?? 'My Symbols', list: 'pidlib-cats' });
  const cats = h('datalist', { id: 'pidlib-cats' }, init.categories.map((n) => h('option', { value: n })));
  const kind = h('select', null, KINDS.map((k) => h('option', { value: k.value }, k.label)));
  kind.value = init.kind ?? '';
  const prefix = h('input', { type: 'text', value: init.tagPrefix ?? '', placeholder: 'e.g. HV, FIC, P', spellcheck: false });
  const inline = h('input', { type: 'checkbox' });
  inline.checked = !!init.inline;
  const objects = h(
    'select',
    null,
    h('option', { value: 'convert' }, 'Convert to group'),
    h('option', { value: 'retain' }, 'Retain objects'),
    h('option', { value: 'delete' }, 'Delete objects'),
  );
  objects.value = init.objects ?? 'convert';
  const base = h(
    'select',
    null,
    h('option', { value: 'pick' }, 'Pick on screen'),
    h('option', { value: 'center' }, 'Centre of the objects'),
    h('option', { value: 'lowerleft' }, 'Lower-left corner'),
    h('option', { value: 'origin' }, 'Drawing origin (0,0)'),
  );
  base.value = init.baseMode ?? 'pick';
  const layer0 = h('input', { type: 'checkbox' });
  layer0.checked = init.toLayer0 ?? true;
  const lib = h('input', { type: 'checkbox' });
  lib.checked = !!init.addToLibrary;
  const atts = h('textarea', { rows: 3, placeholder: 'TAG|Tag number|\nSERVICE|Service description|', spellcheck: false }, init.attdefs ?? '');
  const err = h('div', { class: 'pidlib-err' });
  const content = h(
    'div',
    { class: 'form' },
    h('p', { class: 'form-intro' }, `${init.count} object(s) selected${init.attdefCount ? `, ${init.attdefCount} attribute definition(s) found ({TAG} texts)` : ''}.`),
    ...field('Name', name),
    names,
    ...field('Description', desc),
    ...field('Category', cat),
    cats,
    ...field('P&ID type', kind, 'P&ID metadata drives the layer, tag numbering and pipe alignment.'),
    ...field('Tag prefix', prefix),
    h('div', { class: 'form-row check' }, h('label', null, 'Inline symbol (sits on a pipe and breaks it)'), inline),
    ...field('Base point', base),
    ...field('Objects', objects),
    h('div', { class: 'form-row check' }, h('label', null, 'Put geometry on layer 0 (inherits the insert layer)'), layer0),
    h('div', { class: 'form-row check' }, h('label', null, 'Also add to My Library'), lib),
    h('div', { class: 'form-row' }, h('label', null, 'Extra attributes (TAG|Prompt|Default per line)'), atts),
    err,
  );
  const r = await openDialog({
    title: init.title,
    content,
    width: 500,
    buttons: [
      { label: 'Cancel', value: 'cancel' },
      { label: 'OK', value: 'ok', primary: true },
    ],
    validate: (v) => {
      if (v !== 'ok') return true;
      const n = name.value.trim();
      const bad = !n ? 'Enter a group name.' : /[<>/\\":;?*|,=`]/.test(n) ? 'Group names cannot contain < > / \\ " : ; ? * | , = `' : '';
      err.textContent = bad;
      return !bad;
    },
  });
  if (r !== 'ok') return null;
  return {
    name: name.value.trim(),
    description: desc.value.trim(),
    category: cat.value.trim(),
    kind: kind.value as PidKind | '',
    tagPrefix: prefix.value.trim().toUpperCase(),
    inline: inline.checked,
    objects: objects.value as ObjMode,
    baseMode: base.value as BaseMode,
    toLayer0: layer0.checked,
    addToLibrary: lib.checked,
    attdefs: atts.value,
  };
}

// ------------------------------------------------------------------ PURGE

export async function purgeDialog(blocks: string[], layers: string[], protectedLayers: Set<string>): Promise<{ blocks: string[]; layers: string[] } | null> {
  const checks: { kind: 'b' | 'l'; name: string; cb: HTMLInputElement }[] = [];
  const section = (title: string, kind: 'b' | 'l', names: string[]) =>
    h(
      'div',
      { class: 'pidlib-purge-sec' },
      h('div', { class: 'pidlib-purge-title' }, `${title} (${names.length})`),
      names.length
        ? names.map((n) => {
            const cb = h('input', { type: 'checkbox' });
            cb.checked = !(kind === 'l' && protectedLayers.has(n));
            checks.push({ kind, name: n, cb });
            return h('label', { class: 'pidlib-purge-row' }, cb, h('span', null, n), kind === 'l' && protectedLayers.has(n) ? h('small', { class: 'pidlib-muted' }, ' standard P&ID layer') : null);
          })
        : h('div', { class: 'pidlib-muted' }, 'Nothing to purge.'),
    );
  const all = h('input', { type: 'checkbox' });
  all.checked = true;
  all.addEventListener('change', () => checks.forEach((c) => (c.cb.checked = all.checked)));
  const content = h(
    'div',
    { class: 'pidlib-purge' },
    h('p', { class: 'form-intro' }, 'Unused group definitions and empty layers. Purging can be undone.'),
    h('label', { class: 'pidlib-purge-row' }, all, h('b', null, 'Select all')),
    h('div', { class: 'pidlib-purge-list' }, section('Groups', 'b', blocks), section('Layers', 'l', layers)),
  );
  const r = await openDialog({
    title: 'Purge',
    content,
    width: 460,
    buttons: [
      { label: 'Close', value: 'cancel' },
      { label: 'Purge Checked', value: 'ok', primary: true, danger: true },
    ],
  });
  if (r !== 'ok') return null;
  return { blocks: checks.filter((c) => c.kind === 'b' && c.cb.checked).map((c) => c.name), layers: checks.filter((c) => c.kind === 'l' && c.cb.checked).map((c) => c.name) };
}

// ------------------------------------------------------------------ RENAME

export async function renameDialog(blocks: string[], layers: string[], init: { kind?: 'block' | 'layer'; from?: string }): Promise<{ kind: 'block' | 'layer'; from: string; to: string } | null> {
  const kind = h('select', null, h('option', { value: 'block' }, 'Group'), h('option', { value: 'layer' }, 'Layer'));
  kind.value = init.kind ?? (blocks.length ? 'block' : 'layer');
  const from = h('select', null);
  const to = h('input', { type: 'text', spellcheck: false });
  const err = h('div', { class: 'pidlib-err' });
  const fill = () => {
    clear(from);
    const names = kind.value === 'block' ? blocks : layers;
    for (const n of names) from.appendChild(h('option', { value: n }, n));
    if (init.from && names.includes(init.from)) from.value = init.from;
    to.value = from.value;
  };
  kind.addEventListener('change', fill);
  from.addEventListener('change', () => (to.value = from.value));
  fill();
  const content = h(
    'div',
    { class: 'form' },
    h('div', { class: 'form-row' }, h('label', null, 'Named object'), kind),
    h('div', { class: 'form-row' }, h('label', null, 'Old name'), from),
    h('div', { class: 'form-row' }, h('label', null, 'Rename to'), to),
    err,
  );
  const r = await openDialog({
    title: 'Rename',
    content,
    width: 420,
    buttons: [
      { label: 'Cancel', value: 'cancel' },
      { label: 'Rename', value: 'ok', primary: true },
    ],
    validate: (v) => {
      if (v !== 'ok') return true;
      const list = kind.value === 'block' ? blocks : layers;
      const n = to.value.trim();
      let msg = '';
      if (!from.value) msg = 'Nothing to rename.';
      else if (!n) msg = 'Enter a new name.';
      else if (n !== from.value && list.includes(n)) msg = `"${n}" already exists.`;
      else if (kind.value === 'block' && /[<>/\\":;?*|,=`]/.test(n)) msg = 'Invalid character in group name.';
      else if (kind.value === 'layer' && from.value === '0') msg = 'Layer 0 cannot be renamed.';
      err.textContent = msg;
      return !msg;
    },
  });
  if (r !== 'ok') return null;
  return { kind: kind.value as 'block' | 'layer', from: from.value, to: to.value.trim() };
}

// ------------------------------------------------------------------ block picker

/** Choose block definitions from a list (LIBSAVE, LIBIMPORTDWG, LIBEXPORT). */
export async function pickBlocksDialog(title: string, defs: { def: BlockDef; deps: BlockDef[]; note?: string }[], opts: { okLabel?: string; intro?: string; checked?: boolean } = {}): Promise<BlockDef[] | null> {
  if (!defs.length) return [];
  const checks: { def: BlockDef; cb: HTMLInputElement }[] = [];
  const filter = h('input', { type: 'search', placeholder: 'Filter…', class: 'pidlib-ins-search' });
  const grid = h('div', { class: 'pidlib-pick-grid' });
  for (const { def, deps, note } of defs) {
    const cb = h('input', { type: 'checkbox' });
    cb.checked = opts.checked ?? true;
    checks.push({ def, cb });
    grid.appendChild(
      h(
        'label',
        { class: 'pidlib-pick', title: def.description ?? def.name, 'data-name': def.name.toLowerCase() },
        cb,
        h('span', { class: 'pidlib-pick-thumb', html: thumbSvg(def, deps, 44) }),
        h('span', { class: 'pidlib-pick-name' }, def.name),
        note ? h('small', { class: 'pidlib-muted' }, note) : null,
      ),
    );
  }
  filter.addEventListener('input', () => {
    const q = filter.value.trim().toLowerCase();
    for (const el of grid.children) (el as HTMLElement).style.display = !q || (el as HTMLElement).dataset.name!.includes(q) ? '' : 'none';
  });
  const all = h('input', { type: 'checkbox' });
  all.checked = opts.checked ?? true;
  all.addEventListener('change', () => checks.forEach((c) => (c.cb.checked = all.checked)));
  const content = h(
    'div',
    { class: 'pidlib-pickdlg' },
    opts.intro ? h('p', { class: 'form-intro' }, opts.intro) : null,
    h('div', { class: 'pidlib-pick-tools' }, h('label', { class: 'pidlib-purge-row' }, all, 'All'), filter),
    grid,
  );
  const r = await openDialog({
    title,
    content,
    width: 640,
    buttons: [
      { label: 'Cancel', value: 'cancel' },
      { label: opts.okLabel ?? 'OK', value: 'ok', primary: true },
    ],
  });
  if (r !== 'ok') return null;
  return checks.filter((c) => c.cb.checked).map((c) => c.def);
}
