// Basic draw commands: LINE, PLINE, RECTANG, POLYGON, CIRCLE, ARC, ELLIPSE, SPLINE, POINT,
// XLINE and RAY.

import { CancelError, type CommandContext, type CommandDef } from '../../app/commands';
import { type Vec2, TAU, add, angleOf, arcSweep, deg, dist, mid, polar, rad, rotate, sub } from '../../core/geom';
import type { NewEntity } from '../../core/types';
import { asPreview, constructionLength, curProps, fmtNum, getPointOrDistance, state } from './common';
import {
  arc3P,
  arcCenterStartAngle,
  arcCenterStartEnd,
  arcStartEndAngle,
  arcStartEndRadius,
  bulge3P,
  catmullRom,
  circle3P,
  ellipseFromAxis,
  filletPolygon,
  polygonCircumscribed,
  polygonFromEdge,
  polygonInscribed,
  rectCorners,
  segmentEndTangent,
  solveTTR,
  tanObjFromEntity,
  tangentBulge,
} from './geometry';
import { DRAW_ICONS } from './icons';

const EPS = 1e-9;

type Arc = { c: Vec2; r: number; a0: number; a1: number };

// ------------------------------------------------------------------ LINE

async function cmdLine(ctx: CommandContext) {
  const doc = ctx.doc;
  const mk = (a: Vec2, b: Vec2): NewEntity => ({ type: 'line', ...curProps(doc), p1: { ...a }, p2: { ...b } });
  let first: Vec2 | null = null;
  while (!first) {
    const r = await ctx.getPoint({ prompt: state.lastPoint ? 'Specify first point (Enter = continue from last point)' : 'Specify first point' });
    if (r.kind === 'point') first = r.p;
    else if (r.kind === 'enter' && state.lastPoint) first = state.lastPoint;
  }
  const pts: Vec2[] = [first];
  const ids: string[] = [];
  let cur = first;
  const addSeg = (a: Vec2, b: Vec2) => {
    const e = doc.tx('Line', () => doc.add(mk(a, b)));
    ids.push(e.id);
    state.lastPoint = { ...b };
    state.lastDir = angleOf(a, b);
  };
  for (;;) {
    const options = ids.length >= 2 ? ['Close', 'Undo'] : ['Undo'];
    const base = cur;
    const r = await ctx.getPoint({ prompt: 'Specify next point', base, options, preview: (p) => (dist(base, p) > EPS ? [asPreview(mk(base, p))] : []) });
    if (r.kind === 'enter') break;
    if (r.kind === 'keyword') {
      if (r.value === 'Undo') {
        const id = ids.pop();
        if (!id) {
          ctx.print('All segments have been undone.');
          continue;
        }
        doc.tx('Undo segment', () => doc.remove(id));
        pts.pop();
        cur = pts[pts.length - 1];
        state.lastPoint = { ...cur };
      } else if (r.value === 'Close') {
        addSeg(cur, first);
        break;
      }
      continue;
    }
    if (dist(r.p, cur) < EPS) {
      ctx.print('Zero-length segment ignored.');
      continue;
    }
    addSeg(cur, r.p);
    pts.push(r.p);
    cur = r.p;
  }
}

// ------------------------------------------------------------------ PLINE

