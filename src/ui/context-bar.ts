// The buttons beside whatever is picked: what people do most with that kind of thing.

import type { App } from '../app/app';
import { pivotOf, scaleAbout, turnAbout } from '../app/box-grips';
import { transformEntity } from '../core/entity-utils';
import { type BBox, type Vec2, bboxUnion, matMul, matRotate, matScale, matTranslate } from '../core/geom';
import type { Entity } from '../core/types';
import { hasAttribs } from '../pid/library/logic';
import { h, svgIcon } from './dom';
import { duplicate } from './keyboard';
import { TOOL_ICONS } from './tool-icons';

interface Action {
  label: string;
  icon: string;
  /** Command that does it, or that says whether it is allowed here. */
  cmd: string;
  run?: () => void;
  /** Shown next to the icon (true: the label). */
  text?: boolean | string;
  danger?: boolean;
}

export class ContextBar {
  el = h('div', { class: 'ctxbar', role: 'toolbar', 'aria-label': 'Selection', hidden: true });
  private dragging = false;

  constructor(private app: App) {
    app.canvasHost.append(this.el);
    // keep the keyboard on the drawing
    this.el.addEventListener('mousedown', (e) => e.preventDefault());
    app.on('selection', () => this.render());
    app.on('command-start', () => this.render());
    app.on('command-end', () => this.render());
    app.on('dragging', (on: boolean) => {
      this.dragging = on;
      this.render();
    });
    app.renderer.hooks.push(() => this.place());
  }

  private edit(label: string, change: (e: Entity) => Entity) {
    this.app.doc.tx(label, () => this.app.selectedEntities().forEach((e) => this.app.doc.update(change(e))));
  }

  /** What a group turns about: the symbol in it, else its middle. */
  private pivot(ents: Entity[]): Vec2 {
    const symbols = ents.filter((e) => e.type === 'insert');
    return symbols.length === 1 ? pivotOf(symbols[0], this.app.scene.bbox(symbols[0])) : middle(this.box(ents));
  }

  private box(ents: Entity[]): BBox {
    return ents.map((e) => this.app.scene.bbox(e)).reduce((a, b) => bboxUnion(a, b));
  }

  private actions(ents: Entity[]): Action[] {
    const app = this.app;
    const one = ents.length === 1 ? ents[0] : null;
    const text = (e: Entity) => e.type === 'text' || e.type === 'mtext';
    const symbols = ents.filter((e) => e.type === 'insert');
    const red = new Set(ents.map((e) => e.data?.['rl.id']));
    const markup = red.size === 1 && !red.has(undefined);
    const out: Action[] = [];
    const words = one && (text(one) || (one.type === 'insert' && hasAttribs((n) => app.doc.blocks.get(n), one))) ? one : markup ? ents.find((e) => e.data!['rl.kind'] === 'note' && text(e)) : undefined;
    if (words) out.push({ label: words.type === 'insert' ? 'Edit tag' : 'Edit text', icon: TOOL_ICONS.text, cmd: 'TEXTEDIT', text: true, run: () => void app.editEntity(words) });
    const group = one?.type === 'insert' && !markup;
    if (group && !words) out.push({ label: 'Add text', icon: TOOL_ICONS.textAdd, cmd: 'GROUPTEXT', text: true });
    if (group) out.push({ label: 'Edit group', icon: TOOL_ICONS.groupEdit, cmd: 'BEDIT', text: true });
    // in an open group
    if (app.guide && ents.length && ents.every(text))
      out.push({ label: 'Center in the shape around it', icon: TOOL_ICONS.center, cmd: 'CENTERTEXT', text: 'Center' }, { label: 'Line up with a part', icon: TOOL_ICONS.alignTo, cmd: 'ALIGNTEXT', text: 'Align' });
    if (ents.some((e) => e.data?.['pha.kind'] === 'memo') && new Set(ents.map((e) => e.data?.['pha.id'])).size === 1) out.push({ label: 'Edit text', icon: TOOL_ICONS.text, cmd: 'WORKNOTEEDIT', text: true });
    if (one?.type === 'image') out.push({ label: 'Replace', icon: TOOL_ICONS.image, cmd: 'IMAGEREPLACE', text: true });
    if (symbols.length || ents.every((e) => text(e) || e.type === 'image')) {
      out.push({ label: 'Turn', icon: TOOL_ICONS.turn, cmd: 'ROTATE', run: () => {
        const c = this.pivot(ents);
        this.edit('Turn', (e) => turnAbout(e, c, -Math.PI / 2));
      } });
    }
    if (symbols.length === 1)
      out.push({ label: 'Flip', icon: TOOL_ICONS.flip, cmd: 'MIRROR', run: () => {
        const s = symbols[0];
        const c = this.pivot(ents);
        const rot = s.type === 'insert' ? s.rot : 0;
        const M = matMul(matMul(matTranslate(c.x, c.y), matRotate(rot)), matMul(matScale(-1, 1), matMul(matRotate(-rot), matTranslate(-c.x, -c.y))));
        this.edit('Flip', (e) => (e.type === 'insert' ? transformEntity(e, M) : e));
      } });
    if (ents.length && ents.every(text)) {
      const size = (k: number) => () => this.edit('Text size', (e) => scaleAbout(e, 'p' in e ? (e.p as Vec2) : middle(app.scene.bbox(e)), k));
      out.push({ label: 'Smaller', icon: TOOL_ICONS.smaller, cmd: 'SCALE', run: size(1 / 1.15) }, { label: 'Bigger', icon: TOOL_ICONS.bigger, cmd: 'SCALE', run: size(1.15) });
    }
    if (one?.type === 'insert' && !markup && app.doc.blocks.get(one.block)?.pid?.gap) out.push({ label: 'Remove and join pipe', icon: TOOL_ICONS.join, cmd: 'HEAL' });
    // (what belongs to the PHA register cannot be in a group)
    const pha = ents.some((e) => Object.keys(e.data ?? {}).some((k) => /^(rl|pha)\./.test(k)));
    if (ents.length > 1 && !pha) out.push({ label: 'Create group', icon: TOOL_ICONS.group, cmd: 'GROUP', text: 'Group' });
    if (group)
      out.push({ label: 'Add to group', icon: TOOL_ICONS.groupAdd, cmd: 'GROUPADD', text: 'Add' }, { label: 'Remove from group', icon: TOOL_ICONS.groupRemove, cmd: 'GROUPREMOVE', text: 'Remove' });
    if (markup) out.push({ label: ents[0].data!['rl.ref'] ?? 'Link', icon: TOOL_ICONS.link, cmd: 'RLTAG', text: true });
    if (one?.type === 'image') out.push({ label: 'Behind everything', icon: TOOL_ICONS.behind, cmd: 'SENDTOBACK' }, { label: 'In front of everything', icon: TOOL_ICONS.front, cmd: 'BRINGTOFRONT' });
    out.push({ label: 'Duplicate', icon: TOOL_ICONS.copy, cmd: 'DUPLICATE', run: () => duplicate(app) });
    if (one) out.push({ label: 'Details', icon: TOOL_ICONS.details, cmd: 'PROPERTIES' });
    out.push({ label: 'Delete', icon: TOOL_ICONS.trash, cmd: 'ERASE', danger: true });
    return out.filter((a) => app.commands.get(a.cmd) && !app.refuses(a.cmd));
  }

