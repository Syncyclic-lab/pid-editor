// Live view wire protocol: the host streams its drawing to read-only viewers.
// Messages are plain JSON. A viewer gets a full snapshot when it joins and whenever the host
// switches sheets or reloads; in between it gets small patches of what changed.

import type { ChangeSet, Drawing, RemotePatch } from '../core/document';
import type { BBox } from '../core/geom';
import type { DrawingJSON } from '../core/types';

export const LIVE_VERSION = 1;
export const LIVE_APP_ID = 'pid-studio-live';

export interface SheetInfo {
  /** Display name, e.g. "PID-100-001  Cooling tower basin". */
  name: string;
  index?: number;
  count?: number;
}

export type LiveMsg =
  | { t: 'hello'; v: number }
  | { t: 'full'; v: number; doc: DrawingJSON; sheet?: SheetInfo; title: string }
  | { t: 'ops'; v: number; patch: RemotePatch }
  | { t: 'pha'; v: number; reg: unknown }
  | { t: 'view'; v: number; box: BBox }
  | { t: 'bye'; v: number };

export function isLiveMsg(m: unknown): m is LiveMsg {
  return !!m && typeof m === 'object' && typeof (m as any).t === 'string' && (m as any).v === LIVE_VERSION;
}

// ------------------------------------------------------------------ links

export interface LiveLink {
  room: string;
  key: string;
  /** Peer id of the host: the only peer a viewer takes the drawing from. */
  host?: string;
}

const TOKEN = /^[A-Za-z0-9_-]{6,64}$/;

/** Reads `#live=<room>.<key>.<host>` from a location hash. */
export function parseLiveHash(hash: string): LiveLink | null {
  const m = /^#?live=([^.&]+)\.([^.&]+)(?:\.([^&]*))?/.exec(hash);
  if (!m || !TOKEN.test(m[1]) || !TOKEN.test(m[2])) return null;
  if (m[3] === undefined) return { room: m[1], key: m[2] };
  return TOKEN.test(m[3]) ? { room: m[1], key: m[2], host: m[3] } : null;
}

export function liveUrl(base: string, l: LiveLink): string {
  return base.replace(/#.*$/, '') + '#live=' + l.room + '.' + l.key + (l.host ? '.' + l.host : '');
}

function token(bytes: number): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A new room name and a secret key (the key encrypts signaling; only link holders can join). */
export function newLiveLink(): LiveLink {
  return { room: token(9), key: token(18) };
}

// ------------------------------------------------------------------ host side

/** Collects drawing changes between flushes. */
export class ChangeTracker {
  full = false;
  private ents = new Set<string>();
  private layers = new Set<string>();
  private blocks = new Set<string>();
  private linetypes = false;
  private assets = false;
  private settings = false;
  private info = false;
  /** Asset ids the viewers already hold. */
  private sentAssets = new Set<string>();

  add(ch: ChangeSet) {
    if (ch.full) {
      this.full = true;
      return;
    }
    for (const id of ch.entities) this.ents.add(id);
    for (const n of ch.layerNames) this.layers.add(n);
    for (const n of ch.blocks) this.blocks.add(n);
    this.linetypes ||= ch.linetypes;
    this.assets ||= ch.assets;
    this.settings ||= ch.settings;
    this.info ||= ch.info;
  }

  get pending(): boolean {
    return this.full || !!(this.ents.size || this.layers.size || this.blocks.size || this.linetypes || this.assets || this.settings || this.info);
  }

  private reset() {
    this.full = false;
    this.ents.clear();
    this.layers.clear();
    this.blocks.clear();
    this.linetypes = this.assets = this.settings = this.info = false;
  }

  /** Full snapshot for a new viewer; also marks every asset as sent. */
  snapshot(doc: Drawing): DrawingJSON {
    this.sentAssets = new Set(doc.assets.keys());
    return doc.snapshotJSON();
  }

  /** What to send now: a full snapshot, a patch, or nothing. Clears the pending changes. */
  flush(doc: Drawing): { full: true } | { patch: RemotePatch } | null {
    if (!this.pending) return null;
    if (this.full) {
      this.reset();
      return { full: true };
    }
    const p: RemotePatch = {};
    for (const id of this.ents) {
      const e = doc.entities.get(id);
      if (e) (p.ents ??= []).push(e);
      else (p.removed ??= []).push(id);
    }
    for (const n of this.layers) {
      const l = doc.layers.get(n);
      if (l) (p.layers ??= []).push(l);
      else (p.layersRemoved ??= []).push(n);
    }
    for (const n of this.blocks) {
      const b = doc.blocks.get(n);
      if (b) (p.blocks ??= []).push(b);
      else (p.blocksRemoved ??= []).push(n);
    }
    if (this.linetypes) p.linetypes = [...doc.linetypes.values()];
    if (this.assets) {
      const a: Record<string, string | null> = {};
      let any = false;
      for (const [id, data] of doc.assets)
        if (!this.sentAssets.has(id)) {
          a[id] = data;
          this.sentAssets.add(id);
          any = true;
        }
      for (const id of [...this.sentAssets])
        if (!doc.assets.has(id)) {
          a[id] = null;
          this.sentAssets.delete(id);
          any = true;
        }
      if (any) p.assets = a;
    }
    if (this.settings) p.settings = doc.settings;
    if (this.info) p.info = doc.info;
    this.reset();
    return { patch: p };
  }
}

/** Viewer side: apply one message to the local (read-only) drawing. Returns false if it was ignored. */
export function applyLiveDoc(doc: Drawing, msg: LiveMsg, haveFull: boolean): boolean {
  if (msg.t === 'full') {
    doc.load(msg.doc);
    return true;
  }
  if (msg.t === 'ops') {
    // patches before the first snapshot would be applied to an empty drawing
    if (!haveFull) return false;
    doc.applyRemote(msg.patch);
    return true;
  }
  return false;
}