async function cmdPline(ctx: CommandContext) {
  const doc = ctx.doc;
  const start = await ctx.point('Specify start point');
  ctx.print(`Current line-width is ${fmtNum(state.plineWidth)}`);
  const pts: Vec2[] = [start];
  /** bulges[i] = bulge of segment pts[i] -> pts[i+1]. */
  const bulges: number[] = [];
  let arcMode = false;
  let dirOverride: number | null = null;
  let committed = false;

  const ent = (extra?: Vec2, extraBulge = 0, closed = false, closeBulge = 0): NewEntity => {
    const P = extra ? [...pts, extra] : [...pts];
    const B = extra ? [...bulges, extraBulge] : [...bulges];
    B.push(closed ? closeBulge : 0);
    const e: NewEntity = { type: 'polyline', ...curProps(doc), pts: P, closed };
    if (B.some((b) => Math.abs(b) > 1e-12)) (e as any).bulges = B;
    if (state.plineWidth > 0) (e as any).width = state.plineWidth;
    return e;
  };
  const tangent = (): number => {
    if (dirOverride !== null) return dirOverride;
    const n = pts.length;
    if (n >= 2) return segmentEndTangent(pts[n - 2], pts[n - 1], bulges[n - 2] ?? 0);
    return state.lastDir;
  };
  const commit = (closed = false, closeBulge = 0) => {
    if (committed || pts.length < 2) return;
    committed = true;
    doc.tx('Polyline', () => doc.add(ent(undefined, 0, closed, closeBulge)));
    state.lastPoint = { ...(closed ? pts[0] : pts[pts.length - 1]) };
  };
  const undo = () => {
    if (pts.length < 2) {
      ctx.print('All segments have been undone.');
      return;
    }
    pts.pop();
    bulges.pop();
    dirOverride = null;
  };
  const askWidth = async () => {
    const w = await ctx.getNumber({ prompt: 'Specify width', default: state.plineWidth, base: pts[pts.length - 1] });
    if (typeof w === 'number' && Number.isFinite(w) && w >= 0) state.plineWidth = w;
  };
  const push = (p: Vec2, bulge: number) => {
    const last = pts[pts.length - 1];
    pts.push(p);
    bulges.push(bulge);
    dirOverride = null;
    state.lastDir = segmentEndTangent(last, p, bulge);
  };

  try {
    for (;;) {
      const last = pts[pts.length - 1];
      const n = pts.length;
      if (!arcMode) {
        const options = ['Arc', ...(n >= 3 ? ['Close'] : []), 'Undo', 'Width'];
        const r = await ctx.getPoint({ prompt: 'Specify next point', base: last, options, preview: (p) => (dist(p, last) > EPS ? [asPreview(ent(p))] : []) });
        if (r.kind === 'enter') break;
        if (r.kind === 'keyword') {
          if (r.value === 'Arc') arcMode = true;
          else if (r.value === 'Close') {
            commit(true, 0);
            return;
          } else if (r.value === 'Undo') undo();
          else if (r.value === 'Width') await askWidth();
          continue;
        }
        if (dist(r.p, last) < EPS) continue;
        push(r.p, 0);
      } else {
        const options = ['Line', ...(n >= 2 ? ['Close'] : []), 'Direction', 'Second pt', 'Undo', 'Width'];
        const t = tangent();
        const r = await ctx.getPoint({
          prompt: 'Specify endpoint of arc',
          base: last,
          options,
          preview: (p) => (dist(p, last) > EPS ? [asPreview(ent(p, tangentBulge(last, t, p)))] : []),
        });
        if (r.kind === 'enter') break;
        if (r.kind === 'keyword') {
          switch (r.value) {
            case 'Line':
              arcMode = false;
              break;
            case 'Close':
              commit(true, tangentBulge(last, t, pts[0]));
              return;
            case 'Undo':
              undo();
              break;
            case 'Width':
              await askWidth();
              break;
            case 'Direction': {
              const a = await ctx.getNumber({ prompt: 'Specify the tangent direction for the start point of arc', base: last, mode: 'angle', default: Number(fmtNum(deg(t), 3)) });
              if (typeof a === 'number' && Number.isFinite(a)) dirOverride = rad(a);
              break;
            }
            case 'Second pt': {
              const p2 = await ctx.point('Specify second point on arc', last);
              const r3 = await ctx.getPoint({
                prompt: 'Specify end point of arc',
                base: p2,
                preview: (p) => (dist(p, p2) > EPS ? [asPreview(ent(p, bulge3P(last, p2, p)))] : []),
              });
              if (r3.kind === 'point' && dist(r3.p, last) > EPS) push(r3.p, bulge3P(last, p2, r3.p));
              break;
            }
          }
          continue;
        }
        if (dist(r.p, last) < EPS) continue;
        push(r.p, tangentBulge(last, t, r.p));
      }
    }
    commit();
  } catch (e) {
    // Esc keeps the segments drawn so far (like AutoCAD)
    if (e instanceof CancelError) commit();
    throw e;
  }
}

