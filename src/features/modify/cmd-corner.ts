// OFFSET, FILLET, CHAMFER.

import type { CommandContext, CommandDef } from '../../app/commands';
import { type Vec2, fmt, rad } from '../../core/geom';
import type { Entity, NewEntity } from '../../core/types';
import { type ChamferSpec, type CornerResult, cornerChamfer, cornerFillet, cornersAll, isCornerError } from './geo/fillet';
import { OFFSETTABLE, distanceTo, offsetEntity } from './geo/offset';
import { type PSeg, type Path, closestParam, entityToPath, pickProps, reverseSeg, segsToEntity } from './geo/path';
import { applySegs } from './geo/trim';
import { MODIFY_ICONS as I } from './icons';
import { Journal, askNumber, askYesNo, entityAt, isNum, pv, shiftHeld, withCursorPreview } from './util';

// ------------------------------------------------------------------ OFFSET

const off = { dist: 10 as number | null, erase: false, layer: 'Source' as 'Source' | 'Current' };

function offsetResult(ctx: CommandContext, e: Entity, d: number | null, side: Vec2): NewEntity[] | null {
  const dd = d ?? distanceTo(e, side);
  if (!(dd > 1e-12)) return null;
  const res = offsetEntity(e, dd, side);
  if (!res) return null;
  if (off.layer === 'Current') for (const r of res) (r as any).layer = ctx.doc.settings.currentLayer;
  return res;
}

const OFFSET: CommandDef = {
  name: 'OFFSET',
  aliases: ['O'],
  label: 'Offset',
  icon: I.offset,
  description: 'Create parallel copies of lines, polylines, arcs, circles and ellipses (distance or Through).',
  run: async (ctx) => {
    ctx.print(`Current settings: Erase source = ${off.erase ? 'Yes' : 'No'}, Layer = ${off.layer}, Distance = ${off.dist === null ? 'Through' : fmt(off.dist)}`);
    for (;;) {
      const v = await askNumber(ctx, { prompt: 'Specify offset distance', options: ['Through', 'Erase', 'Layer'], default: off.dist ?? undefined });
      if (v === 'Erase') {
        off.erase = await askYesNo(ctx, 'Erase source object after offsetting?', off.erase);
        continue;
      }
      if (v === 'Layer') {
        off.layer = (await ctx.getKeyword('Enter layer option for offset objects', ['Current', 'Source'], off.layer)) as any;
        continue;
      }
      if (v === 'Through' || v === null) {
        off.dist = null;
        break;
      }
      if (isNum(v)) {
        if (v <= 0) {
          ctx.print('Value must be positive and nonzero.');
          continue;
        }
        off.dist = v;
        break;
      }
    }
    const j = new Journal(ctx.app);
    const d = off.dist;
    for (;;) {
      const r = await ctx.getEntity({ prompt: 'Select object to offset', options: ['Exit', 'Undo'], allowEnter: true, filter: (e) => OFFSETTABLE.has(e.type) });
      if (r.kind === 'enter' || (r.kind === 'keyword' && r.value === 'Exit')) return;
      if (r.kind === 'keyword') {
        if (!j.undo()) ctx.print('Nothing to undo.');
        continue;
      }
      let src = r.entity;
      ctx.clearHighlight();
      ctx.highlight([src.id]);
      let multiple = false;
      for (;;) {
        const s = await ctx.getPoint({
          prompt: d === null ? 'Specify through point' : 'Specify point on side to offset',
          options: ['Exit', 'Multiple', 'Undo'],
          allowEnter: true,
          rubber: false,
          preview: (p) => pv(offsetResult(ctx, src, d, p) ?? [], 'off'),
        });
        if (s.kind === 'enter' || (s.kind === 'keyword' && s.value === 'Exit')) {
          if (multiple) break;
          return;
        }
        if (s.kind === 'keyword') {
          if (s.value === 'Multiple') multiple = true;
          else if (!j.undo()) ctx.print('Nothing to undo.');
          continue;
        }
        const res = offsetResult(ctx, src, d, s.p);
        if (!res || !res.length) {
          ctx.print('Cannot offset that object (distance too large or degenerate geometry).');
          if (!multiple) break;
          continue;
        }
        const s0 = src;
        const added = j.step('Offset', () => {
          const a = res.map((ne) => j.add(ne));
          if (off.erase) j.remove(s0.id);
          return a;
        });
        if (!multiple) break;
        src = added[0];
      }
      ctx.clearHighlight();
    }
  },
};

