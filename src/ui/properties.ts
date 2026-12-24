// Properties palette: edit common and type-specific properties of the selection.

import type { App } from '../app/app';
import { LINEWEIGHTS, STANDARD_COLORS } from '../core/colors';
import { entityLabel } from '../core/entity-utils';
import { arcSweep, deg, dist, polygonArea, polylineLength, rad } from '../core/geom';
import type { Entity } from '../core/types';
import { followTyped } from '../pid/library/logic';
import { formDialog } from './dialog';
import { clear, h } from './dom';

const VARIES = '*VARIES*';

interface Field {
  label: string;
  type: 'number' | 'text' | 'textarea' | 'select' | 'checkbox' | 'ro' | 'color';
  get: (e: Entity) => any;
  set?: (e: any, v: any) => void;
  options?: (app: App) => { label: string; value: string }[];
  /** Number display in degrees etc. */
  step?: number;
}

const num = (label: string, get: (e: any) => number, set?: (e: any, v: number) => void): Field => ({ label, type: 'number', get, set });
const ro = (label: string, get: (e: any) => any): Field => ({ label, type: 'ro', get });
const HALIGN = [
  { label: 'Left', value: 'left' },
  { label: 'Center', value: 'center' },
  { label: 'Right', value: 'right' },
];
const VALIGN = [
  { label: 'Baseline', value: 'baseline' },
  { label: 'Bottom', value: 'bottom' },
  { label: 'Middle', value: 'middle' },
  { label: 'Top', value: 'top' },
];

