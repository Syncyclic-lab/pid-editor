// TRIM, EXTEND, BREAK, BREAKATPOINT, JOIN, LENGTHEN.

import type { App } from '../../app/app';
import type { CommandContext, CommandDef } from '../../app/commands';
import type { Curve } from '../../core/entity-utils';
import {
  type BBox,
  type Vec2,
  add,
  bboxContainsPt,
  bboxCorners,
  bboxFrom2,
  bboxIsEmpty,
  bboxOf,
  deg,
  dist,
  fmt,
  mul,
  norm,
  rad,
  sub,
} from '../../core/geom';
import type { Entity, NewEntity } from '../../core/types';
import { type JoinResult, joinEntities } from './geo/join';
import { LENGTHENABLE, arcAngle, endNear, entityLength, lengthenBy, lengthenByAngle, lengthenTo, lengthenToPoint } from './geo/lengthen';
import { type PSeg, closestParam, entityToPath, pathHits, reversePath, segsToEntity } from './geo/path';
import {
  EXTENDABLE,
  TRIMMABLE,
  type TrimOutcome,
  breakAtPoint,
  breakEntity,
  breakRemoved,
  extendEntity,
  nearerEnd,
  trimAtPoint,
  trimByFence,
  trimByWindow,
} from './geo/trim';
import { MODIFY_ICONS as I } from './icons';
import { Journal, askNumber, edgesFrom, edgesNear, entityAt, isNum, outline, pv, rubber, selectObjects, shiftHeld } from './util';

const RED = '#ff5a5a';
const GREEN = '#3fd07a';

/** Temporary preview entities from segment chains. */
export function segPreview(chains: PSeg[][], color: string, tag = 's'): Entity[] {
  const out: NewEntity[] = [];
  for (const segs of chains) {
    if (!segs.length) continue;
    const ne = segsToEntity(segs, { type: 'polyline', layer: '0', pts: [], closed: false } as NewEntity);
    if (ne) out.push({ ...(ne as any), color, lineweight: 0.7 });
  }
  return pv(out, tag);
}

/** Apply replacement entities: the first one of the same type keeps the original id. */
function replaceWith(j: Journal, e: Entity, result: NewEntity[]) {
  const i = result.findIndex((r) => r.type === e.type);
  if (i < 0) j.remove(e.id);
  else j.update({ ...(result[i] as any), id: e.id, z: e.z } as Entity);
  result.forEach((r, k) => k !== i && j.add(r));
}

// ------------------------------------------------------------------ TRIM / EXTEND

type TEMode = 'Quick' | 'Standard';
let teMode: TEMode = 'Quick';

const trimmable = (e: Entity) => TRIMMABLE.has(e.type);
const extendable = (e: Entity) => EXTENDABLE.has(e.type) && !(e.type === 'polyline' && e.closed);

interface TEState {
  /** Standard mode: explicit edge ids (null = every visible object). */
  edges: string[] | null;
}

function edgesFor(app: App, st: TEState, e: Entity, region?: BBox): Curve[] {
  if (st.edges) return edgesFrom(app, st.edges, e.id);
  return edgesNear(app, e, region);
}

/** Region in which boundaries for extending `e` (at the end nearest `pick`) are searched. */
function extendRegion(app: App, e: Entity, pick: Vec2): BBox | undefined {
  const ext = app.scene.getExtents();
  if (bboxIsEmpty(ext)) return undefined;
  const diag = Math.hypot(ext.maxX - ext.minX, ext.maxY - ext.minY) + 1;
  let path = entityToPath(e);
  if (!path) return undefined;
  if (nearerEnd(path, pick) === 'start') path = reversePath(path);
  const s = path.segs[path.segs.length - 1];
  if (s.k === 'L') {
    const u = norm(sub(s.b, s.a));
    return bboxOf([s.b, add(s.b, mul(u, diag))]);
  }
  return bboxOf([add(s.c, { x: -s.r, y: -s.r }), add(s.c, { x: s.r, y: s.r })]);
}

function doTrim(app: App, st: TEState, e: Entity, p: Vec2): TrimOutcome | null {
  return trimAtPoint(e, edgesFor(app, st, e), p, { deleteIfNoCuts: !st.edges && teMode === 'Quick' });
}

function doExtend(app: App, st: TEState, e: Entity, p: Vec2) {
  return extendEntity(e, edgesFor(app, st, e, extendRegion(app, e, p)), p);
}

async function selectEdges(ctx: CommandContext, what: string): Promise<string[] | null> {
  ctx.print(`Select ${what} edges (Enter = all visible objects).`);
  const ids = await ctx.getSelection({ prompt: `Select ${what} edges <select all>`, usePreselection: false });
  return ids.length ? ids : null;
}

