// Area commands: HATCH, WIPEOUT, REVCLOUD.

import type { App } from '../../app/app';
import type { CommandContext, CommandDef } from '../../app/commands';
import { type BBox, type Vec2, bboxContains, bboxExpand, bboxIsEmpty, bboxOf, dist, polygonArea, rad } from '../../core/geom';
import type { Entity, NewEntity } from '../../core/types';
import { type BoundaryResult, type PathSrc, entityPaths, findBoundary, loopsFromPaths } from './boundary';
import { asPreview, boxPts, curProps, fmtNum, mm, state } from './common';
import { cloudFromPath, entityToPath, polyPoints } from './geometry';
import { DRAW_ICONS } from './icons';

export const HATCH_PATTERNS = ['SOLID', 'ANSI31', 'ANSI37', 'NET', 'LINE', 'CROSS', 'DOTS'];

/** Entity types that can bound a hatch. */
const BOUNDARY_TYPES = new Set(['line', 'polyline', 'circle', 'arc', 'ellipse', 'insert']);

function boundaryTol(app: App): number {
  return app.view.px(0.75);
}

function pathsOf(app: App, ents: Entity[], tol: number): PathSrc[] {
  const out: PathSrc[] = [];
  for (const e of ents) {
    if (!BOUNDARY_TYPES.has(e.type)) continue;
    out.push(...entityPaths(e, tol, () => app.scene.prims(e)));
  }
  return out;
}

/**
 * Find the hatch boundary around p. Starts with a small search window and grows it until the
 * region found lies strictly inside the window (so no outside geometry could cut it), finally
 * falling back to the whole drawing.
 */
export function detectBoundary(app: App, p: Vec2): BoundaryResult | null {
  const tol = boundaryTol(app);
  const vb = app.view.visibleBBox();
  const ext = app.scene.getExtents();
  const all: BBox = bboxIsEmpty(ext) ? vb : ext;
  let half = Math.max(vb.maxX - vb.minX, vb.maxY - vb.minY) / 12;
  for (let iter = 0; iter < 40; iter++) {
    const box: BBox = { minX: p.x - half, minY: p.y - half, maxX: p.x + half, maxY: p.y + half };
    const coversAll = bboxContains(box, all);
    const ents = app.scene.queryEntities(coversAll ? bboxExpand(all, half) : box);
    const res = findBoundary(pathsOf(app, ents, tol), p, { tol });
    if (res) {
      const bb = bboxOf(res.outer);
      const inside = bb.minX > box.minX + tol && bb.minY > box.minY + tol && bb.maxX < box.maxX - tol && bb.maxY < box.maxY - tol;
      if (inside || coversAll) return res;
    } else if (coversAll) return null;
    half *= 2.5;
  }
  return null;
}

/** Hatch loops for a selection of objects. */
export function loopsForSelection(app: App, ids: string[]): Vec2[][] {
  const tol = boundaryTol(app);
  const ents = ids.map((id) => app.doc.get(id)).filter(Boolean) as Entity[];
  return loopsFromPaths(pathsOf(app, ents, tol), tol);
}

function sameLoop(a: Vec2[], b: Vec2[], tol: number): boolean {
  const ba = bboxOf(a);
  const bb = bboxOf(b);
  return (
    Math.abs(ba.minX - bb.minX) <= tol &&
    Math.abs(ba.minY - bb.minY) <= tol &&
    Math.abs(ba.maxX - bb.maxX) <= tol &&
    Math.abs(ba.maxY - bb.maxY) <= tol &&
    Math.abs(Math.abs(polygonArea(a)) - Math.abs(polygonArea(b))) <= Math.max(tol * tol * 4, Math.abs(polygonArea(a)) * 1e-6)
  );
}

// ------------------------------------------------------------------ HATCH

