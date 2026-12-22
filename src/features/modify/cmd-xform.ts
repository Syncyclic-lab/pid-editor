// MOVE, COPY, ROTATE, SCALE, MIRROR, ALIGN, STRETCH, ARRAY / ARRAYRECT / ARRAYPOLAR.

import type { CommandContext, CommandDef } from '../../app/commands';
import { asNew, regroup } from '../../core/entity-utils';
import {
  type BBox,
  type Mat,
  type Vec2,
  angleOf,
  bboxCenter,
  bboxContains,
  bboxContainsPt,
  bboxCorners,
  bboxFrom2,
  bboxHeight,
  bboxIsEmpty,
  bboxOf,
  bboxWidth,
  dist,
  fmt,
  matMirror,
  matTranslate,
  pointInPolygon,
  rad,
  sub,
} from '../../core/geom';
import type { Entity } from '../../core/types';
import { transformAny } from './geo/explode';
import { stretchEntity } from './geo/stretch';
import { alignMatrix, polarArrayMats, rectArrayMats, rotateAbout, scaleAbout } from './geo/transform';
import { MODIFY_ICONS as I } from './icons';
import { askNumber, askYesNo, bboxOfEntities, isNum, outline, previewMove, previewXform, pv, rubber, selectObjects, setPreview } from './util';

function applyXform(ctx: CommandContext, ents: Entity[], m: Mat, copy: boolean, label: string): string[] {
  const out: string[] = [];
  const fresh = regroup();
  ctx.doc.tx(label, () => {
    for (const e of ents) {
      const cur = ctx.doc.get(e.id) ?? e;
      const t = transformAny(cur, m) as Entity;
      if (copy) out.push(ctx.doc.add(fresh(asNew({ ...t, id: cur.id } as Entity))).id);
      else {
        ctx.doc.update({ ...t, id: cur.id, z: cur.z } as Entity);
        out.push(cur.id);
      }
    }
  });
  return out;
}

/** Base point -> second point (or Displacement). Returns the displacement or null. */
async function getDisplacement(ctx: CommandContext, ents: Entity[], extraOpts: string[] = []): Promise<Vec2 | string | null> {
  const r = await ctx.getPoint({ prompt: 'Specify base point', options: ['Displacement', ...extraOpts], allowEnter: true });
  if (r.kind === 'keyword' && r.value !== 'Displacement') return r.value;
  if (r.kind !== 'point') {
    const d = await ctx.getPoint({ prompt: 'Specify displacement (x,y)', allowEnter: true, preview: (p) => previewMove(ents, p) });
    return d.kind === 'point' ? d.p : null;
  }
  const base = r.p;
  const s = await ctx.getPoint({
    prompt: 'Specify second point or <use first point as displacement>',
    base,
    allowEnter: true,
    preview: (p) => [...previewMove(ents, sub(p, base)), rubber(base, p)],
  });
  if (s.kind === 'enter') return base;
  if (s.kind !== 'point') return null;
  return sub(s.p, base);
}

// ------------------------------------------------------------------ MOVE / COPY

const MOVE: CommandDef = {
  name: 'MOVE',
  aliases: ['M'],
  label: 'Move',
  icon: I.move,
  description: 'Move objects by a base point and second point (or a displacement).',
  run: async (ctx) => {
    const ents = await selectObjects(ctx);
    if (!ents.length) return;
    const d = await getDisplacement(ctx, ents);
    if (!d || typeof d === 'string') return;
    if (Math.hypot(d.x, d.y) < 1e-14) return;
    applyXform(ctx, ents, matTranslate(d.x, d.y), false, 'Move');
    ctx.print(`${ents.length} object(s) moved.`);
  },
};

let copyMode: 'Multiple' | 'Single' = 'Multiple';