async function trimExtend(ctx: CommandContext, primary: 'trim' | 'extend') {
  const app = ctx.app;
  const j = new Journal(app);
  const st: TEState = { edges: null };
  if (teMode === 'Standard') st.edges = await selectEdges(ctx, primary === 'trim' ? 'cutting' : 'boundary');
  if (st.edges) ctx.highlight(st.edges);
  ctx.print(`Current settings: Mode = ${teMode}${st.edges ? `, ${st.edges.length} edge(s)` : ''}`);
  const any = (e: Entity) => trimmable(e) || extendable(e);
  for (;;) {
    const isTrim = () => (primary === 'trim') !== shiftHeld();
    const options = primary === 'trim' ? ['cuTting edges', 'Crossing', 'mOde', 'eRase', 'Undo'] : ['Boundary edges', 'Crossing', 'mOde', 'Undo'];
    const r = await ctx.getPoint({
      prompt: primary === 'trim' ? 'Select object to trim or shift-select to extend' : 'Select object to extend or shift-select to trim',
      options,
      allowEnter: true,
      noSnap: true,
      rubber: false,
      preview: (p) => {
        const e = entityAt(app, p, any);
        if (!e) return [];
        if (isTrim()) {
          if (!trimmable(e)) return [];
          const o = doTrim(app, st, e, p);
          return o ? segPreview(o.removed, RED) : [];
        }
        if (!extendable(e)) return [];
        const o = doExtend(app, st, e, p);
        return o ? segPreview([[o.added]], GREEN) : [];
      },
    });
    if (r.kind === 'enter') break;
    if (r.kind === 'keyword') {
      switch (r.value) {
        case 'Undo':
          if (!j.undo()) ctx.print('Nothing to undo.');
          break;
        case 'mOde': {
          const m = (await ctx.getKeyword('Enter a trim/extend mode option', ['Quick', 'Standard'], teMode)) as TEMode;
          teMode = m;
          ctx.clearHighlight();
          st.edges = m === 'Standard' ? await selectEdges(ctx, primary === 'trim' ? 'cutting' : 'boundary') : null;
          if (st.edges) ctx.highlight(st.edges);
          break;
        }
        case 'cuTting edges':
        case 'Boundary edges':
          teMode = 'Standard';
          ctx.clearHighlight();
          st.edges = await selectEdges(ctx, primary === 'trim' ? 'cutting' : 'boundary');
          if (st.edges) ctx.highlight(st.edges);
          break;
        case 'eRase': {
          const ids = await ctx.getSelection({ prompt: 'Select objects to erase', usePreselection: false });
          if (ids.length) j.step('Erase', () => ids.forEach((id) => j.remove(id)));
          ctx.clearHighlight();
          if (st.edges) ctx.highlight(st.edges.filter((id) => app.doc.get(id)));
          break;
        }
        case 'Crossing': {
          const a = await ctx.point('Specify first corner');
          const r2 = await ctx.getPoint({ prompt: 'Specify opposite corner', noSnap: true, rubber: false, preview: (p) => [outline(bboxCorners(bboxFrom2(a, p)), '#3fb950')] });
          if (r2.kind === 'point') applyRegion(ctx, j, st, isTrim(), { box: bboxFrom2(a, r2.p) });
          break;
        }
      }
      continue;
    }
    const p = r.p;
    const trimNow = isTrim();
    const e = entityAt(app, p, trimNow ? trimmable : extendable);
    if (e) {
      if (trimNow) {
        const o = doTrim(app, st, e, p);
        if (!o) ctx.print('Object does not intersect a cutting edge.');
        else j.step('Trim', () => replaceWith(j, e, o.result));
      } else {
        const o = doExtend(app, st, e, p);
        if (!o) ctx.print('Object does not intersect a boundary edge.');
        else j.step('Extend', () => j.update(o.entity));
      }
      continue;
    }
    // empty space: fence
    const fence: Vec2[] = [p];
    for (;;) {
      const r2 = await ctx.getPoint({
        prompt: 'Specify next fence point',
        base: fence[fence.length - 1],
        allowEnter: true,
        noSnap: true,
        rubber: false,
        options: fence.length > 1 ? ['Undo'] : [],
        preview: (q) => {
          const f = [...fence, q];
          const out: Entity[] = f.slice(1).map((b, i) => rubber(f[i], b, 'f' + i));
          for (const pr of fencePlan(app, st, isTrim(), f)) out.push(...pr.preview);
          return out;
        },
      });
      if (r2.kind === 'enter') break;
      if (r2.kind === 'keyword') fence.pop();
      else fence.push(r2.p);
    }
    if (fence.length >= 2) applyRegion(ctx, j, st, isTrim(), { fence });
  }
}