async function cmdHatch(ctx: CommandContext) {
  const app = ctx.app;
  const doc = ctx.doc;
  /** Picked boundaries: each is a group of loops (outer + islands) with the ids that formed it. */
  const groups: { loops: Vec2[][]; ids: string[] }[] = [];
  const hatchEnt = (): NewEntity => ({
    type: 'hatch',
    ...curProps(doc),
    loops: groups.flatMap((g) => g.loops),
    pattern: state.hatchPattern,
    patternScale: state.hatchScale,
    patternAngle: rad(state.hatchAngle),
  });
  const preview = () => (groups.length ? [asPreview(hatchEnt())] : []);
  ctx.print(`Pattern = ${state.hatchPattern}, Scale = ${fmtNum(state.hatchScale)}, Angle = ${fmtNum(state.hatchAngle)}`);
  for (;;) {
    const r = await ctx.getPoint({
      prompt: groups.length ? 'Pick internal point (Enter to finish)' : 'Pick internal point',
      options: ['Select objects', 'Pattern', 'sCale', 'Angle', 'Undo'],
      noSnap: true,
      preview,
    });
    if (r.kind === 'enter') break;
    if (r.kind === 'keyword') {
      switch (r.value) {
        case 'Pattern': {
          const kw = await ctx.getKeyword(`Enter a pattern name [${HATCH_PATTERNS.join('/')}]`, HATCH_PATTERNS, state.hatchPattern);
          if (kw) state.hatchPattern = kw;
          break;
        }
        case 'sCale': {
          const v = await ctx.getNumber({ prompt: 'Specify a scale for the pattern', default: state.hatchScale });
          if (typeof v === 'number' && v > 0) state.hatchScale = v;
          break;
        }
        case 'Angle': {
          const v = await ctx.getNumber({ prompt: 'Specify an angle for the pattern', default: state.hatchAngle, mode: 'angle' });
          if (typeof v === 'number' && Number.isFinite(v)) state.hatchAngle = v;
          break;
        }
        case 'Undo':
          if (groups.pop()) ctx.print('Last boundary removed.');
          else ctx.print('Nothing to undo.');
          break;
        case 'Select objects': {
          const ids = await ctx.getSelection({ prompt: 'Select objects', usePreselection: false, filter: (e) => BOUNDARY_TYPES.has(e.type) });
          ctx.clearHighlight();
          if (!ids.length) break;
          const loops = loopsForSelection(app, ids);
          if (!loops.length) {
            app.message('No closed areas found in the selected objects.', 'warn');
            break;
          }
          groups.push({ loops, ids });
          break;
        }
      }
      continue;
    }
    let res: BoundaryResult | null = null;
    try {
      res = detectBoundary(app, r.p);
    } catch (e) {
      app.message((e as Error).message, 'warn');
      continue;
    }
    if (!res) {
      app.message('Valid hatch boundary not found.', 'warn');
      continue;
    }
    const tol = boundaryTol(app);
    if (groups.some((g) => sameLoop(g.loops[0], res!.outer, tol))) {
      ctx.print('That area is already selected.');
      continue;
    }
    groups.push({ loops: [res.outer, ...res.islands], ids: res.ids });
    ctx.print(`Boundary found (${res.outer.length} vertices${res.islands.length ? `, ${res.islands.length} island(s)` : ''}).`);
  }
  if (!groups.length) return;
  const e = hatchEnt() as any;
  // behind its boundary objects (so a solid fill does not cover them)
  let zMin = Infinity;
  for (const g of groups) for (const id of g.ids) zMin = Math.min(zMin, doc.get(id)?.z ?? Infinity);
  if (Number.isFinite(zMin)) e.z = zMin - 0.5;
  doc.tx('Hatch', () => doc.add(e));
}

// ------------------------------------------------------------------ WIPEOUT

