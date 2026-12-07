// Find & replace over drawing text (pure logic, no DOM): text, mtext, dimension text
// overrides, block attribute values and entity engineering data.

import type { DimensionEnt, Entity, InsertEnt, MTextEnt, TextEnt } from '../../core/types';

export interface FindOptions {
  matchCase?: boolean;
  wholeWord?: boolean;
  /** Search text / mtext / dimension text overrides (default true). */
  text?: boolean;
  /** Search block attribute values (default true). */
  attribs?: boolean;
  /** Search entity engineering data values (default true). */
  data?: boolean;
}

export type FindField = { k: 'text' } | { k: 'dimtext' } | { k: 'attrib'; index: number; tag: string } | { k: 'data'; key: string };

export interface FindHit {
  id: string;
  type: Entity['type'];
  layer: string;
  field: FindField;
  /** Full field value. */
  value: string;
  /** Number of matches in the field. */
  count: number;
  /** Offset / length of the first match. */
  index: number;
  length: number;
}

const WORD = '[\\p{L}\\p{N}_]';

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Regular expression for a find string (global). Null for an empty query. */
export function findRegex(query: string, opts: FindOptions = {}): RegExp | null {
  if (!query) return null;
  let src = escapeRe(query);
  if (opts.wholeWord) src = `(?<!${WORD})${src}(?!${WORD})`;
  return new RegExp(src, 'gu' + (opts.matchCase ? '' : 'i'));
}

/** Searchable fields of an entity. */
export function entityFields(e: Entity, opts: FindOptions = {}): { field: FindField; value: string }[] {
  const out: { field: FindField; value: string }[] = [];
  if (opts.text !== false) {
    if (e.type === 'text' || e.type === 'mtext') out.push({ field: { k: 'text' }, value: e.text });
    else if (e.type === 'dimension' && e.text !== undefined) out.push({ field: { k: 'dimtext' }, value: e.text });
  }
  if (opts.attribs !== false && e.type === 'insert') {
    e.attribs.forEach((a, index) => out.push({ field: { k: 'attrib', index, tag: a.tag }, value: a.value ?? '' }));
  }
  if (opts.data !== false && e.data) {
    for (const [key, v] of Object.entries(e.data)) if (typeof v === 'string') out.push({ field: { k: 'data', key }, value: v });
  }
  return out;
}

/** All fields matching the query, in the given entity order. */
export function findInEntities(entities: Iterable<Entity>, query: string, opts: FindOptions = {}): FindHit[] {
  const re = findRegex(query, opts);
  if (!re) return [];
  const hits: FindHit[] = [];
  for (const e of entities) {
    for (const { field, value } of entityFields(e, opts)) {
      re.lastIndex = 0;
      const all = [...value.matchAll(re)];
      if (!all.length) continue;
      hits.push({ id: e.id, type: e.type, layer: e.layer, field, value, count: all.length, index: all[0].index ?? 0, length: all[0][0].length });
    }
  }
  return hits;
}

/** Replace every match in a string. Returns the new string and the number of replacements. */
export function replaceInString(value: string, query: string, repl: string, opts: FindOptions = {}): { value: string; count: number } {
  const re = findRegex(query, opts);
  if (!re) return { value, count: 0 };
  let count = 0;
  const out = value.replace(re, () => {
    count++;
    return repl;
  });
  return { value: out, count };
}

/** Value of a field of an entity (undefined when the field no longer exists). */
export function fieldValue(e: Entity, f: FindField): string | undefined {
  switch (f.k) {
    case 'text':
      return e.type === 'text' || e.type === 'mtext' ? e.text : undefined;
    case 'dimtext':
      return e.type === 'dimension' ? e.text : undefined;
    case 'attrib':
      return e.type === 'insert' ? e.attribs[f.index]?.value : undefined;
    case 'data':
      return e.data?.[f.key];
  }
}

/** Copy of an entity with one field set to a new value. */
export function withFieldValue(e: Entity, f: FindField, value: string): Entity {
  switch (f.k) {
    case 'text':
      if (e.type === 'text') return { ...(e as TextEnt), text: value };
      if (e.type === 'mtext') return { ...(e as MTextEnt), text: value };
      return e;
    case 'dimtext':
      return e.type === 'dimension' ? { ...(e as DimensionEnt), text: value } : e;
    case 'attrib': {
      if (e.type !== 'insert' || !e.attribs[f.index]) return e;
      const attribs = e.attribs.map((a, i) => (i === f.index ? { ...a, value } : a));
      return { ...(e as InsertEnt), attribs };
    }
    case 'data':
      return { ...e, data: { ...(e.data ?? {}), [f.key]: value } } as Entity;
  }
}

/** Replace in one field of an entity. Returns null when nothing changed. */
export function replaceInField(e: Entity, f: FindField, query: string, repl: string, opts: FindOptions = {}): { entity: Entity; count: number } | null {
  const v = fieldValue(e, f);
  if (v === undefined) return null;
  const r = replaceInString(v, query, repl, opts);
  if (!r.count || r.value === v) return null;
  return { entity: withFieldValue(e, f, r.value), count: r.count };
}

/** Replace in every searchable field of the given entities. Returns the changed copies. */
export function replaceAllIn(entities: Iterable<Entity>, query: string, repl: string, opts: FindOptions = {}): { changed: Entity[]; count: number } {
  const changed: Entity[] = [];
  let count = 0;
  for (const e0 of entities) {
    let e = e0;
    for (const { field } of entityFields(e0, opts)) {
      const r = replaceInField(e, field, query, repl, opts);
      if (r) {
        e = r.entity;
        count += r.count;
      }
    }
    if (e !== e0) changed.push(e);
  }
  return { changed, count };
}

/** Short label of a field for the results list. */
export function fieldLabel(h: Pick<FindHit, 'type' | 'field'>): string {
  switch (h.field.k) {
    case 'text':
      return h.type === 'mtext' ? 'Multiline text' : 'Text';
    case 'dimtext':
      return 'Dimension text';
    case 'attrib':
      return `Attribute ${h.field.tag}`;
    case 'data':
      return `Data: ${h.field.key}`;
  }
}

/** Context snippet around the first match (single line). */
export function snippet(h: Pick<FindHit, 'value' | 'index' | 'length'>, ctx = 24): { before: string; match: string; after: string } {
  const v = h.value.replace(/\r?\n/g, ' ');
  const a = Math.max(0, h.index - ctx);
  const b = Math.min(v.length, h.index + h.length + ctx);
  return {
    before: (a > 0 ? '…' : '') + v.slice(a, h.index),
    match: v.slice(h.index, h.index + h.length),
    after: v.slice(h.index + h.length, b) + (b < v.length ? '…' : ''),
  };
}
