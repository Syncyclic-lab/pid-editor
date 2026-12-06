// Inline symbols: automatic pipe breaks on placement, BREAKATSYMBOL, HEAL, and port snaps.

import type { App } from '../../app/app';
import { type Vec2, dist, projectOnLine } from '../../core/geom';
import type { BlockDef, Entity, InsertEnt } from '../../core/types';
import {
  blockOf,
  entityFromPath,
  gapPointsOf,
  isBreakable,
  linearNear,
  pathsOf,
  portsOf,
  replaceWithPieces,
  sym,
} from './common';
import { type LinearEnt, type Path, cutPath, isLinear, joinPaths, pathOf, pickSegmentAt, reversePath, simplifyCollinear } from './geo';
import { SMART_ICONS } from './icons';

/** Tolerance (world) for finding a pipe through a symbol insertion point. */
function pickTol(app: App): number {
  const s = sym(app.doc);
  return Math.max(0.75 * s, app.view.px(2));
}

export interface BreakResult {
  pipeId: string;
  pieces: string[];
}

/**
 * Cut the pipe passing through an inline symbol (gap = pid.gap x insert scale).
 * Runs its own doc.tx (joins an enclosing command / transaction).
 */
export function breakPipeAtInsert(app: App, ins: InsertEnt, def?: BlockDef): BreakResult | null {
  const doc = app.doc;
  const d = def ?? blockOf(doc, ins);
  if (!d) return null;
  const g = gapPointsOf(doc, ins, d);
  if (!g) return null;
  const tol = pickTol(app);
  const gapLen = dist(g[0], g[1]);
  const dir = { x: Math.cos(ins.rot), y: Math.sin(ins.rot) };
  const cands = linearNear(app, ins.p, tol + gapLen, (e) => e.id !== ins.id && isBreakable(doc, e));
  const hit = pickSegmentAt(pathsOf(cands), ins.p, dir, tol);
  if (!hit) return null;
  const pipe = hit.item;
  const t0 = projectOnLine(g[0], hit.a, hit.b).t;
  const t1 = projectOnLine(g[1], hit.a, hit.b).t;
  const path = pathOf(pipe);
  const pieces = cutPath(path, [{ seg: hit.seg, t0, t1 }]);
  if (pieces.length === 1 && pieces[0] === path) return null;
  if (!pieces.length) return null;
  let ids: string[] = [];
  doc.tx('Break pipe at symbol', () => {
    ids = replaceWithPieces(doc, pipe, pieces);
  });
  return { pipeId: pipe.id, pieces: ids };
}

/** Pipe ends near a point (for healing / connectivity). */
function endsNear(app: App, p: Vec2, tol: number, exclude: Set<string>): { e: LinearEnt; atStart: boolean; d: number }[] {
  const res: { e: LinearEnt; atStart: boolean; d: number }[] = [];
  for (const e of linearNear(app, p, tol, (x) => !exclude.has(x.id) && isBreakable(app.doc, x))) {
    const path = pathOf(e);
    if (path.closed) continue;
    const a = path.pts[0];
    const b = path.pts[path.pts.length - 1];
    const da = dist(a, p);
    const db = dist(b, p);
    if (da <= tol) res.push({ e, atStart: true, d: da });
    if (db <= tol) res.push({ e, atStart: false, d: db });
  }
  return res.sort((x, y) => x.d - y.d);
}

function arrowsOf(e: LinearEnt) {
  return e.type === 'polyline' ? e.arrows : undefined;
}

/**
 * Erase an inline symbol and rejoin the pipe across its gap.
 * Returns 'joined' | 'extended' | 'closed' | 'none'.
 */
