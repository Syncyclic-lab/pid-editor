import { DEFAULT_LINETYPES } from './linetypes';
import type {
  BlockDef,
  DocSettings,
  DrawingInfo,
  DrawingJSON,
  Entity,
  Layer,
  Linetype,
  NewEntity,
} from './types';

export type Op =
  | { k: 'ent'; id: string; before: Entity | null; after: Entity | null }
  | { k: 'layer'; name: string; before: Layer | null; after: Layer | null }
  | { k: 'block'; name: string; before: BlockDef | null; after: BlockDef | null }
  | { k: 'lt'; name: string; before: Linetype | null; after: Linetype | null }
  | { k: 'asset'; id: string; before: string | null; after: string | null }
  | { k: 'settings'; before: DocSettings; after: DocSettings }
  | { k: 'info'; before: DrawingInfo; after: DrawingInfo };

export interface ChangeSet {
  /** Entity ids that were added, removed or modified. */
  entities: Set<string>;
  added: Set<string>;
  removed: Set<string>;
  layers: boolean;
  /** Specific layer names modified in this change. */
  layerNames: Set<string>;
  /** Layer names whose visual style (color/linetype/lineweight) changed or were added/removed. */
  layerStyleChanged: Set<string>;
  blocks: Set<string>;
  linetypes: boolean;
  settings: boolean;
  /** Specific DocSettings keys that changed. */
  settingKeys: Set<string>;
  info: boolean;
  assets: boolean;
  /** Whole drawing replaced (load/new). */
  full: boolean;
}

/** Changes made elsewhere (a live session host), applied as-is: not undoable, never dirty. */
export interface RemotePatch {
  ents?: Entity[];
  removed?: string[];
  layers?: Layer[];
  layersRemoved?: string[];
  blocks?: BlockDef[];
  blocksRemoved?: string[];
  linetypes?: Linetype[];
  assets?: Record<string, string | null>;
  settings?: DocSettings;
  info?: DrawingInfo;
}

export interface HistoryEntry {
  label: string;
  ops: Op[];
}

type Listener<T> = (arg: T) => void;

export const DEFAULT_SETTINGS: DocSettings = {
  units: 'mm',
  ltscale: 1,
  symbolScale: 1,
  textHeight: 2.5,
  currentLayer: '0',
  gridSpacing: 10,
  snapSpacing: 2.5,
  arrowSize: 3,
  tagCounters: {},
  revision: '1',
};

export function defaultLayer(name: string, color = 'FG', linetype = 'CONTINUOUS', lineweight = 0.25): Layer {
  return { name, color, linetype, lineweight, on: true, frozen: false, locked: false, plot: true };
}

const emptyChanges = (): ChangeSet => ({
  entities: new Set(),
  added: new Set(),
  removed: new Set(),
  layers: false,
  layerNames: new Set(),
  layerStyleChanged: new Set(),
  blocks: new Set(),
  linetypes: false,
  settings: false,
  settingKeys: new Set(),
  info: false,
  assets: false,
  full: false,
});

/** Live content + history of a drawing, parked while another sheet is active. */
export interface DrawingState {
  entities: Map<string, Entity>;
  layers: Map<string, Layer>;
  linetypes: Map<string, Linetype>;
  blocks: Map<string, BlockDef>;
  assets: Map<string, string>;
  settings: DocSettings;
  info: DrawingInfo;
  nextId: number;
  zMax: number;
  zMin: number;
  undo: HistoryEntry[];
  redo: HistoryEntry[];
  dirty: boolean;
}

/** Ids that count towards the next generated id, and the counter value they can lead to. */
const ID_COUNTABLE = /^[0-9a-z]{1,8}$/i;
const ID_LIMIT = 36 ** 8;

const clone = <T>(o: T): T => (o === null || o === undefined ? o : structuredClone(o));

/**
 * The drawing database. All mutations go through methods here so they are undoable
 * and broadcast as a ChangeSet. Entity objects must be treated as immutable: to change
 * one, build a new object and call update()/modify().
 */
export class Drawing {
  entities = new Map<string, Entity>();
  layers = new Map<string, Layer>();
  linetypes = new Map<string, Linetype>();
  blocks = new Map<string, BlockDef>();
  assets = new Map<string, string>();
  settings: DocSettings = clone(DEFAULT_SETTINGS);
  info: DrawingInfo = { title: 'Untitled', source: 'new' };

