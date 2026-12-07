// DWG import through libredwg (WebAssembly, lazy loaded): DWG -> DXF text -> our DXF importer.

import { type DxfImportOptions, type DxfImportResult, importDxf } from './dxf-import';

export const DWG_VERSIONS: Record<string, string> = {
  'MC0.0': 'R1.0',
  'AC1.2': 'R1.2',
  'AC1.40': 'R1.40',
  'AC1.50': 'R2.05',
  'AC2.10': 'R2.10',
  AC1001: 'R2.21',
  AC1002: 'R2.5',
  AC1003: 'R2.6',
  AC1004: 'R9',
  AC1006: 'R10',
  AC1009: 'R11/R12',
  AC1012: 'R13',
  AC1014: 'R14',
  AC1015: 'AutoCAD 2000',
  AC1018: 'AutoCAD 2004',
  AC1021: 'AutoCAD 2007',
  AC1024: 'AutoCAD 2010',
  AC1027: 'AutoCAD 2013',
  AC1032: 'AutoCAD 2018',
};

export interface DwgVersionInfo {
  code: string;
  name: string;
  /** Pre-R13 files are read by libredwg on a best-effort basis. */
  preR13: boolean;
}

/** Identify a DWG file from its 6-byte version magic; throws a user-readable error when unsupported. */
export function dwgVersion(bytes: Uint8Array): DwgVersionInfo {
  const magic = String.fromCharCode(...bytes.subarray(0, 6));
  if (!/^(AC|MC)[0-9.]{4}/.test(magic)) {
    const text = new TextDecoder('latin1').decode(bytes.subarray(0, 64));
    if (/^\s*0\s*[\r\n]+\s*SECTION/.test(text) || text.startsWith('AutoCAD Binary DXF')) throw new Error('This file is a DXF drawing with a .dwg extension. Rename it to .dxf and open it again.');
    throw new Error('Not a DWG file (missing the AutoCAD version signature).');
  }
  const code = magic.startsWith('AC1.') || magic.startsWith('AC2.') || magic.startsWith('MC0.') ? magic.slice(0, 6).replace(/\0.*$/, '') : magic;
  const name = DWG_VERSIONS[code];
  if (!name) {
    const n = parseInt(code.slice(2), 10);
    if (code.startsWith('AC') && n > 1032) throw new Error(`Unsupported DWG version ${code} (newer than AutoCAD 2018). Save the drawing as "AutoCAD 2018 DWG" or as DXF and try again.`);
    throw new Error(`Unknown DWG version "${code}".`);
  }
  return { code, name, preR13: !/^AC10(1[2-9]|[2-3]\d)$/.test(code) };
}

/** libredwg error bits (include/dwg.h); values >= 128 are critical. */
const DWG_ERRORS: [number, string][] = [
  [1, 'wrong CRC'],
  [2, 'not yet supported'],
  [4, 'unhandled class'],
  [8, 'invalid type'],
  [16, 'invalid handle'],
  [32, 'invalid extended data'],
  [64, 'value out of bounds'],
  [128, 'classes not found'],
  [256, 'section not found'],
  [512, 'page not found'],
  [1024, 'internal error'],
  [2048, 'invalid DWG'],
  [4096, 'I/O error'],
  [8192, 'out of memory'],
];

export function describeDwgError(code: number): string {
  const names = DWG_ERRORS.filter(([bit]) => code & bit).map(([, n]) => n);
  return names.length ? names.join(', ') : `error ${code}`;
}

/** The emscripten module of libredwg-web (virtual file system + embind functions). */
export interface DwgModule {
  FS: {
    writeFile(path: string, data: Uint8Array): void;
    readFile(path: string): Uint8Array;
    unlink(path: string): void;
    analyzePath(path: string, dontResolveLastLink?: boolean): { exists: boolean };
  };
  /** Reads a DWG file and writes it as DXF; returns libredwg error bits (0 = clean). */
  dwg_write_dxf(inPath: string, outPath: string): number;
  /** Reads a DXF file into a Dwg_Data structure: { error, data }. */
  dxf_read_file?(path: string): { error: number; data: number };
}

export interface DwgEngine {
  mod: DwgModule;
}

export interface EngineOptions {
  /** Raw wasm bytes (Node / tests). */
  wasmBinary?: ArrayBuffer | Uint8Array;
  /** URL of libredwg-web.wasm (browser); defaults to the bundled asset. */
  wasmUrl?: string;
}

let enginePromise: Promise<DwgEngine> | null = null;

const engineLog: string[] = [];
function pushLog(s: string) {
  engineLog.push(String(s));
  if (engineLog.length > 200) engineLog.splice(0, engineLog.length - 200);
}

/** Last lines libredwg printed (diagnostics). */
export function dwgEngineLog(): string[] {
  return engineLog.slice();
}

