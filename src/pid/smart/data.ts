// Pure data helpers for the smart P&ID tools: CSV, line numbers, tags, revisions,
// content hashing and baseline diffs. No DOM / app dependencies (unit tested).

import type { Entity } from '../../core/types';

// ------------------------------------------------------------------- CSV

export function csvEscape(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'number' ? (Number.isFinite(v) ? String(v) : '') : String(v);
  if (/[",\r\n]/.test(s) || /^\s|\s$/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/** RFC 4180 CSV (CRLF line endings). */
export function toCSV(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map(csvEscape).join(',')];
  for (const r of rows) lines.push(headers.map((_, i) => csvEscape(r[i])).join(','));
  return lines.join('\r\n') + '\r\n';
}

// ----------------------------------------------------------- line numbers

export interface LineNumberParts {
  size?: string;
  service?: string;
  seq?: string | number;
  spec?: string;
  insulation?: string;
}

/** Compose a line number like 2"-P-1001-A1A(-insulation). Empty parts are skipped. */
export function composeLineNumber(p: LineNumberParts, sep = '-'): string {
  return [p.size, p.service, p.seq, p.spec, p.insulation]
    .map((x) => (x === undefined || x === null ? '' : String(x).trim()))
    .filter(Boolean)
    .join(sep);
}

// ------------------------------------------------------------------- tags

export interface ParsedTag {
  /** Text before the number including any separator, e.g. 'FV-'. */
  head: string;
  /** Letters of the prefix, e.g. 'FV'. */
  prefix: string;
  num: number;
  /** Digit count of the original number (for zero padding). */
  width: number;
  /** Text after the number, e.g. 'A' in P-101A. */
  suffix: string;
}

/** Split a tag like 'FV-101', 'P-101A', 'HV101', '10-PT-0042' at its last number group. */
export function parseTag(s: string): ParsedTag | null {
  const t = (s ?? '').trim();
  const m = /^(.*?)(\d+)(\D*)$/.exec(t);
  if (!m) return null;
  const head = m[1];
  return { head, prefix: tagPrefixOf(head), num: parseInt(m[2], 10), width: m[2].length, suffix: m[3] };
}

/** Normalised prefix letters from a tag head ('FV-' -> 'FV', '10-PT-' -> '10-PT'). */
export function tagPrefixOf(head: string): string {
  return head.replace(/[\s\-_./]+$/, '').toUpperCase();
}

export function formatTag(head: string, num: number, width = 0, suffix = ''): string {
  const n = String(num);
  return head + (width > n.length ? n.padStart(width, '0') : n) + suffix;
}

/** A tag value counts as assigned when it has a number and no placeholder characters. */
export function isAssignedTag(v: string | undefined | null): boolean {
  const s = (v ?? '').trim();
  return !!s && /\d/.test(s) && !/[?#]/.test(s);
}

// --------------------------------------------------------------- revisions

/** Next revision label: '1'->'2', 'A'->'B', 'Z'->'AA', 'P1'->'P2', 'B.3'->'B.4', ''->'1'. */
export function nextRevision(r: string | undefined | null): string {
  const s = (r ?? '').trim();
  if (!s) return '1';
  const m = /^(.*?)(\d+)$/.exec(s);
  if (m) return m[1] + String(parseInt(m[2], 10) + 1).padStart(m[2].length, '0');
  if (/^[A-Za-z]+$/.test(s)) {
    const upper = s === s.toUpperCase();
    const chars = s.toUpperCase().split('');
    let i = chars.length - 1;
    while (i >= 0) {
      if (chars[i] === 'Z') {
        chars[i] = 'A';
        i--;
      } else {
        chars[i] = String.fromCharCode(chars[i].charCodeAt(0) + 1);
        break;
      }
    }
    const res = (i < 0 ? 'A' : '') + chars.join('');
    return upper ? res : res.toLowerCase();
  }
  return s + '1';
}

// ---------------------------------------------------------------- hashing

function normNum(n: number): number {
  if (!Number.isFinite(n)) return n;
  const r = Number(n.toPrecision(10));
  return Object.is(r, -0) ? 0 : r;
}

/** JSON with sorted keys and rounded numbers (stable across key order / float noise). */
export function stableStringify(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number') return JSON.stringify(normNum(v));
  if (typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map((x) => (x === undefined ? 'null' : stableStringify(x))).join(',') + ']';
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(o[k])).join(',') + '}';
  }
  return 'null';
}

/** 53-bit string hash (cyrb53) as base-36 text. */
export function hashString(str: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

const hashCache = new WeakMap<object, string>();

/** Content hash of an entity, ignoring its id and draw order. Cached per (immutable) object. */
export function entityHash(e: Entity): string {
  const c = hashCache.get(e);
  if (c) return c;
  const { id: _id, z: _z, ...rest } = e as Entity & { z?: number };
  void _id;
  void _z;
  const h = hashString(stableStringify(rest));
  hashCache.set(e, h);
  return h;
}

export interface Snapshot {
  /** id -> content hash */
  hashes: Record<string, string>;
}

export interface Diff {
  added: string[];
  modified: string[];
  deleted: string[];
}

/** Compare the current entities with a baseline snapshot. */
export function diffSnapshot(base: Snapshot, current: Iterable<Entity>, include: (e: Entity) => boolean = () => true): Diff {
  const added: string[] = [];
  const modified: string[] = [];
  const seen = new Set<string>();
  for (const e of current) {
    if (!include(e)) {
      if (base.hashes[e.id] !== undefined) seen.add(e.id);
      continue;
    }
    const h = base.hashes[e.id];
    if (h === undefined) added.push(e.id);
    else {
      seen.add(e.id);
      if (h !== entityHash(e)) modified.push(e.id);
    }
  }
  const deleted = Object.keys(base.hashes).filter((id) => !seen.has(id));
  return { added, modified, deleted };
}
