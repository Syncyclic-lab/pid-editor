import { describe, expect, it } from 'vitest';
import { bboxIsEmpty } from '../../src/core/geom';
import type { BlockDef, Entity } from '../../src/core/types';
import { geometryBBox } from '../../src/pid/library/logic';
import { CATEGORY_ORDER, SHEETS, alignModeOf, builtinSymbol, builtinSymbols, isDirectional, layerForSymbol, shortLabel } from '../../src/pid/library/symbols';
import { defPrims, primsToSvg, thumbSvg } from '../../src/pid/library/thumbs';

const all = builtinSymbols();
const symbols = all.filter((d) => d.category !== 'Sheets');
const KINDS = ['valve', 'instrument', 'equipment', 'fitting', 'pump', 'line', 'annotation', 'other'];

function numbers(o: unknown, out: number[] = []): number[] {
  if (typeof o === 'number') out.push(o);
  else if (Array.isArray(o)) o.forEach((x) => numbers(x, out));
  else if (o && typeof o === 'object') Object.values(o).forEach((x) => numbers(x, out));
  return out;
}

function size(d: BlockDef) {
  const b = geometryBBox(d);
  return { w: b.maxX - b.minX, h: b.maxY - b.minY, b };
}

describe('built-in symbol catalogue', () => {
  it('has at least 90 symbols plus 4 sheets', () => {
    expect(symbols.length).toBeGreaterThanOrEqual(90);
    expect(all.filter((d) => d.category === 'Sheets').map((d) => d.name).sort()).toEqual(SHEETS.map((s) => s.name).sort());
  });

  it('has unique names in PID_ namespace', () => {
    const names = all.map((d) => d.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(/^PID_[A-Z0-9_]+$/);
    expect(builtinSymbol('pid_valve_gate')?.name).toBe('PID_VALVE_GATE');
  });

  it('every symbol has description, known category and P&ID kind', () => {
    for (const d of all) {
      expect(d.description, d.name).toBeTruthy();
      expect(CATEGORY_ORDER, d.name).toContain(d.category);
      expect(KINDS, d.name).toContain(d.pid?.kind);
      expect(d.base, d.name).toEqual({ x: 0, y: 0 });
    }
  });

  it('covers every category with several symbols', () => {
    const count = (c: string) => all.filter((d) => d.category === c).length;
    expect(count('Valves')).toBeGreaterThanOrEqual(20);
    expect(count('Piping')).toBeGreaterThanOrEqual(15);
    expect(count('Instruments')).toBeGreaterThanOrEqual(20);
    expect(count('Equipment')).toBeGreaterThanOrEqual(25);
    expect(count('Lines & Connectors')).toBeGreaterThanOrEqual(5);
    expect(count('Annotation')).toBeGreaterThanOrEqual(5);
  });

  it('geometry is well formed, on layer 0 and ByLayer', () => {
    for (const d of all) {
      expect(d.entities.length, d.name).toBeGreaterThan(0);
      const ids = new Set<string>();
      for (const e of d.entities as Entity[]) {
        expect(ids.has(e.id), `${d.name} duplicate id ${e.id}`).toBe(false);
        ids.add(e.id);
        expect(e.layer, d.name).toBe('0');
        expect(e.color, d.name).toBeUndefined();
        expect(e.linetype, d.name).toBeUndefined();
        // sheets use thin overrides for zone / grid lines; symbols are fully ByLayer
        if (d.category !== 'Sheets') expect(e.lineweight, d.name).toBeUndefined();
        for (const n of numbers(e)) expect(Number.isFinite(n), `${d.name} ${e.type}`).toBe(true);
        switch (e.type) {
          case 'polyline':
            expect(e.pts.length, d.name).toBeGreaterThanOrEqual(2);
            break;
          case 'circle':
          case 'arc':
            expect(e.r, d.name).toBeGreaterThan(0);
            break;
          case 'ellipse':
            expect(e.rx > 0 && e.ry > 0, d.name).toBe(true);
            break;
          case 'hatch':
            expect(e.pattern).toBe('SOLID');
            for (const l of e.loops) expect(l.length, d.name).toBeGreaterThanOrEqual(3);
            break;
          case 'text':
            expect(e.text.length, d.name).toBeGreaterThan(0);
            expect(e.height, d.name).toBeGreaterThan(0);
            break;
          case 'line':
            expect(Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y), d.name).toBeGreaterThan(1e-6);
            break;
          default:
            expect(['insert', 'mtext', 'point'], `${d.name} unexpected ${e.type}`).toContain('never');
        }
      }
    }
  });

  it('attribute definitions are valid', () => {
    for (const d of all) {
      const tags = d.attdefs.map((a) => a.tag);
      expect(new Set(tags).size, d.name).toBe(tags.length);
      for (const a of d.attdefs) {
        expect(a.tag, d.name).toMatch(/^[A-Z][A-Z0-9_]*$/);
        expect(a.prompt.length, d.name).toBeGreaterThan(0);
        expect(a.height, d.name).toBeGreaterThan(0);
        expect(a.height, d.name).toBeLessThanOrEqual(5);
        expect(['left', 'center', 'right']).toContain(a.align);
        expect(['baseline', 'bottom', 'middle', 'top']).toContain(a.valign);
        expect(Number.isFinite(a.p.x) && Number.isFinite(a.p.y) && Number.isFinite(a.rot), d.name).toBe(true);
      }
    }
  });

  it('ports lie on the symbol outline / inside its extents', () => {
    for (const d of all) {
      const b = geometryBBox(d);
      expect(bboxIsEmpty(b), d.name).toBe(false);
      for (const p of d.pid?.ports ?? []) {
        expect(p.x >= b.minX - 0.01 && p.x <= b.maxX + 0.01 && p.y >= b.minY - 0.01 && p.y <= b.maxY + 0.01, `${d.name} port ${p.x},${p.y}`).toBe(true);
      }
    }
  });

  it('inline symbols have sane gaps and two ports at the gap ends', () => {
    const inline = all.filter((d) => d.pid?.inline);
    expect(inline.length).toBeGreaterThanOrEqual(40);
    for (const d of inline) {
      const g = d.pid!.gap!;
      expect(g, d.name).toBeDefined();
      expect(g[0], d.name).toBeLessThan(0);
      expect(g[1], d.name).toBeGreaterThan(0);
      expect(g[1] - g[0], d.name).toBeLessThanOrEqual(20);
      const { b } = size(d);
      expect(g[0] >= b.minX - 0.01 && g[1] <= b.maxX + 0.01, d.name).toBe(true);
      const xs = (d.pid!.ports ?? []).filter((p) => Math.abs(p.y) < 1e-9).map((p) => p.x);
      expect(xs.some((x) => Math.abs(x - g[0]) < 1e-6) && xs.some((x) => Math.abs(x - g[1]) < 1e-6), d.name).toBe(true);
      expect(alignModeOf(d), d.name).toBe('inline');
    }
  });

  it('tag prefixes are upper-case letters', () => {
    for (const d of all) if (d.pid?.tagPrefix) expect(d.pid.tagPrefix, d.name).toMatch(/^[A-Z]{1,5}$/);
  });

  it('uses standard plotted sizes', () => {
    const gate = size(builtinSymbol('PID_VALVE_GATE')!);
    expect(gate.w).toBeCloseTo(6, 6);
    expect(gate.h).toBeCloseTo(3.5, 6);
    const bubble = size(builtinSymbol('PID_INST_FIELD')!);
    expect(bubble.w).toBeCloseTo(10, 6);
    expect(bubble.h).toBeCloseTo(10, 6);
    const pump = size(builtinSymbol('PID_EQ_PUMP_CENTRIFUGAL')!);
    expect(pump.w).toBeGreaterThanOrEqual(10);
    expect(pump.w).toBeLessThanOrEqual(14);
    for (const d of symbols) {
      const s = size(d);
      expect(Math.max(s.w, s.h), d.name).toBeLessThanOrEqual(90);
      expect(Math.max(s.w, s.h), d.name).toBeGreaterThan(0.5);
    }
    const ansiD = size(builtinSymbol('PID_SHEET_ANSI_D')!);
    expect(ansiD.w).toBeCloseTo(863.6, 3);
    expect(ansiD.h).toBeCloseTo(558.8, 3);
  });

  it('title blocks carry the required attributes and a revision table', () => {
    for (const s of SHEETS) {
      const d = builtinSymbol(s.name)!;
      const tags = d.attdefs.map((a) => a.tag);
      for (const t of ['TITLE', 'SUBTITLE', 'DWG_NO', 'REV', 'DATE', 'DRAWN', 'CHECKED', 'APPROVED', 'SCALE', 'PROJECT', 'CLIENT', 'SHEET']) expect(tags, s.name).toContain(t);
      for (let r = 1; r <= s.revRows; r++) for (const c of ['REV', 'DATE', 'DESC', 'BY', 'CHK', 'APP']) expect(tags, s.name).toContain(`R${r}_${c}`);
      expect(layerForSymbol(d)).toBe('BORDER');
    }
  });

  it('layer and alignment classification', () => {
    expect(layerForSymbol(builtinSymbol('PID_VALVE_GATE'))).toBe('VALVES');
    expect(layerForSymbol(builtinSymbol('PID_INST_FIELD'))).toBe('INSTRUMENT');
    expect(layerForSymbol(builtinSymbol('PID_EQ_PUMP_CENTRIFUGAL'))).toBe('EQUIPMENT');
    expect(layerForSymbol(builtinSymbol('PID_REV_DELTA'))).toBe('REVISION');
    expect(alignModeOf(builtinSymbol('PID_PIPE_CAP'))).toBe('end');
    expect(alignModeOf(builtinSymbol('PID_PIPE_SPEC_BREAK'))).toBe('align');
    expect(alignModeOf(builtinSymbol('PID_INST_FIELD'))).toBe('none');
    expect(isDirectional(builtinSymbol('PID_VALVE_CHECK'))).toBe(true);
    expect(isDirectional(builtinSymbol('PID_VALVE_GATE'))).toBe(false);
  });

  it('renders a thumbnail for every symbol', () => {
    for (const d of all) {
      const prims = defPrims(d);
      expect(prims.length, d.name).toBeGreaterThan(0);
      const svg = primsToSvg(prims);
      expect(svg.startsWith('<svg'), d.name).toBe(true);
      expect(svg.includes('NaN'), d.name).toBe(false);
    }
  });

  it('tile thumbnails omit outside tag labels but keep inside letters', () => {
    const texts = (name: string, mode: 'all' | 'inside') =>
      defPrims(builtinSymbol(name)!, [], undefined, mode)
        .filter((p) => p.k === 'text')
        .map((p) => (p as { text: string }).text);
    expect(texts('PID_VALVE_GATE', 'all')).toContain('HV-101');
    expect(texts('PID_VALVE_GATE', 'inside')).toEqual([]);
    expect(texts('PID_INST_FIELD', 'inside')).toContain('PT');
    expect(texts('PID_ONPAGE_CONN', 'inside')).toContain('A');
    // fixed texts that belong to the symbol geometry stay
    expect(texts('PID_VALVE_MOV', 'inside')).toContain('M');
    const tile = thumbSvg(builtinSymbol('PID_VALVE_GATE')!);
    const big = thumbSvg(builtinSymbol('PID_VALVE_GATE')!, [], 150);
    expect(tile).not.toContain('HV-101');
    expect(big).toContain('HV-101');
    expect(big).toContain('width="150"');
  });

  it('library tiles have distinct short labels', () => {
    const labels = all.map((d) => shortLabel(d));
    const dups = labels.filter((l, i) => labels.indexOf(l) !== i);
    expect(dups).toEqual([]);
    expect(shortLabel(builtinSymbol('PID_INST_FIELD')!)).toBe('Field instrument');
  });

  it('built-in definitions are frozen (shared, never mutated)', () => {
    expect(Object.isFrozen(builtinSymbol('PID_VALVE_GATE'))).toBe(true);
  });
});