const COPY: CommandDef = {
  name: 'COPY',
  aliases: ['CO', 'CP'],
  label: 'Copy',
  icon: I.copy,
  description: 'Copy objects (repeat placements until Enter).',
  run: async (ctx) => {
    const ents = await selectObjects(ctx);
    if (!ents.length) return;
    ctx.print(`Current settings: Copy mode = ${copyMode}`);
    let base: Vec2 | null = null;
    while (!base) {
      const r = await ctx.getPoint({ prompt: 'Specify base point', options: ['Displacement', 'mOde'], allowEnter: true });
      if (r.kind === 'point') base = r.p;
      else if (r.kind === 'keyword' && r.value === 'mOde') {
        copyMode = (await ctx.getKeyword('Enter a copy mode option', ['Single', 'Multiple'], copyMode)) as any;
      } else {
        const d = await ctx.getPoint({ prompt: 'Specify displacement (x,y)', allowEnter: true, preview: (p) => previewMove(ents, p) });
        if (d.kind === 'point') applyXform(ctx, ents, matTranslate(d.p.x, d.p.y), true, 'Copy');
        return;
      }
    }
    const placed: string[][] = [];
    let first = true;
    for (;;) {
      const opts = placed.length ? ['Array', 'Exit', 'Undo'] : ['Array'];
      const r = await ctx.getPoint({
        prompt: first ? 'Specify second point or <use first point as displacement>' : 'Specify second point',
        base,
        options: opts,
        allowEnter: true,
        preview: (p) => [...previewMove(ents, sub(p, base!)), rubber(base!, p)],
      });
      if (r.kind === 'enter') {
        if (first) applyXform(ctx, ents, matTranslate(base.x, base.y), true, 'Copy');
        break;
      }
      if (r.kind === 'keyword') {
        if (r.value === 'Exit') break;
        if (r.value === 'Undo') {
          const ids = placed.pop();
          if (ids) ctx.doc.tx('Undo copy', () => ids.forEach((id) => ctx.doc.remove(id)));
          continue;
        }
        if (r.value === 'Array') {
          const n = await askNumber(ctx, { prompt: 'Enter number of items to array', default: 3 });
          if (!isNum(n) || n < 2) continue;
          const cnt = Math.min(1000, Math.round(n));
          const fitR = await ctx.getPoint({
            prompt: 'Specify second point',
            base,
            options: ['Fit'],
            preview: (p) => {
              const out: Entity[] = [];
              for (let i = 1; i < cnt; i++) for (const e of previewMove(ents, { x: (p.x - base!.x) * i, y: (p.y - base!.y) * i })) out.push(e);
              return pv(out, 'a');
            },
          });
          let fit = false;
          let p2: Vec2 | null = fitR.kind === 'point' ? fitR.p : null;
          if (fitR.kind === 'keyword') {
            fit = true;
            const r2 = await ctx.getPoint({ prompt: 'Specify second point', base });
            p2 = r2.kind === 'point' ? r2.p : null;
          }
          if (!p2) continue;
          const step = sub(p2, base);
          const k = fit ? 1 / (cnt - 1) : 1;
          const ids: string[] = [];
          for (let i = 1; i < cnt; i++) for (const id of applyXform(ctx, ents, matTranslate(step.x * i * k, step.y * i * k), true, 'Copy')) ids.push(id);
          placed.push(ids);
          first = false;
          if (copyMode === 'Single') break;
          continue;
        }
        continue;
      }
      const d = sub(r.p, base);
      placed.push(applyXform(ctx, ents, matTranslate(d.x, d.y), true, 'Copy'));
      first = false;
      if (copyMode === 'Single') break;
    }
  },
};

// ------------------------------------------------------------------ ROTATE / SCALE

let lastRotate = 0;
let lastScale = 1;

