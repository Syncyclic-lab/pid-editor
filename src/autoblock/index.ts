// Smart auto-block: turns the loose geometry of PDF / DWG / DXF uploads into one block per object
// (title block, valves, instruments, equipment, symbols) and revision clouds into cloud polylines.
// Runs on import (when enabled) and on demand (AUTOBLOCK). Client profiles hold a sheet-frame
// template (ABTEMPLATE) and legend symbols (ABLEGEND) that improve naming and attributes.

import type { App } from '../app/app';
import type { CommandContext } from '../app/commands';
import { type Curve, toCurves, transformEntity } from '../core/entity-utils';
import { type BBox, bboxEmpty, bboxIsEmpty, bboxUnion, matMul, matScale, matTranslate } from '../core/geom';
import type { Entity, InsertEnt, PidKind } from '../core/types';
import { isWorkMark } from '../pha/context';
import { explodeInsert } from '../pid/library/logic';
import { confirmDialog, formDialog, openDialog, toast } from '../ui/dialog';
import { h } from '../ui/dom';
import type { Shell } from '../ui/shell';
import { AB_KIND, AB_SRC, type Counts, autoBlockDoc, autoBlockJson, estimateUnit, joinSheetLines, sourcesOf, offerLine } from './apply';
import { registerBlockEditor } from './bedit';
import { registerGroupTools } from './group-tools';
import { type Categories, detect } from './detect';
import type { FrameTemplate } from './frame';
import {
  type LegendSymbol,
  type Profile,
  type UploadMode,
  deleteProfile,
  getProfile,
  getSettings,
  listProfiles,
  matcherFor,
  newProfile,
  saveProfile,
  setSettings,
} from './profiles';
import { rebaseline } from '../pid/smart/revisions';
import './autoblock.css';

const CAT_LABELS: [keyof Categories, string][] = [
  ['frame', 'Title block & revision table'],
  ['clouds', 'Revision clouds & deltas'],
  ['lines', 'Dashed and signal lines (each as one line; PDF sheets get this on import)'],
  ['instruments', 'Instruments'],
  ['valves', 'Valves'],
  ['equipment', 'Equipment'],
  ['symbols', 'Other library and legend symbols'],
  ['unknown', 'Unrecognised shapes (no library or legend match)'],
];

const KINDS: PidKind[] = ['valve', 'instrument', 'equipment', 'fitting', 'pump', 'other'];

async function activeProfile(): Promise<Profile | undefined> {
  return getProfile(getSettings().profile);
}

function docUnit(app: App): number {
  const d = app.doc;
  return estimateUnit({ entities: [...d.entities.values()], settings: d.settings, info: d.info } as any);
}

async function runOpts(unit: number) {
  const s = getSettings();
  const p = await activeProfile();
  return { unit, categories: s.categories, template: p?.template ?? null, matcher: s.match ? await matcherFor(p) : null };
}

// ------------------------------------------------------------------ thumbnails