interface Plan {
  e: Entity;
  result?: NewEntity[];
  updated?: Entity;
  preview: Entity[];
}

function fencePlan(app: App, st: TEState, trim: boolean, fence: Vec2[]): Plan[] {
  const plans: Plan[] = [];
  const fb = bboxOf(fence);
  const fc: Curve[] = [];
  for (let i = 1; i < fence.length; i++) fc.push({ k: 'seg', a: fence[i - 1], b: fence[i] });
  for (const id of app.scene.query(fb)) {
    const e = app.doc.get(id);
    if (!e || !app.scene.isSelectable(e)) continue;
    if (trim) {
      if (!trimmable(e)) continue;
      const o = trimByFence(e, edgesFor(app, st, e), fence, { deleteIfNoCuts: !st.edges && teMode === 'Quick' });
      if (o) plans.push({ e, result: o.result, preview: segPreview(o.removed, RED, 'f' + id) });
    } else {
      if (!extendable(e)) continue;
      const path = entityToPath(e);
      if (!path) continue;
      const hits = pathHits(path, fc);
      if (!hits.length) continue;
      const pick = closestPointAt(path, hits[0]);
      const o = doExtend(app, st, e, pick);
      if (o) plans.push({ e, updated: o.entity, preview: segPreview([[o.added]], GREEN, 'f' + id) });
    }
  }
  return plans;
}

function closestPointAt(path: ReturnType<typeof entityToPath>, T: number): Vec2 {
  const i = Math.min(path!.segs.length - 1, Math.floor(T));
  const s = path!.segs[i];
  const t = T - i;
  if (s.k === 'L') return { x: s.a.x + (s.b.x - s.a.x) * t, y: s.a.y + (s.b.y - s.a.y) * t };
  const a = s.a0 + s.sw * t;
  return { x: s.c.x + Math.cos(a) * s.r, y: s.c.y + Math.sin(a) * s.r };
}

function applyRegion(ctx: CommandContext, j: Journal, st: TEState, trim: boolean, reg: { fence?: Vec2[]; box?: BBox }) {
  const app = ctx.app;
  let plans: Plan[] = [];
  if (reg.fence) plans = fencePlan(app, st, trim, reg.fence);
  else if (reg.box) {
    const b = reg.box;
    for (const id of app.scene.windowSelect(b, true)) {
      const e = app.doc.get(id);
      if (!e) continue;
      if (trim) {
        if (!trimmable(e)) continue;
        const o = trimByWindow(e, edgesFor(app, st, e), b, { deleteIfNoCuts: !st.edges && teMode === 'Quick' });
        if (o) plans.push({ e, result: o.result, preview: [] });
      } else if (extendable(e)) {
        const path = entityToPath(e);
        if (!path) continue;
        const ends = [path.segs[0].a, path.segs[path.segs.length - 1].b];
        let cur: Entity = e;
        for (const q of ends) {
          if (!bboxContainsPt(b, q)) continue;
          const o = extendEntity(cur, edgesFor(app, st, cur, extendRegion(app, cur, q)), q);
          if (o) cur = o.entity;
        }
        if (cur !== e) plans.push({ e, updated: cur, preview: [] });
      }
    }
  }
  if (!plans.length) {
    ctx.print(trim ? 'Nothing to trim.' : 'Nothing to extend.');
    return;
  }
  j.step(trim ? 'Trim' : 'Extend', () => {
    for (const pl of plans) {
      if (pl.result) replaceWith(j, pl.e, pl.result);
      else if (pl.updated) j.update(pl.updated);
    }
  });
  ctx.print(`${plans.length} object(s) ${trim ? 'trimmed' : 'extended'}.`);
}

const TRIM: CommandDef = {
  name: 'TRIM',
  aliases: ['TR'],
  label: 'Trim',
  icon: I.trim,
  description: 'Trim objects at cutting edges (Quick mode uses all visible geometry). Shift-pick extends.',
  run: (ctx) => trimExtend(ctx, 'trim'),
};

const EXTEND: CommandDef = {
  name: 'EXTEND',
  aliases: ['EX'],
  label: 'Extend',
  icon: I.extend,
  description: 'Extend objects to boundary edges (Quick mode uses all visible geometry). Shift-pick trims.',
  run: (ctx) => trimExtend(ctx, 'extend'),
};