export function healAtInsert(app: App, ins: InsertEnt): 'joined' | 'extended' | 'closed' | 'none' {
  const doc = app.doc;
  const def = blockOf(doc, ins);
  const g = def ? gapPointsOf(doc, ins, def) : null;
  let result: 'joined' | 'extended' | 'closed' | 'none' = 'none';
  doc.tx('Heal pipe', () => {
    doc.remove(ins.id);
    if (!g) return;
    const s = sym(doc);
    const tol = Math.max(1.0 * s, app.view.px(2));
    const ports = portsOf(doc, ins);
    const near = (p: Vec2) => {
      const list = endsNear(app, p, tol, new Set([ins.id]));
      if (list.length) return list[0];
      // fall back to symbol ports close to this gap end
      for (const q of ports) if (dist(q, p) <= Math.max(tol, dist(g[0], g[1]) * 0.25)) {
        const l2 = endsNear(app, q, tol, new Set([ins.id]));
        if (l2.length) return l2[0];
      }
      return undefined;
    };
    const A = near(g[0]);
    const B = near(g[1]);
    if (A && B && A.e.id === B.e.id && A.atStart !== B.atStart) {
      // the pipe was a loop opened by this symbol: close it again
      const cur = doc.get(A.e.id) as LinearEnt;
      const path = pathOf(cur);
      doc.update(entityFromPath(cur, { ...path, closed: true, bulges: path.bulges.map((b, i) => (i === path.pts.length - 1 ? 0 : b)) }, { keepId: true }) as Entity);
      result = 'closed';
      return;
    }
    if (A && B && A.e.id !== B.e.id) {
      const ea = doc.get(A.e.id) as LinearEnt;
      const eb = doc.get(B.e.id) as LinearEnt;
      let pa = pathOf(ea);
      let pb = pathOf(eb);
      let aa = arrowsOf(ea);
      let ab = arrowsOf(eb);
      // orient so that the flow runs first -> gap -> second without reversing where possible
      let first: { e: LinearEnt; p: Path; ar: typeof aa };
      let second: { e: LinearEnt; p: Path; ar: typeof aa };
      const swap = (ar: typeof aa) => (ar ? { ...ar, start: ar.end, end: ar.start } : ar);
      if (!A.atStart && B.atStart) {
        first = { e: ea, p: pa, ar: aa };
        second = { e: eb, p: pb, ar: ab };
      } else if (A.atStart && !B.atStart) {
        first = { e: eb, p: pb, ar: ab };
        second = { e: ea, p: pa, ar: aa };
      } else if (!A.atStart && !B.atStart) {
        pb = reversePath(pb);
        ab = swap(ab);
        first = { e: ea, p: pa, ar: aa };
        second = { e: eb, p: pb, ar: ab };
      } else {
        pa = reversePath(pa);
        aa = swap(aa);
        first = { e: ea, p: pa, ar: aa };
        second = { e: eb, p: pb, ar: ab };
      }
      const joined = simplifyCollinear(joinPaths(first.p, second.p));
      const keep = ea; // keep the id of the piece on the gap-start side (usually the original pipe)
      const arrows = first.ar || second.ar ? { ...(first.ar ?? {}), ...(second.ar ?? {}), start: !!first.ar?.start, end: !!second.ar?.end, mid: !!(first.ar?.mid || second.ar?.mid) } : null;
      const data = { ...(second.e.data ?? {}), ...(first.e.data ?? {}), ...(keep.data ?? {}) };
      const proto: LinearEnt = { ...keep, data: Object.keys(data).length ? data : undefined } as LinearEnt;
      if (!proto.data) delete (proto as any).data;
      const ent = entityFromPath(proto, joined, { keepId: true, arrows: arrows && (arrows.start || arrows.end || arrows.mid) ? arrows : null });
      doc.update(ent as Entity);
      doc.remove(keep.id === ea.id ? eb.id : ea.id);
      // re-link line tags of the removed piece
      const removed = keep.id === ea.id ? eb.id : ea.id;
      for (const t of doc.entities.values()) if (t.data?.tagOf === removed) doc.update({ ...t, data: { ...t.data, tagOf: keep.id } });
      result = 'joined';
      return;
    }
    const one = A ?? B;
    if (one) {
      const other = one === A ? g[1] : g[0];
      const e = doc.get(one.e.id) as LinearEnt;
      let p = pathOf(e);
      if (one.atStart) p = { ...p, pts: [other, ...p.pts], bulges: [0, ...p.bulges] };
      else p = { ...p, pts: [...p.pts, other], bulges: [...p.bulges.slice(0, p.pts.length - 1), 0, 0] };
      doc.update(entityFromPath(e, simplifyCollinear(p), { keepId: true }) as Entity);
      result = 'extended';
    }
  });
  return result;
}

