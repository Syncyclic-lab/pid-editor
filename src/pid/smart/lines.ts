// Process lines (PIPE / PIPEMINOR / UTILITYLINE), instrument signal lines (SIGNAL + SIG*),
// and the standard P&ID layer set (PIDLAYERS + startup).

import type { App } from '../../app/app';
import type { CommandContext } from '../../app/commands';
import { type Vec2, dist } from '../../core/geom';
import type { Entity, NewEntity } from '../../core/types';
import { formDialog } from '../../ui/dialog';
import { PID_LAYERS, ensurePidLayers } from '../layers';
import { ensureLayer, ensureLinetype, fmtNum } from './common';
import { pathLength, pathOf } from './geo';
import { SMART_ICONS } from './icons';

export const SIGNAL_TYPES = [
  { kw: 'Electric', cmd: 'SIGELEC', lt: 'ISA_ELECTRIC', label: 'Electric Signal', aliases: ['SIGE'], icon: SMART_ICONS.sigElec },
  { kw: 'Pneumatic', cmd: 'SIGPNEU', lt: 'ISA_PNEUMATIC', label: 'Pneumatic Signal', aliases: ['SIGP'], icon: SMART_ICONS.sigPneu },
  { kw: 'Hydraulic', cmd: 'SIGHYD', lt: 'ISA_HYDRAULIC', label: 'Hydraulic Signal', aliases: ['SIGH'], icon: SMART_ICONS.sigHyd },
  { kw: 'Capillary', cmd: 'SIGCAP', lt: 'ISA_CAPILLARY', label: 'Capillary Tube', aliases: ['SIGC'], icon: SMART_ICONS.sigCap },
  { kw: 'Software', cmd: 'SIGSOFT', lt: 'ISA_SOFTWARE', label: 'Software / Data Link', aliases: ['SIGS', 'SIGDATA'], icon: SMART_ICONS.sigSoft },
  { kw: 'EM', cmd: 'SIGEM', lt: 'ISA_EM_GUIDED', label: 'EM / Sonic Signal', aliases: ['SIGW'], icon: SMART_ICONS.sigEm },
  { kw: 'Mechanical', cmd: 'SIGMECH', lt: 'ISA_MECHANICAL', label: 'Mechanical Link', aliases: ['SIGM'], icon: SMART_ICONS.sigMech },
] as const;

export const PIPE_KINDS = [
  { cmd: 'PIPE', aliases: ['PP', 'PIPELINE'], label: 'Process Line', layer: 'PROCESS', icon: SMART_ICONS.pipe, desc: 'Draw a major process line on PROCESS (ortho on, mid-segment flow arrows). Options: Undo, Close, Arrows, Data.' },
  { cmd: 'PIPEMINOR', aliases: ['PPM', 'MINORLINE'], label: 'Minor Line', layer: 'PROCESS-MINOR', icon: SMART_ICONS.pipeMinor, desc: 'Draw a minor process line on PROCESS-MINOR.' },
  { cmd: 'UTILITYLINE', aliases: ['UTIL', 'ULINE'], label: 'Utility Line', layer: 'UTILITY', icon: SMART_ICONS.utility, desc: 'Draw a utility line on UTILITY.' },
] as const;

const PIPE_DATA_FIELDS = [
  { key: 'lineNumber', label: 'Line number' },
  { key: 'service', label: 'Service' },
  { key: 'size', label: 'Size' },
  { key: 'spec', label: 'Pipe spec / class' },
] as const;

interface RunSpec {
  title: string;
  layer: string;
  linetype?: () => string | undefined;
  arrows: { value: boolean };
  forceOrtho: boolean;
  allowData: boolean;
  allowClose: boolean;
  types?: { options: string[]; current: () => string; pick: (kw: string) => void };
}

/** Force ortho on for the duration of a command and restore ortho/polar afterwards. */
export function forceOrtho(ctx: CommandContext) {
  const app = ctx.app;
  const prev = { ortho: app.settings.ortho, polar: app.settings.polar };
  if (!prev.ortho) app.setSetting('ortho', true);
  ctx.onCleanup(() => {
    if (app.settings.ortho !== prev.ortho) app.setSetting('ortho', prev.ortho);
    if (app.settings.polar !== prev.polar) app.setSetting('polar', prev.polar);
  });
}

const lastData: Record<string, string> = {};

