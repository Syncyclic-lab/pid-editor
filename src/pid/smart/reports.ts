// Reports (equipment list, instrument index, valve list, line list) with CSV export,
// and PIDCHECK (connectivity / tagging sanity checks).

import type { App } from '../../app/app';
import type { Drawing } from '../../core/document';
import { type BBox, type Vec2, bboxExpand, bboxIsEmpty, dist } from '../../core/geom';
import type { Entity, InsertEnt, PidKind } from '../../core/types';
import { primsDistance } from '../../render/scene';
import {
  attribValue,
  blockOf,
  fmtNum,
  gapPointsOf,
  isFlowLine,
  isNonPipeLayer,
  isPipeEnt,
  isSignalEnt,
  linearNear,
  pidKindOf,
  portsOf,
  readTag,
  sym,
} from './common';
import { toCSV } from './data';
import { type LinearEnt, isLinear, pathLength, pathOf } from './geo';
import { SMART_ICONS } from './icons';
import { endsNear, pipeThrough, pipesAtInsert } from './inline';
import { downloadText, isPaletteOpen, showPalette, type PaletteRow } from './palette';
import { tagProblems } from './tagging';

// ------------------------------------------------------------------ reports

export type ReportId = 'equipment' | 'instruments' | 'valves' | 'lines';

export interface Report {
  id: ReportId;
  title: string;
  file: string;
  columns: string[];
  rows: { cells: string[]; id?: string; box?: BBox }[];
  note?: string;
}

const DESC_KEYS = ['DESC', 'DESCRIPTION', 'SERVICE', 'NAME', 'TITLE'];
const SIZE_KEYS = ['SIZE', 'LINE_SIZE', 'DN', 'NPS'];

function insertsOfKind(doc: Drawing, kinds: PidKind[]): InsertEnt[] {
  const out: InsertEnt[] = [];
  for (const e of doc.entities.values()) {
    if (e.type !== 'insert') continue;
    const k = pidKindOf(doc, e);
    if (k && kinds.includes(k)) out.push(e);
  }
  return out;
}

/** Sort key: tag (natural order), untagged last, then position (top-left first). */
function byTag(doc: Drawing) {
  return (a: InsertEnt, b: InsertEnt) => {
    const ta = readTag(doc, a);
    const tb = readTag(doc, b);
    if (ta.assigned !== tb.assigned) return ta.assigned ? -1 : 1;
    return ta.full.localeCompare(tb.full, undefined, { numeric: true }) || b.p.y - a.p.y || a.p.x - b.p.x;
  };
}

function typeOf(doc: Drawing, e: InsertEnt): string {
  const def = blockOf(doc, e);
  return def?.description || e.block.replace(/^PID_(VALVE|INST|EQ|EQUIP|PIPE)?_?/i, '').replace(/_/g, ' ');
}

/** Data from the pipe the symbol sits on (line number, size, spec, service). */
function lineDataAt(app: App, e: InsertEnt): { lineNumber: string; size: string; spec: string; service: string } {
  const pipes = pipesAtInsert(app, e, (p) => isPipeEnt(p));
  const withData = pipes.find((p) => p.data?.lineNumber) ?? pipes.find((p) => p.data?.size || p.data?.service) ?? pipes[0];
  const d = withData?.data ?? {};
  return { lineNumber: d.lineNumber ?? '', size: d.size ?? '', spec: d.spec ?? '', service: d.service ?? '' };
}

function otherAttribs(e: InsertEnt, skip: string[]): string {
  const s = new Set(skip.map((x) => x.toUpperCase()));
  return e.attribs
    .filter((a) => !s.has(a.tag.toUpperCase()) && a.value.trim() && !a.invisible)
    .map((a) => `${a.tag}=${a.value.trim()}`)
    .join('; ');
}

export function equipmentList(app: App): Report {
  const doc = app.doc;
  const ents = insertsOfKind(doc, ['equipment', 'pump']).sort(byTag(doc));
  return {
    id: 'equipment',
    title: 'Equipment List',
    file: 'equipment-list',
    columns: ['Tag', 'Description', 'Type', 'Other attributes'],
    rows: ents.map((e) => {
      const t = readTag(doc, e);
      return { id: e.id, cells: [t.full || '(untagged)', attribValue(e, DESC_KEYS), typeOf(doc, e), otherAttribs(e, ['TAG', ...DESC_KEYS])] };
    }),
  };
}