  private nextId = 1;
  private zMax = 0;
  private zMin = 0;
  private depth = 0;
  private txOps = new Map<string, Op>();
  private txChanges = emptyChanges();
  private group: HistoryEntry | null = null;
  private groupDepth = 0;
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  /** Set while `silently` runs: 'clean' keeps the drawing free of unsaved changes. */
  private housekeeping: 'clean' | 'dirty' | null = null;
  private listeners = new Map<string, Set<Listener<any>>>();
  private sortedCache: Entity[] | null = null;
  /** Incremented on every committed change; useful for dirty checks. */
  revision = 0;
  /** Revision at last save. */
  savedRevision = 0;
  historyLimit = 300;
  /** Refuse local edits (live view). Remote patches and load() still apply. */
  readOnly = false;

  constructor(empty = false) {
    if (!empty) this.resetToDefault();
  }

  // ------------------------------------------------------------ events
  on(ev: 'change', fn: Listener<ChangeSet>): () => void;
  on(ev: 'history', fn: Listener<void>): () => void;
  /** Fired synchronously before load() replaces the drawing (the old content is still in place). */
  on(ev: 'beforeload', fn: Listener<void>): () => void;
  on(ev: string, fn: Listener<any>): () => void {
    let s = this.listeners.get(ev);
    if (!s) this.listeners.set(ev, (s = new Set()));
    s.add(fn);
    return () => s!.delete(fn);
  }

  private emit(ev: string, arg?: unknown) {
    this.listeners.get(ev)?.forEach((fn) => {
      try {
        fn(arg);
      } catch (e) {
        console.error(e);
      }
    });
  }

  get dirty(): boolean {
    return this.revision !== this.savedRevision;
  }

  // ------------------------------------------------------------ ids
  newId(): string {
    let id: string;
    do id = (this.nextId++).toString(36).toUpperCase();
    while (this.entities.has(id));
    return id;
  }

  // ------------------------------------------------------- transactions
  /** Run fn as one atomic, undoable change. Nested calls join the outer transaction. */
  tx<T>(label: string, fn: () => T): T {
    this.depth++;
    let ok = false;
    try {
      const r = fn();
      ok = true;
      return r;
    } finally {
      this.depth--;
      if (this.depth === 0) {
        if (ok) this.commit(label);
        else this.rollback();
      }
    }
  }

  /** Begin an undo group: all transactions until endGroup() undo as one step. */
  beginGroup(label: string) {
    if (this.groupDepth++ === 0) this.group = { label, ops: [] };
  }

  endGroup() {
    if (this.groupDepth === 0) return;
    if (--this.groupDepth === 0 && this.group) {
      const g = this.group;
      this.group = null;
      if (g.ops.length) this.pushHistory(g);
    }
  }

  private pushHistory(e: HistoryEntry) {
    this.undoStack.push(e);
    if (this.undoStack.length > this.historyLimit) this.undoStack.shift();
    this.redoStack = [];
    this.emit('history');
  }

  private commit(label: string) {
    const ops = [...this.txOps.values()].filter((o) => !opIsNoop(o));
    const changes = this.txChanges;
    this.txOps = new Map();
    this.txChanges = emptyChanges();
    if (!ops.length) {
      // only silent metadata / settings changed (setInfoSilent, setSettingsSilent)
      if (changes.info) this.revision++;
      if (changes.info || changes.settings) this.emit('change', changes);
      return;
    }
    if (ops.length && !this.housekeeping) {
      if (this.group) for (const op of ops) this.group.ops.push(op); // no spread: an edit can hold more ops than a call takes arguments
      else this.pushHistory({ label, ops });
    }
    this.revision++;
    if (this.housekeeping === 'clean') this.savedRevision = this.revision;
    this.sortedCache = null;
    this.emit('change', changes);
  }

  private rollback() {
    const ops = [...this.txOps.values()];
    const changes = this.txChanges;
    this.txOps = new Map();
    this.txChanges = emptyChanges();
    for (let i = ops.length - 1; i >= 0; i--) this.applyOp(ops[i], 'before', changes);
    this.sortedCache = null;
    if (changes.entities.size || changes.layers || changes.blocks.size) this.emit('change', changes);
  }