/** Load libredwg-web once (about 8 MB of WebAssembly, fetched on first DWG). */
export function loadDwgEngine(opts: EngineOptions = {}): Promise<DwgEngine> {
  if (enginePromise) return enginePromise;
  enginePromise = (async () => {
    const lib = await import('@mlightcad/libredwg-web');
    // libredwg logs decoding diagnostics on stdout/stderr: keep the tail for error messages
    // instead of flooding the browser console.
    const moduleOpts: Record<string, unknown> = {
      print: (s: string) => pushLog(s),
      printErr: (s: string) => pushLog(s),
    };
    if (opts.wasmBinary) {
      moduleOpts.wasmBinary = opts.wasmBinary instanceof Uint8Array ? opts.wasmBinary : new Uint8Array(opts.wasmBinary);
    } else {
      // The package's export map hides the wasm file, so reference it by path: Vite emits it as a hashed
      // asset in production builds and serves it from node_modules in development.
      const url = opts.wasmUrl ?? (await import('../../../node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.wasm?url')).default;
      moduleOpts.locateFile = (f: string) => (f.endsWith('.wasm') ? url : f);
    }
    const mod = (await lib.createModule(moduleOpts)) as unknown as DwgModule;
    if (!mod?.FS || typeof mod.dwg_write_dxf !== 'function') throw new Error('The DWG engine did not initialise correctly.');
    return { mod };
  })();
  enginePromise.catch(() => {
    enginePromise = null;
  });
  return enginePromise;
}

/** Forget the loaded engine (after a WebAssembly abort the module cannot be reused). */
export function resetDwgEngine() {
  enginePromise = null;
}

let seq = 0;

/**
 * Convert DWG bytes to DXF bytes with libredwg. Unlike LibreDwg.dwg_write_dxf() this keeps the
 * output when libredwg only reports non-critical problems (CRC mismatches, unhandled classes...),
 * which is the normal case for real-world drawings.
 */
export function dwgToDxf(engine: DwgEngine, bytes: Uint8Array, info: DwgVersionInfo): Uint8Array {
  const { FS } = engine.mod;
  const n = ++seq;
  const inPath = `/pidin${n}.dwg`;
  const outPath = `/pidout${n}.dxf`;
  let code = -1;
  let thrown: unknown = null;
  let out: Uint8Array | null = null;
  try {
    FS.writeFile(inPath, bytes);
    try {
      code = engine.mod.dwg_write_dxf(inPath, outPath);
    } catch (e) {
      thrown = e;
      resetDwgEngine();
    }
    if (FS.analyzePath(outPath, false).exists) out = FS.readFile(outPath).slice();
  } finally {
    for (const p of [inPath, outPath]) {
      try {
        if (FS.analyzePath(p, false).exists) FS.unlink(p);
      } catch {
        /* ignore */
      }
    }
  }
  const critical = code >= 128 || code < 0;
  const usable = !!out && out.length > 64 && (!critical || hasEntitiesSection(out));
  if (!usable) {
    const logErr = engineLog
      .slice(-30)
      .reverse()
      .find((l) => /error/i.test(l));
    const detail = thrown ? String((thrown as Error).message ?? thrown) : code > 0 ? describeDwgError(code) : '';
    const why = detail || logErr ? ` (${[detail, logErr?.trim().slice(0, 120)].filter(Boolean).join('; ')})` : '';
    if (info.preR13) throw new Error(`Could not read this ${info.name} DWG${why}. Pre-R13 DWG support is limited: save it as DXF in a CAD program and try again.`);
    throw new Error(`Could not convert this ${info.name} DWG file${why}. The file may be damaged or use unsupported objects; try saving it as DXF.`);
  }
  return out!;
}

function hasEntitiesSection(b: Uint8Array): boolean {
  return /\n\s*ENTITIES\s*\r?\n/.test(new TextDecoder('latin1').decode(b));
}

/** DWG bytes -> drawing (through libredwg's DXF writer and our DXF importer). */
export async function importDwg(bytes: Uint8Array, opts: DxfImportOptions & { engine?: DwgEngine; onStatus?: (s: string) => void } = {}): Promise<DxfImportResult & { dwgVersion: DwgVersionInfo }> {
  const info = dwgVersion(bytes);
  opts.onStatus?.('Loading DWG engine…');
  const engine = opts.engine ?? (await loadDwgEngine());
  opts.onStatus?.(`Converting ${info.name} DWG…`);
  // let the busy indicator paint before the synchronous conversion
  await new Promise((r) => setTimeout(r, 0));
  const dxf = dwgToDxf(engine, bytes, info);
  opts.onStatus?.('Building drawing…');
  await new Promise((r) => setTimeout(r, 0));
  const res = importDxf(dxf, { ...opts, source: 'dwg' });
  res.versionName = info.name;
  return { ...res, dwgVersion: info };
}