// ------------------------------------------------------------------ RECTANG

async function cmdRectang(ctx: CommandContext) {
  const doc = ctx.doc;
  let rot = 0;
  let p1: Vec2 | null = null;
  while (!p1) {
    const r = await ctx.getPoint({ prompt: `Specify first corner point`, options: ['Fillet', 'Width'] });
    if (r.kind === 'point') p1 = r.p;
    else if (r.kind === 'keyword' && r.value === 'Fillet') {
      const v = await ctx.getNumber({ prompt: 'Specify fillet radius for rectangles', default: state.rectFillet });
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) state.rectFillet = v;
    } else if (r.kind === 'keyword' && r.value === 'Width') {
      const v = await ctx.getNumber({ prompt: 'Specify line width for rectangles', default: state.rectWidth });
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) state.rectWidth = v;
    }
  }
  const a = p1;
  const make = (p2: Vec2): NewEntity | null => {
    const c = rectCorners(a, p2, rot);
    if (dist(c[0], c[1]) < EPS || dist(c[1], c[2]) < EPS) return null;
    const f = state.rectFillet > 0 ? filletPolygon(c, state.rectFillet) : { pts: c, bulges: [0, 0, 0, 0] };
    const e: NewEntity = { type: 'polyline', ...curProps(doc), pts: f.pts, closed: true };
    if (f.bulges.some((b) => Math.abs(b) > 1e-12)) (e as any).bulges = f.bulges;
    if (state.rectWidth > 0) (e as any).width = state.rectWidth;
    return e;
  };
  const prev = (p: Vec2) => {
    const e = make(p);
    return e ? [asPreview(e)] : [];
  };
  let lastL = 10 * (doc.settings.symbolScale || 1);
  let lastW = lastL;
  for (;;) {
    // no base point: polar / ortho tracking would flatten the rectangle; '@dx,dy' is relative to the first corner
    const r = await ctx.getPoint({ prompt: 'Specify other corner point', options: ['Dimensions', 'Rotation'], preview: prev });
    let p2: Vec2 | null = null;
    if (r.kind === 'point') p2 = r.p;
    else if (r.kind === 'keyword' && r.value === 'Rotation') {
      const v = await ctx.getNumber({ prompt: 'Specify rotation angle', base: a, mode: 'angle', default: Number(fmtNum(deg(rot), 4)) });
      if (typeof v === 'number' && Number.isFinite(v)) rot = rad(v);
      continue;
    } else if (r.kind === 'keyword' && r.value === 'Dimensions') {
      const L = await ctx.getNumber({ prompt: 'Specify length for rectangles', default: Number(fmtNum(lastL)) });
      if (typeof L !== 'number' || !(L > 0)) continue;
      const W = await ctx.getNumber({ prompt: 'Specify width for rectangles', default: Number(fmtNum(lastW)) });
      if (typeof W !== 'number' || !(W > 0)) continue;
      lastL = L;
      lastW = W;
      const corner = (p: Vec2) => {
        const local = rotate(sub(p, a), -rot);
        return add(a, rotate({ x: (local.x < 0 ? -1 : 1) * L, y: (local.y < 0 ? -1 : 1) * W }, rot));
      };
      const r2 = await ctx.getPoint({ prompt: 'Specify other corner point (pick the side)', noSnap: true, preview: (p) => prev(corner(p)) });
      if (r2.kind === 'point') p2 = corner(r2.p);
      else p2 = corner(add(a, rotate({ x: 1, y: 1 }, rot)));
    }
    if (!p2) continue;
    const e = make(p2);
    if (!e) {
      ctx.print('The rectangle has zero width or height.');
      continue;
    }
    doc.tx('Rectangle', () => doc.add(e));
    return;
  }
}

// ------------------------------------------------------------------ POLYGON

