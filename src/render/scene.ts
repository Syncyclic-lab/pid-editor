// Caches flattened primitives per entity and keeps a spatial index for fast
// viewport culling, hit-testing, window selection and snapping.

import RBush from 'rbush';
import type { ChangeSet, Drawing } from '../core/document';
import {
  type BBox,
  type Vec2,
  angleInArc,
  angleOf,
  bboxContains,
  bboxContainsPt,
  bboxEmpty,
  bboxExpand,
  bboxIntersects,
  bboxIsEmpty,
  bboxUnion,
  dist,
  distPointSeg,
  pointInPolygon,
  segIntersect,
} from '../core/geom';
import type { Entity } from '../core/types';
import { type Prim, entityVisible, flattenRoot, imageCorners, primsBBox, textCorners } from './flatten';

interface CacheEntry {
  e: Entity;
  prims: Prim[];
  bbox: BBox;
}

interface Item {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  id: string;
}

export class Scene {
  private cache = new Map<string, CacheEntry>();
  private tree = new RBush<Item>();
  private items = new Map<string, Item>();
  private extents: BBox | null = null;

  constructor(public doc: Drawing) {
    doc.on('change', (ch) => this.onChange(ch));
    this.rebuild();
  }

  private onChange(ch: ChangeSet) {
    if (ch.full || ch.linetypes) {
      this.rebuild();
      return;
    }
    if (ch.settings && (ch.settingKeys.has('ltscale') || ch.settingKeys.has('symbolScale') || ch.settingKeys.has('arrowSize'))) {
      this.rebuild();
      return;
    }
    const dirty = new Set<string>(ch.entities);
    if (ch.layerStyleChanged.size) {
      for (const e of this.doc.entities.values()) {
        if (ch.layerStyleChanged.has(e.layer) || e.type === 'insert') dirty.add(e.id);
      }
    }
    if (ch.blocks.size) {
      const affected = this.affectedBlocks(ch.blocks);
      for (const e of this.doc.entities.values()) {
        if (e.type === 'insert' && affected.has(e.block)) dirty.add(e.id);
      }
    }
    for (const id of dirty) this.refresh(id);
    if (dirty.size || ch.layers) this.extents = null;
  }

  /** Block names that directly or transitively reference any name in changed. */
  private affectedBlocks(changed: Set<string>): Set<string> {
    const affected = new Set<string>(changed);
    let added = true;
    while (added) {
      added = false;
      for (const [name, def] of this.doc.blocks) {
        if (affected.has(name)) continue;
        for (const ent of def.entities) {
          if (ent.type === 'insert' && affected.has(ent.block)) {
            affected.add(name);
            added = true;
            break;
          }
        }
      }
    }
    return affected;
  }

  rebuild() {
    this.cache.clear();
    this.items.clear();
    this.tree.clear();
    const items: Item[] = [];
    for (const e of this.doc.entities.values()) {
      const entry = this.compute(e);
      if (bboxIsEmpty(entry.bbox)) continue;
      const it = { ...entry.bbox, id: e.id };
      this.items.set(e.id, it);
      items.push(it);
    }
    this.tree.load(items);
    this.extents = null;
  }

  private refresh(id: string) {
    const old = this.items.get(id);
    if (old) {
      this.tree.remove(old);
      this.items.delete(id);
    }
    this.cache.delete(id);
    const e = this.doc.entities.get(id);
    if (!e) return;
    const entry = this.compute(e);
    if (bboxIsEmpty(entry.bbox)) return;
    const it = { ...entry.bbox, id };
    this.items.set(id, it);
    this.tree.insert(it);
  }

  private compute(e: Entity): CacheEntry {
    let prims: Prim[];
    try {
      prims = flattenRoot(this.doc, e);
    } catch (err) {
      console.warn('flatten failed', e, err);
      prims = [];
    }
    const entry = { e, prims, bbox: primsBBox(prims) };
    this.cache.set(e.id, entry);
    return entry;
  }

  /** Primitives for an entity (cached, recomputed if the entity object changed). */
  prims(e: Entity): Prim[] {
    const c = this.cache.get(e.id);
    if (c && c.e === e) return c.prims;
    if (this.doc.entities.get(e.id) === e) {
      this.refresh(e.id);
      return this.cache.get(e.id)?.prims ?? [];
    }
    // transient entity (preview) — not cached
    return flattenRoot(this.doc, e);
  }