// ------------------------------------------------------------------ FILLET / CHAMFER

type CornerOp = { kind: 'fillet'; R: number } | { kind: 'chamfer'; spec: ChamferSpec };

interface Pick {
  e: Entity;
  path: Path;
  i: number;
  p: Vec2;
}

function pickSeg(e: Entity, p: Vec2): Pick | null {
  const path = entityToPath(e);
  if (!path || !path.segs.length) return null;
  const T = closestParam(path, p).T;
  const i = Math.max(0, Math.min(path.segs.length - 1, Math.floor(T)));
  return { e, path, i, p };
}

interface CornerPlan {
  updates: Entity[];
  adds: NewEntity[];
}

const filletable = (e: Entity) => ['line', 'arc', 'circle', 'polyline'].includes(e.type);
const chamferable = (e: Entity) => e.type === 'line' || e.type === 'polyline';

function runOp(op: CornerOp, s1: PSeg, p1: Vec2, s2: PSeg, p2: Vec2, o = {}): CornerResult | { error: string } {
  return op.kind === 'fillet' ? cornerFillet(s1, p1, s2, p2, op.R, o) : cornerChamfer(s1, p1, s2, p2, op.spec, o);
}

/** Connector entity (fillet arc / chamfer line) with the source's properties. */
function connEntity(conn: PSeg, src: Entity): NewEntity | null {
  const props = pickProps(src);
  return segsToEntity([conn], { ...props, type: conn.k === 'L' ? 'line' : 'arc' } as NewEntity);
}

/**
 * Plan a fillet / chamfer between two picks. Returns the updated entities (same ids)
 * and new entities, or an error message.
 */
export function cornerPlan(a: Pick, b: Pick, op: CornerOp, trim: boolean): CornerPlan | { error: string } {
  // same polyline: vertex between two adjacent segments
  if (a.e.id === b.e.id) {
    if (a.e.type !== 'polyline') return { error: 'Cannot fillet an object with itself.' };
    const n = a.path.segs.length;
    let k1 = a.i;
    let k2 = b.i;
    let pa = a.p;
    let pb = b.p;
    const adj = (x: number, y: number) => y === x + 1 || (a.path.closed && x === n - 1 && y === 0);
    if (!adj(k1, k2)) {
      if (adj(k2, k1)) {
        [k1, k2] = [k2, k1];
        [pa, pb] = [pb, pa];
      } else return { error: 'Polyline segments must be adjacent.' };
    }
    const r = runOp(op, a.path.segs[k1], pa, a.path.segs[k2], pb, { keep1: 'a', keep2: 'b' });
    if (isCornerError(r)) return r;
    if (!trim) {
      const c = r.conn ? connEntity(r.conn, a.e) : null;
      return { updates: [], adds: c ? [c] : [] };
    }
    const segs = [...a.path.segs];
    segs[k1] = r.s1 ?? segs[k1];
    segs[k2] = r.s2 ?? segs[k2];
    if (r.conn) segs.splice(k1 + 1, 0, r.conn);
    return { updates: [applySegs(a.e, segs)], adds: [] };
  }
  const r = runOp(op, a.path.segs[a.i], a.p, b.path.segs[b.i], b.p);
  if (isCornerError(r)) return r;
  if (!trim) {
    const c = r.conn ? connEntity(r.conn, a.e) : null;
    return { updates: [], adds: c ? [c] : [] };
  }
  const updates: Entity[] = [];
  const adds: NewEntity[] = [];
  let connJoined = !r.conn;
  const apply = (pk: Pick, ns: PSeg | null, keep: 'a' | 'b', isFirst: boolean): string | null => {
    if (!ns) return null; // full circle: unchanged
    const e = pk.e;
    if (e.type !== 'polyline') {
      updates.push(applySegs(e, [ns]));
      return null;
    }
    const n = pk.path.segs.length;
    const atEnd = !pk.path.closed && pk.i === n - 1 && keep === 'a';
    const atStart = !pk.path.closed && pk.i === 0 && keep === 'b';
    if (!atEnd && !atStart) return 'Polyline segment is not at an open end.';
    let segs = [...pk.path.segs];
    segs[pk.i] = ns;
    if (atEnd && atStart && n === 1) segs = [ns];
    if (!connJoined && r.conn) {
      // conn runs from T1 (first object) to T2 (second object)
      const c = r.conn;
      if (atEnd) segs.push(isFirst ? c : reverseSeg(c));
      else segs.unshift(isFirst ? reverseSeg(c) : c);
      connJoined = true;
    }
    updates.push(applySegs(e, segs));
    return null;
  };
  const err1 = apply(a, r.s1, r.keep1, true);
  if (err1) return { error: err1 };
  const err2 = apply(b, r.s2, r.keep2, false);
  if (err2) return { error: err2 };
  if (!connJoined && r.conn) {
    const c = connEntity(r.conn, a.e);
    if (c) adds.push(c);
  }
  return { updates, adds };
}