  private record(key: string, op: Op) {
    if (this.readOnly) throw new Error('This is a read-only live view.');
    if (this.depth === 0) {
      this.tx('Edit', () => this.record(key, op));
      return;
    }
    const prev = this.txOps.get(key);
    if (prev) {
      (prev as any).after = (op as any).after;
    } else {
      this.txOps.set(key, op);
    }
    this.applyOp(op, 'after', this.txChanges, true);
  }

  /**
   * Apply one side of an op. `live` = the op is being applied as it is recorded (or arrives from a
   * live host): its snapshot is compared with the current state rather than with its other side.
   */
  private applyOp(op: Op, which: 'before' | 'after', ch: ChangeSet, live = false) {
    // Ops hold owned immutable snapshots, so we avoid re-cloning on every apply/undo/redo.
    const val = (op as any)[which];
    switch (op.k) {
      case 'ent': {
        const existed = this.entities.has(op.id);
        if (val) {
          this.entities.set(op.id, val);
          if (!existed) {
            ch.added.add(op.id);
            ch.removed.delete(op.id);
          }
          const z = (val as Entity).z ?? 0;
          if (z > this.zMax) this.zMax = z;
          if (z < this.zMin) this.zMin = z;
        } else {
          this.entities.delete(op.id);
          if (existed) {
            ch.removed.add(op.id);
            ch.added.delete(op.id);
          }
        }
        ch.entities.add(op.id);
        this.sortedCache = null;
        break;
      }
      case 'layer': {
        const prev = this.layers.get(op.name);
        if (val) this.layers.set(op.name, val);
        else this.layers.delete(op.name);
        ch.layers = true;
        ch.layerNames.add(op.name);
        if (!prev || !val || prev.color !== val.color || prev.linetype !== val.linetype || prev.lineweight !== val.lineweight) {
          ch.layerStyleChanged.add(op.name);
        }
        break;
      }
      case 'block':
        if (val) this.blocks.set(op.name, val);
        else this.blocks.delete(op.name);
        ch.blocks.add(op.name);
        break;
      case 'lt':
        if (val) this.linetypes.set(op.name, val);
        else this.linetypes.delete(op.name);
        ch.linetypes = true;
        break;
      case 'asset':
        if (val) this.assets.set(op.id, val);
        else this.assets.delete(op.id);
        ch.assets = true;
        break;
      case 'settings': {
        const prev = this.settings;
        this.settings = val;
        ch.settings = true;
        if (prev && val) {
          for (const k of Object.keys(val) as (keyof DocSettings)[]) {
            if (!deepEqual(prev[k], val[k])) ch.settingKeys.add(k);
          }
        }
        break;
      }
      case 'info': {
        // Only what this step changed is restored: metadata written outside undo (setInfoSilent,
        // e.g. the PHA register in props) keeps its current value through undo and redo.
        const other: DrawingInfo = live ? this.info : (op as any)[which === 'before' ? 'after' : 'before'];
        const next: DrawingInfo = { ...this.info };
        for (const k of new Set([...Object.keys(val), ...Object.keys(other)]) as Set<keyof DrawingInfo>) {
          if (k === 'props' || deepEqual(val[k], other[k])) continue;
          if (val[k] === undefined) delete next[k];
          else (next as any)[k] = clone(val[k]);
        }
        const vp: Record<string, string> = val.props ?? {};
        const op2: Record<string, string> = other.props ?? {};
        const nextProps: Record<string, string> = { ...(this.info.props ?? {}) };
        let propsChanged = false;
        for (const pk of new Set([...Object.keys(vp), ...Object.keys(op2)])) {
          if (vp[pk] === op2[pk]) continue;
          propsChanged = true;
          if (vp[pk] === undefined) delete nextProps[pk];
          else nextProps[pk] = vp[pk];
        }
        if (propsChanged) {
          if (Object.keys(nextProps).length || val.props) next.props = nextProps;
          else delete next.props;
        }
        this.info = next;
        ch.info = true;
        break;
      }
    }
  }

  // ------------------------------------------------------------- undo
  canUndo() {
    return this.undoStack.length > 0;
  }
  canRedo() {
    return this.redoStack.length > 0;
  }
  undoLabel() {
    return this.undoStack[this.undoStack.length - 1]?.label;
  }
  redoLabel() {
    return this.redoStack[this.redoStack.length - 1]?.label;
  }

