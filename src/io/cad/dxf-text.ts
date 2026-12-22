// DXF text helpers: decoding of %% control codes / \U+ escapes, MTEXT formatting removal,
// and the reverse encoding used by the exporter.

// %%c (diameter) maps to Ø (U+00D8): unlike U+2300 it exists in Arial and in PDF WinAnsi fonts.
const PCT: Record<string, string> = { c: 'Ø', d: '°', p: '±', '%': '%' };

/** Decode \U+XXXX and \M+NXXXX escapes (used by pre-2007 DXF for non-codepage characters). */
export function decodeUnicodeEscapes(s: string): string {
  if (s.indexOf('\\') < 0) return s;
  return s
    .replace(/\\U\+([0-9a-fA-F]{4})/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/\\M\+[1-5]([0-9a-fA-F]{4})/g, (_, h) => {
      // multibyte code page character (usually CJK); decode as a 2-byte sequence where possible
      const n = parseInt(h, 16);
      try {
        return new TextDecoder('gbk').decode(new Uint8Array([n >> 8, n & 255]));
      } catch {
        return '?';
      }
    });
}

/** TEXT/ATTRIB value: %%c %%d %%p %%% %%nnn, %%u/%%o toggles removed, \U+ escapes. */
export function decodeDxfText(s: string): string {
  let r = decodeUnicodeEscapes(s);
  if (r.indexOf('%%') >= 0) {
    r = r.replace(/%%(\d{3}|[cdpCDPuUoOkK%])/g, (_, k: string) => {
      if (/^\d{3}$/.test(k)) return String.fromCharCode(parseInt(k, 10));
      const lk = k.toLowerCase();
      if (lk === 'u' || lk === 'o' || lk === 'k') return '';
      return PCT[lk] ?? '';
    });
  }
  // caret-encoded control characters (^I = tab, "^ " = literal caret)
  if (r.indexOf('^') >= 0) r = r.replace(/\^ /g, '^').replace(/\^I/g, '\t').replace(/\^J/g, ' ');
  return r;
}

/**
 * Convert MTEXT content with inline formatting codes into plain text with '\n' line breaks.
 * Handles \P \~ \\ \{ \} {..} groups, \f \F \H \C \c \A \T \Q \W \p ; codes, \L \l \O \o \K \k,
 * \S stacked fractions, \N (column break), \X, %%c/%%d/%%p and \U+XXXX.
 */
export function mtextToPlain(src: string): string {
  const s = decodeUnicodeEscapes(src);
  let out = '';
  const n = s.length;
  for (let i = 0; i < n; i++) {
    const ch = s[i];
    if (ch === '{' || ch === '}') continue;
    if (ch === '%' && s[i + 1] === '%' && i + 2 < n) {
      const k = s[i + 2].toLowerCase();
      if (PCT[k]) {
        out += PCT[k];
        i += 2;
        continue;
      }
      if (/\d/.test(k) && /^\d{3}$/.test(s.slice(i + 2, i + 5))) {
        out += String.fromCharCode(parseInt(s.slice(i + 2, i + 5), 10));
        i += 4;
        continue;
      }
    }
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const c = s[i + 1];
    if (c === undefined) break;
    switch (c) {
      case 'P':
      case 'N':
      case 'X':
        out += '\n';
        i++;
        break;
      case '~':
        out += ' ';
        i++;
        break;
      case '\\':
      case '{':
      case '}':
        out += c;
        i++;
        break;
      case 'L':
      case 'l':
      case 'O':
      case 'o':
      case 'K':
      case 'k':
        i++;
        break;
      case 'S': {
        // stacked text: \Snum^den; \Snum/den; \Snum#den;
        const end = s.indexOf(';', i + 2);
        if (end < 0) {
          i++;
          break;
        }
        const body = s.slice(i + 2, end).replace(/\^\s?/g, '/').replace(/#/g, '/');
        out += body;
        i = end;
        break;
      }
      case 'f':
      case 'F':
      case 'H':
      case 'h':
      case 'C':
      case 'c':
      case 'A':
      case 'a':
      case 'T':
      case 't':
      case 'Q':
      case 'q':
      case 'W':
      case 'w':
      case 'p': {
        const end = s.indexOf(';', i + 2);
        i = end < 0 ? n : end;
        break;
      }
      default:
        // unknown escape: keep the character
        out += c;
        i++;
    }
  }
  return out.replace(/ /g, ' ');
}

// ------------------------------------------------------------------ export encoding

const SPECIAL_TO_PCT: Record<string, string> = { '°': '%%d', '±': '%%p', '⌀': '%%c', 'Ø': '%%c' };

/** Encode a non-ASCII character as \U+XXXX (understood by all AutoCAD versions >= R13). */
function uEsc(ch: string): string {
  // \U+ takes exactly 4 hex digits: characters outside the BMP are written as a surrogate pair
  let out = '';
  for (let i = 0; i < ch.length; i++) out += '\\U+' + ch.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
  return out;
}

/** Encode a TEXT/ATTRIB value for DXF (ASCII only). */
export function encodeDxfText(s: string, r12 = false): string {
  let out = '';
  const chars = [...s.replace(/[\r\n]+/g, ' ')];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const code = ch.codePointAt(0)!;
    if (SPECIAL_TO_PCT[ch]) out += SPECIAL_TO_PCT[ch];
    else if (ch === '%' && chars[i + 1] === '%') out += '%%%'; // literal "%%" must not start a control code
    else if (ch === '^') out += '^ ';
    else if (code < 32) out += ' ';
    else if (code < 128) out += ch;
    else out += r12 ? '?' : uEsc(ch);
  }
  return out;
}

/** Encode plain multi-line text as MTEXT content. */
export function encodeMText(s: string): string {
  let out = '';
  for (const ch of s.replace(/\r\n?/g, '\n')) {
    const code = ch.codePointAt(0)!;
    if (ch === '\n') out += '\\P';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '{') out += '\\{';
    else if (ch === '}') out += '\\}';
    else if (SPECIAL_TO_PCT[ch]) out += SPECIAL_TO_PCT[ch];
    else if (code < 32) out += ' ';
    else if (code < 128) out += ch;
    else out += uEsc(ch);
  }
  return out;
}

/** Split a string into chunks of at most n characters without breaking a \U+ or \P escape. */
export function chunkMText(s: string, n = 250): string[] {
  const res: string[] = [];
  let i = 0;
  while (s.length - i > n) {
    let end = i + n;
    // do not split inside an escape: back off to before a backslash in the last 8 chars
    const back = s.lastIndexOf('\\', end);
    if (back > end - 8 && back > i) end = back;
    res.push(s.slice(i, end));
    i = end;
  }
  res.push(s.slice(i));
  return res;
}
