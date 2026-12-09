// Auto-block settings (localStorage) and client profiles (IndexedDB): a profile holds the sheet-frame
// template and the legend symbols learned from a client's drawings, reusable across projects.

import type { Entity, PidKind } from '../core/types';
import { kvDel, kvGet, kvKeys, kvSet } from '../io/project';
import { type Categories, DEFAULT_CATEGORIES } from './detect';
import type { FrameTemplate } from './frame';
import { type Matcher, type MatchTarget, buildMatcher, targetsFromDefs } from './match';

/** On PDF / DWG / DXF uploads: leave them, offer auto-block (one undoable step), or run it at once. */
export type UploadMode = 'off' | 'ask' | 'auto';

export interface AutoBlockSettings {
  onUpload: UploadMode;
  categories: Categories;
  /** Name objects by matching the legend and the built-in library. */
  match: boolean;
  /** Active profile id ('' = none). A drawing set's own profile takes precedence. */
  profile: string;
}

export interface LegendSymbol {
  name: string;
  description?: string;
  kind?: PidKind;
  /** Geometry in paper millimetres, centred on the symbol. */
  entities: Entity[];
}

export interface Profile {
  id: string;
  name: string;
  template?: FrameTemplate;
  legend: LegendSymbol[];
  updated: number;
}

const KEY = 'pid-editor.autoblock.v1';
const PREFIX = 'autoblock.profile:';
const DEFAULTS: AutoBlockSettings = { onUpload: 'ask', categories: { ...DEFAULT_CATEGORIES }, match: true, profile: '' };

let settings: AutoBlockSettings | null = null;

export function getSettings(): AutoBlockSettings {
  if (settings) return settings;
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
    const s = raw ? JSON.parse(raw) : {};
    // settings saved before upload modes: off stays off, on becomes "ask first"
    const onUpload: UploadMode = s.onUpload === 'off' || s.onUpload === 'ask' || s.onUpload === 'auto' ? s.onUpload : s.enabled === false ? 'off' : 'ask';
    delete s.enabled;
    settings = { ...DEFAULTS, ...s, onUpload, categories: { ...DEFAULT_CATEGORIES, ...(s.categories ?? {}) } };
  } catch {
    settings = structuredClone(DEFAULTS);
  }
  return settings!;
}

/** `enabled` (older callers) maps to auto / off. */
export function setSettings(patch: Partial<AutoBlockSettings> & { enabled?: boolean }) {
  const { enabled, ...rest } = patch;
  settings = { ...getSettings(), ...(enabled !== undefined ? { onUpload: enabled ? 'auto' : 'off' } : {}), ...rest };
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    /* ignore */
  }
}

// ------------------------------------------------------------------ profiles

let cache: Map<string, Profile> | null = null;

export async function listProfiles(): Promise<Profile[]> {
  if (!cache) {
    cache = new Map();
    for (const k of await kvKeys(PREFIX)) {
      const p = await kvGet<Profile>(k);
      if (p?.id) cache.set(p.id, p);
    }
  }
  return [...cache.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function getProfile(id: string | undefined): Promise<Profile | undefined> {
  if (!id) return undefined;
  await listProfiles();
  return cache!.get(id);
}

export async function saveProfile(p: Profile) {
  await listProfiles();
  p.updated = Date.now();
  cache!.set(p.id, p);
  matchers.delete(p.id);
  await kvSet(PREFIX + p.id, p);
}

export async function deleteProfile(id: string) {
  await listProfiles();
  cache!.delete(id);
  matchers.delete(id);
  await kvDel(PREFIX + id);
}

export function newProfile(name: string): Profile {
  return { id: Math.random().toString(36).slice(2, 10), name: name.trim() || 'Client', legend: [], updated: Date.now() };
}

// ------------------------------------------------------------------ matchers

let builtin: MatchTarget[] | null = null;
const matchers = new Map<string, Matcher>();

async function builtinTargets(): Promise<MatchTarget[]> {
  if (!builtin) {
    const { builtinSymbols } = await import('../pid/library/symbols');
    builtin = targetsFromDefs(builtinSymbols().filter((d) => d.category !== 'Sheets'));
  }
  return builtin;
}

export function legendTargets(p: Profile | undefined): MatchTarget[] {
  if (!p?.legend.length) return [];
  return targetsFromDefs(
    p.legend.map((l) => ({ name: l.name, description: l.description ?? l.name, base: { x: 0, y: 0 }, entities: l.entities, attdefs: [], pid: l.kind ? { kind: l.kind } : undefined, category: 'Legend' })),
    1,
    true,
  );
}

/** Legend symbols first (they win ties), then the built-in library. */
export async function matcherFor(p: Profile | undefined): Promise<Matcher> {
  const key = p?.id ?? '';
  let m = matchers.get(key);
  if (!m) {
    m = buildMatcher([...legendTargets(p), ...(await builtinTargets())]);
    matchers.set(key, m);
  }
  return m;
}