  /** The step UNDO would take back. */
  peekUndo(): HistoryEntry | undefined {
    return this.undoStack[this.undoStack.length - 1];
  }
  /** The step REDO would apply again. */
  peekRedo(): HistoryEntry | undefined {
    return this.redoStack[this.redoStack.length - 1];
  }
  /** The running command has changed something already. */
  get changing(): boolean {
    return !!this.group?.ops.length;
  }
  /** Nothing to undo, and the running command has not changed anything yet. */
  get untouched(): boolean {
    return !this.undoStack.length && !this.group?.ops.length;
  }

  undo(): string | null {
    const e = this.undoStack.pop();
    if (!e) return null;
    const ch = emptyChanges();
    for (let i = e.ops.length - 1; i >= 0; i--) this.applyOp(e.ops[i], 'before', ch);
    this.redoStack.push(e);
    this.revision++;
    this.sortedCache = null;
    this.emit('change', ch);
    this.emit('history');
    return e.label;
  }

  redo(): string | null {
    const e = this.redoStack.pop();
    if (!e) return null;
    const ch = emptyChanges();
    for (const op of e.ops) this.applyOp(op, 'after', ch);
    this.undoStack.push(e);
    this.revision++;
    this.sortedCache = null;
    this.emit('change', ch);
    this.emit('history');
    return e.label;
  }

  clearHistory() {
    this.undoStack = [];
    this.redoStack = [];
    this.emit('history');
  }

  // --------------------------------------------------------- entities
  get(id: string): Entity | undefined {
    return this.entities.get(id);
  }

  /** Add an entity (id and z assigned when missing). Returns the stored entity. */
  add<T extends NewEntity>(e: T): Entity {
    const ent = clone(e) as Entity;
    if (!ent.id || this.entities.has(ent.id)) ent.id = this.newId();
    if (ent.z === undefined) ent.z = ++this.zMax;
    if (!ent.layer) ent.layer = this.settings.currentLayer || '0';
    if (!this.layers.has(ent.layer)) this.setLayer(defaultLayer(ent.layer));
    this.record('e:' + ent.id, { k: 'ent', id: ent.id, before: null, after: ent });
    return this.entities.get(ent.id)!;
  }

  addMany(list: NewEntity[]): Entity[] {
    return this.tx('Add', () => list.map((e) => this.add(e)));
  }

  remove(id: string) {
    const cur = this.entities.get(id);
    if (!cur) return;
    this.record('e:' + id, { k: 'ent', id, before: cur, after: null });
  }

  removeMany(ids: Iterable<string>) {
    this.tx('Erase', () => {
      for (const id of ids) this.remove(id);
    });
  }

  /** Replace an entity (matched by id). */
  update(e: Entity) {
    this.updateOwned(clone(e));
  }

  private updateOwned(next: Entity) {
    const cur = this.entities.get(next.id);
    if (!cur) return;
    if (next.z === undefined) next.z = cur.z;
    this.record('e:' + next.id, { k: 'ent', id: next.id, before: cur, after: next });
  }

  /** Functional update: fn receives a deep copy and may mutate it or return a new object. */
  modify(id: string, fn: (e: Entity) => Entity | void) {
    const cur = this.entities.get(id);
    if (!cur) return;
    const copy = clone(cur);
    const r = fn(copy);
    this.updateOwned(r ? clone(r as Entity) : copy);
  }

  bringToFront(ids: Iterable<string>) {
    this.tx('Bring to front', () => {
      for (const id of ids) this.modify(id, (e) => void (e.z = ++this.zMax));
    });
  }

  sendToBack(ids: Iterable<string>) {
    this.tx('Send to back', () => {
      for (const id of ids) this.modify(id, (e) => void (e.z = --this.zMin));
    });
  }

  /** All entities sorted by draw order (cached). */
  sorted(): Entity[] {
    if (!this.sortedCache) this.sortedCache = [...this.entities.values()].sort((a, b) => (a.z ?? 0) - (b.z ?? 0));
    return this.sortedCache;
  }

  // ------------------------------------------------------------ tables
  setLayer(layer: Layer) {
    const next = clone(layer);
    this.record('l:' + next.name, { k: 'layer', name: next.name, before: this.layers.get(next.name) ?? null, after: next });
  }

