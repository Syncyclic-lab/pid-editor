// Persistent library state: preferences (favorites, recents, toggles) in localStorage and
// the user's own symbol library ("My Library") in IndexedDB (localStorage fallback).

import type { LibEntry } from './logic';

// ------------------------------------------------------------------ preferences

export type SymSource = 'builtin' | 'user' | 'drawing';

export interface SymRef {
  source: SymSource;
  name: string;
}

export const refKey = (r: SymRef) => `${r.source}:${r.name}`;

export function parseRefKey(k: string): SymRef | null {
  const i = k.indexOf(':');
  if (i < 0) return null;
  const source = k.slice(0, i) as SymSource;
  if (source !== 'builtin' && source !== 'user' && source !== 'drawing') return null;
  return { source, name: k.slice(i + 1) };
}

export interface LibPrefs {
  favorites: string[];
  recent: string[];
  promptAttrs: boolean;
  autoAlign: boolean;
  collapsed: Record<string, boolean>;
}

const PREFS_KEY = 'pid-editor.library.prefs.v1';
const DEFAULT_PREFS: LibPrefs = { favorites: [], recent: [], promptAttrs: true, autoAlign: true, collapsed: {} };

let prefs: LibPrefs | null = null;
const prefListeners = new Set<() => void>();

export function getPrefs(): LibPrefs {
  if (prefs) return prefs;
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(PREFS_KEY) : null;
    prefs = raw ? { ...structuredClone(DEFAULT_PREFS), ...JSON.parse(raw) } : structuredClone(DEFAULT_PREFS);
  } catch {
    prefs = structuredClone(DEFAULT_PREFS);
  }
  return prefs!;
}

export function setPrefs(patch: Partial<LibPrefs>) {
  prefs = { ...getPrefs(), ...patch };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore */
  }
  prefListeners.forEach((f) => f());
}

export function onPrefs(fn: () => void): () => void {
  prefListeners.add(fn);
  return () => prefListeners.delete(fn);
}

export function isFavorite(r: SymRef): boolean {
  return getPrefs().favorites.includes(refKey(r));
}

export function toggleFavorite(r: SymRef) {
  const k = refKey(r);
  const f = getPrefs().favorites;
  setPrefs({ favorites: f.includes(k) ? f.filter((x) => x !== k) : [...f, k] });
}

export function pushRecent(r: SymRef) {
  const k = refKey(r);
  setPrefs({ recent: [k, ...getPrefs().recent.filter((x) => x !== k)].slice(0, 12) });
}

// ------------------------------------------------------------------ My Library

const DB_NAME = 'pid-editor-library';
const STORE = 'symbols';
const LS_KEY = 'pid-editor.userlib.v1';

let entries: Map<string, LibEntry> | null = null;
let loading: Promise<Map<string, LibEntry>> | null = null;
const libListeners = new Set<() => void>();

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'name' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readAll(): Promise<LibEntry[]> {
  const db = await openDb();
  if (db) {
    try {
      return await new Promise<LibEntry[]>((resolve, reject) => {
        const tx = db.transaction(STORE, 'readonly');
        const r = tx.objectStore(STORE).getAll();
        r.onsuccess = () => resolve(r.result as LibEntry[]);
        r.onerror = () => reject(r.error);
      });
    } catch {
      /* fall through */
    } finally {
      db.close();
    }
  }
  try {
    const raw = localStorage.getItem(LS_KEY);
    return raw ? (JSON.parse(raw) as LibEntry[]) : [];
  } catch {
    return [];
  }
}

async function writeOps(put: LibEntry[], del: string[]) {
  const db = await openDb();
  if (db) {
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        const st = tx.objectStore(STORE);
        for (const e of put) st.put(structuredClone(e));
        for (const n of del) st.delete(n);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      return;
    } catch {
      /* fall back to localStorage */
    } finally {
      db.close();
    }
  }
  try {
    localStorage.setItem(LS_KEY, JSON.stringify([...(entries?.values() ?? [])]));
  } catch {
    /* quota */
  }
}

/** Load My Library (cached after the first call). */
export async function loadUserLib(): Promise<Map<string, LibEntry>> {
  if (entries) return entries;
  if (!loading) {
    loading = readAll().then((list) => {
      entries = new Map(list.filter((e) => e && e.def && e.name).map((e) => [e.name, e]));
      return entries;
    });
  }
  return loading;
}

/** Cached entries (empty until loadUserLib resolved). */
export function userLibSync(): Map<string, LibEntry> {
  return entries ?? new Map();
}

export function onUserLib(fn: () => void): () => void {
  libListeners.add(fn);
  return () => libListeners.delete(fn);
}

function notify() {
  libListeners.forEach((f) => {
    try {
      f();
    } catch (e) {
      console.error(e);
    }
  });
}

export async function putUserSymbols(list: LibEntry[]) {
  const m = await loadUserLib();
  for (const e of list) m.set(e.name, { ...e, added: e.added ?? Date.now() });
  await writeOps(list.map((e) => m.get(e.name)!), []);
  notify();
}

export async function deleteUserSymbol(name: string) {
  const m = await loadUserLib();
  if (!m.delete(name)) return;
  await writeOps([], [name]);
  notify();
}

export async function renameUserSymbol(from: string, to: string) {
  const m = await loadUserLib();
  const e = m.get(from);
  if (!e || m.has(to)) return false;
  m.delete(from);
  const n: LibEntry = { ...e, name: to, def: { ...e.def, name: to } };
  m.set(to, n);
  await writeOps([n], [from]);
  notify();
  return true;
}
