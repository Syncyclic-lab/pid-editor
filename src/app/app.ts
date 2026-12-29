// Application controller: owns the drawing, view, renderer, input and commands.

import { Drawing } from '../core/document';
import { entityGrips, moveGrip } from '../core/entity-utils';
import { type Vec2, bboxIsEmpty, eq } from '../core/geom';
import type { DrawingJSON, Entity } from '../core/types';
import { type Grip, Renderer } from '../render/renderer';
import { Scene } from '../render/scene';
import { View } from '../render/view';
import { CancelError, CommandContext, type CommandDef, CommandRegistry } from './commands';
import { movedBy } from './drag-move';
import { InputManager } from './input';
import { ALL_SNAPS, type SnapKind, SnapEngine } from './snap';
import { boxGrips } from './box-grips';
import type { WheelMode } from './wheel';

export interface AppSettings {
  osnap: boolean;
  osnapModes: SnapKind[];
  ortho: boolean;
  polar: boolean;
  /** Polar increment in degrees. */
  polarAngle: number;
  grid: boolean;
  snapMode: boolean;
  lwDisplay: boolean;
  theme: 'dark' | 'light';
  /** Object snap aperture in px. */
  aperture: number;
  /** Clicking adds to the selection (AutoCAD PICKADD=1); off = click replaces. */
  /** The small map of the sheet while zoomed in. */
  overview: boolean;
  pickAdd: boolean;
  dynInput: boolean;
  autosave: boolean;
  /** What scrolling over the drawing does ('auto' tells a trackpad from a wheel). */
  wheel: WheelMode;
  /** A pencil was used on this tablet: it draws alone, or fingers draw too. */
  pencil: 'none' | 'only' | 'both';
}

const DEFAULT_APP_SETTINGS: AppSettings = {
  osnap: true,
  osnapModes: ['endpoint', 'midpoint', 'center', 'intersection', 'insertion', 'perpendicular', 'quadrant', 'node', 'port', 'nearest'],
  ortho: false,
  polar: true,
  polarAngle: 45,
  grid: false,
  snapMode: false,
  lwDisplay: false,
  theme: 'light',
  aperture: 10,
  pickAdd: false,
  dynInput: false,
  autosave: true,
  wheel: 'auto',
  overview: true,
  pencil: 'none',
};

export interface Importer {
  id: string;
  label: string;
  /** Lower-case extensions including the dot, e.g. ['.dxf']. */
  exts: string[];
  /** Open the file as the current drawing (replacing it). */
  open?: (file: File, app: App) => Promise<void | boolean | 'quiet'>;
  /** Merge the file into the current drawing. */
  insert?: (file: File, app: App) => Promise<void>;
}

export interface Exporter {
  id: string;
  label: string;
  ext: string;
  /** Produce the file (may show an options dialog). Return null when cancelled. */
  export: (app: App) => Promise<Blob | null>;
}

/** Several drawings open as one set (multi-sheet PDF): lets reports cover all edited sheets. */
export interface SheetScope {
  /** A set is open and the current drawing is one of its sheets. */
  active(): boolean;
  /** Drawings of every edited sheet (and the current one). */
  docs(): Promise<{ page: number; name: string; doc: Drawing; current: boolean }[]>;
}

/** Where an imported drawing came from (for import transforms such as auto-block). */
export interface ImportContext {
  source: 'pdf' | 'dwg' | 'dxf';
  /** A sheet of a drawing set. */
  sheet?: boolean;
}

export type ImportTransform = (json: DrawingJSON, ctx: ImportContext) => DrawingJSON | Promise<DrawingJSON>;

