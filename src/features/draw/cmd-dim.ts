// Dimensions and leaders: DIMLINEAR, DIMALIGNED, LEADER, MLEADER.

import type { CommandContext, CommandDef } from '../../app/commands';
import { type Vec2, dist, distPointSeg, fmt } from '../../core/geom';
import type { DimensionEnt, Entity, NewEntity } from '../../core/types';
import { asPreview, cssColor, curProps, mm, textHeightDefault } from './common';
import { dimMeasurement, leaderGeometry, linearDimKind } from './geometry';
import { DRAW_ICONS } from './icons';
import { InlineEditor, readEditor } from './text-overlay';

type DimKind = DimensionEnt['kind'];

interface DimSource {
  /** Extension line origins for a dimension kind. */
  pointsFor: (kind: DimKind) => [Vec2, Vec2];
}

/** Extension line origins taken from an object (line, polyline segment, arc, circle). */
function sourceFromEntity(e: Entity, pick: Vec2): DimSource | null {
  const fixed = (a: Vec2, b: Vec2): DimSource => ({ pointsFor: () => [a, b] });
  switch (e.type) {
    case 'line':
      return fixed(e.p1, e.p2);
    case 'polyline': {
      const n = e.pts.length;
      if (n < 2) return null;
      let best = -1;
      let bd = Infinity;
      const segs = e.closed ? n : n - 1;
      for (let i = 0; i < segs; i++) {
        const a = e.pts[i];
        const b = e.pts[(i + 1) % n];
        const d = distPointSeg(pick, a, b);
        if (d < bd) {
          bd = d;
          best = i;
        }
      }
      return best < 0 ? null : fixed(e.pts[best], e.pts[(best + 1) % n]);
    }
    case 'arc': {
      const a = { x: e.c.x + e.r * Math.cos(e.a0), y: e.c.y + e.r * Math.sin(e.a0) };
      const b = { x: e.c.x + e.r * Math.cos(e.a1), y: e.c.y + e.r * Math.sin(e.a1) };
      return fixed(a, b);
    }
    case 'circle': {
      const { c, r } = e;
      return {
        pointsFor: (kind) =>
          kind === 'vertical'
            ? [
                { x: c.x, y: c.y - r },
                { x: c.x, y: c.y + r },
              ]
            : [
                { x: c.x - r, y: c.y },
                { x: c.x + r, y: c.y },
              ],
      };
    }
    default:
      return null;
  }
}

async function getDimSource(ctx: CommandContext): Promise<DimSource> {
  for (;;) {
    const r = await ctx.getPoint({ prompt: 'Specify first extension line origin or <select object>', allowEnter: true });
    if (r.kind === 'point') {
      const p1 = r.p;
      for (;;) {
        const p2 = await ctx.point('Specify second extension line origin', p1);
        if (dist(p1, p2) > 1e-9) return { pointsFor: () => [p1, p2] };
        ctx.print('The two points must be different.');
      }
    }
    if (r.kind === 'enter') {
      for (;;) {
        const s = await ctx.getEntity({
          prompt: 'Select object to dimension',
          filter: (e) => e.type === 'line' || e.type === 'polyline' || e.type === 'arc' || e.type === 'circle',
        });
        if (s.kind !== 'entity') continue;
        const src = sourceFromEntity(s.entity, s.p);
        if (src) return src;
        ctx.print('Object cannot be dimensioned.');
      }
    }
  }
}

async function askDimText(ctx: CommandContext, measured: string): Promise<string | undefined> {
  const t = await ctx.getString({ prompt: `Enter dimension text <${measured}> (use <> for the measured value)`, spaces: true });
  const v = t.trim();
  return v === '' || v === '<>' ? undefined : t;
}

async function dimCommand(ctx: CommandContext, aligned: boolean) {
  const doc = ctx.doc;
  const src = await getDimSource(ctx);
  const props = curProps(doc);
  let forced: DimKind | null = aligned ? 'aligned' : null;
  let text: string | undefined;
  const make = (pos: Vec2): NewEntity => {
    const k0: DimKind = forced ?? linearDimKind(...src.pointsFor('horizontal'), pos);
    const [p1, p2] = src.pointsFor(k0);
    const dim: NewEntity = { type: 'dimension', ...props, kind: k0, p1, p2, pos };
    if (text !== undefined) (dim as DimensionEnt).text = text;
    return dim;
  };
  const options = aligned ? ['Mtext', 'Text'] : ['Mtext', 'Text', 'Horizontal', 'Vertical', 'Rotated'];
  for (;;) {
    const r = await ctx.getPoint({
      prompt: 'Specify dimension line location',
      options,
      preview: (p) => [asPreview(make(p))],
    });
    if (r.kind === 'point') {
      const dim = make(r.p) as DimensionEnt;
      const value = dimMeasurement(dim.kind, dim.p1, dim.p2);
      if (value < 1e-9) {
        ctx.print('Dimension has zero length: nothing created.');
        return;
      }
      doc.tx('Dimension', () => doc.add(dim));
      ctx.print(`Dimension text = ${(text ?? '<>').replace('<>', fmt(value, 2))}`);
      return;
    }
    if (r.kind !== 'keyword') continue;
    if (r.value === 'Text' || r.value === 'Mtext') {
      const [p1, p2] = src.pointsFor(forced ?? 'horizontal');
      text = await askDimText(ctx, fmt(dimMeasurement(forced ?? 'aligned', p1, p2), 2));
    } else if (r.value === 'Horizontal') forced = 'horizontal';
    else if (r.value === 'Vertical') forced = 'vertical';
    else if (r.value === 'Rotated') {
      const a = await ctx.getNumber({ prompt: 'Specify angle of dimension line (0 or 90; other angles: use DIMALIGNED)', default: 0, mode: 'angle' });
      if (typeof a === 'number') {
        const n = ((Math.round(a) % 180) + 180) % 180;
        if (n === 0) forced = 'horizontal';
        else if (n === 90) forced = 'vertical';
        else ctx.print('Only 0 and 90 degree rotated linear dimensions are supported; use DIMALIGNED for slanted dimensions.');
      }
    }
  }
}

