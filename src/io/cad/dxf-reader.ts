// Low-level DXF reading: byte decoding (code pages / UTF-8), ASCII and binary group-code
// scanners and a record reader that groups pairs into entity/table records.
// Pure module (no DOM) so it can be unit tested in node.

export type DxfValue = string | number;

/** One DXF object: its type (group 0 value) and the following (code, value) pairs. */
export interface DxfRecord {
  type: string;
  c: number[];
  v: DxfValue[];
}

export interface DxfScanner {
  /** Advance to the next pair. Returns false at end of input. */
  next(): boolean;
  code: number;
  value: DxfValue;
}

// ------------------------------------------------------------------ decoding

const BINARY_SENTINEL = 'AutoCAD Binary DXF\r\n\x1a\0';

export function isBinaryDxf(bytes: Uint8Array): boolean {
  if (bytes.length < 22) return false;
  for (let i = 0; i < 22; i++) if (bytes[i] !== BINARY_SENTINEL.charCodeAt(i)) return false;
  return true;
}

const CODEPAGES: Record<string, string> = {
  ANSI_874: 'windows-874',
  ANSI_932: 'shift_jis',
  ANSI_936: 'gbk',
  ANSI_949: 'euc-kr',
  ANSI_950: 'big5',
  ANSI_1250: 'windows-1250',
  ANSI_1251: 'windows-1251',
  ANSI_1252: 'windows-1252',
  ANSI_1253: 'windows-1253',
  ANSI_1254: 'windows-1254',
  ANSI_1255: 'windows-1255',
  ANSI_1256: 'windows-1256',
  ANSI_1257: 'windows-1257',
  ANSI_1258: 'windows-1258',
  DOS437: 'ibm866',
  DOS850: 'windows-1252',
  DOS866: 'ibm866',
};

/** Quick look at the header for $ACADVER / $DWGCODEPAGE without decoding the whole file. */
function sniffHeader(bytes: Uint8Array): { ver: string; codepage: string } {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 65536)));
  const ver = /\$ACADVER\s*\r?\n\s*1\s*\r?\n([^\r\n]*)/.exec(head)?.[1]?.trim() ?? '';
  const codepage = /\$DWGCODEPAGE\s*\r?\n\s*3\s*\r?\n([^\r\n]*)/.exec(head)?.[1]?.trim().toUpperCase() ?? '';
  return { ver, codepage };
}

/**
 * Decode ASCII DXF bytes to a JS string. R2007+ files are UTF-8; older files use
 * $DWGCODEPAGE. Files that are valid UTF-8 are always decoded as UTF-8.
 */
export function decodeDxfBytes(bytes: Uint8Array): string {
  let start = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  const body = bytes.subarray(start);
  const { ver, codepage } = sniffHeader(body);
  const verNum = parseInt(ver.replace(/^AC/i, ''), 10);
  if (verNum >= 1021) return new TextDecoder('utf-8').decode(body);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    /* not UTF-8: fall back to the drawing code page */
  }
  const enc = CODEPAGES[codepage] ?? 'windows-1252';
  try {
    return new TextDecoder(enc).decode(body);
  } catch {
    return new TextDecoder('windows-1252').decode(body);
  }
}

// ------------------------------------------------------------------ ascii scanner

export class AsciiScanner implements DxfScanner {
  code = -1;
  value: DxfValue = '';
  private pos = 0;
  /** 1-based line number of the current code line (for error messages). */
  line = 0;
  constructor(private s: string) {
    if (s.charCodeAt(0) === 0xfeff) this.pos = 1;
  }

  next(): boolean {
    const s = this.s;
    const n = s.length;
    // skip blank lines between pairs (tolerate sloppy writers)
    for (;;) {
      if (this.pos >= n) return false;
      let e = s.indexOf('\n', this.pos);
      if (e < 0) e = n;
      const codeStr = s.slice(this.pos, e);
      this.pos = e + 1;
      this.line++;
      const code = parseInt(codeStr, 10);
      if (Number.isNaN(code)) {
        if (codeStr.trim() === '') continue;
        throw new Error(`Invalid DXF group code "${codeStr.trim().slice(0, 40)}" at line ${this.line}`);
      }
      this.code = code;
      break;
    }
    let e = s.indexOf('\n', this.pos);
    if (e < 0) e = n;
    let ve = e;
    if (ve > this.pos && s.charCodeAt(ve - 1) === 13) ve--;
    this.value = s.slice(this.pos, ve);
    this.pos = e + 1;
    this.line++;
    return true;
  }
}

// ------------------------------------------------------------------ binary scanner

type VT = 's' | 'd' | 'i16' | 'i32' | 'i64' | 'b' | 'bin';

function binaryType(code: number): VT {
  if (code >= 0 && code <= 9) return 's';
  if (code >= 10 && code <= 59) return 'd';
  if (code >= 60 && code <= 79) return 'i16';
  if (code >= 90 && code <= 99) return 'i32';
  if (code >= 100 && code <= 109) return 's';
  if (code >= 110 && code <= 149) return 'd';
  if (code >= 160 && code <= 169) return 'i64';
  if (code >= 170 && code <= 179) return 'i16';
  if (code >= 210 && code <= 239) return 'd';
  if (code >= 270 && code <= 279) return 'i16';
  if (code >= 280 && code <= 299) return 'b';
  if (code >= 300 && code <= 309) return 's';
  if (code >= 310 && code <= 319) return 'bin';
  if (code >= 320 && code <= 369) return 's';
  if (code >= 370 && code <= 389) return 'i16';
  if (code >= 390 && code <= 399) return 's';
  if (code >= 400 && code <= 409) return 'i16';
  if (code >= 410 && code <= 419) return 's';
  if (code >= 420 && code <= 429) return 'i32';
  if (code >= 430 && code <= 439) return 's';
  if (code >= 440 && code <= 459) return 'i32';
  if (code >= 460 && code <= 469) return 'd';
  if (code >= 470 && code <= 481) return 's';
  if (code === 999) return 's';
  if (code >= 1000 && code <= 1003) return 's';
  if (code === 1004) return 'bin';
  if (code >= 1005 && code <= 1009) return 's';
  if (code >= 1010 && code <= 1059) return 'd';
  if (code >= 1060 && code <= 1070) return 'i16';
  if (code === 1071) return 'i32';
  return 's';
}

