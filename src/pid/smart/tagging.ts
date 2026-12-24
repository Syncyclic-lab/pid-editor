// Tagging: TAGNUMBER (counters), RENUMBER, TAGCHECK (duplicates / untagged), AUTOTAG.

import type { App } from '../../app/app';
import type { Drawing } from '../../core/document';
import type { InsertEnt } from '../../core/types';
import { openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { GROUPED, nextInStyle } from '../library/logic';
import { allInserts, blockOf, isProposed, pidKindOf, readTag, setAttrib, sym, writeTagNumber } from './common';
import { orderByPosition } from './geo';
import { SMART_ICONS } from './icons';
import { LINE_COUNTER } from './linetag';
import { closePalette, isPaletteOpen, showPalette, type PaletteRow } from './palette';

/** Highest number in use per tag prefix. */
export function usedTagNumbers(doc: Drawing): Map<string, Set<number>> {
  const used = new Map<string, Set<number>>();
  for (const e of allInserts(doc)) {
    const t = readTag(doc, e);
    if (!t.assigned || t.num === null || !t.prefix) continue;
    let s = used.get(t.prefix);
    if (!s) used.set(t.prefix, (s = new Set()));
    s.add(t.num);
  }
  return used;
}

function knownPrefixes(doc: Drawing): string[] {
  const set = new Set<string>(Object.keys(doc.settings.tagCounters ?? {}));
  for (const b of doc.blocks.values()) if (b.pid?.tagPrefix) set.add(b.pid.tagPrefix.toUpperCase());
  for (const k of usedTagNumbers(doc).keys()) set.add(k);
  return [...set].sort();
}

async function counterDialog(doc: Drawing): Promise<Record<string, number> | null> {
  const counters = { ...(doc.settings.tagCounters ?? {}) };
  const used = usedTagNumbers(doc);
  const rows: { prefix: HTMLInputElement; next: HTMLInputElement; row: HTMLElement[] }[] = [];
  const grid = h('div', { class: 'pids-ctr' }, h('div', { class: 'hdr' }, 'Prefix'), h('div', { class: 'hdr' }, 'Next number'), h('div'));
  const addRow = (prefix: string, next: number | '') => {
    const hi = used.get(prefix.toUpperCase());
    const max = hi?.size ? Math.max(...hi) : null;
    const p = h('input', { type: 'text', value: prefix, 'data-k': 'prefix', title: max !== null ? `Highest used: ${max}` : '' });
    const n = h('input', { type: 'number', value: next === '' ? '' : String(next), step: '1', 'data-k': 'next', title: max !== null ? `Highest used: ${max}` : '' });
    const del = h('button', { title: 'Remove counter', html: '&times;' });
    const rec = { prefix: p, next: n, row: [p, n, del] };
    del.addEventListener('click', () => {
      rec.row.forEach((x) => x.remove());
      rows.splice(rows.indexOf(rec), 1);
    });
    rows.push(rec);
    grid.append(p, n, del);
  };
  for (const pf of knownPrefixes(doc)) {
    const hi = used.get(pf);
    const max = hi?.size ? Math.max(...hi) : 0;
    const def = pf === LINE_COUNTER ? 1001 : 101;
    addRow(pf, counters[pf] ?? Math.max(def, max + 1));
  }
  const addBtn = h('button', { class: 'btn small', onclick: () => addRow('', 101) }, '+ Add prefix');
  const content = h('div', null, h('p', { class: 'form-intro' }, 'Next auto-tag number per prefix (used when symbols are placed and by AUTOTAG / LINETAG). Hover a row to see the highest number in use.'), grid, h('div', { style: 'margin-top:8px' }, addBtn));
  const r = await openDialog({ title: 'Tag Numbering', content, width: 420, buttons: [{ label: 'Cancel', value: 'cancel' }, { label: 'OK', value: 'ok', primary: true }] });
  if (r !== 'ok') return null;
  const out: Record<string, number> = {};
  for (const row of rows) {
    const p = row.prefix.value.trim().toUpperCase();
    const n = parseInt(row.next.value, 10);
    if (p && Number.isFinite(n)) out[p] = n;
  }
  return out;
}

/** Inserts whose tags are missing or duplicated. */
export function tagProblems(doc: Drawing): { duplicates: Map<string, InsertEnt[]>; untagged: InsertEnt[] } {
  const byTag = new Map<string, InsertEnt[]>();
  const untagged: InsertEnt[] = [];
  for (const e of allInserts(doc)) {
    if (isProposed(e)) continue;
    const t = readTag(doc, e);
    if (!t.expects) continue;
    if (!t.assigned) {
      // (one in a group has to come out of it to be tagged)
      if (e.data?.[GROUPED]) continue;
      untagged.push(e);
      continue;
    }
    const k = t.full.toUpperCase().replace(/\s+/g, '');
    let l = byTag.get(k);
    if (!l) byTag.set(k, (l = []));
    l.push(e);
  }
  const duplicates = new Map([...byTag].filter(([, l]) => l.length > 1));
  return { duplicates, untagged };
}

function showTagCheck(app: App) {
  const doc = app.doc;
  const { duplicates, untagged } = tagProblems(doc);
  const label = (e: InsertEnt) => blockOf(doc, e)?.description || e.block;
  const dupRows: PaletteRow[] = [];
  for (const [tag, list] of [...duplicates].sort((a, b) => a[0].localeCompare(b[0]))) {
    for (const e of list) dupRows.push({ cells: ['Duplicate', readTag(doc, e).full || tag, label(e), e.layer], id: e.id, cls: 'sev-error' });
  }
  const unRows: PaletteRow[] = untagged.map((e) => ({ cells: ['Untagged', readTag(doc, e).full || '—', label(e), e.layer], id: e.id, cls: 'sev-warn' }));
  showPalette(app, {
    id: 'tagcheck',
    title: 'Tag Check',
    subtitle: `${duplicates.size} duplicate tag(s), ${untagged.length} untagged`,
    sections: [
      { title: 'Duplicate tags', columns: ['Issue', 'Tag', 'Symbol', 'Layer'], rows: dupRows, empty: 'No duplicate tags.' },
      { title: 'Untagged symbols', columns: ['Issue', 'Tag', 'Symbol', 'Layer'], rows: unRows, empty: 'Every taggable symbol has a tag.' },
    ],
    actions: [
      { label: 'Re-check', onClick: () => showTagCheck(app) },
      {
        label: 'Auto-tag untagged',
        primary: true,
        title: 'Assign the next free numbers to all untagged symbols',
        onClick: () => {
          const ids = tagProblems(app.doc).untagged.map((e) => e.id);
          if (!ids.length) return app.message('No untagged symbols.');
          app.select(ids, false);
          void app.run('AUTOTAG').then(() => isPaletteOpen('tagcheck') && showTagCheck(app));
        },
      },
    ],
  });
}

/** Assign tags to the given inserts (position order). Inside a transaction. */
export function autoTag(doc: Drawing, ents: InsertEnt[], band: number): { tagged: number; noPrefix: number } {
  const used = usedTagNumbers(doc);
  let tagged = 0;
  let noPrefix = 0;
  const order = orderByPosition(
    ents.map((e) => ({ id: e.id, p: e.p })),
    'columns',
    band,
  );
  for (const id of order) {
    const e = doc.get(id) as InsertEnt | undefined;
    if (!e) continue;
    const info = readTag(doc, e);
    const prefix = (info.prefix || blockOf(doc, e)?.pid?.tagPrefix || '').toUpperCase();
    if (!prefix) {
      noPrefix++;
      continue;
    }
    // tags of this kind were typed another way: go on like that
    const def = blockOf(doc, e);
    const next = def && info.mode === 'tag' && prefix === def.pid?.tagPrefix?.toUpperCase() ? nextInStyle(doc, def, used) : null;
    if (next) {
      if (next.prefix) doc.setSettings({ tagCounters: { ...(doc.settings.tagCounters ?? {}), [next.prefix]: next.n + 1 } });
      used.set(next.prefix, new Set(used.get(next.prefix)).add(next.n));
      doc.update(setAttrib(doc, e, info.tagAttr!, next.tag));
      tagged++;
      continue;
    }
    let set = used.get(prefix);
    if (!set) used.set(prefix, (set = new Set()));
    let n = doc.bumpTag(prefix, 101);
    while (set.has(n)) n = doc.bumpTag(prefix, 101);
    set.add(n);
    doc.update(writeTagNumber(doc, e, info.expects ? info : { ...info, mode: 'tag', tagAttr: 'TAG' }, prefix, n));
    tagged++;
  }
  return { tagged, noPrefix };
}

/**
 * Renumber inserts per tag prefix in position order (inside a transaction).
 * filter: prefix to renumber or '*' for all. Returns the number of symbols renumbered.
 */
export function renumberTags(
  doc: Drawing,
  ents: InsertEnt[],
  o: { filter: string; start: number; step: number; order: 'columns' | 'rows'; band: number },
): number {
  const groups = new Map<string, InsertEnt[]>();
  for (const e of ents) {
    const info = readTag(doc, e);
    if (!info.expects) continue;
    const pf = info.prefix || blockOf(doc, e)?.pid?.tagPrefix?.toUpperCase() || '';
    if (!pf || (o.filter !== '*' && pf !== o.filter)) continue;
    let l = groups.get(pf);
    if (!l) groups.set(pf, (l = []));
    l.push(e);
  }
  let count = 0;
  const step = Math.round(o.step) || 1;
  for (const [pf, list] of groups) {
    const ordered = orderByPosition(list.map((e) => ({ id: e.id, p: e.p })), o.order, o.band);
    let n = Math.round(o.start);
    for (const id of ordered) {
      const e = doc.get(id) as InsertEnt;
      doc.update(writeTagNumber(doc, e, readTag(doc, e), pf, n));
      count++;
      n += step;
    }
    const cur = doc.settings.tagCounters?.[pf] ?? 0;
    if (n > cur && step > 0) doc.setSettings({ tagCounters: { ...(doc.settings.tagCounters ?? {}), [pf]: n } });
  }
  return count;
}

export function registerTagging(app: App) {
  app.register({
    name: 'TAGNUMBER',
    aliases: ['TAGN', 'TAGNUM', 'TAGCOUNTER'],
    label: 'Tag Numbering',
    icon: SMART_ICONS.tagNumber,
    description: 'Set the next auto-tag number for a prefix (FV, PT, P ...). Enter or List opens the counter table.',
    run: async (ctx) => {
      const doc = ctx.doc;
      const s = await ctx.getString({ prompt: 'Enter tag prefix or [List]', default: 'List', options: ['List'] });
      const t = s.trim();
      if (!t || /^l(ist)?$/i.test(t)) {
        const r = await counterDialog(doc);
        if (!r) return;
        doc.tx('Tag counters', () => doc.setSettings({ tagCounters: r }));
        ctx.app.message(`${Object.keys(r).length} tag counter(s) saved.`, 'success');
        return;
      }
      const prefix = t.toUpperCase();
      const used = usedTagNumbers(doc).get(prefix);
      const max = used?.size ? Math.max(...used) : 0;
      const def = doc.settings.tagCounters?.[prefix] ?? Math.max(prefix === LINE_COUNTER ? 1001 : 101, max + 1);
      const n = await ctx.getNumber({ prompt: `Next number for ${prefix}${max ? ` (highest used ${max})` : ''}`, default: def });
      if (n === null || typeof n !== 'number' || !Number.isFinite(n)) return;
      const v = Math.round(n);
      doc.tx('Tag counter', () => doc.setSettings({ tagCounters: { ...(doc.settings.tagCounters ?? {}), [prefix]: v } }));
      ctx.app.message(`Next ${prefix} tag number: ${v}${max >= v ? ` (warning: ${prefix}-${max} already exists)` : ''}`, max >= v ? 'warn' : 'info');
    },
  });

  app.register({
    name: 'RENUMBER',
    aliases: ['RENUM', 'RETAG'],
    label: 'Renumber Tags',
    icon: SMART_ICONS.renumber,
    description: 'Renumber the TAG / LOOP attributes of selected symbols sequentially by position (left→right then top→bottom, or by rows), per prefix.',
    run: async (ctx) => {
      const doc = ctx.doc;
      const ids = await ctx.getSelection({ prompt: 'Select tagged symbols to renumber', filter: (e) => e.type === 'insert' && readTag(doc, e).expects });
      if (!ids.length) return ctx.print('No taggable symbols selected.');
      const ents = ids.map((id) => doc.get(id)).filter((e): e is InsertEnt => e?.type === 'insert');
      const prefixes = [...new Set(ents.map((e) => readTag(doc, e).prefix).filter(Boolean))].sort();
      ctx.print(`Prefixes in selection: ${prefixes.join(', ') || '(none)'}`);
      const filt = (await ctx.getString({ prompt: 'Prefix filter (* = all)', default: '*' })).trim().toUpperCase() || '*';
      const start = await ctx.getNumber({ prompt: 'Start number', default: 101 });
      if (start === null || typeof start !== 'number') return;
      const inc = await ctx.getNumber({ prompt: 'Increment', default: 1 });
      const step = typeof inc === 'number' && inc !== 0 ? Math.round(inc) : 1;
      const order = (await ctx.getKeyword('Numbering order', ['Columns', 'Rows'], 'Columns')) === 'Rows' ? 'rows' : 'columns';
      const band = 8 * sym(doc);
      let count = 0;
      const sel = new Set(ids);
      doc.tx('Renumber', () => {
        count = renumberTags(doc, ents, { filter: filt, start, step, order, band });
      });
      if (!count) return ctx.app.message(`No symbols with prefix ${filt} in the selection.`, 'warn');
      // warn about clashes with symbols outside the selection
      const { duplicates } = tagProblems(doc);
      let clashes = 0;
      for (const list of duplicates.values()) if (list.some((e) => sel.has(e.id)) && list.some((e) => !sel.has(e.id))) clashes++;
      ctx.app.message(`${count} symbol(s) renumbered${clashes ? `; ${clashes} tag(s) now clash with symbols outside the selection (run TAGCHECK)` : ''}.`, clashes ? 'warn' : 'info');
    },
  });

  app.register({
    name: 'TAGCHECK',
    aliases: ['TAGC', 'DUPTAGS', 'CHECKTAGS'],
    label: 'Tag Check',
    icon: SMART_ICONS.tagCheck,
    description: 'List duplicate tags and untagged symbols; click a row to zoom to it.',
    run: (ctx) => {
      showTagCheck(ctx.app);
      const { duplicates, untagged } = tagProblems(ctx.doc);
      ctx.print(`${duplicates.size} duplicate tag(s), ${untagged.length} untagged symbol(s).`);
    },
  });

  app.register({
    name: 'AUTOTAG',
    aliases: ['ATAG'],
    label: 'Auto-Tag',
    icon: SMART_ICONS.autoTag,
    description: 'Give untagged symbols the next free tag numbers (by prefix, in position order). Enter = all untagged symbols.',
    run: async (ctx) => {
      const doc = ctx.doc;
      let ids = await ctx.getSelection({ prompt: 'Select symbols to tag <all untagged>', filter: (e) => e.type === 'insert' });
      let ents = ids.map((id) => doc.get(id)).filter((e): e is InsertEnt => e?.type === 'insert');
      if (!ents.length) {
        ents = tagProblems(doc).untagged;
        ids = ents.map((e) => e.id);
      } else ents = ents.filter((e) => !readTag(doc, e).assigned && (readTag(doc, e).expects || !!pidKindOf(doc, e)));
      if (!ents.length) return ctx.print('Nothing to tag.');
      let res = { tagged: 0, noPrefix: 0 };
      doc.tx('Auto-tag', () => {
        res = autoTag(doc, ents, 8 * sym(doc));
      });
      ctx.app.message(`${res.tagged} symbol(s) tagged${res.noPrefix ? `, ${res.noPrefix} skipped (no tag prefix)` : ''}.`, 'info');
    },
  });

  // keep the tag check palette in sync with the drawing
  // (refreshed when idle; changes made during a command are picked up when it ends)
  let timer = 0;
  let stale = false;
  const refresh = () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (!isPaletteOpen('tagcheck') || !stale) return;
      if (app.active) return; // command-end will retry
      stale = false;
      showTagCheck(app);
    }, 250);
  };
  app.doc.on('change', (ch) => {
    if (!isPaletteOpen('tagcheck')) return;
    if (ch.full) return closePalette('tagcheck');
    stale = true;
    refresh();
  });
  app.on('command-end', () => stale && refresh());
}