  /** Delete a layer; entities on it are moved to layer '0'. */
  deleteLayer(name: string) {
    if (name === '0' || !this.layers.has(name)) return;
    this.tx('Delete layer', () => {
      for (const e of [...this.entities.values()]) if (e.layer === name) this.update({ ...e, layer: '0' });
      if (this.settings.currentLayer === name) this.setSettings({ currentLayer: '0' });
      this.record('l:' + name, { k: 'layer', name, before: this.layers.get(name)!, after: null });
    });
  }

  renameLayer(from: string, to: string) {
    const l = this.layers.get(from);
    if (!l || from === '0' || this.layers.has(to) || !to) return;
    this.tx('Rename layer', () => {
      this.setLayer({ ...l, name: to });
      for (const e of [...this.entities.values()]) if (e.layer === from) this.update({ ...e, layer: to });
      if (this.settings.currentLayer === from) this.setSettings({ currentLayer: to });
      this.record('l:' + from, { k: 'layer', name: from, before: l, after: null });
    });
  }

  setBlock(def: BlockDef) {
    const next = clone(def);
    this.record('b:' + next.name, { k: 'block', name: next.name, before: this.blocks.get(next.name) ?? null, after: next });
  }

  deleteBlock(name: string) {
    const cur = this.blocks.get(name);
    if (!cur) return;
    this.record('b:' + name, { k: 'block', name, before: cur, after: null });
  }

  setLinetype(lt: Linetype) {
    const next = clone(lt);
    this.record('t:' + next.name, { k: 'lt', name: next.name, before: this.linetypes.get(next.name) ?? null, after: next });
  }

  setAsset(id: string, data: string | null) {
    this.record('a:' + id, { k: 'asset', id, before: this.assets.get(id) ?? null, after: data });
  }

  setSettings(patch: Partial<DocSettings>) {
    const prev = this.txOps.get('settings') as Extract<Op, { k: 'settings' }> | undefined;
    const before = prev ? prev.before : this.settings;
    this.record('settings', { k: 'settings', before, after: clone({ ...this.settings, ...patch }) });
  }

  setInfo(patch: Partial<DrawingInfo>) {
    const prev = this.txOps.get('info') as Extract<Op, { k: 'info' }> | undefined;
    const before = prev ? prev.before : this.info;
    this.record('info', { k: 'info', before, after: clone({ ...this.info, ...patch }) });
  }

  /**
   * Change drawing metadata without an undo step (e.g. the PHA register kept in info.props). The
   * drawing becomes unsaved and a change is emitted, so autosave and the leave warning see it.
   * Inside a transaction the change is reported with the transaction's own change set.
   */
  setInfoSilent(patch: Partial<DrawingInfo>) {
    if (this.readOnly) return;
    this.info = clone({ ...this.info, ...patch });
    if (this.depth > 0) {
      this.txChanges.info = true;
      return;
    }
    this.revision++;
    this.emit('change', { ...emptyChanges(), info: true });
  }

  /**
   * Change view-like settings (e.g. the current layer chosen by a workspace) without an undo step
   * and without making the drawing unsaved. Listeners get a normal settings change.
   */
  setSettingsSilent(patch: Partial<DocSettings>) {
    if (this.readOnly) return;
    const keys = Object.keys(patch).filter((k) => !deepEqual((this.settings as any)[k], (patch as any)[k]));
    if (!keys.length) return;
    this.settings = clone({ ...this.settings, ...patch });
    if (this.depth > 0) {
      this.txChanges.settings = true;
      for (const k of keys) this.txChanges.settingKeys.add(k);
      return;
    }
    this.emit('change', { ...emptyChanges(), settings: true, settingKeys: new Set(keys) });
  }

  /**
   * A change the app makes on its own (a layer a workspace needs, the automatic baseline): announced
   * like any other, but without an undo step. A drawing without unsaved changes stays that way, unless
   * the change has to be saved.
   */
  silently(fn: () => void, save = false) {
    if (this.readOnly) return;
    this.housekeeping = save || this.dirty ? 'dirty' : 'clean';
    try {
      this.tx('', fn);
    } finally {
      this.housekeeping = null;
    }
  }

  /** Layer of an entity (falls back to '0'). */
  layerOf(e: { layer: string }): Layer {
    return this.layers.get(e.layer) ?? this.layers.get('0') ?? defaultLayer('0');
  }