  bbox(e: Entity): BBox {
    const c = this.cache.get(e.id);
    if (c && c.e === e) return c.bbox;
    return primsBBox(this.prims(e));
  }

  /** Ids of entities whose bbox intersects the given box (unsorted, visible layers only). */
  query(b: BBox, opts: { includeHidden?: boolean } = {}): string[] {
    const res = this.tree.search(b).map((i) => i.id);
    if (opts.includeHidden) return res;
    return res.filter((id) => {
      const e = this.doc.entities.get(id);
      return e && entityVisible(this.doc, e);
    });
  }

  /** Visible entities intersecting b, sorted by draw order. */
  queryEntities(b: BBox): Entity[] {
    const ents: Entity[] = [];
    for (const id of this.query(b)) {
      const e = this.doc.entities.get(id);
      if (e) ents.push(e);
    }
    ents.sort((a, c) => (a.z ?? 0) - (c.z ?? 0));
    return ents;
  }

  /** Bounding box of all visible entities. */
  getExtents(): BBox {
    if (this.extents) return this.extents;
    let b = bboxEmpty();
    for (const [id, it] of this.items) {
      const e = this.doc.entities.get(id);
      if (!e || !entityVisible(this.doc, e)) continue;
      b = bboxUnion(b, it);
    }
    this.extents = b;
    return b;
  }

  /** Limits picking to some entities (App.setScope). */
  pickable: ((e: Entity) => boolean) | null = null;

  /** Comes before whatever else is at a point (App.setScope). */
  first: ((p: Vec2) => Entity | null) | null = null;

  isSelectable(e: Entity): boolean {
    if (this.pickable && !this.pickable(e)) return false;
    const l = this.doc.layers.get(e.layer);
    if (!l) return true;
    return l.on && !l.frozen && !l.locked;
  }