async function cmdWipeout(ctx: CommandContext) {
  const doc = ctx.doc;
  const wipe = (pts: Vec2[]): NewEntity => ({ type: 'wipeout', ...curProps(doc), pts: pts.map((p) => ({ ...p })), frame: state.wipeoutFrames });
  for (;;) {
    const r0 = await ctx.getPoint({ prompt: 'Specify first point', options: ['Frames', 'Polyline'] });
    if (r0.kind === 'enter') return;
    if (r0.kind === 'keyword' && r0.value === 'Frames') {
      const kw = await ctx.getKeyword('Enter mode', ['ON', 'OFF'], state.wipeoutFrames ? 'ON' : 'OFF');
      state.wipeoutFrames = kw !== 'OFF';
      const ids = [...doc.entities.values()].filter((e) => e.type === 'wipeout' && !!e.frame !== state.wipeoutFrames).map((e) => e.id);
      if (ids.length) doc.tx('Wipeout frames', () => ids.forEach((id) => doc.modify(id, (e) => void ((e as any).frame = state.wipeoutFrames))));
      ctx.print(`Wipeout frames ${state.wipeoutFrames ? 'on' : 'off'}.`);
      continue;
    }
    if (r0.kind === 'keyword') {
      const r = await ctx.getEntity({
        prompt: 'Select a closed polyline',
        filter: (e) => (e.type === 'polyline' && e.closed && e.pts.length >= 3) || e.type === 'circle' || e.type === 'ellipse',
      });
      if (r.kind !== 'entity') return;
      const path = entityToPath(r.entity);
      if (!path || path.pts.length < 3) return;
      ctx.highlight([r.entity.id]);
      const erase = await ctx.getKeyword('Erase polyline?', ['Yes', 'No'], 'No');
      doc.tx('Wipeout', () => {
        doc.add(wipe(path.pts));
        if (erase === 'Yes') doc.remove(r.entity.id);
      });
      return;
    }
    const pts: Vec2[] = [r0.p];
    for (;;) {
      const last = pts[pts.length - 1];
      const r = await ctx.getPoint({
        prompt: pts.length >= 3 ? 'Specify next point (Enter to finish)' : 'Specify next point',
        base: last,
        options: ['Undo'],
        preview: (p) => (pts.length >= 2 ? [asPreview(wipe([...pts, p]))] : [asPreview({ type: 'line', ...curProps(doc), p1: last, p2: p })]),
      });
      if (r.kind === 'enter') break;
      if (r.kind === 'keyword') {
        if (pts.length > 1) pts.pop();
        continue;
      }
      if (dist(r.p, last) > 1e-9) pts.push(r.p);
    }
    if (pts.length < 3 || Math.abs(polygonArea(pts)) < 1e-12) {
      ctx.print('A wipeout needs at least three points enclosing an area.');
      return;
    }
    doc.tx('Wipeout', () => doc.add(wipe(pts)));
    return;
  }
}

// ------------------------------------------------------------------ REVCLOUD

function cloudLayer(app: App): string | undefined {
  return app.doc.layers.has('REVISION') ? 'REVISION' : undefined;
}

function cloudArc(app: App): number {
  return state.cloudArc && state.cloudArc > 0 ? state.cloudArc : mm(app.doc, 8);
}

function cloudEnt(app: App, path: Vec2[], closed: boolean, reverse = false): NewEntity | null {
  const c = cloudFromPath(path, closed, cloudArc(app), { reverse });
  if (c.pts.length < 2) return null;
  const doc = app.doc;
  const e: NewEntity = { type: 'polyline', ...curProps(doc, cloudLayer(app)), pts: c.pts, bulges: c.bulges, closed: closed && c.pts.length >= 3, cloud: true };
  const rev = doc.settings.revision;
  if (rev) (e as any).data = { rev };
  return e;
}