const ROTATE: CommandDef = {
  name: 'ROTATE',
  aliases: ['RO'],
  label: 'Rotate',
  icon: I.rotate,
  description: 'Rotate objects about a base point (Copy / Reference options).',
  run: async (ctx) => {
    const ents = await selectObjects(ctx);
    if (!ents.length) return;
    const base = await ctx.point('Specify base point');
    let copy = false;
    for (;;) {
      const v = await askNumber(
        ctx,
        { prompt: 'Specify rotation angle', base, mode: 'angle', options: ['Copy', 'Reference'], default: lastRotate },
        (p) => [...previewXform(ents, rotateAbout(base, angleOf(base, p))), rubber(base, p)],
      );
      if (v === 'Copy') {
        copy = !copy;
        ctx.print(copy ? 'Rotating a copy of the selected objects.' : 'Rotating the selected objects.');
        continue;
      }
      let ang: number | null = null;
      if (v === 'Reference') {
        const ref = await askNumber(ctx, { prompt: 'Specify the reference angle (or pick two points)', mode: 'angle', default: 0 });
        if (!isNum(ref)) return;
        const nv = await askNumber(
          ctx,
          { prompt: 'Specify the new angle', base, mode: 'angle', default: 0 },
          (p) => previewXform(ents, rotateAbout(base, angleOf(base, p) - rad(ref))),
        );
        if (!isNum(nv)) return;
        ang = nv - ref;
      } else if (isNum(v)) ang = v;
      else return;
      lastRotate = ang;
      applyXform(ctx, ents, rotateAbout(base, rad(ang)), copy, 'Rotate');
      ctx.print(`Rotated ${ents.length} object(s) by ${fmt(ang)}Â°.`);
      return;
    }
  },
};

const SCALE: CommandDef = {
  name: 'SCALE',
  aliases: ['SC'],
  label: 'Scale',
  icon: I.scale,
  description: 'Scale objects about a base point (Copy / Reference options).',
  run: async (ctx) => {
    const ents = await selectObjects(ctx);
    if (!ents.length) return;
    const base = await ctx.point('Specify base point');
    let copy = false;
    const prevScale = (f: number) => (f > 1e-9 ? previewXform(ents, scaleAbout(base, f)) : []);
    for (;;) {
      const v = await askNumber(ctx, { prompt: 'Specify scale factor', base, options: ['Copy', 'Reference'], default: lastScale }, (p) => [
        ...prevScale(dist(base, p)),
        rubber(base, p),
      ]);
      if (v === 'Copy') {
        copy = !copy;
        ctx.print(copy ? 'Scaling a copy of the selected objects.' : 'Scaling the selected objects.');
        continue;
      }
      let f: number | null = null;
      if (v === 'Reference') {
        const ref = await askNumber(ctx, { prompt: 'Specify reference length (or pick two points)', default: 1 });
        if (!isNum(ref) || ref <= 0) {
          ctx.print('Reference length must be positive.');
          return;
        }
        const nl = await askNumber(ctx, { prompt: 'Specify new length', base, default: 1 }, (p) => prevScale(dist(base, p) / ref));
        if (!isNum(nl)) return;
        f = nl / ref;
      } else if (isNum(v)) f = v;
      else return;
      if (!(f > 1e-12)) {
        ctx.print('Scale factor must be positive.');
        continue;
      }
      lastScale = f;
      applyXform(ctx, ents, scaleAbout(base, f), copy, 'Scale');
      ctx.print(`Scaled ${ents.length} object(s) by ${fmt(f)}.`);
      return;
    }
  },
};

// ------------------------------------------------------------------ MIRROR

const MIRROR: CommandDef = {
  name: 'MIRROR',
  aliases: ['MI'],
  label: 'Mirror',
  icon: I.mirror,
  description: 'Mirror objects about a line (optionally erasing the source).',
  run: async (ctx) => {
    const ents = await selectObjects(ctx);
    if (!ents.length) return;
    const a = await ctx.point('Specify first point of mirror line');
    let b: Vec2 | null = null;
    while (!b) {
      const r = await ctx.getPoint({
        prompt: 'Specify second point of mirror line',
        base: a,
        preview: (p) => (dist(a, p) > 1e-12 ? [...previewXform(ents, matMirror(a, p)), rubber(a, p)] : []),
      });
      if (r.kind === 'point' && dist(a, r.p) > 1e-12) b = r.p;
      else if (r.kind === 'point') ctx.print('Points must be different.');
    }
    const m = matMirror(a, b);
    const prev = previewXform(ents, m);
    setPreview(ctx.app, prev);
    const erase = await askYesNo(ctx, 'Erase source objects?', false);
    applyXform(ctx, ents, m, !erase, 'Mirror');
    ctx.print(`${ents.length} object(s) mirrored.`);
  },
};