function geometryFields(type: string): Field[] {
  switch (type) {
    case 'line':
      return [
        num('Start X', (e) => e.p1.x, (e, v) => (e.p1.x = v)),
        num('Start Y', (e) => e.p1.y, (e, v) => (e.p1.y = v)),
        num('End X', (e) => e.p2.x, (e, v) => (e.p2.x = v)),
        num('End Y', (e) => e.p2.y, (e, v) => (e.p2.y = v)),
        ro('Length', (e) => dist(e.p1, e.p2)),
        ro('Angle', (e) => ((deg(Math.atan2(e.p2.y - e.p1.y, e.p2.x - e.p1.x)) % 360) + 360) % 360),
      ];
    case 'polyline':
      return [
        { label: 'Closed', type: 'checkbox', get: (e: any) => !!e.closed, set: (e, v) => (e.closed = v) },
        num('Global width', (e) => e.width ?? 0, (e, v) => (e.width = v)),
        { label: 'Arrow at start', type: 'checkbox', get: (e: any) => !!e.arrows?.start, set: (e, v) => (e.arrows = { ...(e.arrows ?? {}), start: v }) },
        { label: 'Arrow at end', type: 'checkbox', get: (e: any) => !!e.arrows?.end, set: (e, v) => (e.arrows = { ...(e.arrows ?? {}), end: v }) },
        { label: 'Mid-segment arrows', type: 'checkbox', get: (e: any) => !!e.arrows?.mid, set: (e, v) => (e.arrows = { ...(e.arrows ?? {}), mid: v }) },
        num('Arrow size (mm)', (e) => e.arrows?.size ?? 0, (e, v) => (e.arrows = { ...(e.arrows ?? {}), size: v || undefined })),
        ro('Vertices', (e) => e.pts.length),
        ro('Length', (e) => polylineLength(e.pts, e.closed)),
        ro('Area', (e) => (e.closed ? Math.abs(polygonArea(e.pts)) : 0)),
      ];
    case 'circle':
      return [
        num('Center X', (e) => e.c.x, (e, v) => (e.c.x = v)),
        num('Center Y', (e) => e.c.y, (e, v) => (e.c.y = v)),
        num('Radius', (e) => e.r, (e, v) => (e.r = Math.max(1e-9, v))),
        num('Diameter', (e) => e.r * 2, (e, v) => (e.r = Math.max(1e-9, v / 2))),
        ro('Circumference', (e) => 2 * Math.PI * e.r),
        ro('Area', (e) => Math.PI * e.r * e.r),
      ];
    case 'arc':
      return [
        num('Center X', (e) => e.c.x, (e, v) => (e.c.x = v)),
        num('Center Y', (e) => e.c.y, (e, v) => (e.c.y = v)),
        num('Radius', (e) => e.r, (e, v) => (e.r = Math.max(1e-9, v))),
        num('Start angle', (e) => deg(e.a0), (e, v) => (e.a0 = rad(v))),
        num('End angle', (e) => deg(e.a1), (e, v) => (e.a1 = rad(v))),
        ro('Arc length', (e) => e.r * arcSweep(e.a0, e.a1)),
      ];
    case 'ellipse':
      return [
        num('Center X', (e) => e.c.x, (e, v) => (e.c.x = v)),
        num('Center Y', (e) => e.c.y, (e, v) => (e.c.y = v)),
        num('Major radius', (e) => e.rx, (e, v) => (e.rx = v)),
        num('Minor radius', (e) => e.ry, (e, v) => (e.ry = v)),
        num('Rotation', (e) => deg(e.rot), (e, v) => (e.rot = rad(v))),
      ];
    case 'text':
      return [
        { label: 'Contents', type: 'text', get: (e: any) => e.text, set: (e, v) => (e.text = v) },
        num('Height', (e) => e.height, (e, v) => (e.height = Math.max(1e-9, v))),
        num('Rotation', (e) => deg(e.rot), (e, v) => (e.rot = rad(v))),
        { label: 'Justify H', type: 'select', get: (e: any) => e.align, set: (e, v) => (e.align = v), options: () => HALIGN },
        { label: 'Justify V', type: 'select', get: (e: any) => e.valign, set: (e, v) => (e.valign = v), options: () => VALIGN },
        num('Width factor', (e) => e.widthFactor ?? 1, (e, v) => (e.widthFactor = v)),
        num('Position X', (e) => e.p.x, (e, v) => (e.p.x = v)),
        num('Position Y', (e) => e.p.y, (e, v) => (e.p.y = v)),
      ];
    case 'mtext':
      return [
        { label: 'Contents', type: 'textarea', get: (e: any) => e.text, set: (e, v) => (e.text = v) },
        num('Height', (e) => e.height, (e, v) => (e.height = Math.max(1e-9, v))),
        num('Width', (e) => e.width, (e, v) => (e.width = Math.max(0, v))),
        num('Rotation', (e) => deg(e.rot), (e, v) => (e.rot = rad(v))),
        {
          label: 'Attachment',
          type: 'select',
          get: (e: any) => String(e.attach),
          set: (e, v) => (e.attach = parseInt(v, 10)),
          options: () => ['Top left', 'Top center', 'Top right', 'Middle left', 'Middle center', 'Middle right', 'Bottom left', 'Bottom center', 'Bottom right'].map((l, i) => ({ label: l, value: String(i + 1) })),
        },
        num('Line spacing', (e) => e.lineSpacing ?? 1, (e, v) => (e.lineSpacing = v)),
        num('Position X', (e) => e.p.x, (e, v) => (e.p.x = v)),
        num('Position Y', (e) => e.p.y, (e, v) => (e.p.y = v)),
      ];
    case 'insert':
      return [
        ro('Group name', (e) => e.block),
        num('Position X', (e) => e.p.x, (e, v) => (e.p.x = v)),
        num('Position Y', (e) => e.p.y, (e, v) => (e.p.y = v)),
        num('Scale X', (e) => e.sx, (e, v) => (e.sx = v || 1)),
        num('Scale Y', (e) => e.sy, (e, v) => (e.sy = v || 1)),
        num('Rotation', (e) => deg(e.rot), (e, v) => (e.rot = rad(v))),
      ];
    case 'hatch':
      return [
        {
          label: 'Pattern',
          type: 'select',
          get: (e: any) => e.pattern.toUpperCase(),
          set: (e, v) => (e.pattern = v),
          options: () => ['SOLID', 'ANSI31', 'ANSI32', 'ANSI37', 'NET', 'LINE', 'CROSS'].map((p) => ({ label: p, value: p })),
        },
        num('Scale', (e) => e.patternScale ?? 1, (e, v) => (e.patternScale = v)),
        num('Angle', (e) => deg(e.patternAngle ?? 0), (e, v) => (e.patternAngle = rad(v))),
      ];
    case 'image':
      return [
        num('Opacity (0-1)', (e) => e.opacity ?? 1, (e, v) => (e.opacity = Math.max(0, Math.min(1, v)))),
        num('Width', (e) => e.w, (e, v) => {
          const k = v / e.w;
          e.w = v;
          e.h *= k;
        }),
        num('Height', (e) => e.h, (e, v) => {
          const k = v / e.h;
          e.h = v;
          e.w *= k;
        }),
        num('Position X', (e) => e.p.x, (e, v) => (e.p.x = v)),
        num('Position Y', (e) => e.p.y, (e, v) => (e.p.y = v)),
        num('Rotation', (e) => deg(e.rot), (e, v) => (e.rot = rad(v))),
      ];
    case 'dimension':
      return [
        { label: 'Text override', type: 'text', get: (e: any) => e.text ?? '<>', set: (e, v) => (e.text = v || undefined) },
        num('Text height', (e) => e.textHeight ?? 2.5, (e, v) => (e.textHeight = v)),
        ro('Measurement', (e) => (e.kind === 'horizontal' ? Math.abs(e.p2.x - e.p1.x) : e.kind === 'vertical' ? Math.abs(e.p2.y - e.p1.y) : dist(e.p1, e.p2))),
      ];
    case 'wipeout':
      return [{ label: 'Show frame', type: 'checkbox', get: (e: any) => !!e.frame, set: (e, v) => (e.frame = v) }];
    case 'point':
      return [num('X', (e) => e.p.x, (e, v) => (e.p.x = v)), num('Y', (e) => e.p.y, (e, v) => (e.p.y = v))];
  }
  return [];
}