// ------------------------------------------------------------------ leaders

async function leaderText(ctx: CommandContext, at: Vec2, attach: number, layerProps: ReturnType<typeof curProps>): Promise<string> {
  const app = ctx.app;
  const height = textHeightDefault(ctx.doc);
  const ed = new InlineEditor(app, { p: at, height, rot: 0, width: 0, attach, color: cssColor(app, layerProps) }, 'block');
  try {
    const r = await readEditor(ctx, ed, 'Enter leader text (Ctrl+Enter or click outside to finish; empty = no text)', { clickAway: true });
    return r.kind === 'text' ? r.value.replace(/\s+$/, '') : '';
  } finally {
    ed.destroy();
  }
}

function leaderEntities(ctx: CommandContext, pts: Vec2[], props: ReturnType<typeof curProps>) {
  const doc = ctx.doc;
  const { path, textPt, attach } = leaderGeometry(pts, mm(doc, 4), mm(doc, 1));
  const line: NewEntity = { type: 'polyline', ...props, pts: path, closed: false, arrows: { end: true } };
  return { line, textPt, attach };
}

async function finishLeader(ctx: CommandContext, pts: Vec2[]) {
  const doc = ctx.doc;
  const props = curProps(doc);
  const { line, textPt, attach } = leaderEntities(ctx, pts, props);
  // show the leader while the text is typed
  ctx.app.renderer.overlay.preview = [asPreview(line)];
  ctx.app.renderer.requestOverlay();
  const text = await leaderText(ctx, textPt, attach, props);
  ctx.app.renderer.overlay.preview = [];
  doc.tx('Leader', () => {
    doc.add(line);
    if (text.trim()) doc.add({ type: 'mtext', ...props, p: textPt, text, height: textHeightDefault(doc), rot: 0, width: 0, attach });
  });
}

async function cmdMleader(ctx: CommandContext) {
  const doc = ctx.doc;
  const tip = await ctx.point('Specify leader arrowhead location');
  const props = curProps(doc);
  const landing = await ctx.point('Specify leader landing location', tip, (p) => (dist(p, tip) > 1e-9 ? [asPreview(leaderEntities(ctx, [tip, p], props).line)] : []));
  if (dist(tip, landing) < 1e-9) {
    ctx.print('Leader has zero length.');
    return;
  }
  await finishLeader(ctx, [tip, landing]);
}

async function cmdLeader(ctx: CommandContext) {
  const doc = ctx.doc;
  const props = curProps(doc);
  const pts: Vec2[] = [await ctx.point('Specify leader start point')];
  for (;;) {
    const last = pts[pts.length - 1];
    const r = await ctx.getPoint({
      prompt: pts.length < 2 ? 'Specify next point' : 'Specify next point or <Enter for annotation>',
      base: last,
      options: pts.length > 1 ? ['Undo'] : [],
      allowEnter: pts.length >= 2,
      preview: (p) => (dist(p, last) > 1e-9 ? [asPreview(leaderEntities(ctx, [...pts, p], props).line)] : []),
    });
    if (r.kind === 'point') {
      if (dist(r.p, last) > 1e-9) pts.push(r.p);
    } else if (r.kind === 'keyword') {
      if (pts.length > 1) pts.pop();
    } else if (pts.length >= 2) break;
  }
  await finishLeader(ctx, pts);
}

export const DIM_COMMANDS: CommandDef[] = [
  {
    name: 'DIMLINEAR',
    aliases: ['DLI'],
    label: 'Linear',
    icon: DRAW_ICONS.dimlinear,
    description: 'Horizontal or vertical dimension (chosen by where you place the dimension line). Enter at the first prompt to pick an object. Options: Text, Horizontal, Vertical.',
    run: (ctx) => dimCommand(ctx, false),
  },
  {
    name: 'DIMALIGNED',
    aliases: ['DAL'],
    label: 'Aligned',
    icon: DRAW_ICONS.dimaligned,
    description: 'Dimension parallel to the two extension line origins. Option: Text override.',
    run: (ctx) => dimCommand(ctx, true),
  },
  {
    name: 'MLEADER',
    aliases: ['MLD'],
    label: 'Leader',
    icon: DRAW_ICONS.leader,
    description: 'Leader with arrowhead, landing and multiline text typed on the drawing.',
    run: cmdMleader,
  },
  {
    name: 'LEADER',
    aliases: ['LE', 'QLEADER'],
    label: 'Leader (multi-point)',
    icon: DRAW_ICONS.leader,
    description: 'Leader through several points, then annotation text. Option: Undo.',
    run: cmdLeader,
  },
];