async function askPipeData(current: Record<string, string>): Promise<Record<string, string> | null> {
  const r = await formDialog(
    'Line data',
    PIPE_DATA_FIELDS.map((f) => ({ key: f.key, label: f.label, type: 'text' as const, value: current[f.key] ?? lastData[f.key] ?? '' })),
    { intro: 'Engineering data stored on the line (shown in Properties, used by LINETAG and the line list).', okLabel: 'Apply' },
  );
  if (!r) return null;
  const out: Record<string, string> = {};
  for (const f of PIPE_DATA_FIELDS) {
    const v = String(r[f.key] ?? '').trim();
    lastData[f.key] = v;
    if (v) out[f.key] = v;
  }
  return out;
}

/** Draw one polyline run (one entity per run, updated as points are added). */
async function drawRun(ctx: CommandContext, spec: RunSpec) {
  const doc = ctx.doc;
  if (spec.forceOrtho) forceOrtho(ctx);
  const pts: Vec2[] = [];
  let id: string | null = null;
  let closed = false;
  let data: Record<string, string> = {};

  const build = (points: Vec2[], isClosed: boolean): NewEntity => {
    const e: any = { type: 'polyline', layer: spec.layer, pts: points.map((p) => ({ x: p.x, y: p.y })), closed: isClosed };
    const lt = spec.linetype?.();
    if (lt) e.linetype = lt;
    if (spec.arrows.value) e.arrows = { mid: true };
    if (Object.keys(data).length) e.data = { ...data };
    return e;
  };
  const sync = () => {
    doc.tx(spec.title, () => {
      ensureLayer(doc, spec.layer);
      const lt = spec.linetype?.();
      if (lt) ensureLinetype(doc, lt);
      if (pts.length < 2) {
        if (id) doc.remove(id);
        id = null;
        return;
      }
      const ent = build(pts, closed);
      if (id && doc.get(id)) doc.update({ ...(ent as any), id } as Entity);
      else id = doc.add(ent).id;
    });
  };
  const preview = (p: Vec2): Entity[] => {
    const last = pts[pts.length - 1];
    if (!last) return [];
    const e = build([last, p], false) as any;
    e.id = '_pids_run';
    return [e as Entity];
  };

  for (;;) {
    const typeOpts = spec.types?.options ?? [];
    const first = pts.length === 0;
    const options = first
      ? [...typeOpts, ...(spec.allowData ? ['Data'] : []), ...(spec.types ? [] : ['Arrows'])]
      : ['Undo', ...(spec.allowClose && pts.length >= 3 ? ['Close'] : []), ...(spec.types ? typeOpts : ['Arrows']), ...(spec.allowData ? ['Data'] : [])];
    const suffix = spec.types ? ` (${spec.types.current()})` : '';
    const r = await ctx.getPoint({
      prompt: (first ? 'Specify start point' : 'Specify next point') + suffix,
      base: first ? null : pts[pts.length - 1],
      options,
      allowEnter: true,
      preview: first ? undefined : preview,
      // one stroke of a finger, or a press and drag, is a whole segment
      dragStart: first,
      drag: pts.length === 1,
    });
    if (r.kind === 'enter') break;
    if (r.kind === 'keyword') {
      const kw = r.value;
      if (kw === 'Undo') {
        if (!pts.length) ctx.print('All segments already undone.');
        else {
          pts.pop();
          sync();
        }
      } else if (kw === 'Close') {
        if (pts.length < 3) ctx.print('At least two segments are needed to close.');
        else {
          closed = true;
          sync();
          break;
        }
      } else if (kw === 'Arrows') {
        spec.arrows.value = !spec.arrows.value;
        ctx.print(`Flow arrows: ${spec.arrows.value ? 'ON' : 'OFF'}`);
        if (id) sync();
      } else if (kw === 'Data') {
        const d = await askPipeData(data);
        if (d) {
          data = d;
          ctx.print(Object.keys(d).length ? `Line data: ${Object.entries(d).map(([k, v]) => `${k}=${v}`).join(', ')}` : 'Line data cleared.');
          if (id) sync();
        }
      } else if (spec.types?.options.includes(kw)) {
        spec.types.pick(kw);
        ctx.print(`Signal type: ${kw}`);
        if (id) sync();
      }
      continue;
    }
    const p = r.p;
    if (pts.length && dist(p, pts[pts.length - 1]) < 1e-9) {
      ctx.print('Point coincides with the previous point.');
      continue;
    }
    pts.push(p);
    sync();
  }
  if (id) {
    const e = doc.get(id);
    if (e && (e.type === 'polyline' || e.type === 'line')) {
      const len = pathLength(pathOf(e));
      ctx.print(`${spec.title}: ${closed ? pts.length : pts.length - 1} segment(s), length ${fmtNum(len)}.`);
    }
  }
}