function colorOptions(): { label: string; value: string }[] {
  return STANDARD_COLORS.map((c) => ({ label: c.label, value: c.value ?? '' }));
}

function generalFields(): Field[] {
  return [
    { label: 'Layer', type: 'select', get: (e) => e.layer, set: (e, v) => (e.layer = v), options: (app) => [...app.doc.layers.keys()].sort().map((n) => ({ label: n, value: n })) },
    { label: 'Color', type: 'color', get: (e) => e.color ?? '', set: (e, v) => (e.color = v || undefined) },
    {
      label: 'Linetype',
      type: 'select',
      get: (e) => e.linetype ?? '',
      set: (e, v) => (e.linetype = v || undefined),
      options: (app) => [{ label: 'ByLayer', value: '' }, { label: 'ByBlock', value: 'BYBLOCK' }, ...[...app.doc.linetypes.keys()].map((n) => ({ label: n, value: n }))],
    },
    {
      label: 'Lineweight',
      type: 'select',
      get: (e) => (e.lineweight === undefined ? '' : String(e.lineweight)),
      set: (e, v) => (e.lineweight = v === '' ? undefined : parseFloat(v)),
      options: () => [{ label: 'ByLayer', value: '' }, { label: 'ByBlock', value: '-2' }, ...LINEWEIGHTS.map((w) => ({ label: w.toFixed(2) + ' mm', value: String(w) }))],
    },
    { label: 'Linetype scale', type: 'number', get: (e) => e.ltscale ?? 1, set: (e, v) => (e.ltscale = v === 1 ? undefined : v) },
  ];
}

export class PropertiesPanel {
  el: HTMLElement;
  private body: HTMLElement;
  private header: HTMLElement;
  private pending = 0;
  /** Sections the user opened or closed, and those that start closed. */
  private shown = new Map<string, boolean>([['Geometry', false]]);

  constructor(private app: App) {
    this.header = h('div', { class: 'pp-head' });
    this.body = h('div', { class: 'pp-body' });
    this.el = h('div', { class: 'props' }, this.header, this.body);
    this.installEscape();
    app.on('selection', () => this.schedule());
    app.doc.on('change', () => this.schedule());
    app.on('command-end', () => this.schedule());
    this.render();
  }