/** What can be picked and run in the current workspace. */
export interface PickScope {
  /** Only these objects react to the cursor: hover, click, window, select, double-click. */
  picks(e: Entity): boolean;
  /** Objects with the same key are picked together. */
  group(e: Entity): string | undefined;
  /** Grips of e when they are not the usual ones. They follow the mouse freely, without object snaps. */
  grips(e: Entity): Vec2[] | undefined;
  /** Every object that changes when a grip of e is dragged to p (undefined: only e). */
  moveGrip(e: Entity, index: number, p: Vec2): Entity[] | undefined;
  /** What is at p, ahead of closer lines underneath it. */
  first?(p: Vec2): Entity | null;
  /** What a plain click on e does instead of selecting it. Such things can be dragged straight away. */
  click?(e: Entity): (() => void) | undefined;
  /** A click that hits nothing does nothing: selection windows have to be dragged. */
  dragOnly(): boolean;
  /** Can be dragged with the mouse or a finger here. */
  grabs?(e: Entity): boolean;
  /** Everything that changes when e is dragged by d (undefined: the whole selection moves). */
  drag?(e: Entity, d: Vec2): Entity[] | undefined;
  /** Why a command cannot run here (undefined: it can). */
  refuses(def: CommandDef): string | undefined;
}

/** Things that are being dragged line up with what is around them. */
export interface Guided {
  d: Vec2;
  /** Drawn while it is lined up. */
  show: Entity[];
  /** What becomes of a dragged thing when it is let go there. */
  settle(e: Entity): Entity;
}

export type EntityEditor = (e: Entity, app: App) => boolean | Promise<boolean>;

export interface ContextMenuItem {
  label: string;
  cmd?: string;
  action?: () => void;
  disabled?: boolean;
  separator?: boolean;
}

export interface PromptState {
  text: string;
  options: string[];
  def?: string;
  kind: 'point' | 'stroke' | 'select' | 'entity' | 'string' | 'number';
  /** The user can say that this is all (Enter, the Done button). */
  done: boolean;
  /** Offer a field to type the answer in. */
  typed?: 'number' | 'text';
  /** There is a previous point, so a typed length makes sense. */
  base: boolean;
  /** Things picked so far. */
  count: number;
}

export type MessageKind = 'info' | 'warn' | 'error' | 'success';

type Handler = (arg: any) => void;

const SETTINGS_KEY = 'pid-editor.settings.v1';

export class App {
  doc: Drawing;
  scene: Scene;
  view: View;
  renderer: Renderer;
  snap: SnapEngine;
  input: InputManager;
  commands = new CommandRegistry();
  settings: AppSettings;
  selection = new Set<string>();
  previousSelection: string[] = [];
  lastCommand: string | null = null;
  active: CommandContext | null = null;
  /** doc.revision at which the user agreed to discard unsaved changes (OPEN, drop). */
  discardConfirmed = -1;
  /** Ids preselected when the active command started. */
  panMode = false;
  /** Taps add to the selection (the Pick more button). */
  addMode = false;
  /** Where pipes connect to an object (set by the P&ID module). */
  anchorsOf: ((e: Entity) => Vec2[]) | null = null;
  editors: EntityEditor[] = [];
  importers: Importer[] = [];
  /** Applied to the drawing JSON when it is saved as a project file. */
  saveTransforms: ((json: DrawingJSON) => DrawingJSON | Promise<DrawingJSON>)[] = [];
  /** Set by the drawing-set module. */
  sheetScope: SheetScope | null = null;
  /** Applied to a freshly imported drawing before it is loaded. */
  importTransforms: ImportTransform[] = [];
  /** Steps applied to a saved drawing (project file, stored sheet, autosave) before it is loaded. */
  openTransforms: ((json: DrawingJSON) => DrawingJSON)[] = [];
  exporters: Exporter[] = [];
  contextMenuProviders: ((app: App) => ContextMenuItem[])[] = [];
  /** Set while a group is open: where the things dragged by d should go (null: just there). */
  guide: ((moving: Entity[], d: Vec2) => Guided | null) | null = null;
  prompt: PromptState | null = null;
  private scope: PickScope | null = null;
  private handlers = new Map<string, Set<Handler>>();
  private queue: Promise<void> = Promise.resolve();

