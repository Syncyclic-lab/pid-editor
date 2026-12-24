// Drawing-set persistence in IndexedDB: the source PDF is kept once as a raw Blob (never
// base64 inside a drawing), each edited sheet as its own DrawingJSON, plus the set index.

import type { DrawingJSON } from '../core/types';
import type { PdfImportOptions } from '../io/pdf/options';
import { kvDel, kvDelPrefix, kvGet, kvKeys, kvSet } from '../io/project';

export type SheetStatus = 'source' | 'opened' | 'edited';
export type SheetMode = 'auto' | 'vector' | 'underlay' | 'both';

export interface SheetMeta {
  /** 1-based page number in the source PDF. */
  page: number;
  /** PDF page label (e.g. 'A-3'), when the PDF defines them. */
  label: string;
  drawingNo: string;
  title: string;
  rev: string;
  /** Bookmark title of this page, if any. */
  bookmark: string;
  /** Group (from bookmarks or drawing-number series). */
  group: string;
  paper: string;
  /** Text runs on the page (0 = probably a scan). */
  textItems: number;
  tags: string[];
  /** Lower-cased search text. */
  search: string;
  status: SheetStatus;
  /** Edited, but only with PHA working checkboxes and notes: exports can use the original page. */
  marksOnly?: boolean;
  flagged: boolean;
  /** How the sheet was converted when it was opened. */
  mode?: Exclude<SheetMode, 'auto'>;
  indexed: boolean;
  /** A sheet without text was searched for lettering drawn as lines. */
  lettering?: boolean;
}

export interface SetMeta {
  v: 1;
  id: string;
  name: string;
  size: number;
  pages: number;
  created: number;
  opened: number;
  sheets: SheetMeta[];
  /** Import defaults for sheets opened from this set. */
  defaults: Omit<PdfImportOptions, 'page' | 'mode'> & { mode: SheetMode };
  tabs: number[];
  active: number;
  /** Grouping source: 'bookmarks' | 'series' | ''. */
  grouping: string;
  /** PHA register (nodes, recommendations, workspace) of this set. */
  pha?: unknown;
  /** Started over: the next opening treats the file as new. */
  fresh?: boolean;
}

const kMeta = (id: string) => `set:${id}`;
const kSrc = (id: string) => `set-src:${id}`;
const kSheet = (id: string, page: number) => `set-sheet:${id}:${page}`;
const kText = (id: string) => `set-text:${id}`;
const LAST = 'set-last';

export const saveSetMeta = (m: SetMeta) => kvSet(kMeta(m.id), m);
export const loadSetMeta = (id: string) => kvGet<SetMeta>(kMeta(id));
export const putSource = (id: string, blob: Blob) => kvSet(kSrc(id), blob);
export const getSource = (id: string) => kvGet<Blob>(kSrc(id));
export const putSheet = (id: string, page: number, json: DrawingJSON) => kvSet(kSheet(id, page), json);
export const getSheet = (id: string, page: number) => kvGet<DrawingJSON>(kSheet(id, page));
export const delSheet = (id: string, page: number) => kvDel(kSheet(id, page));
/** Full page text per sheet (search index), stored apart from the set index to keep that small. */
export const putTexts = (id: string, texts: string[]) => kvSet(kText(id), texts);
export const getTexts = async (id: string) => (await kvGet<string[]>(kText(id))) ?? [];
export const setLastSet = (id: string | null) => (id ? kvSet(LAST, id) : kvDel(LAST));
export const getLastSet = () => kvGet<string>(LAST);

/** All stored drawing sets, most recently opened first. */
export async function listSets(): Promise<SetMeta[]> {
  const keys = await kvKeys('set:');
  const metas = await Promise.all(keys.map((k) => kvGet<SetMeta>(k)));
  return metas.filter((m): m is SetMeta => !!m && m.v === 1).sort((a, b) => b.opened - a.opened);
}

export async function deleteSet(id: string) {
  await kvDelPrefix(`set-sheet:${id}:`);
  await kvDel(kSrc(id));
  await kvDel(kText(id));
  await kvDel(kMeta(id));
  if ((await getLastSet()) === id) await setLastSet(null);
}

/**
 * Delete all work on a set but keep its source PDF, so it opens again like a file never opened before.
 * Fails when edited sheets could not be deleted: opening would bring them back.
 */
export async function resetSet(id: string) {
  const meta = await loadSetMeta(id);
  if (!meta) return;
  await kvDelPrefix(`set-sheet:${id}:`);
  if ((await kvKeys(`set-sheet:${id}:`)).length) throw new Error('The edited sheets could not be deleted from this browser.');
  const { pha: _pha, ...rest } = meta;
  void _pha;
  const sheets = meta.sheets.map((s): SheetMeta => {
    const { marksOnly: _m, ...sheet } = s;
    void _m;
    return { ...sheet, status: 'source', flagged: false };
  });
  await saveSetMeta({ ...rest, sheets, tabs: [], active: 0, fresh: true });
}

/** Source PDF bytes of a set (for overlay export of a sheet); null when it is not in this browser. */
export async function sourceBytes(id: string): Promise<Uint8Array | null> {
  try {
    const b = await getSource(id);
    return b ? new Uint8Array(await b.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

/** Stable id for a source file: name, size, date and a hash of its first and last 256 KB. */
export async function fileId(file: File): Promise<string> {
  const K = 256 * 1024;
  const head = new Uint8Array(await file.slice(0, K).arrayBuffer());
  const tail = new Uint8Array(await file.slice(Math.max(0, file.size - K)).arrayBuffer());
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const mix = (bytes: Uint8Array) => {
    for (let i = 0; i < bytes.length; i++) {
      h1 = Math.imul(h1 ^ bytes[i], 16777619);
      h2 = Math.imul(h2 ^ bytes[i], 2246822519) ^ (h2 >>> 13);
    }
  };
  mix(head);
  mix(tail);
  mix(new TextEncoder().encode(`${file.name}|${file.size}`));
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
}