  /** Escape leaves the field: it takes back what was typed there, or else does what it does on the drawing. */
  private installEscape() {
    type TextField = HTMLInputElement | HTMLTextAreaElement;
    const isText = (t: EventTarget | null): t is TextField => t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && t.type === 'text');
    let entered = '';
    this.el.addEventListener('focusin', (e) => {
      if (isText(e.target)) entered = e.target.value;
    });
    // capture: the fields keep their keys from the global shortcuts
    this.el.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Escape' || e.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        const t = e.target;
        const typed = isText(t) && t.value !== entered;
        if (typed) t.value = entered;
        this.app.renderer.over.focus();
        if (!typed) this.app.escape();
      },
      true,
    );
  }

  private schedule() {
    if (this.pending) return;
    this.pending = requestAnimationFrame(() => {
      this.pending = 0;
      // don't rebuild while the user is typing in the panel
      if (this.el.contains(document.activeElement) && document.activeElement !== document.body) return;
      this.render();
    });
  }

  render() {
    const app = this.app;
    const sel = app.selectedEntities();
    clear(this.header);
    clear(this.body);
    if (!sel.length) {
      this.header.appendChild(h('div', { class: 'pp-title' }, 'No selection'));
      this.renderDrawingProps();
      return;
    }
    const types = new Set(sel.map((e) => e.type));
    const block = sel[0].type === 'insert' ? app.doc.blocks.get(sel[0].block) : undefined;
    const title = sel.length === 1 ? block?.description || entityLabel(sel[0]) : `${sel.length} objects${types.size === 1 ? ' (' + entityLabel(sel[0]) + ')' : ''}`;
    this.header.appendChild(h('div', { class: 'pp-title' }, title));
    if (types.size > 1) {
      const counts = new Map<string, number>();
      sel.forEach((e) => counts.set(entityLabel(e), (counts.get(entityLabel(e)) ?? 0) + 1));
      this.header.appendChild(h('div', { class: 'pp-sub' }, [...counts].map(([k, n]) => `${k}: ${n}`).join(' · ')));
    }
    // what it says and is comes first, how it is drawn after that
    const isText = sel[0].type === 'text' || sel[0].type === 'mtext';
    const geometry = types.size === 1 ? geometryFields(sel[0].type) : [];
    if (types.size === 1 && isText) this.section('Text', geometry, sel);
    if (types.size === 1 && sel[0].type === 'insert') this.attributes(sel as any);
    this.dataSection(sel);
    this.section('General', generalFields(), sel);
    if (geometry.length && !isText) this.section('Geometry', geometry, sel);
  }

  /** A part of the panel that folds, and stays the way the user left it. */
  private fold(title: string, open: boolean, ...content: HTMLElement[]) {
    const el = h('details', { class: 'pp-sec', open: this.shown.get(title) ?? open }, h('summary', { onclick: () => this.shown.set(title, !(el as HTMLDetailsElement).open) }, title), ...content);
    this.body.appendChild(el);
  }

  private section(title: string, fields: Field[], sel: Entity[]) {
    const rows = fields.map((f) => this.row(f, sel));
    this.fold(title, true, h('div', { class: 'pp-grid' }, rows));
  }

  private apply(sel: Entity[], fn: (copy: any) => void) {
    const app = this.app;
    app.doc.tx('Properties', () => {
      for (const e of sel) {
        const cur = app.doc.get(e.id);
        if (!cur) continue;
        const copy = structuredClone(cur);
        fn(copy);
        app.doc.update(copy);
        if (cur.type === 'insert') followTyped(app.doc, cur, copy as typeof cur);
      }
    });
    (document.activeElement as HTMLElement)?.blur?.();
    this.render();
  }

  private row(f: Field, sel: Entity[]): HTMLElement[] {
    const vals = sel.map((e) => {
      try {
        return f.get(e);
      } catch {
        return undefined;
      }
    });
    const same = vals.every((v) => JSON.stringify(v) === JSON.stringify(vals[0]));
    const val = same ? vals[0] : undefined;
    let input: HTMLElement;
    const label = h('label', null, f.label);
    switch (f.type) {
      case 'ro':
        input = h('div', { class: 'pp-ro' }, same ? fmtVal(val) : VARIES);
        break;
      case 'number': {
        const i = h('input', { type: 'text', inputmode: 'decimal', value: same ? fmtVal(val) : '', placeholder: same ? '' : VARIES });
        const commit = () => {
          const v = parseFloat(i.value);
          if (!isFinite(v)) return;
          if (same && Math.abs(v - Number(val)) < 1e-12) return;
          this.apply(sel, (c) => f.set!(c, v));
        };
        i.addEventListener('change', commit);
        i.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') commit();
          e.stopPropagation();
        });
        input = i;
        break;
      }
      case 'text': {
        const i = h('input', { type: 'text', value: same ? String(val ?? '') : '', placeholder: same ? '' : VARIES });
        i.addEventListener('change', () => this.apply(sel, (c) => f.set!(c, i.value)));
        i.addEventListener('keydown', (e) => e.stopPropagation());
        input = i;
        break;
      }
      case 'textarea': {
        const i = h('textarea', { rows: 3, placeholder: same ? '' : VARIES }, same ? String(val ?? '') : '');
        i.addEventListener('change', () => this.apply(sel, (c) => f.set!(c, i.value)));
        i.addEventListener('keydown', (e) => e.stopPropagation());
        input = i;
        break;
      }
      case 'checkbox': {
        const i = h('input', { type: 'checkbox' });
        i.checked = same && !!val;
        i.indeterminate = !same;
        i.addEventListener('change', () => this.apply(sel, (c) => f.set!(c, i.checked)));
        input = i;
        break;
      }
      case 'select': {
        const opts = f.options!(this.app);
        const s = h('select', null, !same ? h('option', { value: '__varies' }, VARIES) : null, opts.map((o) => h('option', { value: o.value }, o.label)));
        if (same && !opts.some((o) => o.value === String(val ?? ''))) s.appendChild(h('option', { value: String(val ?? '') }, String(val ?? '')));
        s.value = same ? String(val ?? '') : '__varies';
        s.addEventListener('change', () => s.value !== '__varies' && this.apply(sel, (c) => f.set!(c, s.value)));
        input = s;
        break;
      }
      case 'color': {
        input = colorPicker(same ? (val as string) : '__varies', (v) => this.apply(sel, (c) => f.set!(c, v)));
        break;
      }
    }
    return [label, input!];
  }

  private attributes(sel: Extract<Entity, { type: 'insert' }>[]) {
    const tags = new Map<string, string[]>();
    for (const e of sel) for (const a of e.attribs) tags.set(a.tag, [...(tags.get(a.tag) ?? []), a.value]);
    if (!tags.size) return;
    const rows: HTMLElement[] = [];
    for (const [tag, vals] of tags) {
      const same = vals.length === sel.length && vals.every((v) => v === vals[0]);
      const i = h('input', { type: 'text', value: same ? vals[0] : '', placeholder: same ? '' : VARIES });
      i.addEventListener('keydown', (e) => e.stopPropagation());
      i.addEventListener('change', () =>
        this.apply(sel, (c) => {
          for (const a of c.attribs) if (a.tag === tag) a.value = i.value;
        }),
      );
      rows.push(h('label', { title: tag }, tag), i);
    }
    this.fold('Attributes', true, h('div', { class: 'pp-grid' }, rows));
  }

  private dataSection(sel: Entity[]) {
    const keys = new Set<string>();
    for (const e of sel) for (const k of Object.keys(e.data ?? {})) keys.add(k);
    const rows: HTMLElement[] = [];
    for (const k of keys) {
      const vals = sel.map((e) => e.data?.[k] ?? '');
      const same = vals.every((v) => v === vals[0]);
      const i = h('input', { type: 'text', value: same ? vals[0] : '', placeholder: same ? '' : VARIES });
      i.addEventListener('keydown', (e) => e.stopPropagation());
      i.addEventListener('change', () =>
        this.apply(sel, (c) => {
          c.data = { ...(c.data ?? {}) };
          if (i.value === '') delete c.data[k];
          else c.data[k] = i.value;
        }),
      );
      rows.push(h('label', { title: k }, k), i);
    }
    const addBtn = h('button', {
      class: 'btn small',
      onclick: async () => {
        const r = await formDialog('Add data field', [
          { key: 'k', label: 'Field name', type: 'text', placeholder: 'e.g. Service' },
          { key: 'v', label: 'Value', type: 'text' },
        ]);
        if (r && r.k) this.apply(sel, (c) => (c.data = { ...(c.data ?? {}), [r.k]: r.v }));
      },
    }, '+ Add field');
    this.fold('Engineering data', keys.size > 0, h('div', { class: 'pp-grid' }, rows), h('div', { class: 'pp-actions' }, addBtn));
  }

  private renderDrawingProps() {
    const app = this.app;
    const s = app.doc.settings;
    const fields: [string, string, any, (v: string) => void][] = [
      ['Title', 'text', app.doc.info.title, (v) => app.doc.setInfo({ title: v })],
      ['Units', 'select', s.units, (v) => app.doc.setSettings({ units: v as any })],
      ['Symbol scale', 'number', s.symbolScale, (v) => app.doc.setSettings({ symbolScale: parseFloat(v) || 1 })],
      ['LT scale', 'number', s.ltscale, (v) => app.doc.setSettings({ ltscale: parseFloat(v) || 1 })],
      ['Text height (mm)', 'number', s.textHeight, (v) => app.doc.setSettings({ textHeight: parseFloat(v) || 2.5 })],
      ['Arrow size (mm)', 'number', s.arrowSize, (v) => app.doc.setSettings({ arrowSize: parseFloat(v) || 3 })],
      ['Grid spacing', 'number', s.gridSpacing, (v) => app.doc.setSettings({ gridSpacing: parseFloat(v) || 10 })],
      ['Snap spacing', 'number', s.snapSpacing, (v) => app.doc.setSettings({ snapSpacing: parseFloat(v) || 1 })],
      ['Revision', 'text', s.revision ?? '', (v) => app.doc.setSettings({ revision: v })],
    ];
    const rows: HTMLElement[] = [];
    for (const [label, type, val, set] of fields) {
      let input: HTMLElement;
      if (type === 'select') {
        const sel = h('select', null, ['mm', 'in', 'ft', 'm', 'unitless'].map((u) => h('option', { value: u }, u)));
        sel.value = val;
        sel.addEventListener('change', () => set(sel.value));
        input = sel;
      } else {
        const i = h('input', { type: 'text', value: String(val) });
        i.addEventListener('change', () => set(i.value));
        i.addEventListener('keydown', (e) => e.stopPropagation());
        input = i;
      }
      rows.push(h('label', null, label), input);
    }
    this.fold('Drawing', true, h('div', { class: 'pp-grid' }, rows));
    const counts = new Map<string, number>();
    for (const e of app.doc.entities.values()) counts.set(entityLabel(e).replace(/^Group: .*/, 'Group'), (counts.get(entityLabel(e).replace(/^Group: .*/, 'Group')) ?? 0) + 1);
    const stats = h(
      'div',
      { class: 'pp-grid' },
      [...counts].sort((a, b) => b[1] - a[1]).flatMap(([k, n]) => [h('label', null, k), h('div', { class: 'pp-ro' }, String(n))]),
      h('label', null, 'Layers'),
      h('div', { class: 'pp-ro' }, String(app.doc.layers.size)),
      h('label', null, 'Group definitions'),
      h('div', { class: 'pp-ro' }, String(app.doc.blocks.size)),
    );
    this.fold('Statistics', true, stats);
  }
}

