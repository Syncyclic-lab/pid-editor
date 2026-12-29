// Native project format (.pidx JSON), save/open, autosave and crash recovery.

import type { App } from '../app/app';
import { dropUnusedImages } from '../core/images';
import type { DrawingJSON } from '../core/types';

const DB = 'pid-editor';
const DB_VERSION = 2;
const STORE = 'kv';
const ASSET_STORE = 'assets';

let dbPromise: Promise<IDBDatabase> | null = null;

function idb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB, DB_VERSION);
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
        if (!db.objectStoreNames.contains(ASSET_STORE)) db.createObjectStore(ASSET_STORE);
      };
      r.onsuccess = () => {
        const db = r.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        db.onclose = () => {
          dbPromise = null;
        };
        resolve(db);
      };
      r.onerror = () => {
        dbPromise = null;
        reject(r.error);
      };
    });
  }
  return dbPromise;
}

export async function kvSet(key: string, val: unknown) {
  const db = await idb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(val, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  const db = await idb();
  return await new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const r = tx.objectStore(STORE).get(key);
    r.onsuccess = () => resolve(r.result as T);
    r.onerror = () => reject(r.error);
  });
}

export async function kvDel(key: string) {
  const db = await idb();
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

const prefixRange = (prefix: string) => IDBKeyRange.bound(prefix, prefix + String.fromCharCode(0xffff));

/** Keys of the kv store starting with prefix. */
export async function kvKeys(prefix: string): Promise<string[]> {
  const db = await idb();
  return await new Promise<string[]>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const r = tx.objectStore(STORE).getAllKeys(prefixRange(prefix));
    r.onsuccess = () => resolve((r.result as IDBValidKey[]).map(String));
    r.onerror = () => reject(r.error);
  });
}

/** Delete every kv entry whose key starts with prefix. */
export async function kvDelPrefix(prefix: string) {
  const db = await idb();
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(prefixRange(prefix));
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

/**
 * Store the autosave record and its assets in one transaction, so a recovered drawing never gets assets
 * of another state. Only assets that differ from `saved` (what this tab stored last) are written, and
 * assets the record does not use are deleted. The asset store belongs to the autosave alone: drawing
 * sets keep their data in the kv store.
 */
async function writeAutosave(rec: AutosaveRecord, assets: Map<string, string>, saved: Map<string, string>) {
  const now = new Map(assets);
  const db = await idb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE, ASSET_STORE], 'readwrite');
    const kv = tx.objectStore(STORE);
    const st = tx.objectStore(ASSET_STORE);
    let failure: unknown = null;
    tx.oncomplete = () => resolve();
    // running out of quota aborts the transaction without an error event
    tx.onabort = () => reject(failure ?? tx.error);
    const step = (fn: () => void) => () => {
      try {
        fn();
      } catch (e) {
        failure = e;
        tx.abort();
      }
    };
    const owner = kv.get(AUTOSAVE_OWNER_KEY);
    owner.onsuccess = step(() => {
      // another tab replaced (or cleared) the autosave: what this tab stored before is gone
      const mine = owner.result === TAB_ID;
      const keys = st.getAllKeys();
      keys.onsuccess = step(() => {
        for (const k of keys.result) if (!now.has(String(k))) st.delete(k);
        for (const [k, v] of now) if (!mine || saved.get(k) !== v) st.put(v, k);
        kv.put(TAB_ID, AUTOSAVE_OWNER_KEY);
        kv.put(rec, AUTOSAVE_KEY);
      });
    });
  });
  saved.clear();
  for (const [k, v] of now) saved.set(k, v);
}

async function loadAssets(keys: string[]): Promise<Record<string, string>> {
  if (!keys.length) return {};
  const db = await idb();
  return await new Promise<Record<string, string>>((resolve, reject) => {
    const tx = db.transaction(ASSET_STORE, 'readonly');
    const st = tx.objectStore(ASSET_STORE);
    const out: Record<string, string> = {};
    let pending = keys.length;
    for (const k of keys) {
      const req = st.get(k);
      req.onsuccess = () => {
        if (typeof req.result === 'string') out[k] = req.result;
        if (--pending === 0) resolve(out);
      };
      req.onerror = () => reject(req.error);
    }
  });
}

let fileHandle: any = null;

/** Project JSON for saving: runs the app's save transforms (e.g. a drawing-set sheet embeds its source page). */
export async function serialize(app: App): Promise<string> {
  let json = dropUnusedImages(app.doc.toJSON());
  for (const t of app.saveTransforms) json = await t(json);
  return JSON.stringify(json);
}

export function parseProject(text: string): DrawingJSON {
  const j = JSON.parse(text);
  if (j?.format !== 'pidx') throw new Error('Not a P&ID Studio project file');
  return j;
}

export async function openProjectFile(file: File, app: App) {
  const j = parseProject(await file.text());
  j.info = { ...j.info, fileName: file.name, source: 'project' };
  app.doc.load(app.transformOpened(j));
  fileHandle = null;
  app.zoomExtents();
}