  /** Next auto tag number for a prefix (does not persist; call bumpTag to consume). */
  peekTag(prefix: string, start = 101): number {
    return this.settings.tagCounters?.[prefix] ?? start;
  }

  bumpTag(prefix: string, start = 101): number {
    const n = this.peekTag(prefix, start);
    this.setSettings({ tagCounters: { ...(this.settings.tagCounters ?? {}), [prefix]: n + 1 } });
    return n;
  }

  // -------------------------------------------------------- lifecycle
  private resetToDefault() {
    this.entities.clear();
    this.layers.clear();
    this.linetypes.clear();
    this.blocks.clear();
    this.assets.clear();
    this.settings = clone(DEFAULT_SETTINGS);
    this.info = { title: 'Untitled', source: 'new' };
    this.layers.set('0', defaultLayer('0'));
    for (const lt of DEFAULT_LINETYPES) this.linetypes.set(lt.name, clone(lt));
    this.nextId = 1;
    this.zMax = 0;
    this.zMin = 0;
  }

  /** Make sure built-in linetypes and layer 0 exist (after imports). */
  ensureDefaults() {
    if (!this.layers.has('0')) this.layers.set('0', defaultLayer('0'));
    for (const lt of DEFAULT_LINETYPES) if (!this.linetypes.has(lt.name)) this.linetypes.set(lt.name, clone(lt));
  }

  toJSON(): DrawingJSON {
    return {
      format: 'pidx',
      version: 1,
      info: clone(this.info),
      settings: clone(this.settings),
      layers: [...this.layers.values()].map(clone),
      linetypes: [...this.linetypes.values()].map(clone),
      blocks: [...this.blocks.values()].map(clone),
      entities: this.sorted().map(clone),
      assets: Object.fromEntries(this.assets),
      nextId: this.nextId,
    };
  }

  /** Replace the whole drawing (not undoable; clears history). */
  load(json: DrawingJSON | Drawing) {
    const j = json instanceof Drawing ? json.toJSON() : json;
    this.emit('beforeload');
    this.resetToDefault();
    this.info = clone(j.info ?? { title: 'Untitled' });
    this.settings = { ...clone(DEFAULT_SETTINGS), ...clone(j.settings ?? {}) };
    this.layers.clear();
    for (const l of j.layers ?? []) this.layers.set(l.name, clone(l));
    for (const lt of j.linetypes ?? []) this.linetypes.set(lt.name, clone(lt));
    for (const b of j.blocks ?? []) this.blocks.set(b.name, clone(b));
    for (const [k, val] of Object.entries(j.assets ?? {})) this.assets.set(k, val);
    this.ensureDefaults();
    let maxNum = 0;
    let z = 0;
    for (const e of j.entities ?? []) {
      const ent = clone(e);
      if (!ent.id || this.entities.has(ent.id)) ent.id = 'X' + (++maxNum).toString(36) + '_' + this.entities.size.toString(36);
      ent.z = ++z;
      if (!this.layers.has(ent.layer)) this.layers.set(ent.layer, defaultLayer(ent.layer));
      this.entities.set(ent.id, ent);
      // only short plain ids move the counter: a long one (e.g. a UUID) would push it past the safe integers
      if (ID_COUNTABLE.test(ent.id)) maxNum = Math.max(maxNum, parseInt(ent.id, 36));
    }
    this.zMax = z;
    this.zMin = 0;
    // a counter beyond the limit comes from a file saved after it overflowed
    const saved = Number.isSafeInteger(j.nextId) && j.nextId <= ID_LIMIT ? j.nextId : 1;
    this.nextId = Math.max(saved, maxNum + 1);
    if (!this.layers.has(this.settings.currentLayer)) this.settings.currentLayer = '0';
    this.sortedCache = null;
    this.txOps = new Map();
    this.txChanges = emptyChanges();
    this.group = null;
    this.groupDepth = 0;
    this.depth = 0;
    this.clearHistory();
    this.revision++;
    this.savedRevision = this.revision;
    const ch = emptyChanges();
    ch.full = true;
    ch.layers = ch.linetypes = ch.settings = ch.info = ch.assets = true;
    this.emit('change', ch);
  }