function planPreview(plan: CornerPlan | { error: string }): Entity[] {
  if ('error' in plan) return [];
  return pv([...plan.updates, ...plan.adds].map((e) => ({ ...(e as any), color: '#3fd07a' })), 'cor');
}

const fil = { R: 0, trim: true };
const cha = { d1: 0, d2: 0, len: 0, ang: 0, method: 'Distance' as 'Distance' | 'Angle', trim: true };

function chamferSpec(): ChamferSpec {
  return cha.method === 'Distance' ? { method: 'distance', d1: cha.d1, d2: cha.d2 } : { method: 'angle', d1: cha.len, angle: rad(cha.ang) };
}

async function cornerCommand(ctx: CommandContext, kind: 'fillet' | 'chamfer') {
  const app = ctx.app;
  const j = new Journal(app);
  const filter = kind === 'fillet' ? filletable : chamferable;
  const st = kind === 'fillet' ? fil : cha;
  const settings = () =>
    kind === 'fillet'
      ? `Current settings: Mode = ${fil.trim ? 'TRIM' : 'NOTRIM'}, Radius = ${fmt(fil.R)}`
      : `(${cha.trim ? 'TRIM' : 'NOTRIM'} mode) Current chamfer ${cha.method === 'Distance' ? `Dist1 = ${fmt(cha.d1)}, Dist2 = ${fmt(cha.d2)}` : `Length = ${fmt(cha.len)}, Angle = ${fmt(cha.ang)}`}`;
  const op = (zero = false): CornerOp =>
    kind === 'fillet' ? { kind: 'fillet', R: zero ? 0 : fil.R } : { kind: 'chamfer', spec: zero ? { method: 'distance', d1: 0, d2: 0 } : chamferSpec() };
  ctx.print(settings());
  let multiple = false;
  const opts1 = kind === 'fillet' ? ['Undo', 'Polyline', 'Radius', 'Trim', 'Multiple'] : ['Undo', 'Polyline', 'Distance', 'Angle', 'Trim', 'mEthod', 'Multiple'];
  const setTrim = async () => {
    const t = await ctx.getKeyword('Enter Trim mode option', ['Trim', 'No trim'], st.trim ? 'Trim' : 'No trim');
    st.trim = t !== 'No trim';
  };
  const setValues = async (which: string) => {
    if (which === 'Radius') {
      const v = await askNumber(ctx, { prompt: 'Specify fillet radius', default: fil.R });
      if (isNum(v) && v >= 0) fil.R = v;
    } else if (which === 'Distance') {
      const v1 = await askNumber(ctx, { prompt: 'Specify first chamfer distance', default: cha.d1 });
      if (isNum(v1) && v1 >= 0) cha.d1 = v1;
      const v2 = await askNumber(ctx, { prompt: 'Specify second chamfer distance', default: isNum(v1) ? cha.d1 : cha.d2 });
      if (isNum(v2) && v2 >= 0) cha.d2 = v2;
      cha.method = 'Distance';
    } else if (which === 'Angle') {
      const l = await askNumber(ctx, { prompt: 'Specify chamfer length on the first line', default: cha.len });
      if (isNum(l) && l >= 0) cha.len = l;
      const a = await askNumber(ctx, { prompt: 'Specify chamfer angle from the first line', default: cha.ang, mode: 'angle' });
      if (isNum(a)) cha.ang = a;
      cha.method = 'Angle';
    } else if (which === 'mEthod') {
      cha.method = (await ctx.getKeyword('Enter trim method', ['Distance', 'Angle'], cha.method)) as any;
    }
  };
  for (;;) {
    const r1 = await ctx.getEntity({ prompt: 'Select first object', options: opts1, allowEnter: true, filter });
    if (r1.kind === 'enter') return;
    if (r1.kind === 'keyword') {
      const k = r1.value;
      if (k === 'Undo') {
        if (!j.undo()) ctx.print('Nothing to undo.');
      } else if (k === 'Trim') await setTrim();
      else if (k === 'Multiple') multiple = true;
      else if (k === 'Polyline') {
        const rp = await ctx.getEntity({ prompt: 'Select 2D polyline', filter: (e) => e.type === 'polyline' });
        if (rp.kind !== 'entity' || rp.entity.type !== 'polyline') continue;
        const pl = rp.entity;
        const path = entityToPath(pl);
        if (!path) continue;
        const o = op();
        const res = cornersAll(path, o.kind === 'fillet' ? { kind: 'fillet', R: o.R } : { kind: 'chamfer', spec: o.spec });
        if (res.done) j.step(kind === 'fillet' ? 'Fillet' : 'Chamfer', () => j.update(applySegs(pl, res.segs)));
        ctx.print(`${res.done} vertices ${kind === 'fillet' ? 'filleted' : 'chamfered'}${res.tooShort ? `, ${res.tooShort} were too short` : ''}.`);
      } else await setValues(k);
      if (k !== 'Undo' && k !== 'Multiple' && k !== 'Polyline') ctx.print(settings());
      continue;
    }
    const a = pickSeg(r1.entity, r1.p);
    if (!a) continue;
    ctx.highlight([a.e.id]);
    for (;;) {
      const r2 = await withCursorPreview(
        app,
        (p) => {
          const h = entityAt(app, p, filter);
          const b = h ? pickSeg(h, p) : null;
          return b ? planPreview(cornerPlan(a, b, op(shiftHeld()), st.trim)) : [];
        },
        () => ctx.getEntity({ prompt: 'Select second object or shift-select to apply corner', options: kind === 'fillet' ? ['Radius'] : ['Distance', 'Angle', 'mEthod'], filter }),
      );
      if (r2.kind === 'keyword') {
        await setValues(r2.value);
        continue;
      }
      if (r2.kind !== 'entity') break;
      const b = pickSeg(r2.entity, r2.p);
      if (!b) break;
      const plan = cornerPlan(a, b, op(shiftHeld()), st.trim);
      if ('error' in plan) ctx.print(plan.error);
      else
        j.step(kind === 'fillet' ? 'Fillet' : 'Chamfer', () => {
          plan.updates.forEach((u) => j.update(u));
          plan.adds.forEach((n) => j.add(n));
        });
      break;
    }
    ctx.clearHighlight();
    if (!multiple) return;
  }
}

const FILLET: CommandDef = {
  name: 'FILLET',
  aliases: ['F'],
  label: 'Fillet',
  icon: I.fillet,
  description: 'Round (or square with radius 0) the corner between two objects or all polyline vertices.',
  run: (ctx) => cornerCommand(ctx, 'fillet'),
};

const CHAMFER: CommandDef = {
  name: 'CHAMFER',
  aliases: ['CHA'],
  label: 'Chamfer',
  icon: I.chamfer,
  description: 'Bevel the corner between two lines / polyline segments (distances or length + angle).',
  run: (ctx) => cornerCommand(ctx, 'chamfer'),
};

export const cornerCommands: CommandDef[] = [OFFSET, FILLET, CHAMFER];