  /** Topmost selectable entity within tol (world units) of p. */
  hitTest(p: Vec2, tol: number, filter?: (e: Entity) => boolean): Entity | null {
    const first = this.first?.(p);
    if (first && this.isSelectable(first) && (!filter || filter(first))) return first;
    const ids = this.query(bboxExpand({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, tol));
    let best: Entity | null = null;
    let bestD = Infinity;
    let bestZ = -Infinity;
    const eps = tol * 0.05;
    for (const id of ids) {
      const e = this.doc.entities.get(id)!;
      if (!this.isSelectable(e)) continue;
      if (filter && !filter(e)) continue;
      const d = primsDistance(this.prims(e), p, tol);
      if (d === null) continue;
      const z = e.z ?? 0;
      // Prefer closer strokes; ties (incl. area hits) go to the topmost entity.
      if (d < bestD - eps || (Math.abs(d - bestD) <= eps && z > bestZ)) {
        best = e;
        bestD = d;
        bestZ = z;
      }
    }
    return best;
  }

  /** Window (inside) or crossing (touching) selection. */
  windowSelect(b: BBox, crossing: boolean, filter?: (e: Entity) => boolean): string[] {
    const res: string[] = [];
    for (const id of this.query(b)) {
      const e = this.doc.entities.get(id)!;
      if (!this.isSelectable(e)) continue;
      if (filter && !filter(e)) continue;
      const eb = this.items.get(id)!;
      if (bboxContains(b, eb)) {
        res.push(id);
        continue;
      }
      if (crossing && primsCrossRect(this.prims(e), b)) res.push(id);
    }
    return res;
  }

  /** Visible entities whose prims come within tol of p (unsorted, for snapping). */
  near(p: Vec2, tol: number): Entity[] {
    const ents: Entity[] = [];
    for (const id of this.query(bboxExpand({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }, tol))) {
      const e = this.doc.entities.get(id);
      if (e) ents.push(e);
    }
    return ents;
  }
}

// -------------------------------------------------------------- helpers

/** Distance from p to the primitive set if within tol (area hits return tol). */
export function primsDistance(prims: Prim[], p: Vec2, tol: number): number | null {
  let best: number | null = null;
  const consider = (d: number) => {
    if (d <= tol && (best === null || d < best)) best = d;
  };
  for (const pr of prims) {
    switch (pr.k) {
      case 'poly': {
        const hw = (pr.width ?? 0) / 2;
        const pts = pr.pts;
        const n = pts.length;
        for (let i = 1; i < n; i++) {
          if (Number.isNaN(pts[i].x) || Number.isNaN(pts[i - 1].x)) continue;
          consider(Math.max(0, distPointSeg(p, pts[i - 1], pts[i]) - hw));
        }
        if (pr.closed && n > 2) consider(Math.max(0, distPointSeg(p, pts[n - 1], pts[0]) - hw));
        if (pr.fill && pr.closed && polyContains(pts, p)) consider(tol);
        break;
      }
      case 'arc': {
        const dc = dist(p, pr.c);
        if (pr.full || angleInArc(angleOf(pr.c, p), pr.a0, pr.a1)) consider(Math.abs(dc - pr.r));
        if (pr.fill && dc <= pr.r) consider(tol);
        break;
      }
      case 'text': {
        const c = textCorners(pr);
        if (pointInPolygon(p, c) || polyNear(c, p, tol)) consider(tol * 0.5);
        break;
      }
      case 'image': {
        const c = imageCorners(pr);
        if (polyNear(c, p, tol)) consider(tol * 0.5);
        else if (pointInPolygon(p, c)) consider(tol);
        break;
      }
      case 'wipe':
        if (pr.frame && polyNear(pr.pts, p, tol)) consider(tol * 0.5);
        else if (pointInPolygon(p, pr.pts)) consider(tol);
        break;
    }
  }
  return best;
}

function polyContains(pts: Vec2[], p: Vec2): boolean {
  // even-odd over NaN-separated loops
  let inside = false;
  let start = 0;
  for (let i = 0; i <= pts.length; i++) {
    if (i === pts.length || Number.isNaN(pts[i].x)) {
      const loop = pts.slice(start, i);
      if (loop.length > 2 && pointInPolygon(p, loop)) inside = !inside;
      start = i + 1;
    }
  }
  return inside;
}

function polyNear(pts: Vec2[], p: Vec2, tol: number): boolean {
  for (let i = 0; i < pts.length; i++) if (distPointSeg(p, pts[i], pts[(i + 1) % pts.length]) <= tol) return true;
  return false;
}

function segCrossRect(a: Vec2, b: Vec2, r: BBox): boolean {
  if (bboxContainsPt(r, a) || bboxContainsPt(r, b)) return true;
  const c = [
    { x: r.minX, y: r.minY },
    { x: r.maxX, y: r.minY },
    { x: r.maxX, y: r.maxY },
    { x: r.minX, y: r.maxY },
  ];
  for (let i = 0; i < 4; i++) if (segIntersect(a, b, c[i], c[(i + 1) % 4])) return true;
  return false;
}

export function primsCrossRect(prims: Prim[], r: BBox): boolean {
  const center = { x: (r.minX + r.maxX) / 2, y: (r.minY + r.maxY) / 2 };
  for (const pr of prims) {
    switch (pr.k) {
      case 'poly': {
        const pts = pr.pts;
        for (let i = 1; i < pts.length; i++) {
          if (Number.isNaN(pts[i].x) || Number.isNaN(pts[i - 1].x)) continue;
          if (segCrossRect(pts[i - 1], pts[i], r)) return true;
        }
        if (pr.closed && pts.length > 2 && segCrossRect(pts[pts.length - 1], pts[0], r)) return true;
        if (pr.fill && polyContains(pts, center)) return true;
        break;
      }
      case 'arc': {
        const n = 48;
        let prev: Vec2 | null = null;
        const sweep = pr.full ? Math.PI * 2 : ((pr.a1 - pr.a0) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) || Math.PI * 2;
        for (let i = 0; i <= n; i++) {
          const a = pr.a0 + (sweep * i) / n;
          const q = { x: pr.c.x + pr.r * Math.cos(a), y: pr.c.y + pr.r * Math.sin(a) };
          if (prev && segCrossRect(prev, q, r)) return true;
          prev = q;
        }
        if (pr.fill && dist(center, pr.c) <= pr.r) return true;
        break;
      }
      case 'text': {
        const c = textCorners(pr);
        for (let i = 0; i < 4; i++) if (segCrossRect(c[i], c[(i + 1) % 4], r)) return true;
        if (pointInPolygon(center, c)) return true;
        break;
      }
      case 'image':
      case 'wipe': {
        const c = pr.k === 'image' ? imageCorners(pr) : pr.pts;
        for (let i = 0; i < c.length; i++) if (segCrossRect(c[i], c[(i + 1) % c.length], r)) return true;
        if (pointInPolygon(center, c)) return true;
        break;
      }
    }
  }
  return false;
}

export { bboxIntersects };
