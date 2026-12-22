// Command framework: commands are async functions that request input
// (points, selections, text) through a CommandContext, AutoLISP style.

import type { Drawing } from '../core/document';
import type { Vec2 } from '../core/geom';
import type { Entity } from '../core/types';
import { closeAllDialogs } from '../ui/dialog';
import type { App } from './app';

export class CancelError extends Error {
  constructor() {
    super('*Cancel*');
  }
}

export interface CommandDef {
  /** Canonical upper-case name, e.g. 'LINE'. */
  name: string;
  aliases?: string[];
  /** Human label for ribbon/tooltips. */
  label: string;
  description?: string;
  /** Inner SVG markup for a 24x24 icon (stroke = currentColor). */
  icon?: string;
  group?: string;
  /** Keyboard shortcut hint shown in tooltips, e.g. 'Ctrl+C'. */
  shortcut?: string;
  /** If false, Enter on an empty command line will not repeat this command. */
  repeatable?: boolean;
  /** Does not start an undo group / cancel the running command (view & toggle commands). */
  transparent?: boolean;
  /** Every change is an undo step of its own (tools that go on until they are put down). */
  ownSteps?: boolean;
  run: (ctx: CommandContext) => Promise<void> | void;
}

export type PointResult = { kind: 'point'; p: Vec2 } | { kind: 'keyword'; value: string } | { kind: 'enter' };

/** A freehand stroke: every point the pen, finger or mouse went through while it was down. */
export interface StrokeOpts {
  prompt: string;
  options?: string[];
  /** Drawn while the stroke goes on. */
  preview?: (pts: Vec2[]) => Entity[];
  /** Called for each new point. */
  move?: (p: Vec2) => void;
}

export type StrokeResult = { kind: 'stroke'; pts: Vec2[] } | { kind: 'keyword'; value: string } | { kind: 'enter' };

export interface PointOpts {
  prompt: string;
  /** Base point: enables rubber band, ortho, polar, '@' relative input and direct distance. */
  base?: Vec2 | null;
  /** Keyword options, e.g. ['Undo', 'Close']. Capital letters are the shortcut. */
  options?: string[];
  /** Allow Enter/right-click to finish (returns {kind:'enter'}). */
  allowEnter?: boolean;
  /** Transient entities drawn following the cursor. */
  preview?: (p: Vec2) => Entity[];
  /** Draw a rubber band from base to cursor (default true when base given). */
  rubber?: boolean;
  /** Disable object snaps for this request. */
  noSnap?: boolean;
  /** Entity ids excluded from snapping while this request is active. */
  excludeSnap?: Iterable<string>;
  /** Pressing for the previous point, dragging and releasing answers this one too. */
  drag?: boolean;
  /** A finger that starts moving gives this point where it came down (the next one has `drag`). */
  dragStart?: boolean;
}

export interface SelectOpts {
  prompt?: string;
  /** Accept current pre-selection without prompting (default true). */
  usePreselection?: boolean;
  /** Only allow a single pick. */
  single?: boolean;
  filter?: (e: Entity) => boolean;
  options?: string[];
  /** Told which option ended the selection (what was picked so far is still returned). */
  onOption?: (option: string) => void;
}

export interface EntityOpts {
  prompt: string;
  filter?: (e: Entity) => boolean;
  options?: string[];
  allowEnter?: boolean;
  /** Highlight the hovered entity (default true). */
  hover?: boolean;
}

export type EntityResult = { kind: 'entity'; entity: Entity; p: Vec2 } | { kind: 'keyword'; value: string } | { kind: 'enter' };

export interface StringOpts {
  prompt: string;
  default?: string;
  /** Allow spaces (otherwise space acts as Enter). */
  spaces?: boolean;
  options?: string[];
  /** Answered on the sheet or in a palette: no field for it in the hint bar. */
  quiet?: boolean;
}

export interface NumberOpts {
  prompt: string;
  default?: number;
  /** Allow picking two points to measure the value (distance) / one point from base. */
  base?: Vec2;
  options?: string[];
  /** 'distance' (default) or 'angle' (degrees typed; picks measure from base). */
  mode?: 'distance' | 'angle';
}

export class CommandContext {
  cancelled = false;
  /** The user has answered at least one prompt (picked a point, an object, an option). */
  answered = false;
  private cleanups: (() => void)[] = [];

  constructor(
    public app: App,
    public def: CommandDef,
  ) {}

  get doc(): Drawing {
    return this.app.doc;
  }

  /** Print a line to the command history. */
  print(msg: string) {
    this.app.message(msg);
  }

  private check() {
    if (this.cancelled) throw new CancelError();
  }

  getPoint(opts: PointOpts): Promise<PointResult> {
    this.check();
    return this.app.input.request({ kind: 'point', opts });
  }