export function instrumentIndex(app: App): Report {
  const doc = app.doc;
  const ents = insertsOfKind(doc, ['instrument']).sort(byTag(doc));
  return {
    id: 'instruments',
    title: 'Instrument Index',
    file: 'instrument-index',
    columns: ['Tag', 'Function', 'Loop', 'Type', 'Line No.', 'Service'],
    rows: ents.map((e) => {
      const t = readTag(doc, e);
      const ld = lineDataAt(app, e);
      const loop = t.mode === 'loop' && t.loopAttr ? attribValue(e, [t.loopAttr]) : t.num !== null ? String(t.num) : '';
      return { id: e.id, cells: [t.full || '(untagged)', t.prefix, loop, typeOf(doc, e), ld.lineNumber, ld.service] };
    }),
  };
}

export function valveList(app: App): Report {
  const doc = app.doc;
  const ents = insertsOfKind(doc, ['valve']).sort(byTag(doc));
  return {
    id: 'valves',
    title: 'Valve List',
    file: 'valve-list',
    columns: ['Tag', 'Type', 'Size', 'Line No.', 'Spec', 'Service'],
    rows: ents.map((e) => {
      const t = readTag(doc, e);
      const ld = lineDataAt(app, e);
      return { id: e.id, cells: [t.full || '(untagged)', typeOf(doc, e), attribValue(e, SIZE_KEYS) || ld.size, ld.lineNumber, ld.spec, ld.service] };
    }),
  };
}