  constructor(public canvasHost: HTMLElement) {
    this.settings = loadSettings();
    this.doc = new Drawing();
    this.scene = new Scene(this.doc);
    this.view = new View();
    this.renderer = new Renderer(canvasHost, this.doc, this.scene, this.view);
    this.snap = new SnapEngine(this);
    this.input = new InputManager(this);
    this.input.attach(this.renderer.over);
    this.renderer.over.tabIndex = 0;
    this.applySettings(true);
    this.doc.on('change', (ch) => {
      // drop deleted ids from the selection
      let changed = false;
      for (const id of ch.removed) if (this.selection.delete(id)) changed = true;
      if (ch.full) {
        this.selection.clear();
        changed = true;
      }
      if (changed) this.selectionChanged();
      else if (this.selection.size) this.updateGrips();
    });
  }

  // ------------------------------------------------------------ events
  on(ev: string, fn: Handler): () => void {
    let s = this.handlers.get(ev);
    if (!s) this.handlers.set(ev, (s = new Set()));
    s.add(fn);
    return () => s!.delete(fn);
  }

  emit(ev: string, arg?: unknown) {
    this.handlers.get(ev)?.forEach((fn) => {
      try {
        fn(arg);
      } catch (e) {
        console.error(e);
      }
    });
  }

  message(text: string, kind: MessageKind = 'info') {
    this.emit('message', { text, kind });
  }

  setPrompt(p: PromptState | null) {
    this.prompt = p;
    this.emit('prompt', p);
  }

  emitCursor(p: Vec2) {
    this.emit('cursor', p);
  }

  // ------------------------------------------------------------ settings
  setSetting<K extends keyof AppSettings>(k: K, v: AppSettings[K]) {
    this.settings[k] = v;
    if (k === 'ortho' && v) this.settings.polar = false;
    if (k === 'polar' && v) this.settings.ortho = false;
    this.applySettings();
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {
      /* ignore */
    }
    this.emit('settings', this.settings);
  }

  toggle(k: 'osnap' | 'ortho' | 'polar' | 'grid' | 'snapMode' | 'lwDisplay' | 'dynInput') {
    this.setSetting(k, !this.settings[k]);
    const labels: Record<string, string> = { osnap: 'Object snap', ortho: 'Ortho', polar: 'Polar tracking', grid: 'Grid', snapMode: 'Snap', lwDisplay: 'Lineweight display', dynInput: 'Dynamic input' };
    this.message(`${labels[k]} ${this.settings[k] ? 'on' : 'off'}`);
  }

  private applySettings(forceRender = false) {
    const r = this.renderer;
    const visualChanged =
      forceRender ||
      r.showGrid !== this.settings.grid ||
      r.lwDisplay !== this.settings.lwDisplay ||
      r.theme !== this.settings.theme;
    r.showGrid = this.settings.grid;
    r.lwDisplay = this.settings.lwDisplay;
    r.theme = this.settings.theme;
    document.documentElement.dataset.theme = this.settings.theme;
    if (visualChanged) r.requestRender();
  }

  // ------------------------------------------------------------ commands
  register(def: CommandDef) {
    this.commands.register(def);
  }

  /** Run a command by name or alias. Cancels the running command first (unless transparent). */
  run(name: string): Promise<void> {
    const def = this.commands.get(name);
    if (!def) {
      this.message(`Unknown command "${name.toUpperCase()}".`, 'warn');
      return Promise.resolve();
    }
    const why = this.scope?.refuses(def);
    if (why) {
      this.message(why, 'warn');
      return Promise.resolve();
    }
    if (def.transparent) {
      return this.execTransparent(def);
    }
    if (this.active) {
      // undo while drawing only drops what is being drawn, not the step before it as well
      const only = def.name === 'UNDO' && this.active.answered && !this.doc.changing;
      this.cancel();
      if (only) return Promise.resolve();
    }
    const job = this.queue.then(() => {
      // asked again: commands queued before this one may have changed the answer
      const late = this.scope?.refuses(def);
      if (late) this.message(late, 'warn');
      else return this.exec(def);
    });
    this.queue = job.catch(() => undefined);
    return job;
  }