async function cmdPolygon(ctx: CommandContext) {
  const doc = ctx.doc;
  let n = 0;
  while (!n) {
    const v = await ctx.getNumber({ prompt: 'Enter number of sides', default: state.polygonSides });
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const k = Math.round(v);
    if (k < 3 || k > 1024) {
      ctx.print('Requires an integer between 3 and 1024.');
      continue;
    }
    n = k;
  }
  state.polygonSides = n;
  const poly = (pts: Vec2[]): NewEntity => ({ type: 'polyline', ...curProps(doc), pts, closed: true });
  let c: Vec2 | null = null;
  while (!c) {
    const r = await ctx.getPoint({ prompt: 'Specify center of polygon', options: ['Edge'] });
    if (r.kind === 'point') c = r.p;
    else if (r.kind === 'keyword') {
      const p1 = await ctx.point('Specify first endpoint of edge');
      for (;;) {
        const r2 = await ctx.getPoint({
          prompt: 'Specify second endpoint of edge',
          base: p1,
          preview: (p) => (dist(p, p1) > EPS ? [asPreview(poly(polygonFromEdge(p1, p, n)))] : []),
        });
        if (r2.kind !== 'point') return;
        if (dist(r2.p, p1) < EPS) continue;
        doc.tx('Polygon', () => doc.add(poly(polygonFromEdge(p1, r2.p, n))));
        return;
      }
    }
  }
  const center = c;
  const mode = await ctx.getKeyword('Enter an option', ['Inscribed in circle', 'Circumscribed about circle'], state.polygonMode);
  state.polygonMode = mode || state.polygonMode;
  const inscribed = state.polygonMode !== 'Circumscribed about circle';
  const make = (p: Vec2) => (inscribed ? polygonInscribed(center, p, n) : polygonCircumscribed(center, p, n));
  for (;;) {
    const r = await getPointOrDistance(ctx, {
      prompt: 'Specify radius of circle',
      base: center,
      preview: (p) => (dist(center, p) > EPS ? [asPreview(poly(make(p)))] : []),
    });
    if (r.kind === 'enter' || r.kind === 'keyword') continue;
    let p: Vec2;
    if (r.kind === 'distance') {
      if (!(r.d > 0)) continue;
      // typed radius: bottom edge horizontal (AutoCAD convention)
      p = inscribed ? polar(center, -Math.PI / 2 + Math.PI / n, r.d) : polar(center, -Math.PI / 2, r.d);
    } else p = r.p;
    if (dist(center, p) < EPS) continue;
    doc.tx('Polygon', () => doc.add(poly(make(p))));
    return;
  }
}

// ------------------------------------------------------------------ CIRCLE