/** What a pipe end is connected to (equipment / instrument tag, other line number), if anything. */
function endpointLabel(app: App, p: Vec2, self: LinearEnt, sameLine: string): string | null {
  const doc = app.doc;
  const tol = Math.max(1.0 * sym(doc), 1e-6);
  const ids = app.scene.query(bboxExpand({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, tol));
  let inlineHit = false;
  let best: { label: string; rank: number } | null = null;
  for (const id of ids) {
    if (id === self.id) continue;
    const e = doc.get(id);
    if (!e) continue;
    if (e.type === 'insert') {
      const def = blockOf(doc, e);
      const near = portsOf(doc, e).some((q) => dist(q, p) <= tol) || primsDistance(app.scene.prims(e), p, tol) !== null;
      if (!near) continue;
      if (def?.pid?.inline) {
        inlineHit = true;
        continue;
      }
      const t = readTag(doc, e);
      const label = t.full || attribValue(e, DESC_KEYS) || def?.description || e.block;
      const k = pidKindOf(doc, e);
      const rank = k === 'equipment' || k === 'pump' ? 0 : k === 'instrument' ? 2 : 1;
      if (!best || rank < best.rank) best = { label, rank };
    } else if (isLinear(e) && isPipeEnt(e)) {
      if (primsDistance(app.scene.prims(e), p, tol) === null) continue;
      const ln = e.data?.lineNumber;
      if (ln === sameLine) {
        inlineHit = true;
        continue;
      }
      if (ln && (!best || best.rank > 3)) best = { label: ln, rank: 3 };
    }
  }
  if (best) return best.label;
  return inlineHit ? null : '';
}

export function lineList(app: App): Report {
  const doc = app.doc;
  const groups = new Map<string, LinearEnt[]>();
  let unnumbered = 0;
  for (const e of doc.entities.values()) {
    if (!isLinear(e) || !isPipeEnt(e)) continue;
    const ln = (e.data?.lineNumber ?? '').trim();
    if (!ln) {
      unnumbered++;
      continue;
    }
    const g = groups.get(ln);
    if (g) g.push(e);
    else groups.set(ln, [e]);
  }
  const rows: Report['rows'] = [];
  const keys = [...groups.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  for (const ln of keys) {
    const pipes = groups.get(ln)!;
    const pick = (k: string) => pipes.map((p) => (p.data?.[k] ?? '').trim()).find((v) => v) ?? '';
    let length = 0;
    const from = new Set<string>();
    const to = new Set<string>();
    for (const p of pipes) {
      const path = pathOf(p);
      length += pathLength(path);
      if (path.closed) continue;
      const a = endpointLabel(app, path.pts[0], p, ln);
      const b = endpointLabel(app, path.pts[path.pts.length - 1], p, ln);
      if (a) from.add(a);
      if (b) to.add(b);
    }
    // a label that is both a start and an end is ambiguous (drawn against the flow): keep it once
    for (const x of from) if (to.has(x) && from.size > 1) to.delete(x);
    rows.push({
      id: pipes[0].id,
      cells: [ln, pick('size'), pick('service'), pick('spec'), pick('insulation'), [...from].join(' / '), [...to].join(' / '), fmtNum(length, 1), String(pipes.length)],
    });
  }
  return {
    id: 'lines',
    title: 'Line List',
    file: 'line-list',
    columns: ['Line No.', 'Size', 'Service', 'Spec', 'Insulation', 'From', 'To', 'Length', 'Pieces'],
    rows,
    note: unnumbered ? `${unnumbered} pipe(s) without a line number (use LINETAG)` : undefined,
  };
}

const BUILDERS: Record<ReportId, (app: App) => Report> = {
  equipment: equipmentList,
  instruments: instrumentIndex,
  valves: valveList,
  lines: lineList,
};

export function reportCSV(r: Report): string {
  return toCSV(r.columns, r.rows.map((x) => x.cells));
}

let openReport: ReportId | null = null;

function showReport(app: App, id: ReportId) {
  const r = BUILDERS[id](app);
  openReport = id;
  const csvName = () => `${app.baseName()}-${r.file}.csv`;
  showPalette(app, {
    id: 'report',
    title: r.title,
    subtitle: `${r.rows.length} item(s)${r.note ? ' · ' + r.note : ''}`,
    width: id === 'lines' ? 640 : 560,
    sections: [{ columns: r.columns, rows: r.rows as PaletteRow[], empty: emptyText(id) }],
    actions: [
      { label: 'Download CSV', primary: true, onClick: () => downloadText(app, reportCSV(r), csvName()) },
      { label: 'Refresh', onClick: () => showReport(app, id) },
      ...(['equipment', 'instruments', 'valves', 'lines'] as ReportId[])
        .filter((x) => x !== id)
        .map((x) => ({ label: SHORT[x], title: `Show the ${SHORT[x].toLowerCase()} instead`, onClick: () => showReport(app, x) })),
    ],
    onClose: () => {
      openReport = null;
    },
  });
}

const SHORT: Record<ReportId, string> = { equipment: 'Equipment', instruments: 'Instruments', valves: 'Valves', lines: 'Lines' };

function emptyText(id: ReportId): string {
  switch (id) {
    case 'equipment':
      return 'No equipment symbols in the drawing.';
    case 'instruments':
      return 'No instrument symbols in the drawing.';
    case 'valves':
      return 'No valve symbols in the drawing.';
    case 'lines':
      return 'No pipes with line numbers yet. Use LINETAG to number lines.';
  }
}

// ------------------------------------------------------------------ PIDCHECK

export type Severity = 'error' | 'warn' | 'info';

export interface Issue {
  sev: Severity;
  kind: string;
  text: string;
  id?: string;
  box?: BBox;
}

/** Is a pipe end at p connected to something other than the pipe itself? */
function endConnected(app: App, e: LinearEnt, p: Vec2, tol: number): boolean {
  const doc = app.doc;
  const path = pathOf(e);
  // closed by its own other end
  if (!path.closed && dist(path.pts[0], path.pts[path.pts.length - 1]) <= tol) return true;
  const ids = app.scene.query(bboxExpand({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, tol));
  for (const id of ids) {
    if (id === e.id) continue;
    const o = doc.get(id);
    if (!o) continue;
    if (o.type === 'text' || o.type === 'mtext' || o.type === 'dimension' || o.type === 'image') continue;
    if (o.type === 'polyline' && o.cloud) continue;
    if (o.layer === 'REVISION' || o.layer === 'LINE-TAGS') continue;
    if (o.type === 'insert') {
      if (portsOf(doc, o).some((q) => dist(q, p) <= tol)) return true;
      const g = gapPointsOf(doc, o);
      if (g && blockOf(doc, o)?.pid?.inline && (dist(g[0], p) <= tol || dist(g[1], p) <= tol)) return true;
    }
    if (primsDistance(app.scene.prims(o), p, tol) !== null) return true;
  }
  return false;
}

export function runChecks(app: App): Issue[] {
  const doc = app.doc;
  const s = sym(doc);
  const tol = Math.max(0.5 * s, 1e-6);
  const issues: Issue[] = [];
  const ptBox = (p: Vec2): BBox => bboxExpand({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, 2 * s);

  // 1. dangling ends of pipes and signal lines
  for (const e of doc.entities.values()) {
    if (!isLinear(e) || !isFlowLine(e) || isNonPipeLayer(e.layer)) continue;
    const path = pathOf(e);
    if (path.closed || path.pts.length < 2) continue;
    const name = e.data?.lineNumber ? `line ${e.data.lineNumber}` : isSignalEnt(e) ? 'signal line' : 'pipe';
    const ends: [Vec2, string][] = [
      [path.pts[0], 'start'],
      [path.pts[path.pts.length - 1], 'end'],
    ];
    for (const [p, which] of ends) {
      if (!endConnected(app, e, p, tol)) issues.push({ sev: 'warn', kind: 'Dangling end', text: `Unconnected ${which} of ${name}`, id: undefined, box: ptBox(p) });
    }
  }

  // 2. inline symbols not on a pipe / not breaking it
  for (const e of doc.entities.values()) {
    if (e.type !== 'insert') continue;
    const def = blockOf(doc, e);
    if (!def?.pid?.inline) continue;
    const label = readTag(doc, e).full || def.description || e.block;
    const g = gapPointsOf(doc, e, def);
    const filter = (x: Entity) => isFlowLine(x) || isPipeEnt(x);
    const thru = pipeThrough(app, e, (x) => isLinear(x) && filter(x));
    if (thru) {
      issues.push({ sev: 'warn', kind: 'Not broken', text: `${label}: pipe runs through the symbol (use BREAKATSYMBOL)`, id: e.id });
      continue;
    }
    if (!g) continue;
    const ex = new Set([e.id]);
    const side = g.map((p) => endsNear(app, p, Math.max(1.0 * s, tol), ex).some((r) => filter(r.e)));
    if (!side[0] && !side[1]) issues.push({ sev: 'warn', kind: 'Off pipe', text: `${label}: inline symbol is not on a pipe`, id: e.id });
    else if (!side[0] || !side[1]) issues.push({ sev: 'info', kind: 'One side', text: `${label}: connected on one side only`, id: e.id });
  }

  // 3. stacked duplicate symbols
  const cell = Math.max(0.25 * s, 1e-6);
  const seen = new Map<string, InsertEnt>();
  for (const e of doc.entities.values()) {
    if (e.type !== 'insert') continue;
    const key = `${e.block}|${Math.round(e.p.x / cell)}|${Math.round(e.p.y / cell)}|${Math.round((((e.rot % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) * 100)}`;
    const prev = seen.get(key);
    if (prev) {
      const label = readTag(doc, e).full || blockOf(doc, e)?.description || e.block;
      issues.push({ sev: 'error', kind: 'Duplicate', text: `${label}: duplicate symbol stacked on another`, id: e.id });
    } else seen.set(key, e);
  }

  // 4. tags: duplicates and missing tags
  const { duplicates, untagged } = tagProblems(doc);
  for (const [tag, ents] of duplicates) for (const e of ents) issues.push({ sev: 'error', kind: 'Duplicate tag', text: `Tag ${tag} used ${ents.length}×`, id: e.id });
  for (const e of untagged) {
    const k = pidKindOf(doc, e);
    if (k === 'valve' || k === 'instrument' || k === 'equipment' || k === 'pump') {
      const t = readTag(doc, e);
      issues.push({ sev: 'warn', kind: 'Missing tag', text: `${blockOf(doc, e)?.description || e.block}${t.full ? ` (${t.full})` : ''} has no tag number`, id: e.id });
    }
  }

  // 5. process pipes without a line number
  for (const e of doc.entities.values()) {
    if (!isLinear(e) || !isPipeEnt(e) || e.data?.lineNumber) continue;
    if (!['PROCESS', 'PROCESS-MINOR', 'UTILITY'].includes(e.layer)) continue;
    issues.push({ sev: 'info', kind: 'No line no.', text: 'Pipe has no line number (LINETAG)', id: e.id });
  }

  const order: Record<Severity, number> = { error: 0, warn: 1, info: 2 };
  return issues.sort((a, b) => order[a.sev] - order[b.sev]);
}

const SEV_LABEL: Record<Severity, string> = { error: 'Error', warn: 'Warning', info: 'Info' };

function showChecks(app: App): Issue[] {
  const issues = runChecks(app);
  const n = (s: Severity) => issues.filter((i) => i.sev === s).length;
  const rows: PaletteRow[] = issues.map((i) => ({ cells: [SEV_LABEL[i.sev], i.kind, i.text], id: i.id, box: i.box, cls: 'sev-' + i.sev }));
  showPalette(app, {
    id: 'pidcheck',
    title: 'P&ID Check',
    subtitle: issues.length ? `${n('error')} error(s), ${n('warn')} warning(s), ${n('info')} note(s)` : 'No problems found',
    width: 560,
    sections: [{ columns: ['Severity', 'Check', 'Issue'], rows, empty: 'No problems found. Pipes are connected, inline symbols are on pipes and tags are unique.' }],
    actions: [
      { label: 'Re-check', primary: true, onClick: () => showChecks(app) },
      {
        label: 'CSV',
        onClick: () =>
          downloadText(
            app,
            toCSV(
              ['Severity', 'Check', 'Issue', 'X', 'Y', 'Id'],
              issues.map((i) => {
                const b = i.id ? app.scene.bbox(app.doc.get(i.id)!) : i.box;
                const c = b && !bboxIsEmpty(b) ? [fmtNum((b.minX + b.maxX) / 2, 2), fmtNum((b.minY + b.maxY) / 2, 2)] : ['', ''];
                return [SEV_LABEL[i.sev], i.kind, i.text, ...c, i.id ?? ''];
              }),
            ),
            `${app.baseName()}-pid-check.csv`,
          ),
      },
    ],
  });
  return issues;
}

// ------------------------------------------------------------------ register

export function registerReports(app: App) {
  const defs: { name: string; aliases: string[]; id: ReportId; label: string; icon: string; desc: string }[] = [
    { name: 'EQUIPLIST', aliases: ['EQLIST', 'EQL'], id: 'equipment', label: 'Equipment List', icon: SMART_ICONS.equipList, desc: 'Equipment list (tags, descriptions, types) with CSV download.' },
    { name: 'INSTINDEX', aliases: ['INSTLIST', 'IIX'], id: 'instruments', label: 'Instrument Index', icon: SMART_ICONS.instIndex, desc: 'Instrument index (tag, function, loop, type, line) with CSV download.' },
    { name: 'VALVELIST', aliases: ['VLIST', 'VALVES'], id: 'valves', label: 'Valve List', icon: SMART_ICONS.valveList, desc: 'Valve list (tag, type, size / line / spec from the pipe) with CSV download.' },
    { name: 'LINELIST', aliases: ['LLIST', 'LINELST'], id: 'lines', label: 'Line List', icon: SMART_ICONS.lineList, desc: 'Line list (line number, size, service, spec, from / to, length) with CSV download.' },
  ];
  for (const d of defs) {
    app.register({ name: d.name, aliases: d.aliases, label: d.label, icon: d.icon, description: d.desc, run: (ctx) => showReport(ctx.app, d.id) });
    app.registerExporter({
      id: 'csv-' + d.id,
      label: `${d.label} (CSV)`,
      ext: '.csv',
      export: async (a) => new Blob(['﻿' + reportCSV(BUILDERS[d.id](a))], { type: 'text/csv;charset=utf-8' }),
    });
  }

  app.register({
    name: 'PIDREPORTS',
    aliases: ['REPORTS', 'PIDREP'],
    label: 'Reports',
    icon: SMART_ICONS.reports,
    description: 'Open a P&ID report: equipment list, instrument index, valve list or line list.',
    run: async (ctx) => {
      const kw = await ctx.getKeyword('Report', ['Equipment', 'Instruments', 'Valves', 'Lines'], 'Lines');
      const map: Record<string, ReportId> = { Equipment: 'equipment', Instruments: 'instruments', Valves: 'valves', Lines: 'lines' };
      showReport(ctx.app, map[kw] ?? 'lines');
    },
  });

  app.register({
    name: 'PIDCHECK',
    aliases: ['PCHECK', 'PIDAUDIT', 'CHECKPID'],
    label: 'P&ID Check',
    icon: SMART_ICONS.pidCheck,
    description: 'Check the drawing: dangling pipe ends, inline symbols not on a pipe, stacked duplicate symbols, duplicate / missing tags, pipes without line numbers.',
    run: (ctx) => {
      const issues = showChecks(ctx.app);
      ctx.print(issues.length ? `P&ID check: ${issues.length} issue(s) — see the results palette.` : 'P&ID check: no problems found.');
    },
  });

  // keep an open report up to date while editing
  let t = 0;
  app.doc.on('change', () => {
    if (!openReport || !isPaletteOpen('report')) return;
    clearTimeout(t);
    t = window.setTimeout(() => {
      if (openReport && isPaletteOpen('report')) showReport(app, openReport);
    }, 500);
  });
}
