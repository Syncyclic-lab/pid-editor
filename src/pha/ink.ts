// Red pen and eraser: drawing on the sheet as on paper.

import type { CommandContext, CommandDef } from '../app/commands';
import { type Vec2, dist } from '../core/geom';
import type { Entity, NewEntity } from '../core/types';
import { TOOL_ICONS } from '../ui/tool-icons';
import { type PhaCtx, REDLINE_LAYER, ensureLayer, groupEntities, isNodeGraphic, isRedline, newGroupId } from './context';
import { tagCard } from './tag-card';
import { RL, markupData, tagGroup } from './tools';

/** The points that matter: every point dropped was within `tol` of the line that is left (Douglas-Peucker). */
export function thinStroke(pts: Vec2[], tol: number): Vec2[] {
  if (pts.length < 3) return pts;
  const keep = new Set([0, pts.length - 1]);
  const spans: [number, number][] = [[0, pts.length - 1]];
  for (let span = spans.pop(); span; span = spans.pop()) {
    const [i, j] = span;
    const a = pts[i];
    const b = pts[j];
    const len = dist(a, b);
    let far = 0;
    let at = -1;
    for (let k = i + 1; k < j; k++) {
      const p = pts[k];
      const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (len * len))) : 0;
      const d = dist(p, { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
      if (d > far) [far, at] = [d, k];
    }
    if (far <= tol) continue;
    keep.add(at);
    spans.push([i, at], [at, j]);
  }
  return pts.filter((_, i) => keep.has(i));
}

async function pen(c: PhaCtx, ctx: CommandContext) {
  const { app } = c;
  const doc = ctx.doc;
  const id = newGroupId('m');
  const line = (pts: Vec2[], data: Record<string, string> = {}): NewEntity => ({ type: 'polyline', ...RL(doc), pts, closed: false, data }) as NewEntity;
  for (;;) {
    const r = await ctx.getStroke({
      prompt: 'Draw with the red pen',
      preview: (pts) => (pts.length > 1 ? [{ ...line(pts), id: '_ink' } as Entity] : []),
    });
    if (r.kind !== 'stroke') break;
    let pts = thinStroke(r.pts, app.view.px(0.7));
    // a tap is a dot
    if (pts.length < 2 || dist(pts[0], pts[pts.length - 1]) + pts.length * 1e-9 === 0) pts = [r.pts[0], { x: r.pts[0].x + app.view.px(2), y: r.pts[0].y }];
    doc.tx('Red pen', () => {
      ensureLayer(doc, REDLINE_LAYER);
      doc.add(line(pts, markupData(c, 'ink', id)));
    });
  }
  // what was drawn in one go is one markup
  if (!groupEntities(doc, 'rl.id', id).length || c.store.reg.workspace !== 'update') return;
  const choice = await tagCard(c.store);
  if (choice) tagGroup(c, doc, id, choice);
}

async function eraser(c: PhaCtx, ctx: CommandContext) {
  const { app } = c;
  const update = c.store.reg.workspace === 'update';
  const gone = new Set<string>();
  ctx.onCleanup(() => {
    app.renderer.hidden = null;
    app.renderer.requestRender();
  });
  for (;;) {
    const r = await ctx.getStroke({
      prompt: update ? 'Rub over markups to erase them' : 'Rub over what to erase',
      move: (p) => {
        const hit = app.scene.hitTest(p, app.view.px(app.input.reach), (e) => !gone.has(e.id) && !isNodeGraphic(e) && (!update || isRedline(e)) && app.canGrab(e));
        if (!hit) return;
        for (const id of app.pickable([hit.id])) gone.add(id);
        app.renderer.hidden = gone;
        app.renderer.requestRender();
      },
    });
    if (r.kind !== 'stroke') return;
    if (gone.size) ctx.doc.tx('Erase', () => ctx.doc.removeMany([...gone]));
    gone.clear();
    app.renderer.hidden = null;
  }
}

export function inkCommands(c: PhaCtx): CommandDef[] {
  return [
    { name: 'RLPEN', aliases: ['PEN', 'INK'], label: 'Pen', icon: TOOL_ICONS.markup, description: 'Draw freehand in red, with a finger, a pen or the mouse.', repeatable: false, ownSteps: true, run: (ctx) => pen(c, ctx) },
    { name: 'ERASER', aliases: ['RUB'], label: 'Eraser', icon: TOOL_ICONS.eraser, description: 'Rub over things to remove them. In PHA Update only markups are erased.', repeatable: false, ownSteps: true, run: (ctx) => eraser(c, ctx) },
  ];
}