export function registerInline(app: App) {
  const doc = app.doc;

  // Ports of P&ID symbols as object snap points.
  app.snap.providers.push((e) => portsOf(app.doc, e).map((p) => ({ p, kind: 'port' as const })));

  // Break pipes when the library places an inline symbol on them (same undo group).
  app.on('symbol-inserted', (ev: { id?: string; block?: BlockDef | string } | undefined) => {
    if (!ev?.id) return;
    const e = doc.get(ev.id);
    if (!e || e.type !== 'insert') return;
    const def = ev.block && typeof ev.block === 'object' ? ev.block : doc.blocks.get(typeof ev.block === 'string' ? ev.block : e.block);
    if (!def?.pid?.inline) return;
    const r = breakPipeAtInsert(app, e, def);
    if (r) app.message(`Pipe broken at ${def.name}.`);
  });

  app.register({
    name: 'BREAKATSYMBOL',
    aliases: ['BREAKSYM', 'BAS'],
    label: 'Break at Symbol',
    icon: SMART_ICONS.breakSym,
    description: 'Cut a gap in the pipe running through each selected inline symbol (valves, fittings, inline instruments).',
    run: async (ctx) => {
      const ids = await ctx.getSelection({ prompt: 'Select inline symbols', filter: (e) => e.type === 'insert' });
      if (!ids.length) return ctx.print('Nothing selected.');
      let n = 0;
      let skipped = 0;
      for (const id of ids) {
        const e = ctx.doc.get(id);
        if (!e || e.type !== 'insert') continue;
        const r = breakPipeAtInsert(ctx.app, e);
        if (r) n++;
        else skipped++;
      }
      ctx.app.message(`${n} pipe break(s) made${skipped ? `, ${skipped} symbol(s) had no unbroken pipe through them` : ''}.`, n ? 'info' : 'warn');
    },
  });

  app.register({
    name: 'HEAL',
    aliases: ['HEALPIPE', 'UNBREAK'],
    label: 'Heal Pipe',
    icon: SMART_ICONS.heal,
    description: 'Erase selected inline symbols and rejoin the pipe across the gap they leave.',
    run: async (ctx) => {
      const ids = await ctx.getSelection({ prompt: 'Select inline symbols to remove', filter: (e) => e.type === 'insert' });
      if (!ids.length) return ctx.print('Nothing selected.');
      const stats = { joined: 0, extended: 0, closed: 0, none: 0 };
      for (const id of ids) {
        const e = ctx.doc.get(id);
        if (!e || e.type !== 'insert') continue;
        stats[healAtInsert(ctx.app, e)]++;
      }
      const healed = stats.joined + stats.extended + stats.closed;
      ctx.app.message(`${ids.length} symbol(s) removed, ${healed} pipe(s) healed${stats.none ? `, ${stats.none} without a pipe to rejoin` : ''}.`, 'info');
    },
  });
}

/** Pipes touching an insert: pipe ends at its gap / ports, or a pipe running through it. */
export function pipesAtInsert(app: App, ins: InsertEnt, filter: (e: Entity) => boolean): LinearEnt[] {
  const doc = app.doc;
  const s = sym(doc);
  const tol = Math.max(1.0 * s, 1e-6);
  const found = new Map<string, LinearEnt>();
  const pts: Vec2[] = [];
  const g = gapPointsOf(doc, ins);
  if (g) pts.push(g[0], g[1]);
  pts.push(...portsOf(doc, ins));
  for (const p of pts) for (const r of endsNear(app, p, tol, new Set([ins.id]))) if (filter(r.e)) found.set(r.e.id, r.e);
  const dir = { x: Math.cos(ins.rot), y: Math.sin(ins.rot) };
  const through = pickSegmentAt(pathsOf(linearNear(app, ins.p, tol, (e) => e.id !== ins.id && isLinear(e) && filter(e))), ins.p, dir, tol);
  if (through) found.set(through.item.id, through.item);
  return [...found.values()];
}

/** Is there an unbroken pipe running through the insert point (along the symbol axis)? */
export function pipeThrough(app: App, ins: InsertEnt, filter: (e: Entity) => boolean): LinearEnt | null {
  const tol = Math.max(0.5 * sym(app.doc), 1e-6);
  const dir = { x: Math.cos(ins.rot), y: Math.sin(ins.rot) };
  const hit = pickSegmentAt(pathsOf(linearNear(app, ins.p, tol, (e) => e.id !== ins.id && filter(e))), ins.p, dir, tol);
  return hit?.item ?? null;
}

export { endsNear };
