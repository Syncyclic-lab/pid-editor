// Sheet indexing from PDF text: drawing number, title and revision from the title block, plus
// equipment / instrument / line tags for search. Pure functions (no pdf.js / DOM), tested in node.

/** A text run in displayed page space: x to the right, y up from the bottom edge, h = font height. */
export interface PageText {
  str: string;
  x: number;
  y: number;
  h: number;
  /** Width of the run (approximate). */
  w: number;
}

export interface SheetText {
  drawingNo: string;
  title: string;
  rev: string;
  tags: string[];
  /** All page text (capped), for full-text search. */
  text: string;
}

/** Convert pdf.js text items to displayed page space using the viewport transform (handles /Rotate). */
export function toPageText(items: any[], vpTransform: number[], vpHeight: number): PageText[] {
  const [a, b, c, d, e, f] = vpTransform;
  const sv = Math.hypot(a, b) || 1;
  const out: PageText[] = [];
  for (const it of items) {
    const str = typeof it?.str === 'string' ? it.str : '';
    if (!str.trim() || !Array.isArray(it.transform)) continue;
    const t = it.transform as number[];
    const vx = a * t[4] + c * t[5] + e;
    const vy = b * t[4] + d * t[5] + f;
    const h = Math.hypot(t[2], t[3]) * sv || Math.abs(it.height ?? 0) * sv || 1;
    out.push({ str: str.replace(/\s+/g, ' ').trim(), x: vx, y: vpHeight - vy, h, w: Math.abs(it.width ?? 0) * sv });
  }
  return out;
}

const LABEL_DN = /\b(?:DWG|DRG|DRAWING|DOC(?:UMENT)?|P&ID)\.?\s*(?:NO|NUMBER|NBR|#)\b\.?:?/i;
const LABEL_REV = /^\s*REV(?!ISIONS)(?:ISION)?\.?(?:\s*(?:NO\.?|LEVEL))?\s*:?\s*/i;
const LABEL_TITLE = /^\s*(?:DRAWING\s+)?TITLE\s*:?\s*/i;
/** Words that mark a title-block field label rather than content. */
const LABEL_WORDS =
  /^(?:DRAWN|DRN|CHECKED|CHK|CHKD|APPROVED|APPD|APPR|DESIGNED|DSGN|DATE|SCALE|SHEET|SHT|SIZE|REV|REVISION|DWG|DRAWING|DOC|PROJECT|CLIENT|JOB|CONTRACT|TITLE|BY|DESCRIPTION|NO|NOTES?|ISSUED?|FOR|ENGINEER|SIGNATURE)\b/i;
const COMPANY = /\b(?:COMPANY|CORP(?:ORATION)?|INC|LLC|LTD|LIMITED|GMBH|CO)\.?$/i;
const DATE_RE = /^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}$|^\d{1,2}[- ](?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*[- ]\d{2,4}$/i;
const DN_TOKEN = /^[A-Z0-9][A-Z0-9&]{0,9}(?:[-_./][A-Z0-9]{1,12}){1,6}$/i;

function digits(s: string) {
  let n = 0;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) >= 48 && s.charCodeAt(i) <= 57) n++;
  return n;
}

/** Does a token look like a drawing / document number? */
export function looksLikeDrawingNo(t: string): boolean {
  if (t.length < 5 || t.length > 40) return false;
  if (!DN_TOKEN.test(t) || DATE_RE.test(t)) return false;
  if (digits(t) < 2) return false;
  if (/^\d+(?:[.,]\d+)?$/.test(t)) return false;
  if (/^\d+[:/]\d+$/.test(t)) return false; // scale 1:50, 1/4
  return true;
}

interface Line {
  str: string;
  x: number;
  y: number;
  h: number;
  x2: number;
  parts: PageText[];
}

