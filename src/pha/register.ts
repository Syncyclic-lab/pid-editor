// The PHA register: nodes (number + name, up to 60) and the recommendations / clarifications that
// redline markups point to. Stored with the drawing set (or in the drawing) by persistence.ts.

import { NODE_MAX, type NodeStyle, nodeStyle, validStyle } from './styles';

export type Workspace = 'edit' | 'prep' | 'update';
export type ItemType = 'recommendation' | 'clarification';
export type Priority = 'H' | 'M' | 'L';

export interface PhaNode {
  /** 'N-3' */
  id: string;
  name: string;
  /** Override of the default style for this number. */
  style?: NodeStyle;
}

export interface PhaItem {
  /** 'R-12' or 'C-3' (recommendation numbers may follow the PHA software's own scheme). */
  ref: string;
  type: ItemType;
  text: string;
  node?: string;
  priority?: Priority;
  created: number;
}

export interface PhaRegister {
  v: 1;
  workspace: Workspace;
  nodes: PhaNode[];
  items: PhaItem[];
  current: { node?: string; last?: { type: ItemType; ref: string } };
}

export const emptyRegister = (): PhaRegister => ({ v: 1, workspace: 'edit', nodes: [], items: [], current: {} });

export const nodeNumber = (id: string): number => Number(/(\d+)\s*$/.exec(id)?.[1] ?? NaN);
const PREFIX: Record<ItemType, string> = { recommendation: 'R-', clarification: 'C-' };

export function styleOf(node: PhaNode): NodeStyle {
  return node.style ?? nodeStyle(nodeNumber(node.id) || 1);
}

/** Normalise a loaded register (older or hand-edited JSON). */
export function normalizeRegister(r: Partial<PhaRegister> | null | undefined): PhaRegister {
  const e = emptyRegister();
  if (!r || typeof r !== 'object') return e;
  const ws: Workspace[] = ['edit', 'prep', 'update'];
  return {
    v: 1,
    workspace: ws.includes(r.workspace as Workspace) ? (r.workspace as Workspace) : 'edit',
    nodes: Array.isArray(r.nodes) ? r.nodes.filter((n) => n && typeof n.id === 'string').slice(0, NODE_MAX).map((n) => {
            const style = validStyle(n.style);
            return { id: n.id, name: String(n.name ?? ''), ...(style ? { style } : {}) };
          }) : [],
    items: Array.isArray(r.items) ? r.items.filter((i) => i && typeof i.ref === 'string' && (i.type === 'recommendation' || i.type === 'clarification')) : [],
    current: r.current && typeof r.current === 'object' ? { ...r.current } : {},
  };
}

export class PhaStore {
  reg: PhaRegister = emptyRegister();
  /** Set in a live view: the register is the host's and only load() changes it. */
  readOnly = false;
  private listeners = new Set<(why: string) => void>();

