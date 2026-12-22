// EXPLODE, MATCHPROP, PEDIT, REVERSE, DIVIDE, MEASURE, OVERKILL, LAYMCH.

import type { CommandContext, CommandDef } from '../../app/commands';
import type { Vec2 } from '../../core/geom';
import type { AttribVal, Entity, NewEntity, PolylineEnt } from '../../core/types';
import { formDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { EXPLODABLE, explodeEntity } from './geo/explode';
import { joinEntities } from './geo/join';
import { ALL_MATCH, type MatchSettings, matchProps } from './geo/matchprop';
import { MEASURABLE, divideLengths, measureLengths, measurePath, orientFrom, pathLength, stationsAt } from './geo/measure';
import { overkill } from './geo/overkill';
import { decurve, insertVertex, moveVertex, removeVertex, reverseEntity, reversePolyline, setClosed, setWidth, toPolyline, toggleArrow } from './geo/pedit';
import { applyJoin, joinTolerance } from './cmd-trim';
import { MODIFY_ICONS as I } from './icons';
import { Journal, askNumber, askYesNo, isNum, pv, selectObjects, setPreview } from './util';

// ------------------------------------------------------------------ EXPLODE

const EXPLODE: CommandDef = {
  name: 'EXPLODE',
  aliases: ['X'],
  label: 'Explode',
  icon: I.explode,
  description: 'Break blocks, polylines, dimensions, mtext and hatches into their component objects.',
  run: async (ctx) => {
    const ents = await selectObjects(ctx, 'Select objects', (e) => EXPLODABLE.has(e.type));
    if (!ents.length) return;
    let done = 0;
    let made = 0;
    let skipped = 0;
    ctx.doc.tx('Explode', () => {
      for (const e of ents) {
        const res = explodeEntity(ctx.doc, e);
        if (!res) {
          skipped++;
          continue;
        }
        ctx.doc.remove(e.id);
        for (const ne of res) ctx.doc.add({ ...(ne as any), z: e.z });
        done++;
        made += res.length;
      }
    });
    ctx.print(`${done} object(s) exploded into ${made} object(s)${skipped ? `; ${skipped} could not be exploded` : ''}.`);
  },
};

// ------------------------------------------------------------------ MATCHPROP

const mpSettings: MatchSettings = { ...ALL_MATCH };

async function matchSettingsDialog() {
  const keys: [keyof MatchSettings, string][] = [
    ['layer', 'Layer'],
    ['color', 'Color'],
    ['linetype', 'Linetype'],
    ['lineweight', 'Lineweight'],
    ['ltscale', 'Linetype scale'],
    ['text', 'Text (height, width factor, font)'],
    ['hatch', 'Hatch (pattern, scale, angle)'],
    ['polyline', 'Polyline (width, flow arrows)'],
    ['dimension', 'Dimension (text height, arrow size)'],
  ];
  const r = await formDialog(
    'Property Settings',
    keys.map(([k, label]) => ({ key: k, label, type: 'checkbox' as const, value: mpSettings[k] })),
    { okLabel: 'OK', intro: 'Properties copied from the source object to the destination objects:' },
  );
  if (r) for (const [k] of keys) mpSettings[k] = !!r[k];
}

const MATCHPROP: CommandDef = {
  name: 'MATCHPROP',
  aliases: ['MA', 'PAINTER'],
  label: 'Match Properties',
  icon: I.matchprop,
  description: 'Copy layer, color, linetype, lineweight, text, hatch and polyline (width / flow arrow) properties.',
  run: async (ctx) => {
    ctx.app.clearSelection();
    const r = await ctx.getEntity({ prompt: 'Select source object' });
    if (r.kind !== 'entity') return;
    const src = r.entity;
    ctx.highlight([src.id]);
    const on = (Object.keys(mpSettings) as (keyof MatchSettings)[]).filter((k) => mpSettings[k]);
    ctx.print(`Current active settings: ${on.join(' ')}`);
    let n = 0;
    for (;;) {
      const d = await ctx.getEntity({ prompt: 'Select destination object(s)', options: ['Settings'], allowEnter: true, filter: (e) => e.id !== src.id });
      if (d.kind === 'enter') break;
      if (d.kind === 'keyword') {
        await matchSettingsDialog();
        continue;
      }
      const ne = matchProps(ctx.doc.get(src.id) ?? src, d.entity, mpSettings);
      if (ne) {
        ctx.doc.tx('Match properties', () => ctx.doc.update(ne));
        n++;
      }
    }
    if (n) ctx.print(`${n} object(s) changed.`);
  },
};

// ------------------------------------------------------------------ PEDIT

const peditable = (e: Entity) => e.type === 'line' || e.type === 'arc' || e.type === 'polyline';

async function editVertices(ctx: CommandContext, j: Journal, start: PolylineEnt): Promise<PolylineEnt> {
  let pl = start;
  let idx = 0;
  const marker = (): Entity[] => {
    const p = pl.pts[idx];
    const r = ctx.app.view.px(7);
    return pv([{ type: 'circle', layer: '0', c: p, r, color: '#ff5a5a' } as NewEntity, { type: 'line', layer: '0', p1: { x: p.x - r, y: p.y - r }, p2: { x: p.x + r, y: p.y + r }, color: '#ff5a5a' } as NewEntity], 'vx');
  };
  for (;;) {
    if (!ctx.doc.get(pl.id)) return pl;
    idx = Math.max(0, Math.min(pl.pts.length - 1, idx));
    setPreview(ctx.app, marker());
    const k = await ctx.getKeyword(`Vertex ${idx + 1} of ${pl.pts.length}: enter a vertex editing option`, ['Next', 'Previous', 'Insert', 'Move', 'Remove', 'eXit'], 'Next');
    const n = pl.pts.length;
    let next: PolylineEnt | null = null;
    if (k === 'Next') idx = (idx + 1) % n;
    else if (k === 'Previous') idx = (idx - 1 + n) % n;
    else if (k === 'Insert') {
      if (!pl.closed && idx === n - 1) {
        ctx.print('Cannot insert after the last vertex; use Previous first.');
        continue;
      }
      const p = await ctx.point('Specify location for new vertex', pl.pts[idx], (q) => pv([insertVertex(pl, idx, q)], 'vi'));
      next = insertVertex(pl, idx, p);
    } else if (k === 'Move') {
      const p = await ctx.point('Specify new location for marked vertex', pl.pts[idx], (q) => pv([moveVertex(pl, idx, q)], 'vm'));
      next = moveVertex(pl, idx, p);
    } else if (k === 'Remove') {
      next = removeVertex(pl, idx);
      if (!next) ctx.print('A polyline needs at least two vertices.');
    } else break;
    if (next) {
      const nn = next;
      j.step('Edit vertex', () => j.update(nn));
      pl = ctx.doc.get(pl.id) as PolylineEnt;
    }
  }
  setPreview(ctx.app, []);
  return pl;
}

async function arrowsOption(ctx: CommandContext, pl: PolylineEnt): Promise<PolylineEnt | null> {
  const k = await ctx.getKeyword('Toggle flow arrows', ['Start', 'End', 'Mid', 'None', 'Size'], 'End');
  if (k === 'Size') {
    const v = await askNumber(ctx, { prompt: 'Specify arrow size (paper mm)', default: pl.arrows?.size ?? ctx.doc.settings.arrowSize });
    if (!isNum(v) || v <= 0) return null;
    return { ...pl, arrows: { ...(pl.arrows ?? { end: true }), size: v } };
  }
  return toggleArrow(pl, k === 'None' ? 'none' : (k.toLowerCase() as 'start' | 'end' | 'mid'));
}

/** Convert a line / arc to a polyline (asks first). Returns the polyline or null. */
async function ensurePolyline(ctx: CommandContext, j: Journal, e: Entity, ask: boolean): Promise<PolylineEnt | null> {
  if (e.type === 'polyline') return e;
  if (ask && !(await askYesNo(ctx, 'Object selected is not a polyline. Do you want to turn it into one?', true))) return null;
  const ne = toPolyline(e);
  if (!ne) return null;
  return j.step('Convert to polyline', () => {
    j.remove(e.id);
    return j.add({ ...(ne as any), z: e.z }) as PolylineEnt;
  });
}

const PEDIT: CommandDef = {
  name: 'PEDIT',
  aliases: ['PE'],
  label: 'Edit Polyline',
  icon: I.pedit,
  description: 'Edit polylines: Close/Open, Join, Width, Edit vertex, Decurve, Reverse, flow Arrows.',
  run: async (ctx) => {
    const j = new Journal(ctx.app);
    const r = await ctx.getEntity({ prompt: 'Select polyline', options: ['Multiple'], filter: peditable });
    if (r.kind === 'enter') return;
    let pls: PolylineEnt[] = [];
    if (r.kind === 'keyword') {
      const ents = await selectObjects(ctx, 'Select objects', peditable);
      if (!ents.length) return;
      const conv = ents.some((e) => e.type !== 'polyline') ? await askYesNo(ctx, 'Convert Lines and Arcs to polylines?', true) : false;
      for (const e of ents) {
        const pl = e.type === 'polyline' ? e : conv ? await ensurePolyline(ctx, j, e, false) : null;
        if (pl) pls.push(pl);
      }
    } else {
      const pl = await ensurePolyline(ctx, j, r.entity, true);
      if (pl) pls = [pl];
    }
    if (!pls.length) return;
    const multi = pls.length > 1 || r.kind === 'keyword';
    const history: string[][] = [];
    for (;;) {
      pls = pls.map((p) => (ctx.doc.get(p.id) as PolylineEnt) ?? p).filter((p) => ctx.doc.get(p.id));
      if (!pls.length) return;
      ctx.clearHighlight();
      ctx.highlight(pls.map((p) => p.id));
      const first = pls[0];
      const opts = [first.closed && !multi ? 'Open' : 'Close', ...(multi ? ['Open'] : []), 'Join', 'Width', ...(multi ? [] : ['Edit vertex']), 'Decurve', 'Reverse', 'Arrows', 'Undo'];
      const k = await ctx.getKeyword('Enter an option', opts, '');
      if (!k) break;
      if (k === 'Undo') {
        if (!j.undo()) ctx.print('Nothing to undo.');
        const prev = history.pop();
        if (prev) pls = prev.map((id) => ctx.doc.get(id)).filter((e): e is PolylineEnt => !!e && e.type === 'polyline');
        continue;
      }
      const ids = pls.map((p) => p.id);
      if (k === 'Edit vertex') {
        history.push(ids);
        pls = [await editVertices(ctx, j, first)];
        continue;
      }
      if (k === 'Join') {
        const others = await selectObjects(ctx, 'Select objects to join', (e) => peditable(e) && !ids.includes(e.id));
        if (!others.length) continue;
        const res = joinEntities([...pls, ...others], joinTolerance(ctx.app));
        if (!res.joined) {
          ctx.print('0 segments added to polyline.');
          continue;
        }
        history.push(ids);
        const added = j.step('Join', () => applyJoin(ctx.app, res, first.id, j));
        const next = new Map<string, PolylineEnt>();
        for (const p of pls) if (ctx.doc.get(p.id)?.type === 'polyline') next.set(p.id, ctx.doc.get(p.id) as PolylineEnt);
        for (const e of added) if (e.type === 'polyline') next.set(e.id, e);
        pls = [...next.values()];
        ctx.print(`${res.joined} object(s) joined.`);
        continue;
      }
      let fn: ((p: PolylineEnt) => PolylineEnt | null) | null = null;
      if (k === 'Close') fn = (p) => setClosed(p, true);
      else if (k === 'Open') fn = (p) => setClosed(p, false);
      else if (k === 'Decurve') fn = (p) => decurve(p);
      else if (k === 'Reverse') fn = (p) => reversePolyline(p);
      else if (k === 'Width') {
        const v = await askNumber(ctx, { prompt: 'Specify new width for all segments', default: first.width ?? 0 });
        if (!isNum(v) || v < 0) continue;
        fn = (p) => setWidth(p, v);
      } else if (k === 'Arrows') {
        const a = await arrowsOption(ctx, first);
        if (!a) continue;
        const arrows = a.arrows;
        fn = (p) => {
          const q = { ...p };
          if (arrows) q.arrows = { ...arrows };
          else delete q.arrows;
          return q;
        };
      }
      if (!fn) continue;
      history.push(ids);
      const f = fn;
      j.step('PEDIT', () => {
        for (const p of pls) {
          const np = f(p);
          if (np) j.update(np);
        }
      });
    }
  },
};

// ------------------------------------------------------------------ REVERSE

const REVERSE: CommandDef = {
  name: 'REVERSE',
  label: 'Reverse',
  icon: I.reverse,
  description: 'Reverse the direction of lines and polylines (flips P&ID flow arrows).',
  run: async (ctx) => {
    const ents = await selectObjects(ctx, 'Select lines or polylines to reverse', (e) => e.type === 'line' || e.type === 'polyline');
    if (!ents.length) return;
    let n = 0;
    ctx.doc.tx('Reverse', () => {
      for (const e of ents) {
        const r = reverseEntity(e);
        if (r) {
          ctx.doc.update(r);
          n++;
        }
      }
    });
    ctx.print(`${n} object(s) direction has been reversed.`);
  },
};

// ------------------------------------------------------------------ DIVIDE / MEASURE

interface MarkSpec {
  block: string | null;
  align: boolean;
}

async function markSpec(ctx: CommandContext, first: string | number | null): Promise<MarkSpec | null> {
  if (first !== 'Block') return { block: null, align: false };
  const name = (await ctx.getString({ prompt: 'Enter name of block to insert' })).trim();
  const def = [...ctx.doc.blocks.keys()].find((b) => b.toLowerCase() === name.toLowerCase());
  if (!def) {
    ctx.print(`Block "${name}" does not exist.`);
    return null;
  }
  const align = await askYesNo(ctx, 'Align block with object?', true);
  return { block: def, align };
}

function placeMarks(ctx: CommandContext, spec: MarkSpec, stations: { p: Vec2; ang: number }[], label: string): number {
  const layer = ctx.doc.settings.currentLayer;
  const def = spec.block ? ctx.doc.blocks.get(spec.block) : null;
  const attribs: AttribVal[] = (def?.attdefs ?? [])
    .filter((a) => !a.constant)
    .map((a) => ({ tag: a.tag, value: a.value, p: { ...a.p }, height: a.height, rot: a.rot, align: a.align, valign: a.valign, invisible: a.invisible }));
  ctx.doc.tx(label, () => {
    for (const s of stations) {
      if (spec.block) ctx.doc.add({ type: 'insert', layer, block: spec.block, p: s.p, sx: 1, sy: 1, rot: spec.align ? s.ang : 0, attribs: structuredClone(attribs) });
      else ctx.doc.add({ type: 'point', layer, p: s.p });
    }
  });
  return stations.length;
}

const DIVIDE: CommandDef = {
  name: 'DIVIDE',
  aliases: ['DIV'],
  label: 'Divide',
  icon: I.divide,
  description: 'Place points (or a block) at equal intervals along an object.',
  run: async (ctx) => {
    const r = await ctx.getEntity({ prompt: 'Select object to divide', filter: MEASURABLE });
    if (r.kind !== 'entity') return;
    const path = measurePath(r.entity);
    if (!path) return;
    ctx.highlight([r.entity.id]);
    let v = await askNumber(ctx, { prompt: 'Enter the number of segments', options: ['Block'] });
    const spec = await markSpec(ctx, v);
    if (!spec) return;
    if (v === 'Block') v = await askNumber(ctx, { prompt: 'Enter the number of segments' });
    if (!isNum(v) || Math.round(v) < 2 || Math.round(v) > 32767) {
      ctx.print('Number of segments must be between 2 and 32767.');
      return;
    }
    const total = pathLength(path);
    const n = placeMarks(ctx, spec, stationsAt(path, divideLengths(total, Math.round(v), path.closed)), 'Divide');
    ctx.print(`${n} ${spec.block ? 'block(s)' : 'point(s)'} placed.`);
  },
};

const MEASURE: CommandDef = {
  name: 'MEASURE',
  aliases: ['ME'],
  label: 'Measure',
  icon: I.measure,
  description: 'Place points (or a block) at measured intervals along an object, starting at the end nearest the pick.',
  run: async (ctx) => {
    const r = await ctx.getEntity({ prompt: 'Select object to measure', filter: MEASURABLE });
    if (r.kind !== 'entity') return;
    const p0 = measurePath(r.entity);
    if (!p0) return;
    const path = orientFrom(p0, r.p);
    ctx.highlight([r.entity.id]);
    let v = await askNumber(ctx, { prompt: 'Specify length of segment', options: ['Block'] });
    const spec = await markSpec(ctx, v);
    if (!spec) return;
    if (v === 'Block') v = await askNumber(ctx, { prompt: 'Specify length of segment' });
    if (!isNum(v) || v <= 0) {
      ctx.print('Segment length must be positive.');
      return;
    }
    const total = pathLength(path);
    let lengths = measureLengths(total, v);
    if (path.closed) lengths = lengths.filter((s) => s < total - v * 1e-9);
    if (lengths.length > 32767) {
      ctx.print('Too many segments.');
      return;
    }
    const n = placeMarks(ctx, spec, stationsAt(path, lengths), 'Measure');
    ctx.print(`${n} ${spec.block ? 'block(s)' : 'point(s)'} placed.`);
  },
};

// ------------------------------------------------------------------ OVERKILL

const ok = {
  tol: NaN,
  layer: false,
  color: false,
  linetype: false,
  lineweight: false,
  ltscale: false,
  optimize: true,
  partial: true,
  endToEnd: false,
};

const OVERKILL: CommandDef = {
  name: 'OVERKILL',
  label: 'Delete Duplicates',
  icon: I.overkill,
  description: 'Remove duplicate / zero-length objects and merge overlapping collinear lines (cleans PDF / DXF imports).',
  run: async (ctx) => {
    const ents = await selectObjects(ctx);
    if (!ents.length) return;
    if (!Number.isFinite(ok.tol)) ok.tol = Number((0.01 * (ctx.doc.settings.symbolScale || 1)).toPrecision(3));
    const r = await formDialog(
      'Delete Duplicate Objects',
      [
        { key: 'tol', label: 'Tolerance', type: 'number', value: ok.tol, min: 0, help: 'Objects within this distance are considered equal.' },
        { key: 'h1', label: h('b', null, 'Ignore object property'), type: 'info' },
        { key: 'layer', label: 'Layer', type: 'checkbox', value: ok.layer },
        { key: 'color', label: 'Color', type: 'checkbox', value: ok.color },
        { key: 'linetype', label: 'Linetype', type: 'checkbox', value: ok.linetype },
        { key: 'lineweight', label: 'Lineweight', type: 'checkbox', value: ok.lineweight },
        { key: 'ltscale', label: 'Linetype scale', type: 'checkbox', value: ok.ltscale },
        { key: 'h2', label: h('b', null, 'Options'), type: 'info' },
        { key: 'optimize', label: 'Optimize segments within polylines', type: 'checkbox', value: ok.optimize },
        { key: 'partial', label: 'Combine co-linear objects that partially overlap', type: 'checkbox', value: ok.partial },
        { key: 'endToEnd', label: 'Combine co-linear objects when aligned end to end', type: 'checkbox', value: ok.endToEnd },
      ],
      { okLabel: 'OK', intro: `${ents.length} object(s) selected.` },
    );
    if (!r) return;
    for (const k of ['layer', 'color', 'linetype', 'lineweight', 'ltscale', 'optimize', 'partial', 'endToEnd'] as const) ok[k] = !!r[k];
    if (Number.isFinite(r.tol) && r.tol >= 0) ok.tol = r.tol;
    const res = overkill(ents, {
      tol: ok.tol,
      ignore: { layer: ok.layer, color: ok.color, linetype: ok.linetype, lineweight: ok.lineweight, ltscale: ok.ltscale },
      optimizePolylines: ok.optimize,
      combinePartial: ok.partial,
      combineEndToEnd: ok.endToEnd,
    });
    if (!res.remove.length && !res.update.length) {
      ctx.app.message('OVERKILL: no duplicates or overlaps found.', 'info');
      return;
    }
    ctx.doc.tx('Overkill', () => {
      for (const id of res.remove) ctx.doc.remove(id);
      for (const e of res.update) if (ctx.doc.get(e.id)) ctx.doc.update(e);
    });
    const parts = [
      `${res.duplicates} duplicate(s) deleted`,
      `${res.merged} overlapping/collinear object(s) merged`,
      ...(res.zeroLength ? [`${res.zeroLength} zero-length object(s) deleted`] : []),
      ...(res.plineVertices ? [`${res.plineVertices} redundant polyline vertices removed`] : []),
    ];
    ctx.app.message(`OVERKILL: ${parts.join(', ')}.`, 'success');
  },
};

// ------------------------------------------------------------------ LAYMCH

const LAYMCH: CommandDef = {
  name: 'LAYMCH',
  label: 'Match Layer',
  icon: I.laymch,
  description: 'Change selected objects to the layer of a picked object.',
  run: async (ctx) => {
    const ents = await selectObjects(ctx, 'Select objects to be changed');
    if (!ents.length) return;
    let layer: string | null = null;
    const ids = new Set(ents.map((e) => e.id));
    while (!layer) {
      const r = await ctx.getEntity({ prompt: 'Select object on destination layer', options: ['Name'], filter: (e) => !ids.has(e.id) });
      if (r.kind === 'entity') layer = r.entity.layer;
      else if (r.kind === 'keyword') {
        const name = (await ctx.getString({ prompt: 'Enter layer name', spaces: true })).trim();
        const l = [...ctx.doc.layers.keys()].find((n) => n.toLowerCase() === name.toLowerCase());
        if (l) layer = l;
        else ctx.print(`Layer "${name}" not found.`);
      } else return;
    }
    const dest = layer;
    let n = 0;
    ctx.doc.tx('Layer match', () => {
      for (const e of ents) {
        const cur = ctx.doc.get(e.id);
        if (cur && cur.layer !== dest) {
          ctx.doc.update({ ...cur, layer: dest });
          n++;
        }
      }
    });
    ctx.print(`${n} object(s) changed to layer "${dest}".`);
  },
};

export const miscCommands: CommandDef[] = [EXPLODE, MATCHPROP, PEDIT, REVERSE, DIVIDE, MEASURE, OVERKILL, LAYMCH];