async function cmdCircle(ctx: CommandContext) {
  const doc = ctx.doc;
  const circ = (c: Vec2, r: number): NewEntity => ({ type: 'circle', ...curProps(doc), c: { ...c }, r });
  const pv = (c: Vec2, r: number) => (r > EPS ? [asPreview(circ(c, r))] : []);
  const addCircle = (c: Vec2, r: number) => {
    doc.tx('Circle', () => doc.add(circ(c, r)));
    state.circleRadius = r;
  };
  for (;;) {
    const r0 = await ctx.getPoint({ prompt: 'Specify center point for circle', options: ['3P', '2P', 'Ttr (tan tan radius)'] });
    if (r0.kind === 'enter') continue;
    if (r0.kind === 'keyword') {
      if (r0.value === '3P') {
        const a = await ctx.point('Specify first point on circle');
        const b = await ctx.point('Specify second point on circle', a);
        for (;;) {
          const r = await ctx.getPoint({
            prompt: 'Specify third point on circle',
            base: b,
            preview: (p) => {
              const cc = circle3P(a, b, p);
              return cc ? pv(cc.c, cc.r) : [];
            },
          });
          if (r.kind !== 'point') return;
          const cc = circle3P(a, b, r.p);
          if (!cc) {
            ctx.print('The three points are collinear or coincident. Specify another point.');
            continue;
          }
          addCircle(cc.c, cc.r);
          return;
        }
      }
      if (r0.value === '2P') {
        const a = await ctx.point("Specify first end point of circle's diameter");
        for (;;) {
          const r = await ctx.getPoint({ prompt: "Specify second end point of circle's diameter", base: a, preview: (p) => pv(mid(a, p), dist(a, p) / 2) });
          if (r.kind !== 'point') return;
          if (dist(a, r.p) < EPS) continue;
          addCircle(mid(a, r.p), dist(a, r.p) / 2);
          return;
        }
      }
      // Tangent, tangent, radius
      const filter = (e: { type: string }) => e.type === 'line' || e.type === 'polyline' || e.type === 'circle' || e.type === 'arc';
      const e1 = await ctx.getEntity({ prompt: 'Specify point on object for first tangent of circle', filter });
      if (e1.kind !== 'entity') return;
      ctx.highlight([e1.entity.id]);
      const e2 = await ctx.getEntity({ prompt: 'Specify point on object for second tangent of circle', filter });
      if (e2.kind !== 'entity') return;
      ctx.highlight([e2.entity.id]);
      const rad0 = await ctx.getNumber({ prompt: 'Specify radius of circle', default: state.circleRadius !== undefined ? Number(fmtNum(state.circleRadius)) : undefined });
      if (typeof rad0 !== 'number' || !(rad0 > 0)) {
        ctx.print('Requires a positive radius.');
        return;
      }
      const o1 = tanObjFromEntity(e1.entity, e1.p);
      const o2 = tanObjFromEntity(e2.entity, e2.p);
      const sol = o1 && o2 ? solveTTR(o1, e1.p, o2, e2.p, rad0) : null;
      if (!sol) {
        ctx.app.message('Circle does not exist.', 'warn');
        return;
      }
      addCircle(sol.c, sol.r);
      return;
    }
    const c = r0.p;
    for (;;) {
      const def = state.circleRadius;
      const r = await ctx.getPoint({
        prompt: `Specify radius of circle${def ? ` <${fmtNum(def)}>` : ''}`,
        base: c,
        options: ['Diameter'],
        preview: (p) => pv(c, dist(c, p)),
      });
      if (r.kind === 'enter') {
        if (def) {
          addCircle(c, def);
          return;
        }
        continue;
      }
      if (r.kind === 'keyword') {
        const rd = await ctx.getPoint({
          prompt: `Specify diameter of circle${def ? ` <${fmtNum(def * 2)}>` : ''}`,
          base: c,
          preview: (p) => pv(c, dist(c, p) / 2),
        });
        if (rd.kind === 'point' && dist(c, rd.p) > EPS) {
          addCircle(c, dist(c, rd.p) / 2);
          return;
        }
        if (rd.kind === 'enter' && def) {
          addCircle(c, def);
          return;
        }
        continue;
      }
      const rr = dist(c, r.p);
      if (rr < EPS) continue;
      addCircle(c, rr);
      return;
    }
  }
}

// ------------------------------------------------------------------ ARC

