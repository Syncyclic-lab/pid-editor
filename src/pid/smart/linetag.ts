// LINETAG (line numbers on pipes) and LINETAGUPDATE (refresh labels after edits).

import type { App } from '../../app/app';
import type { CommandContext } from '../../app/commands';
import type { Drawing } from '../../core/document';
import { type Vec2, add, angleOf, dist, lerp, mul } from '../../core/geom';
import type { Entity, TextEnt } from '../../core/types';
import { textWidth } from '../../core/text-metrics';
import { openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { ensureLayer, isPipeEnt, sym } from './common';
import { composeLineNumber } from './data';
import { type LinearEnt, isLinear, nearestStraightSeg, pathOf, readableAngle } from './geo';
import { SMART_ICONS } from './icons';

export const LINE_COUNTER = 'LINE';
const SIZES = ['1/2"', '3/4"', '1"', '1-1/2"', '2"', '3"', '4"', '6"', '8"', '10"', '12"', '14"', '16"', '18"', '20"', '24"'];
const SERVICES: [string, string][] = [
  ['P', 'Process'],
  ['PL', 'Process liquid'],
  ['PG', 'Process gas'],
  ['CW', 'Cooling water supply'],
  ['CWR', 'Cooling water return'],
  ['LPS', 'Low pressure steam'],
  ['MPS', 'Medium pressure steam'],
  ['HPS', 'High pressure steam'],
  ['SC', 'Steam condensate'],
  ['IA', 'Instrument air'],
  ['PA', 'Plant air'],
  ['N', 'Nitrogen'],
  ['FW', 'Fire water'],
  ['PW', 'Potable water'],
  ['DR', 'Drain'],
  ['VT', 'Vent'],
  ['FG', 'Fuel gas'],
];
const INSULATION = ['H', 'C', 'P', 'ET', 'ST', 'A'];

/** Offset of a line tag from its pipe (plotted mm). */
const TAG_OFFSET = 1.2;

function upOf(rot: number): Vec2 {
  return { x: -Math.sin(rot), y: Math.cos(rot) };
}

/** Text label placed above segment a-b near `at` (reads left-to-right / bottom-to-top). */
export function makeLineLabel(doc: Drawing, a: Vec2, b: Vec2, at: Vec2, text: string, pipeId: string): Omit<TextEnt, 'id'> {
  const s = sym(doc);
  const height = (doc.settings.textHeight || 2.5) * s;
  const rot = readableAngle(angleOf(a, b));
  const L = dist(a, b);
  const w = textWidth(text, height);
  // position of `at` along the segment, clamped so the label stays over the segment
  const ux = L > 1e-12 ? { x: (b.x - a.x) / L, y: (b.y - a.y) / L } : { x: 1, y: 0 };
  let sAlong = (at.x - a.x) * ux.x + (at.y - a.y) * ux.y;
  if (L > w + 2 * s) sAlong = Math.max(w / 2 + s, Math.min(L - w / 2 - s, sAlong));
  else sAlong = L / 2;
  const foot = add(a, mul(ux, sAlong));
  const p = add(foot, mul(upOf(rot), TAG_OFFSET * s));
  return { type: 'text', layer: 'LINE-TAGS', p, text, height, rot, align: 'center', valign: 'bottom', data: { tagOf: pipeId } };
}

export function labelsOf(doc: Drawing, pipeId: string): TextEnt[] {
  const res: TextEnt[] = [];
  for (const e of doc.entities.values()) if (e.type === 'text' && e.data?.tagOf === pipeId) res.push(e);
  return res;
}

interface LineDlgResult {
  size: string;
  service: string;
  seq: string;
  spec: string;
  insulation: string;
}

function datalist(id: string, values: (string | [string, string])[]): HTMLDataListElement {
  return h('datalist', { id }, values.map((v) => (Array.isArray(v) ? h('option', { value: v[0] }, v[1]) : h('option', { value: v }))));
}

async function lineNumberDialog(doc: Drawing, init: LineDlgResult, isNew: boolean): Promise<LineDlgResult | null> {
  const specs = new Set<string>();
  for (const e of doc.entities.values()) if (e.data?.spec) specs.add(e.data.spec);
  const uid = Math.random().toString(36).slice(2, 7);
  const mk = (key: keyof LineDlgResult, label: string, list?: HTMLDataListElement, ph = '') => {
    const inp = h('input', { type: 'text', value: init[key], placeholder: ph, 'data-k': key, list: list ? list.id : undefined, spellcheck: false, autocomplete: 'off' });
    return { key, inp, el: h('label', null, label, inp, list ?? null) };
  };
  const fields = [
    mk('size', 'Size', datalist('pids-sz-' + uid, SIZES), '2"'),
    mk('service', 'Service', datalist('pids-sv-' + uid, SERVICES), 'P'),
    mk('seq', 'Sequence no.', undefined, '1001'),
    mk('spec', 'Pipe spec / class', datalist('pids-sp-' + uid, [...specs]), 'A1A'),
    mk('insulation', 'Insulation (optional)', datalist('pids-in-' + uid, INSULATION), ''),
  ];
  const preview = h('div', { class: 'pids-ln-preview' });
  const read = (): LineDlgResult => Object.fromEntries(fields.map((f) => [f.key, f.inp.value.trim()])) as unknown as LineDlgResult;
  const upd = () => (preview.textContent = composeLineNumber(read()) || '—');
  fields.forEach((f) => f.inp.addEventListener('input', upd));
  upd();
  const content = h(
    'div',
    { class: 'pids-ln' },
    fields.map((f) => f.el),
    preview,
    h('div', { class: 'pids-ln-note' }, isNew ? 'The sequence number auto-increments for the next line.' : 'Editing an existing line number; its label will be updated.'),
  );
  setTimeout(() => (fields.find((f) => !f.inp.value) ?? fields[0]).inp.focus(), 20);
  const r = await openDialog({
    title: isNew ? 'Line Number' : 'Edit Line Number',
    content,
    width: 460,
    buttons: [
      { label: 'Cancel', value: 'cancel' },
      { label: 'OK', value: 'ok', primary: true },
    ],
  });
  if (r !== 'ok') return null;
  return read();
}

async function runLineTag(ctx: CommandContext) {
  const doc = ctx.doc;
  const r = await ctx.getEntity({ prompt: 'Select pipe to tag', filter: (e) => isLinear(e) && !(e.type === 'polyline' && e.cloud) });
  if (r.kind !== 'entity') return;
  const pipe = r.entity as LinearEnt;
  const d = pipe.data ?? {};
  const existing = labelsOf(doc, pipe.id);
  const isNew = !d.lineNumber;
  const nextSeq = doc.peekTag(LINE_COUNTER, 1001);
  const init: LineDlgResult = {
    size: d.size ?? '',
    service: d.service ?? '',
    seq: d.seq ?? (isNew ? String(nextSeq) : ''),
    spec: d.spec ?? '',
    insulation: d.insulation ?? '',
  };
  const res = await lineNumberDialog(doc, init, isNew);
  if (!res) return ctx.print('*Cancel*');
  const lineNumber = composeLineNumber(res);
  if (!lineNumber) return ctx.print('Empty line number — nothing changed.');

  // label position
  const path = pathOf(pipe);
  let at = r.p;
  let segA: Vec2 | null = null;
  let segB: Vec2 | null = null;
  const near0 = nearestStraightSeg(path, r.p);
  if (near0) {
    segA = near0.a;
    segB = near0.b;
    at = lerp(near0.a, near0.b, near0.t);
  }
  if (!existing.length && segA && segB) {
    const pr = await ctx.getPoint({
      prompt: 'Specify label position along the pipe <at pick point>',
      allowEnter: true,
      noSnap: true,
      preview: (p) => {
        const n = nearestStraightSeg(path, p);
        if (!n) return [];
        return [{ ...makeLineLabel(doc, n.a, n.b, lerp(n.a, n.b, n.t), lineNumber, pipe.id), id: '_pids_lbl' } as Entity];
      },
    });
    if (pr.kind === 'point') {
      const n = nearestStraightSeg(path, pr.p);
      if (n) {
        segA = n.a;
        segB = n.b;
        at = lerp(n.a, n.b, n.t);
      }
    }
  }
  doc.tx('Line tag', () => {
    const data: Record<string, string> = { ...(pipe.data ?? {}), lineNumber };
    for (const k of ['size', 'service', 'seq', 'spec', 'insulation'] as const) {
      if (res[k]) data[k] = res[k];
      else delete data[k];
    }
    doc.update({ ...(doc.get(pipe.id) as Entity), data } as Entity);
    const seqNum = parseInt(res.seq, 10);
    if (Number.isFinite(seqNum) && String(seqNum) === res.seq && seqNum >= doc.peekTag(LINE_COUNTER, 1001)) {
      doc.setSettings({ tagCounters: { ...(doc.settings.tagCounters ?? {}), [LINE_COUNTER]: seqNum + 1 } });
    }
    ensureLayer(doc, 'LINE-TAGS');
    if (existing.length) {
      for (const t of existing) doc.update({ ...t, text: lineNumber });
    } else if (segA && segB) {
      doc.add(makeLineLabel(doc, segA, segB, at, lineNumber, pipe.id));
    }
  });
  ctx.app.message(`Line ${lineNumber} ${isNew ? 'tagged' : 'updated'}.`, 'info');
}

/** Refresh line-tag labels (text and position) from their pipes. */
export function updateLineTags(app: App): { updated: number; relinked: number; orphans: TextEnt[]; unlabeled: number } {
  const doc = app.doc;
  const s = sym(doc);
  const off = TAG_OFFSET * s;
  const labels = [...doc.entities.values()].filter((e): e is TextEnt => e.type === 'text' && !!e.data?.tagOf);
  let updated = 0;
  let relinked = 0;
  const orphans: TextEnt[] = [];
  // pipes by line number (a numbered line is often several pieces after inline breaks)
  const byNumber = new Map<string, LinearEnt[]>();
  for (const e of doc.entities.values()) {
    if (!isLinear(e) || !e.data?.lineNumber) continue;
    const l = byNumber.get(e.data.lineNumber);
    if (l) l.push(e);
    else byNumber.set(e.data.lineNumber, [e]);
  }
  const nearestOf = (list: LinearEnt[], anchor: Vec2, maxD: number) => {
    let best: { e: LinearEnt; d: number } | null = null;
    for (const e of list) {
      const n = nearestStraightSeg(pathOf(e), anchor);
      if (n && n.d < maxD && (!best || n.d < best.d)) best = { e, d: n.d };
    }
    return best;
  };
  doc.tx('Update line tags', () => {
    for (const lbl of labels) {
      let pipe = doc.get(lbl.data!.tagOf);
      const anchor = add(lbl.p, mul(upOf(lbl.rot), -off));
      if (!pipe || !isLinear(pipe)) {
        // try to re-link to a nearby pipe carrying the same line number
        const best = nearestOf(byNumber.get(lbl.text) ?? [], anchor, 15 * s);
        if (!best) {
          orphans.push(lbl);
          continue;
        }
        pipe = best.e;
        relinked++;
      } else if (pipe.data?.lineNumber) {
        // the line was split: stay on the piece of the same line that is nearest to the label
        const own = nearestStraightSeg(pathOf(pipe), anchor);
        const best = nearestOf(byNumber.get(pipe.data.lineNumber) ?? [], anchor, own ? own.d - 1e-9 : Infinity);
        if (best && best.e.id !== pipe.id) {
          pipe = best.e;
          relinked++;
        }
      }
      const p = pathOf(pipe as LinearEnt);
      const n = nearestStraightSeg(p, anchor);
      const text = (pipe.data?.lineNumber ?? '').trim() || lbl.text;
      let next: TextEnt = { ...lbl, text, data: { ...lbl.data, tagOf: pipe.id } };
      if (n) {
        const rot = readableAngle(angleOf(n.a, n.b));
        const moved = n.d > 0.25 * s || Math.abs(Math.sin(rot - lbl.rot)) > 1e-6 || Math.cos(rot - lbl.rot) < 0;
        if (moved) {
          const foot = lerp(n.a, n.b, n.t);
          next = { ...next, ...makeLineLabel(doc, n.a, n.b, foot, text, pipe.id), id: lbl.id, z: lbl.z, layer: lbl.layer, height: lbl.height };
          // keep the user's along-line position when the label merely needs re-aligning
        }
      }
      if (JSON.stringify(next) !== JSON.stringify(lbl)) {
        doc.update(next);
        updated++;
      }
    }
  });
  // pipes with line numbers but no label on any piece of that line
  const labelled = new Set<string>();
  for (const e of doc.entities.values()) if (e.type === 'text' && e.data?.tagOf) labelled.add(e.text);
  const lines = new Set<string>();
  for (const e of doc.entities.values()) if (isLinear(e) && isPipeEnt(e) && e.data?.lineNumber && !labelled.has(e.data.lineNumber)) lines.add(e.data.lineNumber);
  return { updated, relinked, orphans, unlabeled: lines.size };
}

export function registerLineTag(app: App) {
  app.register({
    name: 'LINETAG',
    aliases: ['LTAG', 'LINENUMBER', 'LNUM'],
    label: 'Line Number',
    icon: SMART_ICONS.lineTag,
    description: 'Pick a pipe and assign a line number (size-service-sequence-spec-insulation). Stores the data on the pipe and places a label on LINE-TAGS.',
    run: runLineTag,
  });
  app.register({
    name: 'LINETAGUPDATE',
    aliases: ['LTAGUPDATE', 'LTU'],
    label: 'Update Line Tags',
    icon: SMART_ICONS.lineTagUpd,
    description: 'Refresh line-number labels from their pipes (text, position and angle) after edits.',
    run: async (ctx) => {
      const r = updateLineTags(ctx.app);
      const parts = [`${r.updated} label(s) updated`];
      if (r.relinked) parts.push(`${r.relinked} re-linked`);
      if (r.unlabeled) parts.push(`${r.unlabeled} numbered line(s) have no label`);
      if (r.orphans.length) parts.push(`${r.orphans.length} orphan label(s) (pipe deleted)`);
      ctx.app.message(parts.join(', ') + '.', 'info');
      if (r.orphans.length) {
        const kw = await ctx.getKeyword(`Erase ${r.orphans.length} orphan label(s)?`, ['Yes', 'No'], 'No');
        if (kw === 'Yes') ctx.doc.tx('Erase orphan labels', () => r.orphans.forEach((o) => ctx.doc.remove(o.id)));
      }
    },
  });
}
