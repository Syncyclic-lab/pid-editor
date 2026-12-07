// Piping components and line markers. Plotted mm, pipe along local X, base at the pipe centreline.

import type { BlockDef, PidMeta } from '../../../core/types';
import { type P, SB, ports } from './builder';

const CAT = 'Piping';
const TAG_H = 2.5;

const inl = (half: number, prefix?: string, extra: Partial<PidMeta> = {}): PidMeta => ({
  kind: 'fitting',
  ports: ports([-half, 0], [half, 0]),
  inline: true,
  gap: [-half, half],
  ...(prefix ? { tagPrefix: prefix } : {}),
  ...extra,
});

function tagAbove(b: SB, y: number) {
  b.att('TAG', 'Tag', '', 0, y, TAG_H, 'center', 'bottom');
}

export function pipingSymbols(): BlockDef[] {
  const out: BlockDef[] = [];

  // Concentric reducer
  {
    const b = new SB();
    b.pl([[-2, -2], [-2, 2], [2, 1], [2, -1]], true);
    b.att('SIZE', 'Size (e.g. 6"x4")', '', 0, 2.8, 2.0, 'center', 'bottom');
    out.push(b.build('PID_PIPE_REDUCER_CONC', 'Concentric reducer', CAT, inl(2)));
  }
  // Eccentric reducer (flat on bottom)
  {
    const b = new SB();
    b.pl([[-2, -1.8], [-2, 1.8], [2, 0.6], [2, -1.8]], true);
    b.att('SIZE', 'Size (e.g. 6"x4")', '', 0, 2.6, 2.0, 'center', 'bottom');
    out.push(b.build('PID_PIPE_REDUCER_ECC', 'Eccentric reducer (flat on bottom)', CAT, inl(2)));
  }
  // Flange pair
  {
    const b = new SB();
    b.line(-0.45, -2, -0.45, 2).line(0.45, -2, 0.45, 2);
    out.push(b.build('PID_PIPE_FLANGE', 'Flange pair', CAT, inl(0.45)));
  }
  // Blind flange (end of line)
  {
    const b = new SB();
    b.line(0, -2, 0, 2);
    b.fillRect(0.45, -2, 1.05, 2);
    out.push(b.build('PID_PIPE_BLIND_FLANGE', 'Blind flange (end of line)', CAT, { kind: 'fitting', ports: ports([0, 0]) }));
  }
  // Spectacle blinds: in-line element on the pipe, paddle out of line
  for (const closed of [false, true]) {
    const b = new SB();
    const r = 1.3;
    if (closed) b.fillCircle(0, 0, r);
    else b.circle(0, 0, r);
    b.line(0, r, 0, 2.4);
    if (closed) b.circle(0, 2.4 + r, r);
    else b.fillCircle(0, 2.4 + r, r);
    out.push(
      b.build(
        closed ? 'PID_PIPE_SPECTACLE_CLOSED' : 'PID_PIPE_SPECTACLE_OPEN',
        closed ? 'Spectacle blind closed (blind in line, isolated)' : 'Spectacle blind open (ring in line, in service)',
        CAT,
        inl(r),
      ),
    );
  }
  // Y-strainer
  {
    const b = new SB();
    b.line(-3, 0, 3, 0);
    const ang = (-55 * Math.PI) / 180;
    const d: P = [Math.cos(ang), Math.sin(ang)];
    const n: P = [-d[1], d[0]];
    const A: P = [-0.4, 0];
    const L = 3.6;
    const w = 0.9;
    const at = (s: number, t: number): P => [A[0] + d[0] * s + n[0] * t, A[1] + d[1] * s + n[1] * t];
    b.pl([at(0.9, w), at(L, w), at(L, -w), at(0.4, -w)]);
    b.dash(...at(1.2, 0), ...at(L - 0.4, 0), 0.7, 0.45);
    tagAbove(b, 0.9);
    out.push(b.build('PID_PIPE_STRAINER_Y', 'Y-type strainer', CAT, inl(3, 'S')));
  }
  // Basket strainer
  {
    const b = new SB();
    b.pl([[-2.5, 0.9], [-2.5, -3.6], [2.5, -3.6], [2.5, 0.9]]);
    b.line(-3, 0.9, 3, 0.9);
    b.dashPl([[-1.5, 0.4], [-1.5, -2.7], [1.5, -2.7], [1.5, 0.4]], 0.7, 0.45);
    tagAbove(b, 1.7);
    out.push(b.build('PID_PIPE_STRAINER_BASKET', 'Basket strainer', CAT, inl(2.5, 'S')));
  }
  // Filter
  {
    const b = new SB();
    b.pl([[-3, 0], [0, 2.6], [3, 0], [0, -2.6]], true);
    b.dash(0, -2.6, 0, 2.6, 0.7, 0.45);
    tagAbove(b, 3.3);
    out.push(b.build('PID_PIPE_FILTER', 'Filter', CAT, inl(3, 'F')));
  }
  // Sight glass
  {
    const b = new SB();
    b.line(-2.2, -2, -2.2, 2).line(2.2, -2, 2.2, 2);
    b.line(-2.2, 0, -1.6, 0).line(1.6, 0, 2.2, 0);
    b.circle(0, 0, 1.6);
    b.line(-0.5, -0.9, -0.5, 0.9).line(0.5, -0.9, 0.5, 0.9);
    tagAbove(b, 2.8);
    out.push(b.build('PID_PIPE_SIGHT_GLASS', 'Sight glass (flow indicator)', CAT, inl(2.2, 'SG')));
  }
  // Flexible hose
  {
    const b = new SB();
    b.line(-3, -1.2, -3, 1.2).line(3, -1.2, 3, 1.2);
    const pts: P[] = [];
    for (let i = 0; i <= 36; i++) {
      const t = i / 36;
      pts.push([-3 + 6 * t, 0.8 * Math.sin(t * Math.PI * 3)]);
    }
    b.pl(pts);
    tagAbove(b, 2.0);
    out.push(b.build('PID_PIPE_FLEX_HOSE', 'Flexible hose', CAT, inl(3, 'FH')));
  }
  // Expansion joint (bellows)
  {
    const b = new SB();
    b.line(-2.5, -2.2, -2.5, 2.2).line(2.5, -2.2, 2.5, 2.2);
    const top: P[] = [];
    const bot: P[] = [];
    for (let i = 0; i <= 6; i++) {
      const x = -2.5 + (5 * i) / 6;
      const y = i % 2 ? 2.0 : 1.0;
      top.push([x, y]);
      bot.push([x, -y]);
    }
    b.pl(top).pl(bot);
    tagAbove(b, 3.0);
    out.push(b.build('PID_PIPE_EXPANSION_JOINT', 'Expansion joint (bellows)', CAT, inl(2.5, 'EJ')));
  }
  // Steam trap
  {
    const b = new SB();
    b.circle(0, 0, 2);
    b.text(0, 0, 'T', 2.0, 'center', 'middle');
    tagAbove(b, 2.8);
    out.push(b.build('PID_PIPE_STEAM_TRAP', 'Steam trap', CAT, inl(2, 'ST')));
  }
  // Union
  {
    const b = new SB();
    b.line(-0.6, -1.4, -0.6, 1.4).line(0, -2.2, 0, 2.2).line(0.6, -1.4, 0.6, 1.4);
    out.push(b.build('PID_PIPE_UNION', 'Union', CAT, inl(0.6)));
  }
  // Cap (end of line)
  {
    const b = new SB();
    b.arc(0, 0, 1.6, -90, 90);
    b.line(0, -1.6, 0, 1.6);
    out.push(b.build('PID_PIPE_CAP', 'Pipe cap (end of line)', CAT, { kind: 'fitting', ports: ports([0, 0]) }));
  }
  // Plug (end of line, solid)
  {
    const b = new SB();
    const pts: P[] = [[0, -1.3]];
    for (let i = 0; i <= 12; i++) {
      const a = -Math.PI / 2 + (Math.PI * i) / 12;
      pts.push([1.3 * Math.cos(a), 1.3 * Math.sin(a)]);
    }
    b.fill(pts);
    out.push(b.build('PID_PIPE_PLUG', 'Plug (end of line)', CAT, { kind: 'fitting', ports: ports([0, 0]) }));
  }
  // Vent (gooseneck to atmosphere)
  {
    const b = new SB();
    b.line(0, 0, 0, 3.4);
    b.arc(1.0, 3.4, 1.0, 0, 180);
    b.line(2.0, 3.4, 2.0, 2.4);
    b.text(2.0, 1.8, 'V', 1.6, 'center', 'top');
    out.push(b.build('PID_PIPE_VENT', 'Vent to atmosphere (gooseneck)', CAT, { kind: 'fitting', ports: ports([0, 0]) }));
  }
  // Drain funnel / hub
  {
    const b = new SB();
    b.pl([[-2.4, 2.2], [-0.55, 0], [-0.55, -2]]);
    b.pl([[2.4, 2.2], [0.55, 0], [0.55, -2]]);
    b.line(0, 4.6, 0, 3.0);
    out.push(b.build('PID_PIPE_DRAIN_FUNNEL', 'Drain funnel / hub', CAT, { kind: 'fitting', ports: ports([0, 4.6], [0, -2]) }));
  }
  // Spray nozzle (pipe enters from the left)
  {
    const b = new SB();
    b.pl([[0, -0.6], [0, 0.6], [1.5, 1.1], [1.5, -1.1]], true);
    for (const a of [-32, 0, 32]) {
      const r = (a * Math.PI) / 180;
      b.dash(1.8 + Math.cos(r) * 0.2, Math.sin(r) * 0.2, 1.8 + Math.cos(r) * 3.0, Math.sin(r) * 3.0, 0.6, 0.4);
    }
    out.push(b.build('PID_PIPE_SPRAY_NOZZLE', 'Spray nozzle', CAT, { kind: 'fitting', ports: ports([0, 0]) }));
  }
  // Restriction orifice
  {
    const b = new SB();
    b.line(-0.5, -2.4, -0.5, 2.4).line(0.5, -2.4, 0.5, 2.4);
    b.line(-0.5, 0.7, 0.5, 0.7).line(-0.5, -0.7, 0.5, -0.7);
    b.text(0, -3.0, 'RO', 1.8, 'center', 'top');
    tagAbove(b, 3.2);
    out.push(b.build('PID_PIPE_ORIFICE_RO', 'Restriction orifice', CAT, inl(0.5, 'RO')));
  }
  // Temporary (cone) strainer between flanges
  {
    const b = new SB();
    b.line(-0.45, -2.2, -0.45, 2.2).line(0.45, -2.2, 0.45, 2.2);
    b.dashPl([[0.45, 1.6], [3.2, 0], [0.45, -1.6]], 0.6, 0.4);
    b.att('TAG', 'Tag', '', 0, 3.0, TAG_H, 'center', 'bottom');
    out.push(b.build('PID_PIPE_TEMP_STRAINER', 'Temporary (cone) strainer', CAT, inl(0.45, 'TS')));
  }
  // Heat-trace marker (lies along the pipe)
  {
    const b = new SB();
    b.dash(-6, -1.2, 6, -1.2, 1.2, 0.8);
    b.line(-6, -0.4, -6, -2.0).line(6, -0.4, 6, -2.0);
    b.att('TYPE', 'Tracing (ET / ST)', 'ET', 0, -2.0, 1.8, 'center', 'top');
    out.push(b.build('PID_PIPE_HEAT_TRACE', 'Heat tracing marker (electric / steam)', CAT, { kind: 'fitting' }));
  }
  // Specification break
  {
    const b = new SB();
    b.line(0, -2.6, 0, 2.6);
    b.att('SPEC_L', 'Upstream pipe spec', 'A1A', -0.6, 0.8, 2.0, 'right', 'bottom');
    b.att('SPEC_R', 'Downstream pipe spec', 'B1A', 0.6, 0.8, 2.0, 'left', 'bottom');
    out.push(b.build('PID_PIPE_SPEC_BREAK', 'Piping specification break', CAT, { kind: 'fitting' }));
  }
  // Tie-in point
  {
    const b = new SB();
    b.fillCircle(0, 0, 0.6);
    b.line(0, 0.6, 0, 4.4);
    b.pl([[-6.2, 6.6], [-4.9, 8.8], [4.9, 8.8], [6.2, 6.6], [4.9, 4.4], [-4.9, 4.4]], true);
    b.att('TAG', 'Tie-in number', '', 0, 6.6, 2.0, 'center', 'middle');
    out.push(b.build('PID_PIPE_TIE_IN', 'Tie-in point', CAT, { kind: 'fitting', ports: ports([0, 0]), tagPrefix: 'TI' }));
  }
  // Battery limit marker on a line
  {
    const b = new SB();
    b.line(0, -3, 0, 3);
    b.line(-0.5, -3, 0.5, -3).line(-0.5, 3, 0.5, 3);
    b.text(0, 3.6, 'B.L.', 1.8, 'center', 'bottom');
    out.push(b.build('PID_PIPE_BATTERY_LIMIT', 'Battery limit (line marker)', CAT, { kind: 'fitting' }));
  }
  // Line break
  {
    const b = new SB();
    b.line(-1.5, -1.6, -0.1, 1.6).line(0.1, -1.6, 1.5, 1.6);
    out.push(b.build('PID_PIPE_LINE_BREAK', 'Line break', CAT, inl(0.8)));
  }
  return out;
}

/** Symbols that rotate onto a pipe but do not cut it. */
export const ALIGN_ONLY_PIPING = ['PID_PIPE_HEAT_TRACE', 'PID_PIPE_SPEC_BREAK', 'PID_PIPE_BATTERY_LIMIT'];
/** End-of-line symbols: placed at a pipe end, pointing away from the pipe. */
export const END_PIPING = ['PID_PIPE_BLIND_FLANGE', 'PID_PIPE_CAP', 'PID_PIPE_PLUG', 'PID_PIPE_SPRAY_NOZZLE'];
export const DIRECTIONAL_PIPING = ['PID_PIPE_TEMP_STRAINER'];