  /** Convenience: point that must be given (Enter/keywords not allowed). */
  async point(prompt: string, base?: Vec2 | null, preview?: (p: Vec2) => Entity[]): Promise<Vec2> {
    for (;;) {
      const r = await this.getPoint({ prompt, base, preview });
      if (r.kind === 'point') return r.p;
    }
  }

  getStroke(opts: StrokeOpts): Promise<StrokeResult> {
    this.check();
    return this.app.input.request({ kind: 'stroke', opts });
  }

  getSelection(opts: SelectOpts = {}): Promise<string[]> {
    this.check();
    const app = this.app;
    if (opts.usePreselection !== false && app.selection.size) {
      let ids = [...app.selection].filter((id) => app.doc.entities.has(id));
      if (opts.filter) ids = ids.filter((id) => opts.filter!(app.doc.entities.get(id)!));
      if (ids.length) {
        app.clearSelection();
        this.highlight(ids);
        return Promise.resolve(ids);
      }
    }
    return this.app.input.request({ kind: 'select', opts }).then((ids: string[]) => {
      this.highlight(ids);
      return ids;
    });
  }

  getEntity(opts: EntityOpts): Promise<EntityResult> {
    this.check();
    return this.app.input.request({ kind: 'entity', opts });
  }

  getString(opts: StringOpts): Promise<string> {
    this.check();
    return this.app.input.request({ kind: 'string', opts });
  }

  /** Ask for a keyword; Enter returns the default (or ''). */
  async getKeyword(prompt: string, options: string[], def?: string): Promise<string> {
    const s = await this.getString({ prompt, options, default: def });
    const m = matchKeyword(s, options);
    return m ?? def ?? '';
  }

  /** Number input; picking points measures a distance (from base, or two picks). */
  async getNumber(opts: NumberOpts): Promise<number | null> {
    this.check();
    return this.app.input.request({ kind: 'number', opts });
  }

  /** Highlight entities for the rest of the command. */
  highlight(ids: Iterable<string>) {
    for (const id of ids) this.app.renderer.overlay.highlight.add(id);
    this.app.renderer.requestOverlay();
  }

  clearHighlight() {
    this.app.renderer.overlay.highlight.clear();
    this.app.renderer.requestOverlay();
  }

  onCleanup(fn: () => void) {
    this.cleanups.push(fn);
  }

  cancel() {
    this.cancelled = true;
    this.app.input.cancelPending();
    closeAllDialogs();
  }

  cleanup() {
    for (const fn of this.cleanups.splice(0)) {
      try {
        fn();
      } catch (e) {
        console.error(e);
      }
    }
    this.clearHighlight();
  }
}

/** Match typed text against keyword options (by uppercase shortcut or prefix). */
export function matchKeyword(input: string, options: string[] | undefined): string | null {
  if (!options?.length) return null;
  const t = input.trim().toLowerCase();
  if (!t) return null;
  for (const o of options) if (o.toLowerCase() === t) return o;
  for (const o of options) {
    const caps = o.replace(/[^A-Z]/g, '').toLowerCase();
    if (caps && caps === t) return o;
  }
  for (const o of options) if (o.toLowerCase().startsWith(t)) return o;
  return null;
}

export class CommandRegistry {
  private defs = new Map<string, CommandDef>();
  private aliases = new Map<string, string>();

  register(def: CommandDef) {
    const name = def.name.toUpperCase();
    def.name = name;
    this.defs.set(name, def);
    for (const a of def.aliases ?? []) this.aliases.set(a.toUpperCase(), name);
  }

  registerAll(defs: CommandDef[]) {
    defs.forEach((d) => this.register(d));
  }

  get(nameOrAlias: string): CommandDef | undefined {
    const k = nameOrAlias.trim().toUpperCase().replace(/^[_.'-]+/, '');
    return this.defs.get(k) ?? this.defs.get(this.aliases.get(k) ?? '');
  }

  all(): CommandDef[] {
    return [...this.defs.values()];
  }

  /** Autocomplete candidates for partial input. */
  complete(prefix: string, limit = 12): CommandDef[] {
    const p = prefix.trim().toUpperCase();
    if (!p) return [];
    const res: CommandDef[] = [];
    const seen = new Set<string>();
    const exact = this.get(p);
    if (exact) {
      res.push(exact);
      seen.add(exact.name);
    }
    for (const [a, n] of this.aliases) if (a.startsWith(p) && !seen.has(n)) {
      seen.add(n);
      res.push(this.defs.get(n)!);
    }
    for (const d of this.defs.values()) if (d.name.startsWith(p) && !seen.has(d.name)) {
      seen.add(d.name);
      res.push(d);
    }
    for (const d of this.defs.values())
      if (!seen.has(d.name) && (d.name.includes(p) || d.label.toUpperCase().includes(p))) {
        seen.add(d.name);
        res.push(d);
      }
    return res.slice(0, limit);
  }
}
