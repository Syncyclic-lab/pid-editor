// Native project format (.pidx JSON), save/open, autosave and crash recovery.

import type { App } from '../app/app';
import type { DrawingJSON } from '../core/types';

const DB = 'pid-editor';
const STORE = 'kv';

function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export async function kvSet(key: string, val: unknown) {
  const db = await idb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(val, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  const db = await idb();
  const v = await new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const r = tx.objectStore(STORE).get(key);
    r.onsuccess = () => resolve(r.result as T);
    r.onerror = () => reject(r.error);
  });
  db.close();
  return v;
}

export async function kvDel(key: string) {
  const db = await idb();
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
  db.close();
}

let fileHandle: any = null;

export function serialize(app: App): string {
  return JSON.stringify(app.doc.toJSON());
}

export function parseProject(text: string): DrawingJSON {
  const j = JSON.parse(text);
  if (j?.format !== 'pidx') throw new Error('Not a P&ID Studio project file');
  return j;
}

export async function openProjectFile(file: File, app: App) {
  const j = parseProject(await file.text());
  j.info = { ...j.info, fileName: file.name, source: 'project' };
  app.doc.load(j);
  fileHandle = null;
  app.zoomExtents();
}

/** Save (to the same file handle when the File System Access API is available). */
export async function saveProject(app: App, saveAs = false) {
  const data = serialize(app);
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
let timer = 0;

export function installAutosave(app: App) {
  let lastSaved = -1;
  const doSave = async () => {
    timer = 0;
    if (!app.settings.autosave) return;
    if (app.doc.revision === lastSaved) return;
    if (!app.doc.entities.size) return;
    try {
      await kvSet(AUTOSAVE_KEY, { time: Date.now(), name: app.doc.info.fileName || app.doc.info.title, data: app.doc.toJSON() });
      lastSaved = app.doc.revision;
    } catch (e) {
      console.warn('autosave failed', e);
    }
  };
  app.doc.on('change', () => {
    if (!timer) timer = window.setTimeout(doSave, 4000);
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
    return await kvGet(AUTOSAVE_KEY);
  } catch {
    return undefined;
  }
}

export async function clearAutosave() {
  try {
    await kvDel(AUTOSAVE_KEY);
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
    export: async (a) => new Blob([serialize(a)], { type: 'application/json' }),
  });
}