// ------------------------------------------------------------------ ALIGN

const ALIGN: CommandDef = {
  name: 'ALIGN',
  aliases: ['AL'],
  label: 'Align',
  icon: I.align,
  description: 'Move, rotate and optionally scale objects using source/destination point pairs.',
  run: async (ctx) => {
    const ents = await selectObjects(ctx);
    if (!ents.length) return;
    const s1 = await ctx.point('Specify first source point');
    const d1 = await ctx.point('Specify first destination point', s1, (p) => [...previewMove(ents, sub(p, s1)), rubber(s1, p)]);
    const r2 = await ctx.getPoint({ prompt: 'Specify second source point or <continue>', allowEnter: true, preview: (p) => [rubber(s1, p, 's'), rubber(s1, d1, 'd')] });
    if (r2.kind !== 'point') {
      applyXform(ctx, ents, alignMatrix(s1, d1), false, 'Align');
      return;
    }
    const s2 = r2.p;
    const d2 = await ctx.point('Specify second destination point', s2, (p) => [...previewXform(ents, alignMatrix(s1, d1, s2, p)), rubber(s1, d1, 'a'), rubber(s2, p, 'b')]);
    const r3 = await ctx.getPoint({ prompt: 'Specify third source point or <continue>', allowEnter: true });
    if (r3.kind === 'point') await ctx.getPoint({ prompt: 'Specify third destination point (ignored in 2D)', allowEnter: true });
    const scale = await askYesNo(ctx, 'Scale objects based on alignment points?', false);
    applyXform(ctx, ents, alignMatrix(s1, d1, s2, d2, scale), false, 'Align');
    ctx.print(`${ents.length} object(s) aligned.`);
  },
};

// ------------------------------------------------------------------ STRETCH

type Region = { kind: 'box'; b: BBox } | { kind: 'poly'; pts: Vec2[] };

async function getCrossingRegion(ctx: CommandContext): Promise<Region | null> {
  const r = await ctx.getPoint({
    prompt: 'Select objects to stretch by crossing-window: specify first corner',
    options: ['CPolygon'],
    noSnap: true,
    allowEnter: true,
  });
  if (r.kind === 'enter') return null;
  if (r.kind === 'point') {
    const a = r.p;
    for (;;) {
      const r2 = await ctx.getPoint({
        prompt: 'Specify opposite corner',
        noSnap: true,
        rubber: false,
        preview: (p) => [outline(bboxCorners(bboxFrom2(a, p)), '#3fb950')],
      });
      if (r2.kind === 'point') {
        const b = bboxFrom2(a, r2.p);
        if (bboxWidth(b) > 0 || bboxHeight(b) > 0) return { kind: 'box', b };
      }
    }
  }
  // crossing polygon
  const pts: Vec2[] = [await ctx.point('First polygon point')];
  for (;;) {
    const r2 = await ctx.getPoint({
      prompt: pts.length < 3 ? 'Specify endpoint of line' : 'Specify endpoint of line or <done>',
      base: pts[pts.length - 1],
      options: pts.length > 1 ? ['Undo'] : [],
      allowEnter: true,
      preview: (p) => [outline([...pts, p], '#3fb950')],
    });
    if (r2.kind === 'enter') {
      if (pts.length >= 3) return { kind: 'poly', pts };
      continue;
    }
    if (r2.kind === 'keyword') pts.pop();
    else pts.push(r2.p);
  }
}

