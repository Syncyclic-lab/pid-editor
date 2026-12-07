// Tiny DSL for authoring symbol BlockDefs in block-local plotted millimetres.
// Geometry is placed on layer '0' with ByLayer colour/linetype/lineweight so a
// symbol inherits the layer of its insert (core flatten rule).

import type { AttDef, BlockDef, Entity, HAlign, PidMeta, VAlign } from '../../../core/types';

export type P = [number, number];

const D2R = Math.PI / 180;

export interface StyleOpts {
  color?: string;
  linetype?: string;
  lineweight?: number;
}

export interface AttOpts {
  invisible?: boolean;
  constant?: boolean;
  rot?: number;
}

/** Points on a circle (for solid fills). */
export function circlePts(cx: number, cy: number, r: number, n = 28): P[] {
  const out: P[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
}

/** Points along a CCW arc (degrees), inclusive. */
export function arcPts(cx: number, cy: number, r: number, a0: number, a1: number, n = 16): P[] {
  let sweep = a1 - a0;
  while (sweep <= 0) sweep += 360;
  const out: P[] = [];
  for (let i = 0; i <= n; i++) {
    const a = (a0 + (sweep * i) / n) * D2R;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
}

function normDeg(a: number) {
  a %= 360;
  return a < 0 ? a + 360 : a;
}

function inArcDeg(a: number, a0: number, a1: number) {
  const s = normDeg(a1 - a0) || 360;
  const t = normDeg(a - a0);
  return t <= s + 1e-9;
}

/** Arc through p1 and p2 bulging by sagitta h to the LEFT of p1->p2 (negative = right). */
export function sagittaArc(p1: P, p2: P, h: number): { c: P; r: number; a0: number; a1: number } {
  const mx = (p1[0] + p2[0]) / 2;
  const my = (p1[1] + p2[1]) / 2;
  const dx = p2[0] - p1[0];
  const dy = p2[1] - p1[1];
  const L = Math.hypot(dx, dy);
  const half = L / 2;
  const nx = -dy / L;
  const ny = dx / L;
  const r = (half * half + h * h) / (2 * Math.abs(h));
  // centre lies on the normal, on the opposite side of the apex
  const off = h > 0 ? h - r : h + r;
  const c: P = [mx + nx * off, my + ny * off];
  const ang = (p: P) => (Math.atan2(p[1] - c[1], p[0] - c[0]) * 180) / Math.PI;
  const apex = (Math.atan2(my + ny * h - c[1], mx + nx * h - c[0]) * 180) / Math.PI;
  const a1 = ang(p1);
  const a2 = ang(p2);
  return inArcDeg(apex, a1, a2) ? { c, r, a0: a1, a1: a2 } : { c, r, a0: a2, a1: a1 };
}

export class SB {
  readonly ents: Entity[] = [];
  readonly atts: AttDef[] = [];
  private n = 0;

  private push(e: any, o?: StyleOpts): this {
    const ent = { id: 'e' + ++this.n, layer: '0', ...e } as Entity;
    if (o?.color) ent.color = o.color;
    if (o?.linetype) ent.linetype = o.linetype;
    if (o?.lineweight !== undefined) ent.lineweight = o.lineweight;
    this.ents.push(ent);
    return this;
  }

  line(x1: number, y1: number, x2: number, y2: number, o?: StyleOpts): this {
    return this.push({ type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }, o);
  }

  pl(pts: P[], closed = false, o?: StyleOpts): this {
    return this.push({ type: 'polyline', pts: pts.map(([x, y]) => ({ x, y })), closed }, o);
  }

  rect(x0: number, y0: number, x1: number, y1: number, o?: StyleOpts): this {
    return this.pl([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], true, o);
  }

  circle(x: number, y: number, r: number, o?: StyleOpts): this {
    return this.push({ type: 'circle', c: { x, y }, r }, o);
  }

  /** CCW arc, angles in degrees. */
  arc(x: number, y: number, r: number, a0: number, a1: number, o?: StyleOpts): this {
    return this.push({ type: 'arc', c: { x, y }, r, a0: a0 * D2R, a1: a1 * D2R }, o);
  }

  /** Arc from p1 to p2 bulging by sagitta h to the left of p1->p2. */
  sarc(p1: P, p2: P, h: number, o?: StyleOpts): this {
    const a = sagittaArc(p1, p2, h);
    return this.arc(a.c[0], a.c[1], a.r, a.a0, a.a1, o);
  }

  /** Ellipse (parametric angles in degrees). */
  ellipse(x: number, y: number, rx: number, ry: number, a0 = 0, a1 = 360, o?: StyleOpts): this {
    return this.push({ type: 'ellipse', c: { x, y }, rx, ry, rot: 0, a0: a0 * D2R, a1: (a1 === 360 && a0 === 0 ? 360 : a1) * D2R }, o);
  }

  /** Solid filled polygon (SOLID hatch) plus its outline for crisp edges. */
  fill(pts: P[], outline = true): this {
    this.push({ type: 'hatch', loops: [pts.map(([x, y]) => ({ x, y }))], pattern: 'SOLID' });
    if (outline) this.pl(pts, true);
    return this;
  }

  fillCircle(x: number, y: number, r: number): this {
    this.push({ type: 'hatch', loops: [circlePts(x, y, r).map(([px, py]) => ({ x: px, y: py }))], pattern: 'SOLID' });
    return this.circle(x, y, r);
  }

  fillRect(x0: number, y0: number, x1: number, y1: number): this {
    return this.fill([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
  }

  /** Dashed straight line drawn as explicit dashes (independent of linetype scale). */
  dash(x1: number, y1: number, x2: number, y2: number, d = 1.2, g = 0.8): this {
    const L = Math.hypot(x2 - x1, y2 - y1);
    if (L < 1e-9) return this;
    const ux = (x2 - x1) / L;
    const uy = (y2 - y1) / L;
    // centre the pattern so both ends look alike
    const period = d + g;
    const n = Math.max(1, Math.floor((L + g) / period));
    const used = n * d + (n - 1) * g;
    let s = (L - used) / 2;
    for (let i = 0; i < n; i++) {
      const a = s;
      const b = Math.min(L, s + d);
      this.line(x1 + ux * a, y1 + uy * a, x1 + ux * b, y1 + uy * b);
      s += period;
    }
    return this;
  }

  /** Dashed polyline (explicit dashes per segment). */
  dashPl(pts: P[], d = 1.2, g = 0.8): this {
    for (let i = 1; i < pts.length; i++) this.dash(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], d, g);
    return this;
  }

  text(x: number, y: number, s: string, h: number, align: HAlign = 'center', valign: VAlign = 'middle', o?: StyleOpts & { rot?: number }): this {
    return this.push({ type: 'text', p: { x, y }, text: s, height: h, rot: (o?.rot ?? 0) * D2R, align, valign }, o);
  }

  att(tag: string, prompt: string, value: string, x: number, y: number, h: number, align: HAlign = 'center', valign: VAlign = 'middle', o: AttOpts = {}): this {
    const a: AttDef = { tag, prompt, value, p: { x, y }, height: h, rot: (o.rot ?? 0) * D2R, align, valign };
    if (o.invisible) a.invisible = true;
    if (o.constant) a.constant = true;
    this.atts.push(a);
    return this;
  }

  build(name: string, description: string, category: string, pid?: PidMeta & { ports?: any }): BlockDef {
    const def: BlockDef = { name, base: { x: 0, y: 0 }, entities: this.ents, attdefs: this.atts, description, category };
    if (pid) def.pid = pid;
    return def;
  }
}

/** Convert [x,y] tuples to Vec2 ports. */
export const ports = (...pts: P[]) => pts.map(([x, y]) => ({ x, y }));