function fmtVal(v: any): string {
  if (typeof v === 'number') return String(Number(v.toFixed(4)));
  if (v === undefined || v === null) return '';
  return String(v);
}

/** Color select: standard colors + custom color input. value '' = ByLayer. */
export function colorPicker(value: string | undefined, onChange: (v: string) => void): HTMLElement {
  const opts = colorOptions();
  const s = h('select', { class: 'color-sel' }, value === '__varies' ? h('option', { value: '__varies' }, VARIES) : null, opts.map((o) => h('option', { value: o.value }, o.label)), h('option', { value: '__custom' }, 'Custom…'));
  const v = value ?? '';
  if (v !== '__varies' && !opts.some((o) => o.value === v)) s.insertBefore(h('option', { value: v }, v), s.lastChild);
  s.value = v;
  const sw = h('span', { class: 'swatch', style: { background: swatchColor(v) } });
  const picker = h('input', { type: 'color', style: 'width:0;height:0;opacity:0;position:absolute' });
  s.addEventListener('change', () => {
    if (s.value === '__custom') {
      picker.click();
      return;
    }
    if (s.value !== '__varies') onChange(s.value);
  });
  picker.addEventListener('change', () => onChange(picker.value));
  return h('div', { class: 'color-field' }, sw, s, picker);
}

export function swatchColor(v: string | undefined): string {
  if (!v) return 'linear-gradient(135deg,#888 50%,#555 50%)';
  if (v === 'BYBLOCK') return 'linear-gradient(135deg,#aaa 50%,#333 50%)';
  if (v === 'FG') return 'linear-gradient(135deg,#fff 50%,#000 50%)';
  return v;
}
