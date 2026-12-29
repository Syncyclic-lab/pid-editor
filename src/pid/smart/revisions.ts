// Revisions and change tracking: REVMARK, REVSET, REVLIST, BASELINE, CHANGES, AUTOCLOUD.

import type { App } from '../../app/app';
import type { Drawing } from '../../core/document';
import { entityLabel } from '../../core/entity-utils';
import { type BBox, type Vec2, bboxContains, bboxEmpty, bboxExpand, bboxIntersects, bboxIsEmpty, bboxUnion } from '../../core/geom';
import type { BlockDef, DrawingJSON, Entity, NewEntity } from '../../core/types';
import { isWorkMark } from '../../pha/context';
import { drawPrims } from '../../render/canvas-draw';
import { type Prim, flattenRoot, primsBBox } from '../../render/flatten';
import { openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { ensureLayer, fmtNum, isRevisionDelta, readTag, sym, today } from './common';
import { type Diff, diffSnapshot, entityHash, nextRevision, toCSV } from './data';
import { cloudPath, clusterBoxes } from './geo';
import { SMART_ICONS } from './icons';
import { closePalette, downloadText, isPaletteOpen, showPalette, type PaletteRow } from './palette';

export const DELTA_BLOCK = 'PID_REV_DELTA';
export const FALLBACK_DELTA = 'PIDS_REVDELTA';
export const BASELINE_ASSET = 'pid-smart:baseline';
const REVLOG_PROP = 'pid.revlog';

/** Scallop chord (plotted mm), margin around changed objects, cluster distance. */
const CLOUD_ARC = 7;
const CLOUD_MARGIN = 3;
const CLUSTER_GAP = 12;

// ---------------------------------------------------------------- deltas

function fallbackDeltaDef(): BlockDef {
  return {
    name: FALLBACK_DELTA,
    base: { x: 0, y: 0 },
    description: 'Revision delta (triangle with revision number)',
    category: 'Annotation',
    entities: [{ id: 'T', type: 'polyline', layer: '0', closed: true, pts: [{ x: -4.5, y: -2.6 }, { x: 4.5, y: -2.6 }, { x: 0, y: 5.2 }] }],
    attdefs: [{ tag: 'REV', prompt: 'Revision', value: '1', p: { x: 0, y: -0.75 }, height: 2.6, rot: 0, align: 'center', valign: 'middle' }],
    pid: { kind: 'annotation' },
  };
}

export function deltaBlockName(doc: Drawing): string {
  return doc.blocks.has(DELTA_BLOCK) ? DELTA_BLOCK : FALLBACK_DELTA;
}

/** Make sure a delta block exists (inside a transaction). */
export function ensureDeltaBlock(doc: Drawing) {
  if (!doc.blocks.has(DELTA_BLOCK) && !doc.blocks.has(FALLBACK_DELTA)) doc.setBlock(fallbackDeltaDef());
}

export function makeDelta(doc: Drawing, p: Vec2, rev: string): NewEntity {
  const name = deltaBlockName(doc);
  const def = doc.blocks.get(name) ?? fallbackDeltaDef();
  const s = sym(doc);
  const attribs = def.attdefs
    .filter((a) => !a.constant)
    .map((a) => ({ tag: a.tag, value: /^REV/i.test(a.tag) ? rev : a.value, p: { ...a.p }, height: a.height, rot: a.rot, align: a.align, valign: a.valign, invisible: a.invisible }));
  if (!attribs.some((a) => /^REV/i.test(a.tag))) attribs.push({ tag: 'REV', value: rev, p: { x: 0, y: -0.75 }, height: 2.6, rot: 0, align: 'center', valign: 'middle', invisible: undefined });
  return { type: 'insert', layer: 'REVISION', block: name, p: { ...p }, sx: s, sy: s, rot: 0, attribs, data: { rev } };
}

export function makeCloud(doc: Drawing, box: BBox, rev: string): NewEntity {
  const s = sym(doc);
  const path = cloudPath(box, CLOUD_ARC * s, 0.5);
  return { type: 'polyline', layer: 'REVISION', pts: path.pts, bulges: path.bulges, closed: true, cloud: true, data: { rev } };
}

function deltaSpot(doc: Drawing, box: BBox): Vec2 {
  const s = sym(doc);
  return { x: box.maxX + 6 * s, y: box.maxY + 5 * s };
}

export function isRevisionMark(e: Entity): boolean {
  return (e.type === 'polyline' && !!e.cloud) || isRevisionDelta(e);
}

// ------------------------------------------------------------ revision log

export interface RevLogEntry {
  rev: string;
  date: string;
  desc: string;
  by: string;
}

export function readRevLog(doc: Drawing): RevLogEntry[] {
  try {
    const raw = doc.info.props?.[REVLOG_PROP];
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function writeRevLog(doc: Drawing, log: RevLogEntry[]) {
  doc.setInfo({ props: { ...(doc.info.props ?? {}), [REVLOG_PROP]: JSON.stringify(log) } });
}

function upsertRev(doc: Drawing, entry: Partial<RevLogEntry> & { rev: string }) {
  const log = readRevLog(doc);
  const i = log.findIndex((l) => l.rev === entry.rev);
  const cur = i >= 0 ? log[i] : { rev: entry.rev, date: today(), desc: '', by: '' };
  const next = { ...cur, ...Object.fromEntries(Object.entries(entry).filter(([, v]) => v !== undefined)) } as RevLogEntry;
  if (i >= 0) log[i] = next;
  else log.push(next);
  writeRevLog(doc, log);
}

// ---------------------------------------------------------------- baseline

export interface Baseline {
  v: 1;
  time: number;
  rev: string;
  count: number;
  hashes: Record<string, string>;
  ents: Record<string, Entity>;
}

let blCache: { raw: string; b: Baseline } | null = null;

export function readBaseline(doc: Drawing): Baseline | null {
  const raw = doc.assets.get(BASELINE_ASSET);
  if (!raw) return null;
  if (blCache && blCache.raw === raw) return blCache.b;
  try {
    const i = raw.indexOf(',');
    const b = JSON.parse(raw.slice(i + 1)) as Baseline;
    if (!b || !b.hashes) return null;
    blCache = { raw, b };
    return b;
  } catch {
    return null;
  }
}

/**
 * The baseline of a drawing whose loose strokes were put together on opening (`before` -> `after`): an object made
 * of strokes that had not changed since the baseline is no change either. `sources` names an entity's strokes.
 */
export function rebaseline(before: DrawingJSON, after: DrawingJSON, sources: (e: Entity) => string[]): DrawingJSON {
  const raw = before.assets?.[BASELINE_ASSET];
  if (!raw || before === after) return after;
  const b = JSON.parse(raw.slice(raw.indexOf(',') + 1)) as Baseline;
  if (!b?.hashes) return after;
  const old = new Map(before.entities.map((e) => [e.id, e]));
  const same = (id: string) => old.has(id) && b.hashes[id] === entityHash(old.get(id)!);
  const gone = new Set<string>();
  const hashes = { ...b.hashes };
  const ents = { ...b.ents };
  for (const e of after.entities) {
    if (old.has(e.id)) continue;
    const src = sources(e);
    if (!src.length || !src.every(same)) continue;
    hashes[e.id] = entityHash(e);
    ents[e.id] = e;
    src.forEach((id) => gone.add(id));
  }
  for (const id of gone) {
    delete hashes[id];
    delete ents[id];
  }
  return { ...after, assets: { ...after.assets, [BASELINE_ASSET]: 'data:application/json,' + JSON.stringify({ ...b, count: Object.keys(hashes).length, hashes, ents }) } };
}

/** The baseline with objects that were on the page all along, but not in the drawing. */
export function baselineWith(json: DrawingJSON, added: Entity[]): DrawingJSON {
  const raw = json.assets?.[BASELINE_ASSET];
  if (!raw || !added.length) return json;
  const b = JSON.parse(raw.slice(raw.indexOf(',') + 1)) as Baseline;
  if (!b?.hashes) return json;
  for (const e of added) {
    b.hashes[e.id] = entityHash(e);
    b.ents[e.id] = e;
  }
  b.count = Object.keys(b.hashes).length;
  return { ...json, assets: { ...json.assets, [BASELINE_ASSET]: 'data:application/json,' + JSON.stringify(b) } };
}

/** Snapshot the drawing as the change-tracking baseline (inside a transaction). */
export function captureBaseline(doc: Drawing): Baseline {
  const hashes: Record<string, string> = {};
  const ents: Record<string, Entity> = {};
  for (const e of doc.entities.values()) {
    hashes[e.id] = entityHash(e);
    ents[e.id] = e;
  }
  const b: Baseline = { v: 1, time: Date.now(), rev: doc.settings.revision ?? '', count: doc.entities.size, hashes, ents };
  doc.setAsset(BASELINE_ASSET, 'data:application/json,' + JSON.stringify(b));
  return b;
}

const trackable = (e: Entity) => !isRevisionMark(e) && !isWorkMark(e) && e.layer !== 'REVISION';

export function computeChanges(doc: Drawing, b: Baseline): Diff {
  const d = diffSnapshot(b, doc.entities.values(), trackable);
  d.deleted = d.deleted.filter((id) => {
    const g = b.ents[id];
    return !g || trackable(g);
  });
  return d;
}

// ------------------------------------------------------------- change view

const COLORS = { added: '#2ecc71', modified: '#ffb000', deleted: '#ff4d4d' };

interface ChangeView {
  on: boolean;
  diff: Diff | null;
  ghostPrims: Map<string, Prim[]>;
  timer: number;
}

const view: ChangeView = { on: false, diff: null, ghostPrims: new Map(), timer: 0 };

function ghostPrims(doc: Drawing, b: Baseline, id: string): Prim[] {
  let p = view.ghostPrims.get(id);
  if (!p) {
    const g = b.ents[id];
    try {
      p = g ? flattenRoot(doc, g) : [];
    } catch {
      p = [];
    }
    view.ghostPrims.set(id, p);
  }
  return p;
}

function describe(doc: Drawing, e: Entity): string {
  if (e.type === 'insert') return readTag(doc, e).full || doc.blocks.get(e.block)?.description || e.block;
  if (e.type === 'text' || e.type === 'mtext') return e.text.replace(/\n/g, ' ').slice(0, 48);
  if (e.data?.lineNumber) return e.data.lineNumber;
  return '';
}

function refreshDiff(app: App) {
  const b = readBaseline(app.doc);
  if (!b) {
    view.diff = null;
    return;
  }
  view.diff = computeChanges(app.doc, b);
}

/** Boxes of every change (current geometry and baseline ghost geometry). */
export function changeBoxes(app: App, b: Baseline, d: Diff): BBox[] {
  const boxes: BBox[] = [];
  for (const id of [...d.added, ...d.modified]) {
    const e = app.doc.get(id);
    if (e) {
      const bb = app.scene.bbox(e);
      if (!bboxIsEmpty(bb)) boxes.push(bb);
    }
  }
  for (const id of [...d.modified, ...d.deleted]) {
    const pb = primsBBox(ghostPrims(app.doc, b, id));
    if (!bboxIsEmpty(pb)) boxes.push(pb);
  }
  return boxes;
}

function showChangesPalette(app: App) {
  const doc = app.doc;
  const b = readBaseline(doc);
  if (!b) return;
  refreshDiff(app);
  const d = view.diff!;
  const rows: PaletteRow[] = [];
  for (const id of d.added) {
    const e = doc.get(id);
    if (e) rows.push({ cells: ['Added', entityLabel(e), e.layer, describe(doc, e)], id, cls: 'chg-added' });
  }
  for (const id of d.modified) {
    const e = doc.get(id);
    if (e) rows.push({ cells: ['Modified', entityLabel(e), e.layer, describe(doc, e)], id, cls: 'chg-modified' });
  }
  for (const id of d.deleted) {
    const g = b.ents[id];
    if (!g) continue;
    rows.push({ cells: ['Deleted', entityLabel(g), g.layer, describe(doc, g)], box: primsBBox(ghostPrims(doc, b, id)), cls: 'chg-deleted' });
  }
  const when = new Date(b.time).toLocaleString();
  showPalette(app, {
    id: 'changes',
    title: 'Changes since baseline',
    subtitle: `+${d.added.length} added · ~${d.modified.length} modified · −${d.deleted.length} deleted  (baseline ${when}${b.rev ? `, rev ${b.rev}` : ''})`,
    width: 520,
    sections: [{ columns: ['Change', 'Object', 'Layer', 'Tag / text'], rows, empty: 'No changes since the baseline.' }],
    actions: [
      { label: view.on ? 'Hide highlight' : 'Show highlight', onClick: () => setOverlay(app, !view.on, false) },
      { label: 'Auto-cloud', primary: true, title: 'Cloud every cluster of changes with the current revision', onClick: () => void app.run('AUTOCLOUD') },
      { label: 'New baseline', title: 'Accept the current drawing as the new baseline', onClick: () => void app.run('BASELINE') },
      {
        label: 'CSV',
        title: 'Download the change list',
        onClick: () => downloadText(app, toCSV(['Change', 'Object', 'Layer', 'Tag / text', 'Id'], rows.map((r) => [...r.cells, r.id ?? ''])), `${app.baseName()}-changes.csv`),
      },
    ],
    onClose: () => {
      if (view.on) setOverlay(app, false, false);
    },
  });
}

function setOverlay(app: App, on: boolean, palette = true) {
  view.on = on;
  if (on) {
    refreshDiff(app);
    if (palette) showChangesPalette(app);
  }
  if (isPaletteOpen('changes')) showChangesPalette(app);
  app.renderer.requestRender();
}

export function changesOverlayOn(): boolean {
  return view.on;
}

function installOverlay(app: App) {
  app.renderer.hooks.push((ctx, v, dpr) => {
    if (!view.on || !view.diff) return;
    const doc = app.doc;
    const b = readBaseline(doc);
    if (!b) return;
    const vis = v.visibleBBox();
    const base = app.renderer.baseOpts();
    const draw = (prims: Prim[], color: string, ghost: boolean) => {
      if (prims.length) drawPrims(ctx, prims, v, { ...base, overrideColor: color, extraWidth: ghost ? 0.5 : 1.6, alpha: ghost ? 0.75 : 0.9, overrideDash: ghost ? [5, 4] : undefined });
    };
    const frames: { box: BBox; color: string }[] = [];
    const collect = (ids: string[], kind: 'added' | 'modified') => {
      const out: Prim[] = [];
      for (const id of ids) {
        const e = doc.get(id);
        if (!e) continue;
        const bb = app.scene.bbox(e);
        if (bboxIsEmpty(bb) || !bboxIntersects(bb, vis)) continue;
        for (const p of app.scene.prims(e)) out.push(p);
        frames.push({ box: bb, color: COLORS[kind] });
      }
      return out;
    };
    const ghosts: Prim[] = [];
    for (const id of view.diff.deleted) {
      const p = ghostPrims(doc, b, id);
      const bb = primsBBox(p);
      if (bboxIsEmpty(bb) || !bboxIntersects(bb, vis)) continue;
      for (const q of p) ghosts.push(q);
      frames.push({ box: bb, color: COLORS.deleted });
    }
    draw(ghosts, COLORS.deleted, true);
    draw(collect(view.diff.modified, 'modified'), COLORS.modified, false);
    draw(collect(view.diff.added, 'added'), COLORS.added, false);
    // frames make small changes visible when zoomed out
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    for (const f of frames) {
      const a = v.toScreen({ x: f.box.minX, y: f.box.maxY });
      const c = v.toScreen({ x: f.box.maxX, y: f.box.minY });
      ctx.strokeStyle = f.color;
      ctx.globalAlpha = 0.8;
      ctx.strokeRect(a.x - 5, a.y - 5, c.x - a.x + 10, c.y - a.y + 10);
    }
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
    // legend
    const d = view.diff;
    const lines: [string, string][] = [
      [COLORS.added, `Added ${d.added.length}`],
      [COLORS.modified, `Modified ${d.modified.length}`],
      [COLORS.deleted, `Deleted ${d.deleted.length}`],
    ];
    ctx.font = '12px system-ui, sans-serif';
    const w = 150;
    const hgt = 22 + lines.length * 17;
    ctx.fillStyle = app.settings.theme === 'dark' ? 'rgba(20,24,30,0.88)' : 'rgba(255,255,255,0.92)';
    ctx.strokeStyle = app.settings.theme === 'dark' ? '#3a4452' : '#c7ccd4';
    ctx.fillRect(10, 10, w, hgt);
    ctx.strokeRect(10.5, 10.5, w, hgt);
    ctx.fillStyle = app.settings.theme === 'dark' ? '#e8eaed' : '#111';
    ctx.fillText('Changes since baseline', 18, 26);
    lines.forEach(([c, t], i) => {
      ctx.fillStyle = c;
      ctx.fillRect(18, 34 + i * 17, 10, 10);
      ctx.fillStyle = app.settings.theme === 'dark' ? '#e8eaed' : '#111';
      ctx.fillText(t, 34, 43 + i * 17);
    });
  });

  app.doc.on('change', (ch) => {
    if (ch.full) {
      view.ghostPrims.clear();
      if (view.on && !readBaseline(app.doc)) {
        view.on = false;
        closePalette('changes');
      }
    }
    if (ch.assets) view.ghostPrims.clear();
    if (ch.layers || ch.blocks.size || ch.settings || ch.linetypes) view.ghostPrims.clear();
    if (!view.on && !isPaletteOpen('changes')) return;
    clearTimeout(view.timer);
    view.timer = window.setTimeout(() => {
      if (isPaletteOpen('changes')) showChangesPalette(app);
      else refreshDiff(app);
      app.renderer.requestOverlay();
    }, 250);
  });
}

/** Capture a baseline automatically when a client drawing (DWG/DXF/PDF) is opened. */
function installAutoBaseline(app: App) {
  let pending = 0;
  let waiting = false;
  const attempt = () => {
    waiting = false;
    const doc = app.doc;
    if (doc.readOnly) return;
    const src = doc.info.source;
    if (src !== 'dwg' && src !== 'dxf' && src !== 'pdf') return;
    if (readBaseline(doc) || !doc.entities.size || !doc.untouched) return;
    // (a command still waiting for input, such as a PHA Prep tool that stays on, is no obstacle)
    if (app.active && !app.input.pending) {
      waiting = true; // retry when the running command ends
      return;
    }
    doc.silently(() => captureBaseline(doc));
    app.message(`Change-tracking baseline captured (${doc.entities.size} objects). Use CHANGES to review edits, AUTOCLOUD to cloud them.`);
  };
  app.doc.on('change', (ch) => {
    if (!ch.full) return;
    clearTimeout(pending);
    pending = window.setTimeout(attempt, 600);
  });
  app.on('command-end', () => {
    if (!waiting) return;
    clearTimeout(pending);
    pending = window.setTimeout(attempt, 50);
  });
}

// ---------------------------------------------------------------- commands

export function registerRevisions(app: App) {
  installOverlay(app);
  installAutoBaseline(app);

  app.register({
    name: 'REVMARK',
    aliases: ['RM', 'REVM', 'REVCLOUDPID'],
    label: 'Revision Mark',
    icon: SMART_ICONS.revMark,
    description: 'Select changed objects: draws a revision cloud around them and a revision delta with the current revision.',
    run: async (ctx) => {
      const doc = ctx.doc;
      const ids = await ctx.getSelection({ prompt: 'Select changed objects to cloud', filter: (e) => !isRevisionMark(e) });
      if (!ids.length) return ctx.print('Nothing selected.');
      let box = bboxEmpty();
      for (const id of ids) {
        const e = doc.get(id);
        if (e) box = bboxUnion(box, ctx.app.scene.bbox(e));
      }
      if (bboxIsEmpty(box)) return ctx.print('Selected objects have no extents.');
      const s = sym(doc);
      box = bboxExpand(box, CLOUD_MARGIN * s);
      const rev = doc.settings.revision || '1';
      const cloud = makeCloud(doc, box, rev);
      ctx.highlight(ids);
      doc.tx('Revision delta block', () => {
        ensureLayer(doc, 'REVISION');
        ensureDeltaBlock(doc);
      });
      const cloudPrev = { ...(cloud as any), id: '_pids_cloud' } as Entity;
      const auto = deltaSpot(doc, box);
      const r = await ctx.getPoint({
        prompt: `Specify revision delta location (rev ${rev}) <top-right corner>`,
        options: ['None'],
        allowEnter: true,
        preview: (p) => [cloudPrev, { ...(makeDelta(doc, p, rev) as any), id: '_pids_delta' } as Entity],
      });
      const deltaAt = r.kind === 'point' ? r.p : r.kind === 'keyword' ? null : auto;
      doc.tx('Revision mark', () => {
        doc.add(cloud);
        if (deltaAt) doc.add(makeDelta(doc, deltaAt, rev));
        upsertRev(doc, { rev });
      });
      ctx.app.message(`Revision ${rev} cloud added around ${ids.length} object(s).`, 'success');
    },
  });

  app.register({
    name: 'REVSET',
    aliases: ['REV', 'REVISION'],
    label: 'Set Revision',
    icon: SMART_ICONS.revSet,
    description: 'Set the current revision used by REVMARK / AUTOCLOUD and record it in the revision history (Next = increment).',
    run: async (ctx) => {
      const doc = ctx.doc;
      const cur = doc.settings.revision || '1';
      // single letters are revisions (A, B, ... D, N), so the keywords need two letters (or '+')
      const raw = (await ctx.getString({ prompt: `Current revision is ${cur}. Enter new revision, or [NExt (+) / DEtails]`, default: cur, options: ['Next', 'Details'] })).trim();
      let rev = raw || cur;
      if (/^(ne(xt?)?|\+)$/i.test(raw)) rev = nextRevision(cur);
      const log = readRevLog(doc);
      if (/^de(t(a(i(ls?)?)?)?)?$/i.test(raw)) {
        const e = log.find((l) => l.rev === cur) ?? { rev: cur, date: today(), desc: '', by: '' };
        const res = await revDetailsDialog(e);
        if (!res) return;
        doc.tx('Revision details', () => upsertRev(doc, res));
        ctx.app.message(`Revision ${cur} details saved.`, 'info');
        return;
      }
      const existing = log.find((l) => l.rev === rev);
      const desc = await ctx.getString({ prompt: `Description for revision ${rev}`, default: existing?.desc ?? '', spaces: true });
      doc.tx('Revision', () => {
        doc.setSettings({ revision: rev });
        upsertRev(doc, { rev, desc: desc.trim(), date: existing?.date ?? today() });
      });
      ctx.app.message(`Current revision: ${rev}`, 'success');
    },
  });

  app.register({
    name: 'REVLIST',
    aliases: ['REVL', 'REVHISTORY'],
    label: 'Revision List',
    icon: SMART_ICONS.revList,
    description: 'Revision history and every revision cloud / delta in the drawing (click to zoom).',
    run: (ctx) => showRevList(ctx.app),
  });

  app.register({
    name: 'BASELINE',
    aliases: ['BL', 'SNAPSHOT'],
    label: 'Set Baseline',
    icon: SMART_ICONS.baseline,
    description: 'Snapshot the drawing (e.g. right after importing the client DWG/PDF). CHANGES and AUTOCLOUD compare against it.',
    run: async (ctx) => {
      const doc = ctx.doc;
      const old = readBaseline(doc);
      if (old) {
        const kw = await ctx.getKeyword(`Baseline from ${new Date(old.time).toLocaleString()} exists. Option`, ['Replace', 'Clear', 'Keep'], 'Replace');
        if (kw === 'Keep') return;
        if (kw === 'Clear') {
          doc.tx('Clear baseline', () => doc.setAsset(BASELINE_ASSET, null));
          if (view.on) setOverlay(ctx.app, false);
          closePalette('changes');
          return ctx.app.message('Baseline cleared.', 'success');
        }
      }
      let b: Baseline | null = null;
      doc.tx('Capture baseline', () => {
        b = captureBaseline(doc);
      });
      view.ghostPrims.clear();
      ctx.app.message(`Baseline captured: ${b!.count} object(s)${b!.rev ? ` at revision ${b!.rev}` : ''}.`, 'success');
      if (view.on || isPaletteOpen('changes')) setOverlay(ctx.app, view.on);
    },
  });

  app.register({
    name: 'CHANGES',
    aliases: ['CHG', 'COMPARE', 'DIFF'],
    label: 'Show Changes',
    icon: SMART_ICONS.changes,
    description: 'Toggle the change highlight: objects added (green), modified (amber) and deleted (red ghost) since the baseline, with a zoomable list.',
    run: async (ctx) => {
      const doc = ctx.doc;
      if (view.on) {
        setOverlay(ctx.app, false);
        closePalette('changes');
        return ctx.print('Change highlight off.');
      }
      if (!readBaseline(doc)) {
        const kw = await ctx.getKeyword('No baseline exists. Capture the current drawing as baseline now?', ['Yes', 'No'], 'Yes');
        if (kw !== 'Yes') return;
        doc.tx('Capture baseline', () => captureBaseline(doc));
        ctx.app.message('Baseline captured. Edits from now on will be highlighted.', 'success');
      }
      setOverlay(ctx.app, true);
      const d = view.diff!;
      ctx.print(`Changes since baseline: ${d.added.length} added, ${d.modified.length} modified, ${d.deleted.length} deleted.`);
    },
  });

  app.register({
    name: 'AUTOCLOUD',
    aliases: ['AC', 'AUTOREV'],
    label: 'Auto Cloud',
    icon: SMART_ICONS.autoCloud,
    description: 'Cloud every cluster of changes since the baseline with the current revision (one undo step).',
    run: (ctx) => {
      const doc = ctx.doc;
      const b = readBaseline(doc);
      if (!b) return ctx.app.message('No baseline. Run BASELINE first (ideally right after importing the client drawing).', 'warn');
      const d = computeChanges(doc, b);
      const boxes = changeBoxes(ctx.app, b, d);
      if (!boxes.length) return ctx.app.message('No changes since the baseline.', 'warn');
      const s = sym(doc);
      const rev = doc.settings.revision || '1';
      const clusters = clusterBoxes(boxes, CLUSTER_GAP * s);
      const existing = [...doc.entities.values()].filter((e) => e.type === 'polyline' && e.cloud && (e.data?.rev ?? rev) === rev).map((e) => ctx.app.scene.bbox(e));
      let made = 0;
      let covered = 0;
      doc.tx('Auto cloud', () => {
        ensureLayer(doc, 'REVISION');
        ensureDeltaBlock(doc);
        for (const c of clusters) {
          const box = bboxExpand(c.box, CLOUD_MARGIN * s);
          if (existing.some((x) => bboxContains(bboxExpand(x, 0.5 * s), c.box))) {
            covered++;
            continue;
          }
          doc.add(makeCloud(doc, box, rev));
          doc.add(makeDelta(doc, deltaSpot(doc, box), rev));
          made++;
        }
        if (made) upsertRev(doc, { rev });
      });
      ctx.app.message(`${made} revision cloud(s) added for rev ${rev}${covered ? `; ${covered} cluster(s) already clouded` : ''}.`, made ? 'success' : 'info');
    },
  });
}

async function revDetailsDialog(e: RevLogEntry): Promise<RevLogEntry | null> {
  const mk = (k: keyof RevLogEntry, label: string) => {
    const inp = h('input', { type: 'text', value: e[k] ?? '', 'data-k': k });
    return { k, inp, el: h('div', { class: 'form-row' }, h('label', null, label), inp) };
  };
  const f = [mk('date', 'Date'), mk('desc', 'Description'), mk('by', 'By')];
  const r = await openDialog({
    title: `Revision ${e.rev} Details`,
    content: h('div', { class: 'form' }, f.map((x) => x.el)),
    buttons: [
      { label: 'Cancel', value: 'cancel' },
      { label: 'OK', value: 'ok', primary: true },
    ],
  });
  if (r !== 'ok') return null;
  return { ...(Object.fromEntries(f.map((x) => [x.k, x.inp.value.trim()])) as unknown as RevLogEntry), rev: e.rev };
}

function showRevList(app: App) {
  const doc = app.doc;
  const log = readRevLog(doc);
  const marks = [...doc.entities.values()].filter(isRevisionMark);
  const revOf = (e: Entity) => e.data?.rev ?? (e.type === 'insert' ? e.attribs.find((a) => /^REV/i.test(a.tag))?.value ?? '' : '');
  const markRows: PaletteRow[] = marks
    .map((e) => {
      const bb = app.scene.bbox(e);
      return { e, rev: revOf(e), bb };
    })
    .sort((a, b) => a.rev.localeCompare(b.rev, undefined, { numeric: true }) || a.bb.minX - b.bb.minX)
    .map(({ e, rev, bb }) => ({ cells: [rev || '—', e.type === 'insert' ? 'Delta' : 'Cloud', bboxIsEmpty(bb) ? '' : `${fmtNum(bb.minX, 1)}, ${fmtNum(bb.minY, 1)}`], id: e.id }));
  const counts = new Map<string, number>();
  for (const e of marks) if (e.type === 'polyline') counts.set(revOf(e), (counts.get(revOf(e)) ?? 0) + 1);
  const logRows: PaletteRow[] = log.map((l) => ({ cells: [l.rev, l.date, l.desc, l.by, String(counts.get(l.rev) ?? 0)], cls: l.rev === doc.settings.revision ? 'sev-warn' : '' }));
  showPalette(app, {
    id: 'revlist',
    title: 'Revisions',
    subtitle: `current: ${doc.settings.revision || '—'}`,
    sections: [
      { title: 'Revision history', columns: ['Rev', 'Date', 'Description', 'By', 'Clouds'], rows: logRows, empty: 'No revisions recorded yet (REVSET).' },
      { title: 'Revision marks', columns: ['Rev', 'Type', 'Location'], rows: markRows, empty: 'No revision clouds in the drawing.' },
    ],
    actions: [
      { label: 'Set revision…', onClick: () => void app.run('REVSET').then(() => isPaletteOpen('revlist') && showRevList(app)) },
      { label: 'Refresh', onClick: () => showRevList(app) },
      { label: 'CSV', onClick: () => downloadText(app, toCSV(['Rev', 'Date', 'Description', 'By'], log.map((l) => [l.rev, l.date, l.desc, l.by])), `${app.baseName()}-revisions.csv`) },
    ],
  });
}