  private async execTransparent(def: CommandDef) {
    const ctx = new CommandContext(this, def);
    try {
      await def.run(ctx);
    } catch (e) {
      if (!(e instanceof CancelError)) this.reportError(e);
    }
  }

  private async exec(def: CommandDef) {
    const ctx = new CommandContext(this, def);
    this.active = ctx;
    if (def.repeatable !== false) this.lastCommand = def.name;
    this.message(`Command: ${def.name}`);
    this.emit('command-start', def);
    // Hide grips but keep the selection so getSelection() can use it (noun-verb).
    this.renderer.grips = [];
    this.renderer.requestOverlay();
    if (!def.ownSteps) this.doc.beginGroup(def.label);
    try {
      await def.run(ctx);
    } catch (e) {
      if (e instanceof CancelError) this.message('*Cancel*');
      else this.reportError(e);
    } finally {
      if (!def.ownSteps) this.doc.endGroup();
      if (this.input.pending) this.input.cancelPending();
      ctx.cleanup();
      this.active = null;
      this.setPrompt(null);
      this.updateGrips();
      this.renderer.overlay.preview = [];
      this.renderer.requestOverlay();
      this.emit('command-end', def);
    }
  }

  /** The Undo button: takes back the last point or stroke of what is being drawn, else the last step. */
  undo() {
    const req = this.input.pending?.req;
    if (req && 'options' in req.opts && req.opts.options?.includes('Undo')) this.input.submitText('Undo');
    else if (this.active?.def.ownSteps) this.doc.undo();
    else void this.run('UNDO');
  }

  reportError(e: unknown) {
    console.error(e);
    this.message(`Error: ${(e as Error)?.message ?? e}`, 'error');
  }

  /** Esc: cancel, after telling listeners that it was the user who asked. */
  escape() {
    this.emit('escape');
    return this.cancel();
  }

  /** Cancel the running command, the window being drawn, or the selection. */
  cancel() {
    if (this.active) {
      this.active.cancel();
      return true;
    }
    if (this.input.cancelWindow()) return true;
    if (this.selection.size) {
      this.clearSelection();
      return true;
    }
    return false;
  }

  /** Wait until no command is running. */
  idle(): Promise<void> {
    return this.queue;
  }

  // ------------------------------------------------------------ selection
  setScope(scope: PickScope) {
    this.scope = scope;
    this.scene.pickable = (e) => scope.picks(e);
    this.scene.first = (p) => scope.first?.(p) ?? null;
  }

  /** Why a command cannot run in this workspace (undefined: it can). */
  refuses(name: string): string | undefined {
    const def = this.commands.get(name);
    return def ? this.scope?.refuses(def) : `Unknown command ${name}`;
  }

  clickAction(e: Entity): (() => void) | undefined {
    return this.doc.readOnly ? undefined : this.scope?.click?.(e);
  }

  /** Dragging e moves it. Not a sheet frame: that would get in the way of everything inside it. */
  canGrab(e: Entity): boolean {
    if (this.doc.readOnly || this.scope?.grabs?.(e) === false) return false;
    // (one that is picked was meant, however big)
    if ((e.type !== 'insert' && e.type !== 'image') || (e.type === 'image' && this.selection.has(e.id))) return true;
    const b = this.scene.bbox(e);
    const all = this.scene.getExtents();
    return (b.maxX - b.minX) * (b.maxY - b.minY) < 0.3 * (all.maxX - all.minX) * (all.maxY - all.minY) || this.doc.entities.size < 4;
  }