  private render() {
    const app = this.app;
    const ents = app.selectedEntities();
    const on = ents.length > 0 && !app.active && !this.dragging && !app.doc.readOnly;
    this.el.hidden = !on;
    if (!on) return;
    this.el.replaceChildren(
      ...(ents.length > 1 && !app.pickable([ents[0].id]).includes(ents[1].id) ? [h('span', { class: 'ctx-count' }, `${ents.length} picked`)] : []),
      ...this.actions(ents).map((a) =>
        h('button', { class: 'ctx-btn' + (a.danger ? ' danger' : ''), title: a.label, 'aria-label': a.label, 'data-act': a.cmd, onclick: () => (a.run ? a.run() : void app.run(a.cmd)) }, h('span', { html: svgIcon(a.icon, 20) }), a.text ? h('span', { class: 'lbl' }, a.text === true ? a.label : a.text) : null),
      ),
      // (a keyboard has Shift for this)
      ...(app.renderer.coarse
        ? [h('button', { class: 'ctx-btn' + (app.addMode ? ' on' : ''), title: 'Pick more', 'aria-pressed': String(app.addMode), 'data-act': 'PICKMORE', onclick: () => {
          app.addMode = !app.addMode;
          this.render();
        } }, h('span', { html: svgIcon(TOOL_ICONS.pickMore, 20) }), h('span', { class: 'lbl' }, 'Pick more'))]
        : []),
      h('button', { class: 'ctx-btn', title: 'More', 'aria-label': 'More', html: svgIcon(TOOL_ICONS.more, 20), onclick: (e: MouseEvent) => {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        app.showContextMenu(r.left, r.bottom + 6);
      } }),
    );
    this.place();
  }

  /** Above the selection, below it when there is no room, and always on the screen. */
  private place() {
    if (this.el.hidden) return;
    const ents = this.app.selectedEntities();
    if (!ents.length) return;
    const v = this.app.view;
    const b = this.box(ents);
    const a = v.toScreen({ x: b.minX, y: b.maxY });
    const z = v.toScreen({ x: b.maxX, y: b.minY });
    const w = this.el.offsetWidth;
    const ht = this.el.offsetHeight;
    const { left, right, bottom } = v.insets;
    const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
    // (clear of the handle that turns a symbol)
    const above = a.y - ht - (this.app.renderer.coarse ? 62 : 52);
    const y = above >= 8 ? above : z.y + 22;
    this.el.style.transform = `translate(${Math.round(clamp((a.x + z.x) / 2 - w / 2, left + 8, Math.max(left + 8, v.width - right - w - 8)))}px, ${Math.round(clamp(y, 8, v.height - bottom - ht - 4))}px)`;
    // picked, but scrolled out of view
    this.el.classList.toggle('away', z.x < 0 || a.x > v.width || z.y < 0 || a.y > v.height);
  }
}

const middle = (b: BBox): Vec2 => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