async function cmdArc(ctx: CommandContext) {
  const doc = ctx.doc;
  const arcEnt = (a: Arc): NewEntity => ({ type: 'arc', ...curProps(doc), c: { ...a.c }, r: a.r, a0: a.a0, a1: a.a1 });
  const ok = (a: Arc | null): a is Arc => !!a && a.r > EPS && Number.isFinite(a.r) && Math.abs(arcSweep(a.a0, a.a1) - TAU) > 1e-9;
  const pv = (a: Arc | null) => (ok(a) ? [asPreview(arcEnt(a))] : []);
  const addArc = (a: Arc) => {
    doc.tx('Arc', () => doc.add(arcEnt(a)));
    state.lastPoint = polar(a.c, a.a1, a.r);
  };

  const fromCenter = async (c: Vec2, s: Vec2) => {
    for (;;) {
      const r = await ctx.getPoint({ prompt: 'Specify end point of arc (CCW)', base: c, options: ['Angle'], preview: (p) => pv(arcCenterStartEnd(c, s, p)) });
      if (r.kind === 'enter') return;
      if (r.kind === 'keyword') {
        const v = await ctx.getNumber({ prompt: 'Specify included angle (+ = CCW)', base: c, mode: 'angle' });
        if (typeof v !== 'number' || !Number.isFinite(v)) continue;
        const a = arcCenterStartAngle(c, s, rad(v));
        if (!ok(a)) continue;
        addArc(a);
        return;
      }
      const a = arcCenterStartEnd(c, s, r.p);
      if (!ok(a)) continue;
      addArc(a);
      return;
    }
  };

  const r0 = await ctx.getPoint({ prompt: 'Specify start point of arc', options: ['Center'] });
  if (r0.kind === 'enter') return;
  if (r0.kind === 'keyword') {
    const c = await ctx.point('Specify center point of arc');
    let s: Vec2;
    for (;;) {
      s = await ctx.point('Specify start point of arc', c);
      if (dist(s, c) > EPS) break;
    }
    await fromCenter(c, s);
    return;
  }
  const s = r0.p;
  const r1 = await ctx.getPoint({ prompt: 'Specify second point of arc', base: s, options: ['Center', 'End'] });
  if (r1.kind === 'enter') return;
  if (r1.kind === 'keyword' && r1.value === 'Center') {
    const c = await ctx.point('Specify center point of arc', s);
    if (dist(c, s) < EPS) return;
    await fromCenter(c, s);
    return;
  }
  if (r1.kind === 'keyword') {
    // Start, End, then Center / Angle / Radius
    let e: Vec2;
    for (;;) {
      e = await ctx.point('Specify end point of arc', s);
      if (dist(e, s) > EPS) break;
    }
    const end = e;
    for (;;) {
      const r = await ctx.getPoint({ prompt: 'Specify center point of arc', base: end, options: ['Angle', 'Radius'], preview: (p) => pv(arcCenterStartEnd(p, s, end)) });
      if (r.kind === 'enter') return;
      if (r.kind === 'keyword' && r.value === 'Angle') {
        const v = await ctx.getNumber({ prompt: 'Specify included angle (+ = CCW)', base: s, mode: 'angle' });
        if (typeof v !== 'number') continue;
        const a = arcStartEndAngle(s, end, rad(v));
        if (!ok(a)) {
          ctx.print('Invalid angle.');
          continue;
        }
        addArc(a);
        return;
      }
      if (r.kind === 'keyword') {
        const v = await ctx.getNumber({ prompt: 'Specify radius of arc (negative = major arc)', base: end });
        if (typeof v !== 'number') continue;
        const a = arcStartEndRadius(s, end, v);
        if (!ok(a)) {
          ctx.print('The radius is too small for these end points.');
          continue;
        }
        addArc(a);
        return;
      }
      if (r.kind !== 'point') continue;
      const a = arcCenterStartEnd(r.p, s, end);
      if (!ok(a)) continue;
      addArc(a);
      return;
    }
  }
  const p2 = r1.p;
  if (dist(p2, s) < EPS) return;
  for (;;) {
    const r = await ctx.getPoint({ prompt: 'Specify end point of arc', base: p2, preview: (p) => pv(arc3P(s, p2, p)) });
    if (r.kind !== 'point') return;
    const a = arc3P(s, p2, r.p);
    if (!ok(a)) {
      ctx.print('The points are collinear or coincident. Specify another end point.');
      continue;
    }
    addArc(a);
    return;
  }
}

// ------------------------------------------------------------------ ELLIPSE