  /** The selection after dragging its part e by d: pipes that end on it stay connected. */
  dragged(e: Entity, d: Vec2): Entity[] {
    const own = this.scope?.drag?.(e, d);
    if (own) return own;
    const moving = this.selectedEntities();
    const anchors = this.anchorsOf ? moving.flatMap((m) => this.anchorsOf!(m)) : [];
    return movedBy(this.doc, moving, d, anchors, 0.6 * (this.doc.settings.symbolScale || 1));
  }

  /** Those of the ids that can be picked, each with the objects it is grouped with. */
  pickable(ids: Iterable<string>): string[] {
    const s = this.scope;
    const out = new Set<string>();
    const groups = new Set<string>();
    for (const id of ids) {
      const e = this.doc.entities.get(id);
      if (!e || (s && !s.picks(e))) continue;
      out.add(id);
      const g = s?.group(e);
      if (g) groups.add(g);
    }
    if (groups.size)
      for (const e of this.doc.entities.values()) {
        const g = s!.group(e);
        if (g && groups.has(g)) out.add(e.id);
      }
    return [...out];
  }

  select(ids: Iterable<string>, add = true) {
    if (!add) this.selection.clear();
    for (const id of this.pickable(ids)) this.selection.add(id);
    this.selectionChanged();
  }

  deselect(ids: Iterable<string>) {
    for (const id of this.pickable(ids)) this.selection.delete(id);
    this.selectionChanged();
  }

  clearSelection() {
    if (!this.selection.size) return;
    this.previousSelection = [...this.selection];
    this.selection.clear();
    this.selectionChanged();
  }

  selectedEntities(): Entity[] {
    return [...this.selection].map((id) => this.doc.entities.get(id)!).filter(Boolean);
  }

  selectionChanged() {
    if (this.selection.size) this.previousSelection = [...this.selection];
    else this.addMode = false;
    this.renderer.selection = this.selection;
    this.renderer.invalidateSelection();
    this.updateGrips();
    this.emit('selection', this.selection);
  }

  updateGrips() {
    const grips: Grip[] = [];
    // a symbol or text by itself gets handles around it; its middle is dragged directly
    const boxed: Entity[] = [];
    if (!this.active && this.selection.size && this.selection.size <= 200) {
      for (const id of this.selection) {
        const e = this.doc.entities.get(id);
        if (!e) continue;
        const own = this.scope?.grips(e);
        if (own) own.forEach((p, index) => grips.push({ id, index, p }));
        else if (e.type === 'insert' || e.type === 'text' || e.type === 'mtext' || e.type === 'image') boxed.push(e);
        else entityGrips(e).forEach((p, index) => grips.push({ id, index, p }));
      }
    }
    const symbols = boxed.filter((e) => e.type === 'insert');
    const one = boxed.length === 1 ? boxed[0] : symbols.length === 1 ? symbols[0] : null;
    if (one && !grips.length && this.canGrab(one)) grips.push(...boxGrips(one, this.scene.bbox(one), this.renderer.coarse ? 20 : 9));
    this.renderer.grips = grips;
    this.renderer.requestOverlay();
  }

  /** Grip stretch (click on a blue grip). Coincident grips of other selected entities move too. */
  get dragOnly(): boolean {
    return !!this.scope?.dragOnly();
  }