// ------------------------------------------------------------------ BREAK

const breakable = (e: Entity) => TRIMMABLE.has(e.type);

/** Project a pick onto the entity geometry. */
function onEntity(e: Entity, p: Vec2): Vec2 {
  const path = entityToPath(e);
  return path ? closestParam(path, p).pt : p;
}

const BREAK: CommandDef = {
  name: 'BREAK',
  aliases: ['BR'],
  label: 'Break',
  icon: I.break,
  description: 'Break an object between two points (the pick point is the first point unless First is used).',
  run: async (ctx) => {
    const r = await ctx.getEntity({ prompt: 'Select object', filter: breakable });
    if (r.kind !== 'entity') return;
    const e = r.entity;
    ctx.highlight([e.id]);
    let p1 = onEntity(e, r.p);
    const prevFrom = (a: Vec2) => (q: Vec2) => [...segPreview([breakRemoved(e, a, onEntity(e, q))], RED, 'b')];
    let r2 = await ctx.getPoint({ prompt: 'Specify second break point', options: ['First point'], preview: prevFrom(p1) });
    if (r2.kind === 'keyword') {
      p1 = onEntity(e, await ctx.point('Specify first break point'));
      r2 = await ctx.getPoint({ prompt: 'Specify second break point', base: p1, rubber: false, preview: prevFrom(p1) });
    }
    if (r2.kind !== 'point') return;
    const p2 = onEntity(e, r2.p);
    const res = dist(p1, p2) < 1e-12 ? breakAtPoint(e, p1) : breakEntity(e, p1, p2);
    if (!res) {
      ctx.print('Cannot break this object there.');
      return;
    }
    const j = new Journal(ctx.app);
    j.step('Break', () => replaceWith(j, e, res));
  },
};

const BREAKATPOINT: CommandDef = {
  name: 'BREAKATPOINT',
  aliases: ['BRP'],
  label: 'Break at Point',
  icon: I.breakatpoint,
  description: 'Split an object into two at a point.',
  run: async (ctx) => {
    const r = await ctx.getEntity({ prompt: 'Select object', filter: (e) => breakable(e) && e.type !== 'circle' });
    if (r.kind !== 'entity') return;
    const e = r.entity;
    ctx.highlight([e.id]);
    const p = onEntity(e, await ctx.point('Specify break point'));
    const res = breakAtPoint(e, p);
    if (!res) {
      ctx.print('Cannot break the object at its end point.');
      return;
    }
    const j = new Journal(ctx.app);
    j.step('Break at point', () => replaceWith(j, e, res));
    ctx.print(`Object split into ${res.length} piece(s).`);
  },
};

// ------------------------------------------------------------------ JOIN

/**
 * Apply a join result inside an open transaction. When everything became one object,
 * the source object keeps its id (and draw order / data links) like AutoCAD's JOIN.
 * Returns the resulting entities.
 */
export function applyJoin(app: App, res: JoinResult, keepId: string, j?: Journal): Entity[] {
  const doc = app.doc;
  const rm = (id: string) => (j ? j.remove(id) : doc.remove(id));
  const keep = doc.get(keepId);
  if (res.add.length === 1 && keep && res.remove.includes(keepId)) {
    res.remove.filter((id) => id !== keepId).forEach(rm);
    const upd = { ...(res.add[0] as any), id: keep.id, z: keep.z } as Entity;
    if (keep.data && !(upd as any).data) (upd as any).data = keep.data;
    if (j) j.update(upd);
    else doc.update(upd);
    return [doc.get(keepId)!];
  }
  res.remove.forEach(rm);
  return res.add.map((ne) => (j ? j.add(ne) : doc.add(ne)));
}

export function joinTolerance(app: App): number {
  return Math.max(1e-9, 0.01 * (app.doc.settings.symbolScale || 1));
}

const JOIN: CommandDef = {
  name: 'JOIN',
  aliases: ['J'],
  label: 'Join',
  icon: I.join,
  description: 'Join end-to-end lines, arcs and polylines into polylines; merge collinear lines / co-circular arcs.',
  run: async (ctx) => {
    const ents = await selectObjects(ctx, 'Select source object or objects to join at once', (e) => ['line', 'arc', 'polyline'].includes(e.type));
    if (!ents.length) return;
    const res = joinEntities(ents, joinTolerance(ctx.app));
    if (!res.joined) {
      ctx.print('No objects joined (they must touch end to end).');
      return;
    }
    ctx.doc.tx('Join', () => applyJoin(ctx.app, res, ents[0].id));
    ctx.print(`${res.joined} object(s) joined into ${res.add.length} object(s).`);
  },
};