let lastSignal = 'Electric';
const arrowState: Record<string, { value: boolean }> = {};

export function registerLines(app: App) {
  // ------------------------------------------------------------ PIDLAYERS
  app.register({
    name: 'PIDLAYERS',
    aliases: ['PIDLAY', 'PLAYERS'],
    label: 'P&ID Layers',
    icon: SMART_ICONS.pidLayers,
    description: 'Add the standard P&ID layers (PROCESS, SIGNAL, LINE-TAGS, REVISION ...) to the drawing. Option Reset restores their standard colours / linetypes.',
    run: async (ctx) => {
      const doc = ctx.doc;
      const kw = await ctx.getKeyword('Standard P&ID layers', ['Add', 'Reset'], 'Add');
      const before = doc.layers.size;
      let reset = 0;
      doc.tx('P&ID layers', () => {
        ensurePidLayers(doc);
        if (kw === 'Reset') {
          for (const std of PID_LAYERS) {
            const cur = doc.layers.get(std.name);
            if (!cur) continue;
            if (cur.color !== std.color || cur.linetype !== std.linetype || cur.lineweight !== std.lineweight) {
              doc.setLayer({ ...cur, color: std.color, linetype: std.linetype, lineweight: std.lineweight, description: std.description });
              reset++;
            }
          }
        }
      });
      const added = doc.layers.size - before;
      ctx.app.message(
        (added ? `${added} standard P&ID layer(s) added.` : 'All standard P&ID layers already exist.') + (kw === 'Reset' ? ` ${reset} layer(s) reset to standard.` : ''),
        'success',
      );
    },
  });

  // ------------------------------------------------------------ pipes
  for (const k of PIPE_KINDS) {
    arrowState[k.cmd] = { value: true };
    app.register({
      name: k.cmd,
      aliases: [...k.aliases],
      label: k.label,
      icon: k.icon,
      description: k.desc,
      run: (ctx) =>
        drawRun(ctx, {
          title: k.label,
          layer: k.layer,
          arrows: arrowState[k.cmd],
          forceOrtho: true,
          allowData: true,
          allowClose: true,
        }),
    });
  }

  // ------------------------------------------------------------ signals
  const ltFor = (kw: string) => SIGNAL_TYPES.find((t) => t.kw === kw)?.lt ?? 'ISA_ELECTRIC';
  app.register({
    name: 'SIGNAL',
    aliases: ['SIG', 'SIGNALLINE'],
    label: 'Signal Line',
    icon: SMART_ICONS.signal,
    description: 'Draw an instrument signal line on SIGNAL. Options: Electric / Pneumatic / Hydraulic / Capillary / Software / EM / Mechanical (last type is remembered).',
    run: (ctx) =>
      drawRun(ctx, {
        title: 'Signal line',
        layer: 'SIGNAL',
        linetype: () => ltFor(lastSignal),
        arrows: { value: false },
        forceOrtho: false,
        allowData: false,
        allowClose: false,
        types: { options: SIGNAL_TYPES.map((t) => t.kw), current: () => lastSignal, pick: (kw) => (lastSignal = kw) },
      }),
  });
  for (const t of SIGNAL_TYPES) {
    app.register({
      name: t.cmd,
      aliases: [...t.aliases],
      label: t.label,
      icon: t.icon,
      description: `Draw a ${t.label.toLowerCase()} line (${t.lt}) on SIGNAL.`,
      run: (ctx) => {
        lastSignal = t.kw;
        return drawRun(ctx, {
          title: t.label,
          layer: 'SIGNAL',
          linetype: () => t.lt,
          arrows: { value: false },
          forceOrtho: false,
          allowData: false,
          allowClose: false,
        });
      },
    });
  }
}

/** Standard layers for new / empty drawings, created outside the undo history. */
export function installStartupLayers(app: App) {
  const apply = () => {
    const doc = app.doc;
    if (doc.entities.size) return;
    if (PID_LAYERS.every((l) => doc.layers.has(l.name))) return;
    doc.tx('P&ID layers', () => ensurePidLayers(doc));
    doc.clearHistory();
    doc.savedRevision = doc.revision;
  };
  apply();
  app.on('new-drawing', apply);
}