/** Save (to the same file handle when the File System Access API is available). */
export async function saveProject(app: App, saveAs = false) {
  const data = await serialize(app);
  let name = app.doc.info.fileName && /\.pidx$/i.test(app.doc.info.fileName) ? app.doc.info.fileName : app.baseName() + '.pidx';
  const w = window as any;
  if (w.showSaveFilePicker) {
    try {
      if (!fileHandle || saveAs) {
        fileHandle = await w.showSaveFilePicker({
          suggestedName: name,
          types: [{ description: 'P&ID Studio project', accept: { 'application/json': ['.pidx'] } }],
        });
      }
      const ws = await fileHandle.createWritable();
      await ws.write(data);
      await ws.close();
      name = fileHandle.name ?? name;
    } catch (e: any) {
      if (e?.name === 'AbortError') return false;
      console.warn('File System Access save failed, falling back to download', e);
      await app.saveBlob(new Blob([data], { type: 'application/json' }), name);
    }
  } else {
    await app.saveBlob(new Blob([data], { type: 'application/json' }), name);
  }
  app.doc.info.fileName = name;
  app.doc.savedRevision = app.doc.revision;
  app.emit('saved', name);
  app.message(`Saved ${name}`, 'success');
  return true;
}

export function resetFileHandle() {
  fileHandle = null;
}

// ------------------------------------------------------------- autosave

const AUTOSAVE_KEY = 'autosave';
/** Which tab wrote the autosave last (all tabs share one). */
const AUTOSAVE_OWNER_KEY = 'autosave-owner';
const TAB_ID = Math.random().toString(36).slice(2);
let timer = 0;

interface AutosaveRecord {
  time: number;
  name: string;
  data: DrawingJSON;
  assetKeys?: string[];
}

export function installAutosave(app: App) {
  let lastSaved = -1;
  let saving = false;
  let dirtyWhileSaving = false;
  /** Assets this tab stored with its last autosave. */
  const savedAssets = new Map<string, string>();

  const scheduleIdle = (fn: () => void) => {
    const ric = (window as any).requestIdleCallback as ((cb: () => void, opts?: { timeout: number }) => number) | undefined;
    if (ric) ric(fn, { timeout: 2000 });
    else fn();
  };

  const doSave = async () => {
    timer = 0;
    if (!app.settings.autosave) return;
    if (app.doc.revision === lastSaved) return;
    if (!app.doc.entities.size) return;
    // sheets of a drawing set are persisted by the sheet set manager
    if (app.doc.info.props?.['sheet.package']) return;
    if (saving) {
      dirtyWhileSaving = true;
      return;
    }
    saving = true;
    dirtyWhileSaving = false;
    try {
      const rev = app.doc.revision;
      const data: DrawingJSON = {
        format: 'pidx',
        version: 1,
        info: app.doc.info,
        settings: app.doc.settings,
        layers: [...app.doc.layers.values()],
        linetypes: [...app.doc.linetypes.values()],
        blocks: [...app.doc.blocks.values()],
        entities: app.doc.sorted(),
        assets: {},
        nextId: (app.doc as any).nextId,
      };
      const rec: AutosaveRecord = {
        time: Date.now(),
        name: app.doc.info.fileName || app.doc.info.title,
        data,
        assetKeys: [...app.doc.assets.keys()],
      };
      await writeAutosave(rec, app.doc.assets, savedAssets);
      lastSaved = rev;
    } catch (e) {
      console.warn('autosave failed', e);
    } finally {
      saving = false;
      if (dirtyWhileSaving) scheduleDebounced();
    }
  };

  const scheduleDebounced = () => {
    if (timer) clearTimeout(timer);
    timer = window.setTimeout(() => scheduleIdle(() => void doSave()), 5000);
  };

  app.doc.on('change', (ch) => {
    // a replaced drawing: let go of the old one's assets
    if (ch.full) savedAssets.clear();
    scheduleDebounced();
  });
  window.addEventListener('beforeunload', (e) => {
    if (app.doc.dirty && app.doc.entities.size) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

export async function getAutosave(): Promise<{ time: number; name: string; data: DrawingJSON } | undefined> {
  try {
    const rec = await kvGet<AutosaveRecord>(AUTOSAVE_KEY);
    if (!rec) return undefined;
    if (rec.assetKeys?.length) {
      const restored = await loadAssets(rec.assetKeys);
      rec.data = { ...rec.data, assets: { ...restored, ...(rec.data.assets ?? {}) } };
    }
    return rec;
  } catch {
    return undefined;
  }
}

export async function clearAutosave() {
  try {
    const db = await idb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE, ASSET_STORE], 'readwrite');
      tx.objectStore(STORE).delete(AUTOSAVE_KEY);
      tx.objectStore(STORE).delete(AUTOSAVE_OWNER_KEY);
      tx.objectStore(ASSET_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  } catch {
    /* ignore */
  }
}

export function registerProjectIO(app: App) {
  app.registerImporter({
    id: 'pidx',
    label: 'P&ID Studio project (*.pidx)',
    exts: ['.pidx', '.json'],
    open: (f, a) => openProjectFile(f, a),
  });
  app.registerExporter({
    id: 'pidx',
    label: 'P&ID Studio project (.pidx)',
    ext: '.pidx',
    export: async (a) => new Blob([await serialize(a)], { type: 'application/json' }),
  });
}
