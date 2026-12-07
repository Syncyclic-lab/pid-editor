// Drawing sheets: trim edge, border with zone marks, title block and revision table.
// Base point is the lower-left corner of the sheet. Dimensions in plotted mm.

import type { BlockDef } from '../../../core/types';
import { SB } from './builder';

export interface SheetSpec {
  name: string;
  label: string;
  W: number;
  H: number;
  /** margins: left, right, top, bottom */
  m: [number, number, number, number];
  nx: number;
  ny: number;
  iso: boolean;
  revRows: number;
}

export const SHEETS: SheetSpec[] = [
  { name: 'PID_SHEET_ANSI_D', label: 'ANSI D (34 x 22 in)', W: 863.6, H: 558.8, m: [12.7, 12.7, 12.7, 12.7], nx: 8, ny: 4, iso: false, revRows: 6 },
  { name: 'PID_SHEET_ANSI_B', label: 'ANSI B (17 x 11 in)', W: 431.8, H: 279.4, m: [10, 10, 10, 10], nx: 4, ny: 4, iso: false, revRows: 4 },
  { name: 'PID_SHEET_ISO_A1', label: 'ISO A1 (841 x 594 mm)', W: 841, H: 594, m: [20, 10, 10, 10], nx: 12, ny: 8, iso: true, revRows: 6 },
  { name: 'PID_SHEET_ISO_A3', label: 'ISO A3 (420 x 297 mm)', W: 420, H: 297, m: [20, 10, 10, 10], nx: 8, ny: 6, iso: true, revRows: 4 },
];

/** Main title block attributes (in dialog order). */
export const TITLE_FIELDS: { tag: string; prompt: string; def: string }[] = [
  { tag: 'TITLE', prompt: 'Drawing title', def: 'PIPING & INSTRUMENTATION DIAGRAM' },
  { tag: 'SUBTITLE', prompt: 'Subtitle', def: '' },
  { tag: 'DWG_NO', prompt: 'Drawing number', def: '' },
  { tag: 'REV', prompt: 'Revision', def: '0' },
  { tag: 'DATE', prompt: 'Date', def: '' },
  { tag: 'DRAWN', prompt: 'Drawn by', def: '' },
  { tag: 'CHECKED', prompt: 'Checked by', def: '' },
  { tag: 'APPROVED', prompt: 'Approved by', def: '' },
  { tag: 'SCALE', prompt: 'Scale', def: 'NTS' },
  { tag: 'PROJECT', prompt: 'Project', def: '' },
  { tag: 'CLIENT', prompt: 'Client', def: '' },
  { tag: 'SHEET', prompt: 'Sheet', def: '1 OF 1' },
];

const THIN = { lineweight: 0.25 };
const HAIR = { lineweight: 0.18 };
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

export const TB_W = 180;
export const TB_H = 46;
export const REV_ROW_H = 6;
export const REV_COLS: { key: string; title: string; w: number }[] = [
  { key: 'REV', title: 'REV', w: 12 },
  { key: 'DATE', title: 'DATE', w: 24 },
  { key: 'DESC', title: 'DESCRIPTION', w: 96 },
  { key: 'BY', title: 'BY', w: 16 },
  { key: 'CHK', title: 'CHK', w: 16 },
  { key: 'APP', title: 'APP', w: 16 },
];