function curvesSvg(curves: Curve[], size = 56): SVGSVGElement {
  let b = bboxEmpty();
  const paths: string[] = [];
  for (const c of curves) {
    const pts =
      c.k === 'seg'
        ? [c.a, c.b]
        : (() => {
            let a1 = c.full ? c.a0 + Math.PI * 2 : c.a1;
            if (a1 < c.a0) a1 += Math.PI * 2;
            const n = Math.max(6, Math.ceil(((a1 - c.a0) / (Math.PI * 2)) * 24));
            return Array.from({ length: n + 1 }, (_, i) => {
              const t = c.a0 + ((a1 - c.a0) * i) / n;
              return { x: c.c.x + c.r * Math.cos(t), y: c.c.y + c.r * Math.sin(t) };
            });
          })();
    for (const p of pts) b = bboxUnion(b, { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y });
    paths.push(pts.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(3)} ${(-p.y).toFixed(3)}`).join(''));
  }
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  if (!bboxIsEmpty(b)) {
    const w = Math.max(b.maxX - b.minX, b.maxY - b.minY) || 1;
    const pad = w * 0.12;
    const cx = (b.minX + b.maxX) / 2;
    const cy = -(b.minY + b.maxY) / 2;
    svg.setAttribute('viewBox', `${cx - w / 2 - pad} ${cy - w / 2 - pad} ${w + pad * 2} ${w + pad * 2}`);
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', paths.join(''));
    p.setAttribute('fill', 'none');
    p.setAttribute('stroke', 'currentColor');
    p.setAttribute('stroke-width', String((w + pad * 2) / 40));
    p.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.append(p);
  }
  svg.classList.add('ab-thumb');
  return svg;
}

// ------------------------------------------------------------------ settings dialog

async function settingsDialog(app: App) {
  const s = getSettings();
  let profiles = await listProfiles();
  const upload = h('select', null, h('option', { value: 'ask' }, 'Offer to auto-group (one click, undoable)'), h('option', { value: 'auto' }, 'Auto-group automatically'), h('option', { value: 'off' }, 'Leave as drawn')) as HTMLSelectElement;
  upload.value = s.onUpload;
  const match = h('input', { type: 'checkbox' });
  match.checked = s.match;
  const cats = new Map<keyof Categories, HTMLInputElement>();
  const catRows = CAT_LABELS.map(([k, label]) => {
    const c = h('input', { type: 'checkbox' });
    c.checked = s.categories[k] !== false;
    cats.set(k, c);
    return h('label', { class: 'ab-check' }, c, label);
  });
  const sel = h('select');
  const info = h('div', { class: 'ab-info' });
  let current = s.profile;
  const fill = () => {
    sel.replaceChildren(h('option', { value: '' }, '(none)'), ...profiles.map((p) => h('option', { value: p.id }, p.name)));
    sel.value = profiles.some((p) => p.id === current) ? current : '';
    const p = profiles.find((x) => x.id === sel.value);
    info.textContent = p
      ? `Template: ${p.template ? `${p.template.name} (${p.template.fields.length} fields${p.template.rev ? `, ${p.template.rev.rows.length} revision rows` : ''})` : 'none'} · Legend: ${p.legend.length} symbol(s)`
      : 'No profile: objects are named from the built-in library only. Use ABTEMPLATE and ABLEGEND on a client sheet to build one.';
  };
  sel.onchange = () => {
    current = sel.value;
    fill();
  };
  const btn = (label: string, fn: () => Promise<void>) => h('button', { class: 'btn small', type: 'button', onclick: () => void fn().then(fill) }, label);
  const content = h(
    'div',
    { class: 'ab-settings' },
    h('label', { class: 'ab-row' }, h('b', null, 'PDF, DWG and DXF uploads'), upload),
    h('div', { class: 'ab-note' }, 'Scanned (image) pages are never changed. Identical objects share one group, editable with BEDIT; EXPLODE splits one object.'),
    h('fieldset', null, h('legend', null, 'Objects'), ...catRows),
    h('label', { class: 'ab-check' }, match, 'Name objects from the legend and the symbol library'),
    h('fieldset', null, h('legend', null, 'Client profile'), h('div', { class: 'ab-row' }, sel,
      btn('New', async () => {
        const r = await formDialog('New profile', [{ key: 'name', label: 'Client / profile name', type: 'text', value: '' }]);
        if (!r?.name?.trim()) return;
        const p = newProfile(r.name);
        await saveProfile(p);
        profiles = await listProfiles();
        current = p.id;
      }),
      btn('Rename', async () => {
        const p = profiles.find((x) => x.id === sel.value);
        if (!p) return;
        const r = await formDialog('Rename profile', [{ key: 'name', label: 'Name', type: 'text', value: p.name }]);
        if (!r?.name?.trim()) return;
        p.name = r.name.trim();
        await saveProfile(p);
        profiles = await listProfiles();
      }),
      btn('Delete', async () => {
        const p = profiles.find((x) => x.id === sel.value);
        if (!p || !(await confirmDialog('Delete profile', `Delete the profile "${p.name}" with its template and legend?`, 'Delete', true))) return;
        await deleteProfile(p.id);
        profiles = await listProfiles();
        current = '';
      }),
    ), info),
  );
  fill();
  const r = await openDialog({ title: 'Auto-group settings', content, width: 460, buttons: [{ label: 'Cancel', value: 'cancel' }, { label: 'OK', value: 'ok', primary: true }] });
  if (r !== 'ok') return;
  const categories = { ...s.categories };
  for (const [k, c] of cats) categories[k] = c.checked;
  setSettings({ onUpload: upload.value as UploadMode, match: match.checked, categories, profile: sel.value });
  const mode = { ask: 'offered', auto: 'automatic', off: 'off' }[upload.value as UploadMode];
  app.message(`Auto-group ${mode} for uploads${sel.value ? `, profile ${profiles.find((p) => p.id === sel.value)?.name}` : ''}.`);
}

/** Active profile, or a new one when there is none (asks for a name). */
async function profileForSaving(): Promise<Profile | null> {
  const p = await activeProfile();
  if (p) return p;
  const r = await formDialog('New client profile', [{ key: 'name', label: 'Profile name (client, site or drawing standard)', type: 'text', value: '' }], { okLabel: 'Create' });
  if (!r?.name?.trim()) return null;
  const np = newProfile(r.name);
  await saveProfile(np);
  setSettings({ profile: np.id });
  return np;
}

// ------------------------------------------------------------------ world entities of the drawing (frame / legend learning)

/** Loose entities plus auto-block objects exploded back to geometry (texts for attributes). */
function workingEntities(app: App, only?: (e: InsertEnt) => boolean): Entity[] {
  const d = app.doc;
  const out: Entity[] = [];
  let n = 0;
  for (const e of d.sorted()) {
    if (e.type === 'insert' && e.data?.[AB_KIND] && (!only || only(e))) {
      const def = d.blocks.get(e.block);
      if (!def) continue;
      for (const x of explodeInsert(e, def, { getBlock: (b) => d.blocks.get(b) })) out.push({ ...(x as any), id: `x${++n}`, data: { ...(x.data ?? {}), 'ab.from': e.id } });
    } else if (!isWorkMark(e)) out.push(e);
  }
  return out;
}

// ------------------------------------------------------------------ ABTEMPLATE

async function learnTemplate(app: App, ctx: CommandContext) {
  const unit = docUnit(app);
  const ents = workingEntities(app, (e) => e.data?.[AB_KIND] === 'frame');
  const res = detect(ents, { unit, categories: { frame: true, clouds: false, lines: false, instruments: false, valves: false, equipment: false, symbols: false, unknown: false } });
  const t = res.frame?.learned;
  if (!t) return ctx.print('No sheet border with a title block was found on this sheet.');
  const rows = t.fields.map((f) => {
    const inc = h('input', { type: 'checkbox' });
    inc.checked = true;
    const tag = h('input', { type: 'text', value: f.tag });
    return { f, inc, tag, el: h('tr', null, h('td', null, inc), h('td', null, tag), h('td', { class: 'ab-dim' }, `${(f.box.maxX - f.box.minX).toFixed(0)} × ${(f.box.maxY - f.box.minY).toFixed(0)} mm`)) };
  });
  const name = h('input', { type: 'text', value: t.name || 'Sheet frame' });
  const content = h(
    'div',
    { class: 'ab-settings' },
    h('div', { class: 'ab-note' }, `Border ${t.w.toFixed(0)} × ${t.h.toFixed(0)} mm, ${t.regions.length} title-block region(s)${t.rev ? `, revision table with ${t.rev.cols.length} columns × ${t.rev.rows.length} rows` : ''}. Sheets of the same size get these fields as attributes, filled from their own text, empty when blank.`),
    h('label', { class: 'ab-row' }, 'Template name ', name),
    h('table', { class: 'ab-table' }, h('tr', null, h('th', null, 'Use'), h('th', null, 'Attribute'), h('th', null, 'Cell')), ...rows.map((r) => r.el)),
  );
  const ok = await openDialog({ title: 'Sheet template', content, width: 460, buttons: [{ label: 'Cancel', value: 'cancel' }, { label: 'Save to profile', value: 'ok', primary: true }] });
  if (ok !== 'ok') return;
  const fields = rows.filter((r) => r.inc.checked).map((r) => ({ ...r.f, tag: r.tag.value.trim().toUpperCase().replace(/[^A-Z0-9_-]+/g, '_') || r.f.tag }));
  const tpl: FrameTemplate = { ...t, name: name.value.trim() || 'Sheet frame', fields };
  const p = await profileForSaving();
  if (!p) return;
  p.template = tpl;
  await saveProfile(p);
  ctx.print(`Template "${tpl.name}" saved to profile ${p.name}: ${fields.length} field(s)${tpl.rev ? `, ${tpl.rev.rows.length} revision rows` : ''}.`);
  if (await confirmDialog('Rebuild the title block', 'Rebuild this sheet\'s title block with the template now?', 'Rebuild')) {
    const frames = [...app.doc.entities.values()].filter((e): e is InsertEnt => e.type === 'insert' && e.data?.[AB_KIND] === 'frame');
    app.doc.tx('Apply sheet template', () => {
      for (const f of frames) {
        const def = app.doc.blocks.get(f.block);
        if (!def) continue;
        const parts = explodeInsert(f, def, { getBlock: (b) => app.doc.blocks.get(b) });
        app.doc.remove(f.id);
        for (const x of parts) app.doc.add({ ...(x as any), z: f.z });
      }
    });
    const sum = autoBlockDoc(app.doc, { unit, categories: { frame: true, clouds: false, lines: false, instruments: false, valves: false, equipment: false, symbols: false, unknown: false }, template: tpl });
    ctx.print(`Title block: ${sum.text}.`);
  }
}

// ------------------------------------------------------------------ ABLEGEND

interface LegendCand {
  geom: Entity[];
  box: BBox;
  kind: PidKind;
  desc: string;
}

function legendCandidates(app: App): LegendCand[] {
  const d = app.doc;
  const unit = docUnit(app);
  const scene = app.scene;
  const cands: { geom: Entity[]; box: BBox; kind: PidKind }[] = [];
  const kindOf = (k?: string): PidKind => (k === 'valve' || k === 'instrument' || k === 'equipment' ? k : 'other');
  // already auto-blocked objects
  for (const e of d.entities.values()) {
    if (e.type !== 'insert' || !e.data?.[AB_KIND] || e.data[AB_KIND] === 'frame' || e.data[AB_KIND] === 'delta') continue;
    const def = d.blocks.get(e.block);
    if (!def) continue;
    const geom = explodeInsert(e, def, { getBlock: (b) => d.blocks.get(b), attribs: false }).map((x, i) => ({ ...(x as any), id: `${e.id}.${i}` })) as Entity[];
    cands.push({ geom: geom.filter((g) => g.type !== 'text' && g.type !== 'mtext'), box: scene.bbox(e), kind: kindOf(def.pid?.kind ?? e.data[AB_KIND]) });
  }
  // loose geometry not blocked yet
  const loose: Entity[] = [...d.entities.values()].filter((e) => e.type !== 'insert' && !isWorkMark(e));
  const res = detect(loose, { unit, categories: { frame: true, clouds: false, lines: false, instruments: true, valves: true, equipment: true, symbols: true, unknown: true } });
  const byId = new Map(loose.map((e) => [e.id, e]));
  const used = new Set<string>();
  for (const det of res.detections) {
    if (det.kind === 'frame' || det.kind === 'delta' || det.kind === 'cloud') {
      for (const id of det.ids) used.add(id);
      continue;
    }
    const geom = det.ids.map((id) => byId.get(id)).filter((e): e is Entity => !!e && e.type !== 'text' && e.type !== 'mtext');
    for (const id of det.ids) used.add(id);
    if (geom.length) cands.push({ geom, box: det.box, kind: kindOf(det.pid?.kind ?? det.kind) });
  }
  // descriptions: the texts to the right on the same row
  const texts = loose.filter((e) => (e.type === 'text' || e.type === 'mtext') && !used.has(e.id)).map((e) => ({ e: e as any, b: scene.bbox(e) }));
  const out: LegendCand[] = [];
  for (const c of cands) {
    const hgt = c.box.maxY - c.box.minY;
    const cy = (c.box.minY + c.box.maxY) / 2;
    const row = texts
      .filter((t) => {
        const ty = (t.b.minY + t.b.maxY) / 2;
        return Math.abs(ty - cy) <= Math.max(hgt * 0.6, 3 * unit) && t.b.minX >= c.box.maxX - 1 * unit && t.b.minX - c.box.maxX <= 60 * unit;
      })
      .sort((a, b) => a.b.minX - b.b.minX || b.b.maxY - a.b.maxY);
    const parts: string[] = [];
    let lastX = c.box.maxX;
    for (const t of row) {
      if (t.b.minX - lastX > 25 * unit) break;
      parts.push(String(t.e.text).replace(/\\P/g, ' ').trim());
      lastX = Math.max(lastX, t.b.maxX);
    }
    const desc = parts.join(' ').replace(/\s+/g, ' ').trim();
    if (desc) out.push({ ...c, desc });
  }
  // top-to-bottom, left-to-right as printed
  return out.sort((a, b) => Math.round((b.box.maxY - a.box.maxY) / (10 * unit)) || a.box.minX - b.box.minX);
}

async function learnLegend(app: App, ctx: CommandContext) {
  const unit = docUnit(app);
  const cands = legendCandidates(app);
  if (!cands.length) return ctx.print('No symbols with a description beside them were found. Open the legend sheet (symbols with descriptions to their right) and try again.');
  const rows = cands.map((c) => {
    const inc = h('input', { type: 'checkbox' });
    inc.checked = true;
    const desc = h('input', { type: 'text', value: c.desc });
    const kind = h('select', null, ...KINDS.map((k) => h('option', { value: k }, k)));
    kind.value = c.kind;
    const curves = c.geom.flatMap((g) => toCurves(g));
    return { c, inc, desc, kind, el: h('tr', null, h('td', null, inc), h('td', null, curvesSvg(curves)), h('td', null, desc), h('td', null, kind)) };
  });
  const content = h(
    'div',
    { class: 'ab-settings' },
    h('div', { class: 'ab-note' }, `${cands.length} symbol(s) found with a description. Matching objects on other sheets are named from these descriptions (legend symbols win over the built-in library).`),
    h('div', { class: 'ab-scroll' }, h('table', { class: 'ab-table' }, h('tr', null, h('th', null, 'Use'), h('th', null, 'Symbol'), h('th', null, 'Description'), h('th', null, 'Type')), ...rows.map((r) => r.el))),
  );
  const ok = await openDialog({ title: 'Legend symbols', content, width: 620, buttons: [{ label: 'Cancel', value: 'cancel' }, { label: 'Save to profile', value: 'ok', primary: true }] });
  if (ok !== 'ok') return;
  const picked = rows.filter((r) => r.inc.checked && r.desc.value.trim());
  if (!picked.length) return;
  const p = await profileForSaving();
  if (!p) return;
  const k = 1 / (unit || 1);
  const added: LegendSymbol[] = picked.map((r) => {
    const cx = (r.c.box.minX + r.c.box.maxX) / 2;
    const cy = (r.c.box.minY + r.c.box.maxY) / 2;
    const M = matMul(matScale(k, k), matTranslate(-cx, -cy));
    const entities = r.c.geom.map((g, i) => {
      const e: any = transformEntity(structuredClone(g), M);
      e.id = 'l' + (i + 1);
      e.layer = '0';
      delete e.z;
      delete e.data;
      return e as Entity;
    });
    const description = r.desc.value.trim();
    return { name: description.toUpperCase(), description, kind: r.kind.value as PidKind, entities };
  });
  const keep = p.legend.filter((l) => !added.some((a) => a.name === l.name));
  p.legend = [...keep, ...added];
  await saveProfile(p);
  ctx.print(`Legend saved to profile ${p.name}: ${added.length} symbol(s) (${p.legend.length} in total).`);
}

// ------------------------------------------------------------------ register

export function registerAutoBlock(app: App, shell: Shell) {
  registerBlockEditor(app, shell);
  registerGroupTools(app, shell);

  // "ask" mode: after an upload, offer auto-block as one undoable step instead of changing the drawing
  const offerText = h('span');
  const accept = async () => {
    offer.hidden = true;
    app.clearSelection();
    await app.run('AUTOBLOCK');
  };
  const offer = h(
    'div',
    { class: 'ab-banner ab-offer', hidden: true },
    offerText,
    h('span', { class: 'ab-sp' }),
    h(
      'div',
      { class: 'ab-actions' },
      h('button', { class: 'btn', onclick: () => (offer.hidden = true) }, 'Not now'),
      h('button', { class: 'btn', title: 'Do this for every PDF, DWG and DXF from now on', onclick: () => (setSettings({ onUpload: 'auto' }), void accept()) }, 'Always do this'),
      h('button', { class: 'btn primary', onclick: () => void accept() }, 'Make editable'),
    ),
  );
  shell.canvasHost.append(offer);
  app.doc.on('beforeload', () => (offer.hidden = true));

  app.importTransforms.push(async (json, ctx) => {
    const s = getSettings();
    const ents = json.entities ?? [];
    // scanned pages (an image and little else) stay as they are
    if (!ents.some((e) => e.type !== 'image')) return json;
    const t0 = performance.now();
    const unit = estimateUnit(json);
    // a plotted sheet has its dashed and signal lines in pieces: they are lines again whatever is chosen below
    const lines = ctx.source === 'pdf' && s.categories.lines;
    if (s.onUpload === 'off') return lines ? joinSheetLines(json, unit) : json;
    if (s.onUpload === 'ask') {
      const counts: Counts = {};
      const res = detect(ents, { ...(await runOpts(unit)), layers: json.layers ?? [] });
      for (const d of res.detections) if (d.kind !== 'line' || !lines) counts[d.kind] = (counts[d.kind] ?? 0) + 1;
      const n = Object.values(counts).reduce((a, b) => a + (b ?? 0), 0);
      // shown once the drawing is open (its load hides any earlier offer)
      if (n) setTimeout(() => ((offerText.textContent = offerLine(counts)), (offer.hidden = false)), 0);
      return lines ? joinSheetLines(json, unit, res) : json;
    }
    const { json: out, summary } = autoBlockJson(json, await runOpts(unit));
    const ms = Math.round(performance.now() - t0);
    if (summary.total) app.message(`Auto-group (${ctx.source.toUpperCase()}): ${summary.text}. EXPLODE splits an object; ABSETTINGS turns this off.${ms > 1500 ? ` (${ms} ms)` : ''}`, 'success');
    return out;
  });

  // sheets saved before their lines came in whole
  app.openTransforms.push((json) => (json.info?.props?.['pdf.page'] && getSettings().categories.lines ? rebaseline(json, joinSheetLines(json, estimateUnit(json)), sourcesOf) : json));

  app.register({
    name: 'AUTOBLOCK',
    aliases: ['AB'],
    label: 'Auto Group',
    description: 'Group loose geometry into one object each (title block, valves, instruments, equipment, symbols) and revision clouds',
    repeatable: false,
    run: async (ctx) => {
      const sel = app.selection.size ? new Set(app.selection) : undefined;
      const unit = docUnit(app);
      const t0 = performance.now();
      const sum = autoBlockDoc(app.doc, { ...(await runOpts(unit)), only: sel });
      app.clearSelection();
      ctx.print(sum.total ? `Auto-group${sel ? ' (selection)' : ''}: ${sum.text} in ${Math.round(performance.now() - t0)} ms. Undo reverts it; EXPLODE splits one object.` : 'Auto-group: nothing to group.');
      if (sum.total) toast(`Auto-group: ${sum.text}`, 'success');
    },
  });
  app.register({
    name: 'ABSETTINGS',
    aliases: ['AUTOBLOCKSET'],
    label: 'Auto Group Settings',
    description: 'Auto-group on upload, object types and client profiles (template and legend)',
    transparent: true,
    repeatable: false,
    run: () => settingsDialog(app),
  });
  app.register({
    name: 'ABTEMPLATE',
    label: 'Learn Sheet Template',
    description: 'Learn the sheet frame (title block and revision table fields) from this sheet into the client profile',
    repeatable: false,
    run: (ctx) => learnTemplate(app, ctx),
  });
  app.register({
    name: 'ABLEGEND',
    label: 'Learn Legend',
    description: 'Learn symbols and their descriptions from a legend sheet into the client profile',
    repeatable: false,
    run: (ctx) => learnLegend(app, ctx),
  });

  shell.addButton('insert', 'block', { cmd: 'AUTOBLOCK', size: 'lg' });
  shell.addButton('insert', 'block', { cmd: 'BEDIT', size: 'sm' });
  shell.addButton('insert', 'block', { cmd: 'ABTEMPLATE', size: 'sm', label: 'Template' });
  shell.addButton('insert', 'block', { cmd: 'ABLEGEND', size: 'sm', label: 'Legend' });
  shell.addButton('insert', 'block', { cmd: 'ABSETTINGS', size: 'sm', label: 'Auto Group Settings' });
  (window as any).autoBlock = { getSettings, setSettings, listProfiles, getProfile, saveProfile, deleteProfile, newProfile, AB_SRC };
}
