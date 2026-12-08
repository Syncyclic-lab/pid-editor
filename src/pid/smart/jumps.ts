// LINEJUMP: arc hops (or gaps) where selected pipes cross other pipes / signal lines.

import type { App } from '../../app/app';
import { bboxExpand } from '../../core/geom';
import type { Entity } from '../../core/types';
import { entityFromPath, isBreakable, isFlowLine, replaceWithPieces, sym } from './common';
import { type LinearEnt, type OtherSeg, cutPath, findCrossingSpans, hopPath, isLinear, pathOf, straightSegs } from './geo';
import { SMART_ICONS } from './icons';

const state = { style: 'Arc' as 'Arc' | 'Gap', size: 1.5, scope: 'Pipes' as 'Pipes' | 'All' };

export interface JumpResult {
  jumps: number;
  skipped: number;
  changed: boolean;
}

/** Add hops / gaps to one pipe. Runs its own doc.tx. */
export function jumpPipe(app: App, id: string, opts: { style: 'Arc' | 'Gap'; r: number; scope: 'Pipes' | 'All' }): JumpResult {
  const doc = app.doc;
  const e = doc.get(id);
  if (!e || !isLinear(e)) return { jumps: 0, skipped: 0, changed: false };
  const path = pathOf(e);
  const box = bboxExpand(app.scene.bbox(e), opts.r * 2);
  const others: OtherSeg[] = [];
  for (const oid of app.scene.query(box)) {
    if (oid === id) continue;
    const o = doc.get(oid);
    if (!o || !isLinear(o)) continue;
    if (o.type === 'polyline' && o.cloud) continue;
    if (opts.scope === 'Pipes' ? !isFlowLine(o) : !isBreakable(doc, o)) continue;
    others.push(...straightSegs(pathOf(o)));
  }
  const tol = opts.r * 0.3;
  const { spans, skipped } = findCrossingSpans(path, others, opts.r, tol);
  if (!spans.length) return { jumps: 0, skipped, changed: false };
  doc.tx('Line jump', () => {
    if (opts.style === 'Arc') {
      const np = hopPath(path, spans);
      doc.update(entityFromPath(e as LinearEnt, np, { keepId: true }) as Entity);
    } else {
      const pieces = cutPath(path, spans.map((s) => ({ seg: s.seg, t0: s.t0, t1: s.t1 })));
      replaceWithPieces(doc, e as LinearEnt, pieces);
    }
  });
  return { jumps: spans.length, skipped, changed: true };
}

export function registerJumps(app: App) {
  app.register({
    name: 'LINEJUMP',
    aliases: ['JUMP', 'HOP', 'LJ'],
    label: 'Line Jump',
    icon: SMART_ICONS.lineJump,
    description: 'Add arc hops (or gaps) where the selected pipes cross other pipes and signal lines. Running it again does not add duplicate hops.',
    run: async (ctx) => {
      const ids = await ctx.getSelection({
        prompt: 'Select pipes that should jump over crossing lines',
        filter: (e) => isLinear(e) && !(e.type === 'polyline' && e.cloud),
      });
      if (!ids.length) return ctx.print('Nothing selected.');
      for (;;) {
        const kw = await ctx.getKeyword(`Jump style (size ${state.size} mm, crossing ${state.scope === 'Pipes' ? 'pipes & signals' : 'all lines'})`, ['Arc', 'Gap', 'Size', 'Scope'], state.style);
        if (kw === 'Size') {
          const n = await ctx.getNumber({ prompt: 'Jump radius / half-gap (plotted mm)', default: state.size });
          if (n !== null && typeof n === 'number' && n > 0) state.size = n;
          continue;
        }
        if (kw === 'Scope') {
          const sc = await ctx.getKeyword('Jump over', ['Pipes', 'All'], state.scope);
          if (sc === 'Pipes' || sc === 'All') state.scope = sc;
          continue;
        }
        if (kw === 'Arc' || kw === 'Gap') state.style = kw;
        break;
      }
      const r = state.size * sym(ctx.doc);
      let jumps = 0;
      let skipped = 0;
      let pipes = 0;
      ctx.doc.tx('Line jump', () => {
        for (const id of ids) {
          const res = jumpPipe(ctx.app, id, { style: state.style, r, scope: state.scope });
          jumps += res.jumps;
          skipped += res.skipped;
          if (res.changed) pipes++;
        }
      });
      ctx.app.message(
        jumps
          ? `${jumps} line jump(s) added to ${pipes} pipe(s)${skipped ? `; ${skipped} crossing(s) too close to a bend were skipped` : ''}.`
          : `No new crossings found${skipped ? ` (${skipped} too close to a bend)` : ''}.`,
        jumps ? 'info' : 'warn',
      );
    },
  });
}