/** Join runs that sit on the same baseline into reading-order lines. */
function toLines(runs: PageText[]): Line[] {
  const sorted = [...runs].sort((p, q) => q.y - p.y || p.x - q.x);
  const lines: Line[] = [];
  for (const r of sorted) {
    const last = lines[lines.length - 1];
    const gap = last ? r.x - last.x2 : 0;
    if (last && Math.abs(last.y - r.y) < Math.max(last.h, r.h) * 0.45 && gap > -r.h && gap < Math.max(last.h, r.h) * 2.5) {
      last.str += (gap > r.h * 0.15 ? ' ' : '') + r.str;
      last.x2 = Math.max(last.x2, r.x + (r.w || r.str.length * r.h * 0.6));
      last.h = Math.max(last.h, r.h);
      last.parts.push(r);
    } else {
      lines.push({ str: r.str, x: r.x, y: r.y, h: r.h, x2: r.x + (r.w || r.str.length * r.h * 0.6), parts: [r] });
    }
  }
  return lines;
}

/** Runs in the title block: bottom-right corner, else a right-hand strip, else the whole page. */
function titleBlockRuns(runs: PageText[], W: number, H: number): PageText[] {
  const br = runs.filter((r) => r.x >= W * 0.5 && r.y <= H * 0.33);
  if (br.length >= 3) return br;
  const strip = runs.filter((r) => r.x >= W * 0.75);
  if (strip.length >= 3) return strip;
  const bottom = runs.filter((r) => r.y <= H * 0.2);
  return bottom.length >= 3 ? bottom : runs;
}

/** Value written next to (right of) or under a label line. */
function valueNear(lines: Line[], label: Line, accept: (s: string) => boolean): string {
  let best = '';
  let bestD = Infinity;
  for (const l of lines) {
    if (l === label) continue;
    const dy = label.y - l.y;
    const dx = l.x - label.x;
    let d: number;
    if (Math.abs(dy) < label.h * 0.6 && l.x >= label.x2 - label.h) d = dx; // same row, to the right
    else if (dy > 0 && dy < label.h * 4 && l.x2 > label.x - label.h * 3 && l.x < label.x2 + label.h * 8) d = dy * 3 + Math.abs(dx) * 0.2;
    else continue;
    const s = l.str.trim();
    if (d < bestD && accept(s)) {
      bestD = d;
      best = s;
    }
  }
  return best;
}

const firstDnToken = (s: string) => s.split(/[\s,;]+/).find(looksLikeDrawingNo) ?? '';