async function cmdEllipse(ctx: CommandContext) {
  const doc = ctx.doc;
  const ell = (g: { c: Vec2; rx: number; ry: number; rot: number }): NewEntity => ({ type: 'ellipse', ...curProps(doc), c: { ...g.c }, rx: g.rx, ry: g.ry, rot: g.rot, a0: 0, a1: TAU });
  const r0 = await ctx.getPoint({ prompt: 'Specify axis endpoint of ellipse', options: ['Center'] });
  if (r0.kind === 'enter') return;
  let c: Vec2;
  let axisPt: Vec2;
  if (r0.kind === 'keyword') {
    c = await ctx.point('Specify center of ellipse');
    const cc = c;
    for (;;) {
      axisPt = await ctx.point('Specify endpoint of axis', cc);
      if (dist(axisPt, cc) > EPS) break;
    }
  } else {
    const a1 = r0.p;
    let a2: Vec2;
    for (;;) {
      a2 = await ctx.point('Specify other endpoint of axis', a1);
      if (dist(a1, a2) > EPS) break;
    }
    c = mid(a1, a2);
    axisPt = a2;
  }
  const center = c;
  const ax = axisPt;
  for (;;) {
    const r = await ctx.getPoint({
      prompt: 'Specify distance to other axis',
      base: center,
      options: ['Rotation'],
      preview: (p) => (dist(center, p) > EPS ? [asPreview(ell(ellipseFromAxis(center, ax, dist(center, p))))] : []),
    });
    if (r.kind === 'enter') continue;
    if (r.kind === 'keyword') {
      const v = await ctx.getNumber({ prompt: 'Specify rotation around major axis (0-89.4)', base: center, mode: 'angle', default: 0 });
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      const a = Math.min(89.4, Math.abs(v));
      doc.tx('Ellipse', () => doc.add(ell(ellipseFromAxis(center, ax, dist(center, ax) * Math.cos(rad(a))))));
      return;
    }
    const d = dist(center, r.p);
    if (d < EPS) continue;
    doc.tx('Ellipse', () => doc.add(ell(ellipseFromAxis(center, ax, d))));
    return;
  }
}

// ------------------------------------------------------------------ SPLINE

async function cmdSpline(ctx: CommandContext) {
  const doc = ctx.doc;
  const ent = (P: Vec2[], closed: boolean): NewEntity => ({ type: 'polyline', ...curProps(doc), pts: catmullRom(P, closed, 16), closed: closed && P.length >= 3 });
  const pts: Vec2[] = [await ctx.point('Specify first point')];
  let closed = false;
  for (;;) {
    const last = pts[pts.length - 1];
    const options = pts.length >= 3 ? ['Close', 'Undo'] : ['Undo'];
    const r = await ctx.getPoint({
      prompt: pts.length >= 2 ? 'Enter next point (Enter to finish)' : 'Enter next point',
      base: last,
      options,
      preview: (p) => (dist(p, last) > EPS ? [asPreview(ent([...pts, p], false))] : []),
    });
    if (r.kind === 'enter') break;
    if (r.kind === 'keyword') {
      if (r.value === 'Close') {
        closed = true;
        break;
      }
      if (pts.length > 1) pts.pop();
      else ctx.print('Nothing to undo.');
      continue;
    }
    if (dist(r.p, last) < EPS) continue;
    pts.push(r.p);
  }
  if (pts.length < 2) {
    ctx.print('A spline needs at least two fit points.');
    return;
  }
  doc.tx('Spline', () => doc.add(ent(pts, closed)));
}

// ------------------------------------------------------------------ POINT

async function cmdPoint(ctx: CommandContext) {
  const doc = ctx.doc;
  let n = 0;
  for (;;) {
    const r = await ctx.getPoint({ prompt: n ? 'Specify a point (Enter to finish)' : 'Specify a point' });
    if (r.kind !== 'point') return;
    doc.tx('Point', () => doc.add({ type: 'point', ...curProps(doc), p: { ...r.p } }));
    n++;
  }
}

// ------------------------------------------------------------------ XLINE / RAY

