// Lining up text in an open group: while it is dragged, with one press in the middle of the shape
// around it, or at a side of a part that is picked.

import type { App, Guided } from '../app/app';
import type { CommandContext } from '../app/commands';
import { translateEntity } from '../core/entity-utils';
import type { BBox, Vec2 } from '../core/geom';
import type { Entity } from '../core/types';
import { TOOL_ICONS } from '../ui/tool-icons';
import { type Around, type Spot, type Words, around, boxOf, centerIn, holdBy, lineUp, middleOf, putAt, roomAt, spotsAt, wordsBox } from './align';

const isWords = (e: Entity | undefined): e is Words => e?.type === 'text' || e?.type === 'mtext';

/** What text can line up with in these objects. */
export function partsAround(app: App, ents: Entity[], textHeight: number): Around {
  const whole = ents.filter((e) => e.type === 'insert').map((e) => shapeBox(app, e));
  const prims = ents.flatMap((e) => (isWords(e) ? [] : app.scene.prims(e)));
  const tags = prims.flatMap((p) => (p.k === 'text' ? [wordsBox({ id: '', type: 'text', layer: '0', p: p.p, text: p.text, height: p.h, rot: p.rot, align: p.align, valign: p.valign, widthFactor: p.wf, font: p.font })] : []));
  return around(prims, [...ents.filter(isWords).map(wordsBox), ...tags, ...whole], textHeight);
}

/** The box of something without the texts that belong to it. */
function shapeBox(app: App, e: Entity): BBox {
  if (isWords(e)) return wordsBox(e);
  const b = around(app.scene.prims(e), [], 0).parts;
  return b.length ? b.reduce((m, n) => ({ minX: Math.min(m.minX, n.minX), minY: Math.min(m.minY, n.minY), maxX: Math.max(m.maxX, n.maxX), maxY: Math.max(m.maxY, n.maxY) })) : app.scene.bbox(e);
}

export const guideLines = (show: [Vec2, Vec2][]): Entity[] => show.map(([p1, p2], i) => ({ id: '_guide' + i, type: 'line', layer: '0', color: '#e0389a', linetype: 'CONTINUOUS', p1, p2 }));

/** For `app.guide`: dragged text lines up with the rest of the open group. */
export function textGuide(app: App, inGroup: (e: Entity) => boolean): (moving: Entity[], d: Vec2) => Guided | null {
  let last: { ids: string; revision: number; near: Around } | null = null;
  return (moving, d) => {
    if (!moving.length || !moving.every(isWords)) return null;
    const ids = moving.map((e) => e.id).join();
    if (last?.ids !== ids || last.revision !== app.doc.revision) {
      const own = new Set(moving.map((e) => e.id));
      const rest = [...app.doc.entities.values()].filter((e) => inGroup(e) && !own.has(e.id));
      last = { ids, revision: app.doc.revision, near: partsAround(app, rest, moving[0].height) };
    }
    const box = boxOf(moving.map((e) => translateEntity(e, d) as Words));
    const l = lineUp(last.near, box, app.view.px(app.renderer.coarse ? 10 : 7));
    return {
      d: { x: d.x + l.d.x, y: d.y + l.d.y },
      show: guideLines(l.show),
      settle: (e) => (isWords(e) && moving.length === 1 ? holdBy(e, l.x, l.y === 0 ? 0 : undefined) : e),
    };
  };
}

export function registerAlignTools(app: App, open: () => ((e: Entity) => boolean) | null) {
  /** The picked texts, and everything else they can be lined up with. */
  async function pick(ctx: CommandContext, prompt: string) {
    const { doc } = ctx;
    const ids = await ctx.getSelection({ prompt, filter: isWords });
    const texts = ids.map((id) => doc.get(id)).filter(isWords);
    const own = new Set(ids);
    const inGroup = open();
    const candidates = inGroup ? [...doc.entities.values()].filter(inGroup) : app.scene.queryEntities(app.view.visibleBBox());
    return { texts, rest: candidates.filter((e) => !own.has(e.id) && e.data?.['ab.kind'] !== 'frame') };
  }
  const change = (label: string, next: Words[]) => {
    app.doc.tx(label, () => next.forEach((e) => app.doc.update(e)));
    app.select(next.map((e) => e.id), false);
  };

  async function atPart(ctx: CommandContext, texts: Words[], rest: Entity[]) {
    const ok = new Set(rest.map((e) => e.id));
    try {
      const r = await ctx.getEntity({ prompt: 'Select the part to line the text up with', filter: (e) => ok.has(e.id), allowEnter: true });
      if (r.kind !== 'entity') return;
      ctx.clearHighlight();
      ctx.highlight([r.entity.id, ...texts.map((e) => e.id)]);
      const all = boxOf(texts);
      const spots = spotsAt(shapeBox(app, r.entity), all.maxX - all.minX, all.maxY - all.minY, texts[0].height / 2);
      const nearest = (p: Vec2): Spot => spots.reduce((a, b) => (Math.hypot(b.at.x - p.x, b.at.y - p.y) < Math.hypot(a.at.x - p.x, a.at.y - p.y) ? b : a));
      const to = await ctx.getPoint({ prompt: 'Specify where the text goes at the part', noSnap: true, allowEnter: false, options: ['Middle', 'Above', 'Below', 'Left', 'Right'], preview: (p) => putAt(texts, nearest(p)) });
      if (to.kind === 'enter') return;
      change('Align text', putAt(texts, to.kind === 'point' ? nearest(to.p) : spots.find((s) => s.name === to.value)!));
    } finally {
      ctx.clearHighlight();
      if (!app.selection.size) app.select(texts.map((e) => e.id).filter((id) => app.doc.get(id)), false);
    }
  }

  app.register({
    name: 'CENTERTEXT',
    label: 'Center Text',
    icon: TOOL_ICONS.center,
    description: 'Put text in the middle of the tank or other shape it is in',
    repeatable: false,
    run: async (ctx) => {
      const { texts, rest } = await pick(ctx, 'Select text to center');
      if (!texts.length) return;
      const b = boxOf(texts);
      const near = partsAround(app, rest, texts[0].height);
      const room = roomAt(near, middleOf(b), b.maxX - b.minX, b.maxY - b.minY);
      if (room) return change('Center text', centerIn(texts, room));
      app.message('This text is not inside anything. Pick what it should line up with.');
      return atPart(ctx, texts, rest);
    },
  });
  app.register({
    name: 'ALIGNTEXT',
    label: 'Align Text',
    icon: TOOL_ICONS.alignTo,
    description: 'Put text in the middle of a part, beside it, above it or below it',
    repeatable: false,
    run: async (ctx) => {
      const { texts, rest } = await pick(ctx, 'Select text to line up');
      if (texts.length) return atPart(ctx, texts, rest);
    },
  });
}