/** Extract drawing number, title, revision and tags from a page's text. */
export function extractSheetText(runs: PageText[], W: number, H: number): SheetText {
  const tbRuns = titleBlockRuns(runs, W, H);
  const lines = toLines(tbRuns);

  // ---------------------------------------------------- drawing number
  let drawingNo = '';
  for (const l of lines) {
    const m = LABEL_DN.exec(l.str);
    if (!m) continue;
    const after = l.str.slice(m.index + m[0].length).trim();
    drawingNo = firstDnToken(after) || firstDnToken(valueNear(lines, l, (s) => !!firstDnToken(s)));
    if (drawingNo) break;
  }
  // no label: the most prominent number-like token, in the title block first, then anywhere
  for (const pool of [lines, tbRuns.length === runs.length ? null : toLines(runs)]) {
    if (drawingNo || !pool) continue;
    let bestScore = -Infinity;
    for (const l of pool) {
      for (const part of l.parts) {
        for (const tok of part.str.split(/[\s,;]+/)) {
          if (!looksLikeDrawingNo(tok)) continue;
          // larger, longer, more structured numbers lower on the sheet are more likely the DN
          const score = part.h * 2 + Math.min(tok.length, 20) * 0.15 + (tok.match(/[-_.]/g)?.length ?? 0) * 0.4 - (l.y / H) * 2;
          if (score > bestScore) {
            bestScore = score;
            drawingNo = tok;
          }
        }
      }
    }
  }
  drawingNo = drawingNo.replace(/[.:,;]+$/, '');

  // ---------------------------------------------------- revision
  let rev = '';
  for (const l of lines) {
    const m = LABEL_REV.exec(l.str);
    if (!m) continue;
    const after = l.str.slice(m[0].length).trim().split(/\s+/)[0] ?? '';
    if (/^[A-Z0-9]{1,3}$/i.test(after)) rev = after;
    else rev = valueNear(lines, l, (s) => /^[A-Z0-9]{1,3}$/i.test(s));
    if (rev) break;
  }

  // ---------------------------------------------------- title
  let title = '';
  const isContent = (s: string) => {
    const letters = s.replace(/[^A-Za-z]/g, '').length;
    return s.length >= 5 && letters >= s.replace(/\s/g, '').length * 0.6 && !LABEL_WORDS.test(s) && !DATE_RE.test(s) && !s.includes(drawingNo || '\u0000');
  };
  for (const l of lines) {
    const m = LABEL_TITLE.exec(l.str);
    if (!m) continue;
    const after = l.str.slice(m[0].length).trim();
    if (isContent(after)) title = after;
    else {
      // following lines under the label (multi-line titles)
      const below = lines.filter((q) => q.y < l.y && l.y - q.y < l.h * 6 && q.x2 > l.x - l.h * 2 && q.x < l.x2 + l.h * 20 && isContent(q.str));
      title = below
        .slice(0, 3)
        .map((q) => q.str)
        .join(' ');
    }
    if (title) break;
  }
  if (!title) {
    const said = lines.filter((l) => isContent(l.str));
    // the owner's name is often the largest text of the title block
    const other = said.filter((l) => !COMPANY.test(l.str));
    const cands = other.length ? other : said;
    if (cands.length) {
      const maxH = Math.max(...cands.map((l) => l.h));
      title = cands
        .filter((l) => l.h >= maxH * 0.85)
        .slice(0, 3)
        .map((l) => l.str)
        .join(' ');
    }
  }
  title = title.replace(/\s+/g, ' ').trim().slice(0, 140);

  // ---------------------------------------------------- tags and text
  const all = runs.map((r) => r.str).join('  ');
  return { drawingNo, title, rev, tags: extractTags(all), text: all.replace(/\s+/g, ' ').slice(0, 8000) };
}

const EQUIP_TAG = /\b[A-Z]{1,4}-?\d{2,5}[A-Z]?\b/g;
const LINE_NO = /\b\d{1,2}(?:\.\d{1,2})?(?:"|”|''|IN)?-[A-Z]{1,4}-\d{2,6}(?:-[A-Z0-9]{1,8}){0,3}\b/g;

/** Equipment / instrument tags (P-101, FIC-1001, V-2001A) and line numbers (6"-CW-1001-A1). */
export function extractTags(text: string, max = 400): string[] {
  const out = new Set<string>();
  // line numbers first, then equipment tags in what is left (CW-1001 inside 6"-CW-1001-A1 is not a tag)
  let rest = text;
  for (const re of [LINE_NO, EQUIP_TAG]) {
    re.lastIndex = 0;
    const src = rest;
    if (re === LINE_NO) rest = rest.replace(LINE_NO, (m) => ' '.repeat(m.length));
    for (const m of src.matchAll(re)) {
      const t = m[0].toUpperCase();
      if (/^(?:REV|SHT|SH|NO|DWG|PAGE|FIG|ITEM)-?\d/.test(t)) continue;
      out.add(t);
      if (out.size >= max) return [...out];
    }
  }
  return [...out];
}

/** Area/unit series of a drawing number, e.g. 'PID-1203-01' -> 'PID 1200-series'. */
export function seriesOf(dn: string): string {
  const m = /^([A-Z&]*)\D*?(\d{3,})/i.exec(dn);
  if (!m) return '';
  const num = m[2];
  const n = Math.floor(parseInt(num, 10) / 100) * 100;
  const prefix = m[1] ? m[1].toUpperCase() + ' ' : '';
  return `${prefix}${String(n).padStart(num.length, '0')}-series`;
}

/** Normalize for matching drawing numbers / tags: upper case, no spaces, dashes or dots. */
export const normRef = (s: string) => s.toUpperCase().replace(/[\s\-_./]/g, '');