const STRETCH: CommandDef = {
  name: 'STRETCH',
  aliases: ['S'],
  label: 'Stretch',
  icon: I.stretch,
  description: 'Stretch objects crossed by a window or polygon: vertices inside move, enclosed objects move.',
  run: async (ctx) => {
    const app = ctx.app;
    const pre = new Set(app.selection);
    if (pre.size) {
      app.clearSelection();
      ctx.highlight(pre);
    }
    const region = await getCrossingRegion(ctx);
    if (!region) return;
    let inside: (p: Vec2) => boolean;
    let bb: BBox;
    if (region.kind === 'box') {
      const b = region.b;
      inside = (p) => bboxContainsPt(b, p);
      bb = b;
    } else {
      const poly = region.pts;
      inside = (p) => pointInPolygon(p, poly);
      bb = bboxOf(poly);
    }
    let cands = app.scene.windowSelect(bb, true).map((id) => ctx.doc.get(id)!).filter(Boolean);
    if (pre.size) cands = cands.filter((e) => pre.has(e.id));
    const items = cands
      .map((e) => {
        const eb = app.scene.bbox(e);
        const enclosed = !bboxIsEmpty(eb) && (region.kind === 'box' ? bboxContains(region.b, eb) : bboxCorners(eb).every(inside));
        return { e, enclosed };
      })
      .filter((it) => it.enclosed || stretchEntity(it.e, inside, { x: 1, y: 0 }, false));
    if (!items.length) {
      ctx.print('No objects found to stretch.');
      return;
    }
    ctx.clearHighlight();
    ctx.highlight(items.map((it) => it.e.id));
    ctx.print(`${items.length} object(s) found.`);
    const prev = (d: Vec2) => pv(items.map((it) => stretchEntity(it.e, inside, d, it.enclosed)).filter((x): x is Entity => !!x));
    const r = await ctx.getPoint({ prompt: 'Specify base point', options: ['Displacement'], allowEnter: true });
    let d: Vec2 | null = null;
    if (r.kind === 'point') {
      const base = r.p;
      const s = await ctx.getPoint({ prompt: 'Specify second point or <use first point as displacement>', base, allowEnter: true, preview: (p) => [...prev(sub(p, base)), rubber(base, p)] });
      if (s.kind === 'point') d = sub(s.p, base);
      else if (s.kind === 'enter') d = base;
    } else {
      const s = await ctx.getPoint({ prompt: 'Specify displacement (x,y)', allowEnter: true, preview: (p) => prev(p) });
      if (s.kind === 'point') d = s.p;
    }
    if (!d || Math.hypot(d.x, d.y) < 1e-14) return;
    const disp = d;
    ctx.doc.tx('Stretch', () => {
      for (const it of items) {
        const ne = stretchEntity(ctx.doc.get(it.e.id) ?? it.e, inside, disp, it.enclosed);
        if (ne) ctx.doc.update(ne);
      }
    });
    ctx.print(`${items.length} object(s) stretched.`);
  },
};

// ------------------------------------------------------------------ ARRAY

function copiesPreview(ents: Entity[], mats: Mat[]): Entity[] {
  const out: Entity[] = [];
  const max = Math.max(1, Math.floor(1500 / Math.max(1, ents.length)));
  for (const m of mats.slice(0, max)) for (const e of ents) out.push(transformAny(e, m) as Entity);
  return pv(out, 'arr');
}

function placeCopies(ctx: CommandContext, ents: Entity[], mats: Mat[], label: string): number {
  let n = 0;
  ctx.doc.tx(label, () => {
    for (const m of mats) {
      const fresh = regroup();
      for (const e of ents) {
        ctx.doc.add(fresh(asNew({ ...(transformAny(e, m) as Entity), id: e.id })));
        n++;
      }
    }
  });
  return n;
}

const MAX_ITEMS = 10000;