  startGripEdit(g: Grip) {
    if (this.active) return;
    // collected now: grips are hidden while a command runs
    const targets = this.renderer.grips.filter((og) => eq(og.p, g.p, 1e-9));
    const edited = (p: Vec2): Entity[] => {
      if (g.edit) return [g.edit(p)];
      const out = new Map<string, Entity>();
      for (const t of targets) {
        const e = this.doc.entities.get(t.id);
        if (!e) continue;
        const group = this.scope?.moveGrip(e, t.index, p);
        // (a group has coincident grips of its own: the first one moves them all)
        if (!group) out.set(e.id, moveGrip(out.get(e.id) ?? e, t.index, p));
        else if (!out.has(e.id)) for (const x of group) out.set(x.id, x);
      }
      return [...out.values()];
    };
    const own = this.doc.entities.get(g.id);
    const free = !!own && !!this.scope?.grips(own);
    const def: CommandDef = {
      name: 'GRIPEDIT',
      label: 'Grip edit',
      repeatable: false,
      run: async (ctx) => {
        const keep = [...this.selection];
        const r = await ctx.getPoint({
          prompt: g.hint ?? 'Drag to where it goes',
          drag: true,
          ...(free || g.edit ? { noSnap: true } : { base: g.p }),
          excludeSnap: edited(g.p).map((e) => e.id),
          preview: edited,
        });
        if (r.kind === 'point') this.doc.tx('Grip edit', () => edited(r.p).forEach((e) => this.doc.update(e)));
        this.select(keep, false);
      },
    };
    const job = this.queue.then(() => this.exec(def));
    this.queue = job.catch(() => undefined);
  }

  async editEntity(e: Entity) {
    for (const ed of this.editors) {
      try {
        if (await ed(e, this)) return;
      } catch (err) {
        this.reportError(err);
        return;
      }
    }
    this.select([e.id], false);
    this.emit('show-panel', 'properties');
  }

  showContextMenu(x: number, y: number) {
    const items: ContextMenuItem[] = [];
    if (this.selection.size) {
      items.push(
        { separator: true, label: '' },
        { label: 'Move', cmd: 'MOVE' },
        { label: 'Duplicate', cmd: 'DUPLICATE' },
        { label: 'Rotate', cmd: 'ROTATE' },
        { label: 'Scale', cmd: 'SCALE' },
        { label: 'Mirror', cmd: 'MIRROR' },
        { label: 'Delete', cmd: 'ERASE' },
        { separator: true, label: '' },
        { label: 'Copy', cmd: 'COPYCLIP' },
        { label: 'Cut', cmd: 'CUTCLIP' },
        { label: 'Bring to front', cmd: 'BRINGTOFRONT' },
        { label: 'Send to back', cmd: 'SENDTOBACK' },
        { label: 'Select all like this', cmd: 'SELECTSIMILAR' },
        { label: 'Deselect', action: () => this.clearSelection() },
        { label: 'Details', cmd: 'PROPERTIES' },
      );
    }
    items.push({ separator: true, label: '' }, { label: 'Paste', cmd: 'PASTECLIP' }, { label: 'Undo', cmd: 'UNDO', disabled: !this.doc.canUndo() }, { label: 'Redo', cmd: 'REDO', disabled: !this.doc.canRedo() });
    for (const prov of this.contextMenuProviders) {
      const extra = prov(this);
      if (extra.length) items.push({ separator: true, label: '' }, ...extra);
    }
    items.push({ separator: true, label: '' }, { label: 'Show whole sheet', cmd: 'ZOOMEXTENTS' });
    // only what this workspace can run, without empty sections
    const usable = items.filter((i) => !i.cmd || !this.scope?.refuses(this.commands.get(i.cmd)!));
    this.emit('contextmenu', { x, y, items: usable.filter((i, n) => !i.separator || (n > 0 && n < usable.length - 1 && !usable[n + 1].separator)) });
  }

  // ------------------------------------------------------------ view
  /** Double click while viewing: closer, or back to the whole sheet from far in. */
  lookCloser(at: Vec2) {
    const all = this.scene.getExtents();
    const whole = Math.min(this.view.width / Math.max(all.maxX - all.minX, 1e-6), this.view.height / Math.max(all.maxY - all.minY, 1e-6));
    if (this.view.scale > whole * 6) return this.zoomExtents();
    this.view.pushHistory();
    this.view.zoomAt(at, 2.2);
  }

  zoomExtents() {
    const b = this.scene.getExtents();
    if (bboxIsEmpty(b)) {
      this.view.fit({ minX: 0, minY: 0, maxX: 420, maxY: 297 });
      return;
    }
    this.view.fit(b);
  }