export class BinaryScanner implements DxfScanner {
  code = -1;
  value: DxfValue = '';
  private pos = 22;
  private dv: DataView;
  private shortCodes: boolean;
  private dec: TextDecoder;

  constructor(private b: Uint8Array) {
    this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    // R12 binary DXF used 1-byte group codes: "\0SECTION" follows the sentinel directly.
    this.shortCodes = b[22] === 0 && b[23] === 0x53; // 'S'
    this.dec = new TextDecoder('utf-8');
  }

  private str(): string {
    const b = this.b;
    let e = this.pos;
    while (e < b.length && b[e] !== 0) e++;
    const s = this.dec.decode(b.subarray(this.pos, e));
    this.pos = e + 1;
    return s;
  }

  next(): boolean {
    const b = this.b;
    if (this.pos >= b.length - 1) return false;
    let code: number;
    if (this.shortCodes) {
      code = b[this.pos++];
      if (code === 255) {
        code = this.dv.getUint16(this.pos, true);
        this.pos += 2;
      }
    } else {
      code = this.dv.getUint16(this.pos, true);
      this.pos += 2;
    }
    this.code = code;
    switch (binaryType(code)) {
      case 's':
        this.value = this.str();
        break;
      case 'd':
        this.value = this.dv.getFloat64(this.pos, true);
        this.pos += 8;
        break;
      case 'i16':
        this.value = this.dv.getInt16(this.pos, true);
        this.pos += 2;
        break;
      case 'i32':
        this.value = this.dv.getInt32(this.pos, true);
        this.pos += 4;
        break;
      case 'i64':
        this.value = Number(this.dv.getBigInt64(this.pos, true));
        this.pos += 8;
        break;
      case 'b':
        this.value = b[this.pos++];
        break;
      case 'bin': {
        const n = b[this.pos++];
        let hex = '';
        for (let i = 0; i < n; i++) hex += b[this.pos + i].toString(16).padStart(2, '0');
        this.pos += n;
        this.value = hex.toUpperCase();
        break;
      }
    }
    return true;
  }
}

export function createScanner(input: string | Uint8Array | ArrayBuffer): DxfScanner {
  if (typeof input === 'string') return new AsciiScanner(input);
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (isBinaryDxf(bytes)) return new BinaryScanner(bytes);
  return new AsciiScanner(decodeDxfBytes(bytes));
}

// ------------------------------------------------------------------ record reader

/**
 * Groups scanner pairs into records. A record starts at a group 0 and extends to the
 * next group 0. Section structure (SECTION/ENDSEC) is exposed as plain records.
 */
export class RecordReader {
  private pending = false;
  done = false;
  constructor(private sc: DxfScanner) {}

  /** Read the next record, or null at EOF. */
  read(): DxfRecord | null {
    const sc = this.sc;
    if (!this.pending) {
      // advance to the next group 0
      for (;;) {
        if (!sc.next()) {
          this.done = true;
          return null;
        }
        if (sc.code === 0) break;
      }
    }
    this.pending = false;
    const rec: DxfRecord = { type: String(sc.value).trim(), c: [], v: [] };
    for (;;) {
      if (!sc.next()) {
        this.done = true;
        break;
      }
      if (sc.code === 0) {
        this.pending = true;
        break;
      }
      rec.c.push(sc.code);
      rec.v.push(sc.value);
    }
    return rec;
  }
}

// ------------------------------------------------------------------ record accessors

export function rIdx(r: DxfRecord, code: number, from = 0): number {
  const c = r.c;
  for (let i = from; i < c.length; i++) if (c[i] === code) return i;
  return -1;
}

export function rStr(r: DxfRecord, code: number, def = ''): string {
  const i = rIdx(r, code);
  return i < 0 ? def : String(r.v[i]);
}

export function rNum(r: DxfRecord, code: number, def = 0): number {
  const i = rIdx(r, code);
  if (i < 0) return def;
  const x = r.v[i];
  const n = typeof x === 'number' ? x : parseFloat(x);
  return Number.isFinite(n) ? n : def;
}

export function rInt(r: DxfRecord, code: number, def = 0): number {
  const n = rNum(r, code, def);
  return Math.trunc(n);
}

export function rHas(r: DxfRecord, code: number): boolean {
  return rIdx(r, code) >= 0;
}

export function vNum(x: DxfValue | undefined, def = 0): number {
  if (x === undefined) return def;
  const n = typeof x === 'number' ? x : parseFloat(x);
  return Number.isFinite(n) ? n : def;
}

export function rAll(r: DxfRecord, code: number): DxfValue[] {
  const out: DxfValue[] = [];
  for (let i = 0; i < r.c.length; i++) if (r.c[i] === code) out.push(r.v[i]);
  return out;
}