async function arrayRect(ctx: CommandContext, ents: Entity[]) {
  const bb = bboxOfEntities(ctx.app, ents);
  let rows = 3;
  let cols = 4;
  let rowSp = Math.max(bboxHeight(bb), 1e-6) * 1.5;
  let colSp = Math.max(bboxWidth(bb), 1e-6) * 1.5;
  const show = () => setPreview(ctx.app, copiesPreview(ents, rectArrayMats(rows, cols, rowSp, colSp)));
  const askInt = async (prompt: string, def: number) => {
    show();
    const v = await askNumber(ctx, { prompt, default: def });
    if (!isNum(v)) return def;
    const n = Math.round(v);
    if (n < 1) {
      ctx.print('Value must be 1 or greater.');
      return def;
    }
    return n;
  };
  cols = await askInt('Enter the number of columns', cols);
  rows = await askInt('Enter the number of rows', rows);
  if (rows * cols > MAX_ITEMS) {
    ctx.print(`Too many items (${rows * cols}); the limit is ${MAX_ITEMS}.`);
    return;
  }
  if (cols > 1) {
    show();
    const v = await askNumber(ctx, { prompt: 'Specify the distance between columns (or pick two points)', default: Number(fmt(colSp)) }, undefined);
    if (isNum(v) && Math.abs(v) > 1e-12) colSp = v;
  }
  if (rows > 1) {
    show();
    const v = await askNumber(ctx, { prompt: 'Specify the distance between rows (or pick two points)', default: Number(fmt(rowSp)) });
    if (isNum(v) && Math.abs(v) > 1e-12) rowSp = v;
  }
  const mats = rectArrayMats(rows, cols, rowSp, colSp);
  if (!mats.length) return;
  const n = placeCopies(ctx, ents, mats, 'Array');
  ctx.print(`Rectangular array: ${rows} row(s) x ${cols} column(s), ${n} object(s) created.`);
}

async function arrayPolar(ctx: CommandContext, ents: Entity[]) {
  const bb = bboxOfEntities(ctx.app, ents);
  const ref = bboxCenter(bb);
  let count = 6;
  let fill = 360;
  let rot = true;
  const mats = (c: Vec2) => polarArrayMats(c, count, rad(fill), rot, ref);
  const center = await ctx.point('Specify center point of array', null, (p) => copiesPreview(ents, mats(p)));
  const show = () => setPreview(ctx.app, copiesPreview(ents, mats(center)));
  show();
  const n = await askNumber(ctx, { prompt: 'Enter number of items in the array', default: count });
  if (isNum(n)) {
    if (Math.round(n) < 2 || Math.round(n) > MAX_ITEMS) ctx.print('Number of items must be between 2 and 10000.');
    else count = Math.round(n);
  }
  const f = await askNumber(
    ctx,
    { prompt: 'Specify the angle to fill (+=ccw, -=cw)', default: fill, base: center, mode: 'angle' },
    (p) => copiesPreview(ents, polarArrayMats(center, count, angleOf(center, p) || 1e-9, rot, ref)),
  );
  if (isNum(f) && Math.abs(f) > 1e-9) fill = Math.max(-360, Math.min(360, f));
  show();
  rot = await askYesNo(ctx, 'Rotate arrayed items?', true);
  const ms = mats(center);
  const k = placeCopies(ctx, ents, ms, 'Array');
  ctx.print(`Polar array: ${count} item(s) over ${fmt(fill)}Â°, ${k} object(s) created.`);
}

const ARRAYRECT: CommandDef = {
  name: 'ARRAYRECT',
  label: 'Rectangular Array',
  icon: I.rectarray,
  description: 'Rectangular array of copies (rows x columns).',
  run: async (ctx) => {
    const ents = await selectObjects(ctx);
    if (ents.length) await arrayRect(ctx, ents);
  },
};

const ARRAYPOLAR: CommandDef = {
  name: 'ARRAYPOLAR',
  label: 'Polar Array',
  icon: I.arraypolar,
  description: 'Polar array of copies around a center point.',
  run: async (ctx) => {
    const ents = await selectObjects(ctx);
    if (ents.length) await arrayPolar(ctx, ents);
  },
};

const ARRAY: CommandDef = {
  name: 'ARRAY',
  aliases: ['AR'],
  label: 'Array',
  icon: I.array,
  description: 'Array objects (Rectangular or Polar); produces individual copies.',
  run: async (ctx) => {
    const ents = await selectObjects(ctx);
    if (!ents.length) return;
    const t = await ctx.getKeyword('Enter array type', ['Rectangular', 'POlar'], 'Rectangular');
    if (t === 'POlar') await arrayPolar(ctx, ents);
    else await arrayRect(ctx, ents);
  },
};

export const xformCommands: CommandDef[] = [MOVE, COPY, ROTATE, SCALE, MIRROR, ALIGN, STRETCH, ARRAY, ARRAYRECT, ARRAYPOLAR];