async function cmdXline(ctx: CommandContext) {
  const doc = ctx.doc;
  const app = ctx.app;
  const xl = (p: Vec2, ang: number): NewEntity => {
    const L = constructionLength(app, p);
    return { type: 'line', ...curProps(doc), p1: polar(p, ang + Math.PI, L), p2: polar(p, ang, L) };
  };
  const r0 = await ctx.getPoint({ prompt: 'Specify a point', options: ['Hor', 'Ver', 'Ang'] });
  if (r0.kind === 'enter') return;
  let fixed: number | null = null;
  if (r0.kind === 'keyword') {
    if (r0.value === 'Hor') fixed = 0;
    else if (r0.value === 'Ver') fixed = Math.PI / 2;
    else {
      const v = await ctx.getNumber({ prompt: 'Enter angle of xline (degrees)', mode: 'angle', default: 0 });
      if (typeof v !== 'number' || !Number.isFinite(v)) return;
      fixed = rad(v);
    }
  }
  const base = r0.kind === 'point' ? r0.p : null;
  for (;;) {
    const r = await ctx.getPoint({
      prompt: 'Specify through point',
      base,
      preview: (p) => (fixed !== null ? [asPreview(xl(p, fixed))] : base && dist(base, p) > EPS ? [asPreview(xl(base, angleOf(base, p)))] : []),
    });
    if (r.kind !== 'point') return;
    if (fixed !== null) doc.tx('Xline', () => doc.add(xl(r.p, fixed!)));
    else if (base && dist(base, r.p) > EPS) doc.tx('Xline', () => doc.add(xl(base, angleOf(base, r.p))));
  }
}

async function cmdRay(ctx: CommandContext) {
  const doc = ctx.doc;
  const app = ctx.app;
  const ray = (a: Vec2, p: Vec2): NewEntity => ({ type: 'line', ...curProps(doc), p1: { ...a }, p2: polar(a, angleOf(a, p), constructionLength(app, a)) });
  const s = await ctx.point('Specify start point');
  for (;;) {
    const r = await ctx.getPoint({ prompt: 'Specify through point', base: s, preview: (p) => (dist(s, p) > EPS ? [asPreview(ray(s, p))] : []) });
    if (r.kind !== 'point') return;
    if (dist(s, r.p) > EPS) doc.tx('Ray', () => doc.add(ray(s, r.p)));
  }
}

export const SHAPE_COMMANDS: CommandDef[] = [
  { name: 'LINE', aliases: ['L'], label: 'Line', icon: DRAW_ICONS.line, description: 'Draw straight line segments (each segment is a separate line). Options: Undo, Close.', run: cmdLine },
  {
    name: 'PLINE',
    aliases: ['PL'],
    label: 'Polyline',
    icon: DRAW_ICONS.pline,
    description: 'Draw a single polyline of line and arc segments. Options: Arc / Line, Close, Width, Undo, Direction, Second pt.',
    run: cmdPline,
  },
  { name: 'RECTANG', aliases: ['REC', 'RECTANGLE'], label: 'Rectangle', icon: DRAW_ICONS.rect, description: 'Draw a rectangle from two corners. Options: Fillet, Width, Dimensions, Rotation.', run: cmdRectang },
  { name: 'POLYGON', aliases: ['POL'], label: 'Polygon', icon: DRAW_ICONS.polygon, description: 'Regular polygon by center (inscribed / circumscribed) or by edge.', run: cmdPolygon },
  { name: 'CIRCLE', aliases: ['C'], label: 'Circle', icon: DRAW_ICONS.circle, description: 'Circle by center + radius / diameter, 2 points, 3 points or tangent-tangent-radius.', run: cmdCircle },
  { name: 'ARC', aliases: ['A'], label: 'Arc', icon: DRAW_ICONS.arc, description: 'Arc through 3 points, or start / center / end, angle, radius.', run: cmdArc },
  { name: 'ELLIPSE', aliases: ['EL'], label: 'Ellipse', icon: DRAW_ICONS.ellipse, description: 'Ellipse by axis endpoints and the other half-axis, or by center.', run: cmdEllipse },
  { name: 'SPLINE', aliases: ['SPL'], label: 'Spline', icon: DRAW_ICONS.spline, description: 'Smooth curve through fit points (stored as a polyline). Options: Close, Undo.', run: cmdSpline },
  { name: 'POINT', aliases: ['PO'], label: 'Point', icon: DRAW_ICONS.point, description: 'Place point objects (Enter to finish).', run: cmdPoint },
  { name: 'XLINE', aliases: ['XL'], label: 'Construction Line', icon: DRAW_ICONS.xline, description: 'Long construction lines through a point. Options: Hor, Ver, Ang.', run: cmdXline },
  { name: 'RAY', label: 'Ray', icon: DRAW_ICONS.ray, description: 'Long construction lines starting at a point.', run: cmdRay },
];