function sheet(s: SheetSpec): BlockDef {
  const b = new SB();
  const { W, H } = s;
  const [ml, mr, mt, mb] = s.m;
  const x0 = ml;
  const y0 = mb;
  const x1 = W - mr;
  const y1 = H - mt;
  // trim edge (thin) and border (heavy, ByLayer)
  b.rect(0, 0, W, H, HAIR);
  b.rect(x0, y0, x1, y1);
  // zone marks
  const zx = (x1 - x0) / s.nx;
  const zy = (y1 - y0) / s.ny;
  const th = 3.5;
  for (let i = 1; i < s.nx; i++) {
    const x = x0 + i * zx;
    b.line(x, y0, x, y0 - Math.min(mb, 5), THIN).line(x, y1, x, y1 + Math.min(mt, 5), THIN);
  }
  for (let j = 1; j < s.ny; j++) {
    const y = y0 + j * zy;
    b.line(x0, y, x0 - Math.min(ml, 5), y, THIN).line(x1, y, x1 + Math.min(mr, 5), y, THIN);
  }
  for (let i = 0; i < s.nx; i++) {
    const n = String(s.iso ? i + 1 : s.nx - i);
    const x = x0 + (i + 0.5) * zx;
    b.text(x, y0 / 2, n, th, 'center', 'middle', THIN).text(x, y1 + mt / 2, n, th, 'center', 'middle', THIN);
  }
  for (let j = 0; j < s.ny; j++) {
    const l = LETTERS[s.iso ? s.ny - 1 - j : j];
    const y = y0 + (j + 0.5) * zy;
    b.text(x0 / 2, y, l, th, 'center', 'middle', THIN).text(x1 + mr / 2, y, l, th, 'center', 'middle', THIN);
  }
  if (s.iso) {
    // centring marks
    b.line(W / 2, 0, W / 2, y0 + 5, THIN).line(W / 2, H, W / 2, y1 - 5, THIN);
    b.line(0, H / 2, x0 + 5, H / 2, THIN).line(W, H / 2, x1 - 5, H / 2, THIN);
  }

  // ---------------------------------------------------------- title block
  const tx = x1 - TB_W;
  const ty = y0;
  const L = (x: number, y: number, t: string) => b.text(tx + x + 1, ty + y - 0.9, t, 1.6, 'left', 'top', THIN);
  b.rect(tx, ty, x1, ty + TB_H);
  b.line(tx, ty + 10, x1, ty + 10, THIN);
  b.line(tx, ty + 18, x1, ty + 18, THIN);
  b.line(tx, ty + 38, x1, ty + 38, THIN);
  // row A: drawing number | rev | sheet
  b.line(tx + 110, ty, tx + 110, ty + 10, THIN).line(tx + 130, ty, tx + 130, ty + 10, THIN);
  L(0, 10, 'DRAWING NO.');
  L(110, 10, 'REV');
  L(130, 10, 'SHEET');
  b.att('DWG_NO', 'Drawing number', '', tx + 55, ty + 4.2, 3.5, 'center', 'middle');
  b.att('REV', 'Revision', '0', tx + 120, ty + 4.2, 3.5, 'center', 'middle');
  b.att('SHEET', 'Sheet', '1 OF 1', tx + 155, ty + 4.2, 2.5, 'center', 'middle');
  // row B: scale | date | drawn | checked | approved
  const rb: [string, string, string][] = [
    ['SCALE', 'SCALE', 'NTS'],
    ['DATE', 'DATE', ''],
    ['DRAWN', 'DRAWN', ''],
    ['CHECKED', 'CHECKED', ''],
    ['APPROVED', 'APPROVED', ''],
  ];
  rb.forEach(([tag, lbl, def], i) => {
    const cx = i * 36;
    if (i) b.line(tx + cx, ty + 10, tx + cx, ty + 18, THIN);
    L(cx, 18, lbl);
    const prompt = TITLE_FIELDS.find((f) => f.tag === tag)!.prompt;
    b.att(tag, prompt, def, tx + cx + 18, ty + 12.6, 2.2, 'center', 'middle');
  });
  // row C: title
  L(0, 38, 'TITLE');
  b.att('TITLE', 'Drawing title', 'PIPING & INSTRUMENTATION DIAGRAM', tx + 90, ty + 30.5, 4.0, 'center', 'middle');
  b.att('SUBTITLE', 'Subtitle', '', tx + 90, ty + 23.5, 3.0, 'center', 'middle');
  // row D: project | client
  b.line(tx + 90, ty + 38, tx + 90, ty + 46, THIN);
  L(0, 46, 'PROJECT');
  L(90, 46, 'CLIENT');
  b.att('PROJECT', 'Project', '', tx + 45, ty + 40.8, 2.5, 'center', 'middle');
  b.att('CLIENT', 'Client', '', tx + 135, ty + 40.8, 2.5, 'center', 'middle');

  // ---------------------------------------------------------- revision table (header at the bottom, rows above)
  const ry = ty + TB_H;
  const rows = s.revRows;
  const top = ry + REV_ROW_H * (rows + 1);
  b.rect(tx, ry, x1, top);
  for (let r = 1; r <= rows; r++) b.line(tx, ry + r * REV_ROW_H, x1, ry + r * REV_ROW_H, THIN);
  let cx = tx;
  for (const c of REV_COLS) {
    if (cx > tx) b.line(cx, ry, cx, top, THIN);
    b.text(cx + c.w / 2, ry + REV_ROW_H / 2, c.title, 2.0, 'center', 'middle', THIN);
    for (let r = 1; r <= rows; r++) {
      const y = ry + (r + 0.5) * REV_ROW_H;
      const isDesc = c.key === 'DESC';
      b.att(`R${r}_${c.key}`, `Revision row ${r}: ${c.title.toLowerCase()}`, '', isDesc ? cx + 1.5 : cx + c.w / 2, y, 2.0, isDesc ? 'left' : 'center', 'middle');
    }
    cx += c.w;
  }
  return b.build(s.name, `Sheet ${s.label}, border, title block and revision table`, 'Sheets', { kind: 'other' });
}

export function sheetSymbols(): BlockDef[] {
  return SHEETS.map(sheet);
}