  /**
   * Shallow JSON snapshot: shares the (immutable) entity / table objects instead of
   * deep-cloning them. For persistence (IndexedDB structured-clones it anyway); never mutate it.
   */
  snapshotJSON(): DrawingJSON {
    return {
      format: 'pidx',
      version: 1,
      info: this.info,
      settings: this.settings,
      layers: [...this.layers.values()],
      linetypes: [...this.linetypes.values()],
      blocks: [...this.blocks.values()],
      entities: this.sorted(),
      assets: Object.fromEntries(this.assets),
      nextId: this.nextId,
    };
  }

  /**
   * Hand over the complete live state (content, undo history, dirty flag) without copying.
   * Used to park a sheet in memory while another one is edited; restore it with attachState().
   * The drawing must be given new content (attachState / load) right after this call.
   */
  detachState(): DrawingState {
    if (this.depth) throw new Error('Cannot switch drawings inside a transaction');
    const s: DrawingState = {
      entities: this.entities,
      layers: this.layers,
      linetypes: this.linetypes,
      blocks: this.blocks,
      assets: this.assets,
      settings: this.settings,
      info: this.info,
      nextId: this.nextId,
      zMax: this.zMax,
      zMin: this.zMin,
      undo: this.undoStack,
      redo: this.redoStack,
      dirty: this.dirty,
    };
    // the drawing no longer owns these containers: give it fresh (empty) ones
    this.entities = new Map();
    this.layers = new Map();
    this.linetypes = new Map();
    this.blocks = new Map();
    this.assets = new Map();
    this.undoStack = [];
    this.redoStack = [];
    this.sortedCache = null;
    return s;
  }

  /** Make a previously detached state current again (keeps its undo history). */
  attachState(s: DrawingState) {
    this.emit('beforeload');
    this.entities = s.entities;
    this.layers = s.layers;
    this.linetypes = s.linetypes;
    this.blocks = s.blocks;
    this.assets = s.assets;
    this.settings = s.settings;
    this.info = s.info;
    this.nextId = s.nextId;
    this.zMax = s.zMax;
    this.zMin = s.zMin;
    this.undoStack = s.undo;
    this.redoStack = s.redo;
    this.sortedCache = null;
    this.txOps = new Map();
    this.txChanges = emptyChanges();
    this.group = null;
    this.groupDepth = 0;
    this.revision++;
    this.savedRevision = s.dirty ? this.revision - 1 : this.revision;
    const ch = emptyChanges();
    ch.full = true;
    ch.layers = ch.linetypes = ch.settings = ch.info = ch.assets = true;
    this.emit('change', ch);
    this.emit('history');
  }

  /** Apply a patch received from a live session host (not undoable; keeps the drawing clean). */
  applyRemote(p: RemotePatch) {
    if (this.depth) throw new Error('Cannot apply a remote patch inside a transaction');
    const ch = emptyChanges();
    const put = (op: Op) => this.applyOp(op, 'after', ch, true);
    for (const e of p.ents ?? []) put({ k: 'ent', id: e.id, before: null, after: e });
    for (const id of p.removed ?? []) put({ k: 'ent', id, before: null, after: null });
    for (const l of p.layers ?? []) put({ k: 'layer', name: l.name, before: null, after: l });
    for (const n of p.layersRemoved ?? []) put({ k: 'layer', name: n, before: null, after: null });
    for (const b of p.blocks ?? []) put({ k: 'block', name: b.name, before: null, after: b });
    for (const n of p.blocksRemoved ?? []) put({ k: 'block', name: n, before: null, after: null });
    for (const lt of p.linetypes ?? []) put({ k: 'lt', name: lt.name, before: null, after: lt });
    for (const [id, data] of Object.entries(p.assets ?? {})) put({ k: 'asset', id, before: null, after: data });
    if (p.settings) put({ k: 'settings', before: this.settings, after: p.settings });
    if (p.info) put({ k: 'info', before: this.info, after: p.info });
    this.sortedCache = null;
    this.revision++;
    this.savedRevision = this.revision;
    this.emit('change', ch);
  }

  /** Reset to an empty new drawing. */
  newDrawing() {
    const d = new Drawing();
    this.load(d.toJSON());
  }
}

function deepEqual(a: any, b: any): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i++) {
    const k = ka[i];
    if (!Object.prototype.hasOwnProperty.call(b, k) || !deepEqual(a[k], b[k])) return false;
  }
  return true;
}

function opIsNoop(o: Op): boolean {
  const a = (o as any).before;
  const b = (o as any).after;
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return deepEqual(a, b);
}