// ------------------------------------------------------------------ LENGTHEN

type LenMode = 'DElta' | 'Percent' | 'Total' | 'DYnamic';
const lenState: { mode: LenMode; delta: number; deltaAng: number | null; percent: number; total: number; totalAng: number | null } = {
  mode: 'DElta',
  delta: 0,
  deltaAng: null,
  percent: 100,
  total: 1,
  totalAng: null,
};

function lengthenOne(e: Entity, p: Vec2): Entity | null {
  const end = endNear(e, p);
  switch (lenState.mode) {
    case 'DElta':
      return lenState.deltaAng !== null ? lengthenByAngle(e, end, rad(lenState.deltaAng)) : lengthenBy(e, end, lenState.delta);
    case 'Percent': {
      const l = entityLength(e);
      return l === null ? null : lengthenBy(e, end, (l * (lenState.percent - 100)) / 100);
    }
    case 'Total': {
      if (lenState.totalAng !== null) {
        const a = arcAngle(e);
        if (a === null) return null;
        return lengthenByAngle(e, end, rad(lenState.totalAng) - a);
      }
      return lengthenTo(e, end, lenState.total);
    }
    default:
      return null;
  }
}

const LENGTHEN: CommandDef = {
  name: 'LENGTHEN',
  aliases: ['LEN'],
  label: 'Lengthen',
  icon: I.lengthen,
  description: 'Change the length of lines, arcs and open polylines (DElta / Percent / Total / DYnamic).',
  run: async (ctx) => {
    const app = ctx.app;
    // option / measure stage
    for (;;) {
      const r = await ctx.getEntity({ prompt: 'Select an object to measure', options: ['DElta', 'Percent', 'Total', 'DYnamic'], allowEnter: true });
      if (r.kind === 'enter') break;
      if (r.kind === 'entity') {
        const l = entityLength(r.entity);
        const a = arcAngle(r.entity);
        ctx.print(l === null ? 'Object has no length.' : `Current length: ${fmt(l)}${a !== null ? `, included angle: ${fmt(deg(a))}°` : ''}`);
        continue;
      }
      const mode = r.value as LenMode;
      lenState.mode = mode;
      if (mode === 'DElta') {
        const v = await askNumber(ctx, { prompt: 'Enter delta length', options: ['Angle'], default: lenState.delta });
        if (v === 'Angle') {
          const a = await askNumber(ctx, { prompt: 'Enter delta angle', default: lenState.deltaAng ?? 0 });
          if (isNum(a)) lenState.deltaAng = a;
        } else if (isNum(v)) {
          lenState.delta = v;
          lenState.deltaAng = null;
        }
      } else if (mode === 'Percent') {
        const v = await askNumber(ctx, { prompt: 'Enter percentage length', default: lenState.percent });
        if (isNum(v) && v > 0) lenState.percent = v;
      } else if (mode === 'Total') {
        const v = await askNumber(ctx, { prompt: 'Specify total length', options: ['Angle'], default: lenState.total });
        if (v === 'Angle') {
          const a = await askNumber(ctx, { prompt: 'Specify total angle', default: lenState.totalAng ?? 90 });
          if (isNum(a) && a > 0) lenState.totalAng = a;
        } else if (isNum(v) && v > 0) {
          lenState.total = v;
          lenState.totalAng = null;
        }
      }
      break;
    }
    const j = new Journal(app);
    for (;;) {
      const r = await ctx.getEntity({ prompt: 'Select an object to change', options: ['Undo'], allowEnter: true, filter: LENGTHENABLE });
      if (r.kind === 'enter') break;
      if (r.kind === 'keyword') {
        if (!j.undo()) ctx.print('Nothing to undo.');
        continue;
      }
      const e = r.entity;
      let ne: Entity | null;
      if (lenState.mode === 'DYnamic') {
        const end = endNear(e, r.p);
        ctx.highlight([e.id]);
        const q = await ctx.getPoint({ prompt: 'Specify new end point', preview: (p) => pv([lengthenToPoint(e, end, p)].filter((x): x is Entity => !!x), 'len') });
        ctx.clearHighlight();
        if (q.kind !== 'point') continue;
        ne = lengthenToPoint(e, end, q.p);
      } else ne = lengthenOne(e, r.p);
      if (!ne) {
        ctx.print('Invalid length for this object.');
        continue;
      }
      j.step('Lengthen', () => j.update(ne!));
    }
  },
};

export const trimCommands: CommandDef[] = [TRIM, EXTEND, BREAK, BREAKATPOINT, JOIN, LENGTHEN];