  on(fn: (why: string) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private writable() {
    if (this.readOnly) throw new Error('The PHA register is read-only in a live view.');
  }
  private changed(why: string) {
    for (const fn of [...this.listeners]) fn(why);
  }

  load(r: Partial<PhaRegister> | null | undefined, why = 'load') {
    this.reg = normalizeRegister(r);
    this.changed(why);
  }
  toJSON(): PhaRegister {
    return structuredClone(this.reg);
  }

  // ---------------------------------------------------------------- workspace
  setWorkspace(w: Workspace) {
    this.writable();
    if (this.reg.workspace === w) return;
    this.reg.workspace = w;
    this.changed('workspace');
  }

  // ---------------------------------------------------------------- nodes
  node(id: string | undefined): PhaNode | undefined {
    return id ? this.reg.nodes.find((n) => n.id === id) : undefined;
  }
  nextNodeId(): string {
    const used = new Set(this.reg.nodes.map((n) => nodeNumber(n.id)));
    let n = 1;
    while (used.has(n)) n++;
    return `N-${n}`;
  }
  /** Add a node (number defaults to the next free one). Throws past 60 nodes or on a duplicate number. */
  addNode(name: string, id?: string): PhaNode {
    this.writable();
    if (this.reg.nodes.length >= NODE_MAX) throw new Error(`A PHA can have up to ${NODE_MAX} nodes.`);
    const nid = normalizeNodeId(id) ?? this.nextNodeId();
    if (this.node(nid)) throw new Error(`Node ${nid} already exists.`);
    const node: PhaNode = { id: nid, name: name.trim() };
    this.reg.nodes.push(node);
    this.reg.nodes.sort((a, b) => nodeNumber(a.id) - nodeNumber(b.id));
    this.reg.current.node = nid;
    this.changed('nodes');
    return node;
  }
  renameNode(id: string, name: string) {
    this.writable();
    const n = this.node(id);
    if (!n) return;
    n.name = name.trim();
    this.changed('nodes');
  }
  setNodeStyle(id: string, style: NodeStyle | undefined) {
    this.writable();
    const n = this.node(id);
    if (!n) return;
    if (style) n.style = style;
    else delete n.style;
    this.changed('nodes');
  }
  removeNode(id: string) {
    this.writable();
    const i = this.reg.nodes.findIndex((n) => n.id === id);
    if (i < 0) return;
    this.reg.nodes.splice(i, 1);
    if (this.reg.current.node === id) this.reg.current.node = this.reg.nodes[0]?.id;
    this.changed('nodes');
  }
  setCurrentNode(id: string | undefined) {
    if (this.reg.current.node === id) return;
    this.writable();
    this.reg.current.node = id;
    this.changed('current');
  }
  get currentNode(): PhaNode | undefined {
    return this.node(this.reg.current.node);
  }

  // ---------------------------------------------------------------- items
  item(ref: string | undefined): PhaItem | undefined {
    return ref ? this.reg.items.find((i) => i.ref === ref) : undefined;
  }
  /** Next number for a type: one past the highest number used with that prefix. */
  nextRef(type: ItemType): string {
    const pre = PREFIX[type];
    let max = 0;
    for (const i of this.reg.items) {
      if (i.type !== type) continue;
      const n = Number(/(\d+)\s*$/.exec(i.ref)?.[1]);
      if (Number.isFinite(n)) max = Math.max(max, n);
    }
    return pre + (max + 1);
  }
  upsertItem(it: Omit<PhaItem, 'created'> & { created?: number }): PhaItem {
    this.writable();
    const ref = it.ref.trim();
    if (!ref) throw new Error('A reference number is required.');
    let cur = this.item(ref);
    if (cur) Object.assign(cur, { ...it, ref, created: cur.created });
    else {
      cur = { ...it, ref, created: it.created ?? Date.now() };
      this.reg.items.push(cur);
    }
    this.changed('items');
    return cur;
  }
  removeItem(ref: string) {
    this.writable();
    const i = this.reg.items.findIndex((x) => x.ref === ref);
    if (i < 0) return;
    this.reg.items.splice(i, 1);
    this.changed('items');
  }
  setLast(last: { type: ItemType; ref: string } | undefined) {
    this.writable();
    this.reg.current.last = last;
    this.changed('current');
  }
}

/** 'n-3', '3', 'N3' -> 'N-3'. */
export function normalizeNodeId(id: string | undefined): string | undefined {
  if (!id) return undefined;
  const n = nodeNumber(id.trim());
  return Number.isFinite(n) && n > 0 ? `N-${n}` : undefined;
}

// -------------------------------------------------------------------- CSV
const csvCell = (v: unknown) => {
  const s = v === undefined || v === null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (rows: unknown[][]) => rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

/** Node list: number, name, color, line type, sheets. */
export function nodesCsv(reg: PhaRegister, sheetsByNode: Map<string, string[]>): string {
  return toCsv([
    ['Node', 'Name', 'Color', 'Line type', 'Sheets'],
    ...reg.nodes.map((n) => {
      const st = styleOf(n);
      return [n.id, n.name, st.color, st.linetype, (sheetsByNode.get(n.id) ?? []).join('; ')];
    }),
  ]);
}

/** Recommendations and clarifications: ref, type, node, priority, text, markups, sheets. */
export function itemsCsv(reg: PhaRegister, markups: Map<string, { count: number; sheets: string[] }>): string {
  const typeLabel = (t: ItemType) => (t === 'recommendation' ? 'Recommendation' : 'Clarification');
  const rows = [...reg.items].sort((a, b) => (a.type === b.type ? cmpRef(a.ref, b.ref) : a.type === 'recommendation' ? -1 : 1));
  return toCsv([
    ['Ref', 'Type', 'Node', 'Node name', 'Priority', 'Text', 'Markups', 'Sheets'],
    ...rows.map((i) => {
      const m = markups.get(i.ref);
      return [i.ref, typeLabel(i.type), i.node ?? '', reg.nodes.find((n) => n.id === i.node)?.name ?? '', i.priority ?? '', i.text, m?.count ?? 0, (m?.sheets ?? []).join('; ')];
    }),
  ]);
}

export function cmpRef(a: string, b: string): number {
  const na = Number(/(\d+)\s*$/.exec(a)?.[1]);
  const nb = Number(/(\d+)\s*$/.exec(b)?.[1]);
  if (Number.isFinite(na) && Number.isFinite(nb) && a.replace(/\d+\s*$/, '') === b.replace(/\d+\s*$/, '')) return na - nb;
  return a.localeCompare(b);
}