  // ------------------------------------------------------------ io
  registerImporter(imp: Importer) {
    this.importers = this.importers.filter((i) => i.id !== imp.id);
    this.importers.push(imp);
  }

  registerExporter(exp: Exporter) {
    this.exporters = this.exporters.filter((i) => i.id !== exp.id);
    this.exporters.push(exp);
  }

  findImporter(fileName: string): Importer | undefined {
    const n = fileName.toLowerCase();
    return this.importers.find((i) => i.exts.some((x) => n.endsWith(x)));
  }

  /** Open (replace) or insert (merge) a file using the registered importers. */
  async openFile(file: File, mode: 'open' | 'insert' = 'open') {
    const imp = this.findImporter(file.name);
    if (!imp) {
      this.message(`No importer for "${file.name}".`, 'error');
      return;
    }
    const why = mode === 'insert' && this.scope?.refuses(this.commands.get('IMPORT')!);
    if (why) {
      this.message(why, 'error');
      return;
    }
    const fn = mode === 'open' ? imp.open ?? imp.insert : imp.insert ?? imp.open;
    if (!fn) return;
    this.emit('busy', `Reading ${file.name}…`);
    try {
      if (this.active) this.cancel();
      const r = (await fn(file, this)) as unknown;
      if (r !== false) this.message(`${mode === 'open' ? 'Opened' : 'Inserted'} ${file.name}`, r === 'quiet' ? 'info' : 'success');
    } catch (e) {
      this.reportError(e);
    } finally {
      this.emit('busy', null);
    }
  }

  /** Put a dropped or pasted picture on the sheet: at a point, or in the middle of the view. */
  async addImage(file: File, at?: Vec2) {
    const why = this.doc.readOnly ? 'This drawing cannot be changed here.' : this.refuses('IMAGEATTACH');
    if (why) return this.message(why, 'error');
    if (this.active) this.cancel();
    try {
      const { imageInsert } = await import('../io/pdf/commands');
      await imageInsert(file, this, at);
    } catch (e) {
      this.reportError(e);
    }
  }

  /** Run the import transforms; a failing one is reported and skipped. */
  async transformImport(json: DrawingJSON, ctx: ImportContext): Promise<DrawingJSON> {
    for (const t of this.importTransforms) {
      try {
        json = await t(json, ctx);
      } catch (e) {
        console.error(e);
        this.message(`Import step failed: ${(e as Error)?.message ?? e}`, 'warn');
      }
    }
    return json;
  }

  /** Run the steps for a saved drawing; a failing one is reported and skipped. */
  transformOpened(json: DrawingJSON): DrawingJSON {
    for (const t of this.openTransforms) {
      try {
        json = t(json);
      } catch (e) {
        console.error(e);
      }
    }
    return json;
  }

  /** Trigger a download (or File System Access save) of a blob. */
  async saveBlob(blob: Blob, name: string) {
    const a = document.createElement('a');
    const url = URL.createObjectURL(blob);
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  /** Base file name (without extension) for exports. */
  baseName(): string {
    const n = this.doc.info.fileName || this.doc.info.title || 'drawing';
    return n.replace(/\.[^.]+$/, '');
  }
}

function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const old = JSON.parse(raw);
      const s = { ...DEFAULT_APP_SETTINGS, ...old };
      // saved before the redesign: these were not choices, the old defaults were stored with any other one
      if (!('wheel' in old)) for (const k of ['theme', 'pickAdd', 'dynInput', 'osnapModes'] as const) s[k] = structuredClone(DEFAULT_APP_SETTINGS[k]);
      s.osnapModes = (s.osnapModes as string[]).filter((m) => (ALL_SNAPS as string[]).includes(m)) as SnapKind[];
      return s;
    }
  } catch {
    /* ignore */
  }
  return structuredClone(DEFAULT_APP_SETTINGS);
}
