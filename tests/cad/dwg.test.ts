// libredwg (WebAssembly) in node: engine loading, DWG version detection, error handling, and
// validation of our DXF export with libredwg's own DXF reader.
import { beforeAll, describe, expect, it } from 'vitest';
import { exportDxf } from '../../src/io/cad/dxf-export';
import { type DwgEngine, describeDwgError, dwgToDxf, dwgVersion, loadDwgEngine } from '../../src/io/cad/dwg';
import { sampleDrawing } from './sample';

const WASM = 'node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.wasm';

let engine: DwgEngine;
let lib: any;

beforeAll(async () => {
  // the project has no @types/node: load node:fs through an untyped dynamic import
  const fsModule = 'node:fs';
  const fs: any = await import(/* @vite-ignore */ fsModule);
  engine = await loadDwgEngine({ wasmBinary: fs.readFileSync(WASM) });
  lib = await import('@mlightcad/libredwg-web');
}, 60000);

describe('DWG version detection', () => {
  const magic = (s: string) => new Uint8Array([...s].map((c) => c.charCodeAt(0)).concat(new Array(32).fill(0)));
  it('identifies supported versions', () => {
    expect(dwgVersion(magic('AC1015')).name).toBe('AutoCAD 2000');
    expect(dwgVersion(magic('AC1032')).name).toBe('AutoCAD 2018');
    expect(dwgVersion(magic('AC1009')).preR13).toBe(true);
    expect(dwgVersion(magic('AC1018')).preR13).toBe(false);
  });
  it('gives clear errors', () => {
    expect(() => dwgVersion(magic('AC1040'))).toThrow(/newer than AutoCAD 2018/);
    expect(() => dwgVersion(new TextEncoder().encode('  0\r\nSECTION\r\n  2\r\nHEADER\r\n'))).toThrow(/DXF drawing with a \.dwg extension/);
    expect(() => dwgVersion(new TextEncoder().encode('%PDF-1.7 ......'))).toThrow(/Not a DWG/);
    expect(describeDwgError(1 | 4)).toBe('wrong CRC, unhandled class');
  });
});

describe('libredwg engine', () => {
  it('loads and rejects a damaged DWG with a readable message', () => {
    expect(typeof engine.mod.dwg_write_dxf).toBe('function');
    const junk = new Uint8Array(4096);
    junk.set([...'AC1015'].map((c) => c.charCodeAt(0)));
    for (let i = 6; i < junk.length; i++) junk[i] = (i * 7919) & 255;
    expect(() => dwgToDxf(engine, junk, dwgVersion(junk))).toThrow(/Could not convert this AutoCAD 2000 DWG/);
    // the engine stays usable after a failure
    expect(() => dwgToDxf(engine, junk, dwgVersion(junk))).toThrow(/Could not convert/);
  });

  it('reads our exported DXF (R2000) with libredwg', () => {
    const text = exportDxf(sampleDrawing(), { version: 'R2000' }).text;
    const L = lib.LibreDwg.createByWasmInstance(engine.mod);
    const ptr = L.dwg_read_data(text, lib.Dwg_File_Type.DXF);
    expect(ptr).toBeTruthy();
    const db = L.convert(ptr);
    const types = new Set(db.entities.map((e: any) => e.type));
    for (const t of ['LINE', 'LWPOLYLINE', 'CIRCLE', 'ARC', 'ELLIPSE', 'TEXT', 'MTEXT', 'INSERT', 'HATCH']) expect([t, types.has(t)]).toEqual([t, true]);
    const layers = db.tables.LAYER.entries.map((l: any) => l.name);
    expect(layers).toContain('Mixed Case');
    expect(layers).toContain('PIPE');
    const blocks = db.tables.BLOCK_RECORD.entries.map((b: any) => b.name);
    expect(blocks).toContain('VALVE');
    L.dwg_free(ptr);
  });
});