async function cmdRevcloud(ctx: CommandContext) {
  const app = ctx.app;
  const doc = ctx.doc;
  const addCloud = (e: NewEntity | null, removeId?: string) => {
    if (!e) return;
    doc.tx('Revision cloud', () => {
      doc.add(e);
      if (removeId) doc.remove(removeId);
    });
    ctx.print('Revision cloud finished.');
  };
  const pv = (e: NewEntity | null) => (e ? [asPreview(e)] : []);
  for (;;) {
    ctx.print(`Arc length: ${fmtNum(cloudArc(app))}   Type: ${state.cloudMode}`);
    const r0 = await ctx.getPoint({
      prompt: state.cloudMode === 'Rectangular' ? 'Specify first corner point' : state.cloudMode === 'Polygonal' ? 'Specify start point' : 'Specify first point',
      options: ['Arc length', 'Object', 'Rectangular', 'Polygonal', 'Freehand'],
    });
    if (r0.kind === 'enter') {
      // Enter = Object (AutoCAD default)
      await cloudObject();
      return;
    }
    if (r0.kind === 'keyword') {
      if (r0.value === 'Arc length') {
        const v = await ctx.getNumber({ prompt: 'Specify arc length', default: Number(fmtNum(cloudArc(app))) });
        if (typeof v === 'number' && v > 0) state.cloudArc = v;
      } else if (r0.value === 'Object') {
        await cloudObject();
        return;
      } else state.cloudMode = r0.value;
      continue;
    }
    const a = r0.p;
    if (state.cloudMode === 'Rectangular') {
      for (;;) {
        const r = await ctx.getPoint({ prompt: 'Specify opposite corner', preview: (p) => (dist(a, p) > 1e-9 ? pv(cloudEnt(app, boxPts(a, p), true)) : []) });
        if (r.kind !== 'point') return;
        if (Math.abs(r.p.x - a.x) < 1e-9 || Math.abs(r.p.y - a.y) < 1e-9) {
          ctx.print('The rectangle has zero width or height.');
          continue;
        }
        addCloud(cloudEnt(app, boxPts(a, r.p), true));
        return;
      }
    }
    if (state.cloudMode === 'Polygonal') {
      const pts: Vec2[] = [a];
      for (;;) {
        const last = pts[pts.length - 1];
        const r = await ctx.getPoint({
          prompt: pts.length >= 3 ? 'Specify next point (Enter to finish)' : 'Specify next point',
          base: last,
          options: ['Undo'],
          preview: (p) => pv(cloudEnt(app, [...pts, p], pts.length >= 2)),
        });
        if (r.kind === 'enter') break;
        if (r.kind === 'keyword') {
          if (pts.length > 1) pts.pop();
          continue;
        }
        if (dist(r.p, last) > 1e-9) pts.push(r.p);
      }
      if (pts.length < 3) {
        ctx.print('A polygonal cloud needs at least three points.');
        return;
      }
      addCloud(cloudEnt(app, pts, true));
      return;
    }
    // Freehand: follow the cursor; closes automatically when it returns to the start
    const L = cloudArc(app);
    const path: Vec2[] = [a];
    let travelled = 0;
    let autoClosed = false;
    const opts = {
      prompt: 'Guide crosshairs along cloud path (click or Enter to finish)',
      noSnap: true,
      preview: (p: Vec2) => {
        const last = path[path.length - 1];
        if (!autoClosed && dist(p, last) >= L) {
          travelled += dist(p, last);
          path.push(p);
          if (path.length >= 4 && travelled > 3 * L && dist(p, a) < L) {
            autoClosed = true;
            setTimeout(() => {
              if (app.input.pending?.req.opts === opts) app.input.submitText('');
            }, 0);
          }
        }
        return pv(cloudEnt(app, [...path, p], false));
      },
    };
    const r = await ctx.getPoint(opts);
    if (r.kind === 'point' && dist(r.p, path[path.length - 1]) > 1e-9) path.push(r.p);
    if (path.length < 3) {
      ctx.print('Move the cursor along the cloud path before finishing.');
      return;
    }
    const closed = autoClosed || dist(path[path.length - 1], a) < 1.5 * L;
    if (closed && dist(path[path.length - 1], a) < L * 0.5) path.pop();
    addCloud(cloudEnt(app, path, closed));
    return;
  }

  async function cloudObject() {
    const r = await ctx.getEntity({
      prompt: 'Select object to convert to a revision cloud',
      filter: (e) => e.type === 'polyline' || e.type === 'line' || e.type === 'circle' || e.type === 'arc' || e.type === 'ellipse',
    });
    if (r.kind !== 'entity') return;
    const ent = r.entity;
    const path = ent.type === 'polyline' ? { pts: polyPoints(ent.pts, ent.bulges, ent.closed), closed: ent.closed } : entityToPath(ent);
    if (!path || path.pts.length < 2) return;
    ctx.highlight([ent.id]);
    const rev = await ctx.getKeyword('Reverse direction?', ['Yes', 'No'], 'No');
    addCloud(cloudEnt(app, path.pts, path.closed, rev === 'Yes'), ent.id);
  }
}

export const AREA_COMMANDS: CommandDef[] = [
  {
    name: 'HATCH',
    aliases: ['H', 'BHATCH', 'BH'],
    label: 'Hatch',
    icon: DRAW_ICONS.hatch,
    description: 'Fill an enclosed area: pick internal points (closed shapes or regions formed by lines, with islands) or select objects. Options: Pattern (SOLID, ANSI31, ANSI37, NET, LINE, CROSS), Scale, Angle.',
    run: cmdHatch,
  },
  { name: 'WIPEOUT', aliases: ['WO'], label: 'Wipeout', icon: DRAW_ICONS.wipeout, description: 'Mask an area with the background color (polygon points or a closed polyline). Options: Frames on/off.', run: cmdWipeout },
  {
    name: 'REVCLOUD',
    aliases: ['RC'],
    label: 'Revision Cloud',
    icon: DRAW_ICONS.revcloud,
    description: 'Revision cloud on layer REVISION: Rectangular, Polygonal, Freehand, or convert an Object. Option: Arc length.',
    run: cmdRevcloud,
  },
];
