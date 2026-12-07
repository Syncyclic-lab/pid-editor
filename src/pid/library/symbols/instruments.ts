// Instrument symbols per ANSI/ISA-5.1-2009. Bubbles are 10 mm in diameter (plotted).
// Attribute scheme: FUNC (function letters, upper half) and LOOP (loop number, lower half).
// Inline primary elements and gauges carry a TAG attribute instead.

import type { BlockDef, PidMeta } from '../../../core/types';
import { type P, SB, ports } from './builder';

const CAT = 'Instruments';
const R = 5;
const TXT = 2.3;

/** Function letters / loop number inside a 10 mm symbol. */
function funcLoop(b: SB, func: string, y = 0) {
  b.att('FUNC', 'Function letters (e.g. FIC)', func, 0, y + 0.9, TXT, 'center', 'baseline');
  b.att('LOOP', 'Loop number', '', 0, y - 0.9, TXT, 'center', 'top');
}

type Loc = 'field' | 'panel' | 'aux' | 'behind';

/** ISA location line: none (field), solid (main panel), double (auxiliary), dashed (behind panel). */
function locLine(b: SB, loc: Loc, half: number) {
  if (loc === 'panel') b.line(-half, 0, half, 0);
  else if (loc === 'aux') b.line(-half, 0.35, half, 0.35).line(-half, -0.35, half, -0.35);
  else if (loc === 'behind') b.dash(-half, 0, half, 0, 1.1, 0.7);
}

const LOC_DESC: Record<Loc, string> = {
  field: 'field mounted',
  panel: 'main control panel (accessible)',
  aux: 'auxiliary location (accessible)',
  behind: 'behind panel (not accessible)',
};
/** Leading words of the tile label (the distinguishing part comes first). */
const LOC_TITLE: Record<Loc, string> = { field: 'Field', panel: 'Control room', aux: 'Aux. panel', behind: 'Behind-panel' };

const bubbleMeta = (func: string): PidMeta => ({ kind: 'instrument', ports: ports([-R, 0], [R, 0], [0, -R], [0, R]), tagPrefix: func });

function flowEl(half: number, prefix = 'FE'): PidMeta {
  return { kind: 'instrument', ports: ports([-half, 0], [half, 0]), inline: true, gap: [-half, half], tagPrefix: prefix };
}

function tagAbove(b: SB, y: number) {
  b.att('TAG', 'Instrument tag', '', 0, y, 2.5, 'center', 'bottom');
}

export function instrumentSymbols(): BlockDef[] {
  const out: BlockDef[] = [];

  // Discrete instruments (circle)
  const disc: [Loc, string, string][] = [
    ['field', 'PID_INST_FIELD', 'PT'],
    ['panel', 'PID_INST_PANEL', 'PIC'],
    ['aux', 'PID_INST_AUX', 'PIC'],
    ['behind', 'PID_INST_BEHIND_PANEL', 'PY'],
  ];
  for (const [loc, name, func] of disc) {
    const b = new SB();
    b.circle(0, 0, R);
    locLine(b, loc, R);
    funcLoop(b, func);
    out.push(b.build(name, `${LOC_TITLE[loc]} instrument, discrete, ${LOC_DESC[loc]}`, CAT, bubbleMeta(func)));
  }
  // Shared display / shared control (DCS): circle inscribed in a square
  const dcs: [Loc, string][] = [
    ['field', 'PID_INST_DCS_FIELD'],
    ['panel', 'PID_INST_DCS'],
    ['aux', 'PID_INST_DCS_AUX'],
  ];
  for (const [loc, name] of dcs) {
    const b = new SB();
    b.rect(-R, -R, R, R);
    b.circle(0, 0, R);
    locLine(b, loc, R);
    funcLoop(b, 'FIC');
    out.push(b.build(name, `${LOC_TITLE[loc]} DCS, shared display / control, ${LOC_DESC[loc]}`, CAT, bubbleMeta('FIC')));
  }
  // PLC: diamond in a square
  for (const loc of ['panel', 'field'] as Loc[]) {
    const b = new SB();
    b.rect(-R, -R, R, R);
    b.pl([[-R, 0], [0, R], [R, 0], [0, -R]], true);
    locLine(b, loc, R);
    funcLoop(b, 'XC');
    out.push(b.build(loc === 'panel' ? 'PID_INST_PLC' : 'PID_INST_PLC_FIELD', `${LOC_TITLE[loc]} PLC, programmable logic controller, ${LOC_DESC[loc]}`, CAT, bubbleMeta('XC')));
  }
  // Computer function: hexagon
  {
    const b = new SB();
    const hy = R * 0.866;
    b.pl([[-R, 0], [-R / 2, hy], [R / 2, hy], [R, 0], [R / 2, -hy], [-R / 2, -hy]], true);
    locLine(b, 'panel', R);
    funcLoop(b, 'UY');
    out.push(b.build('PID_INST_COMPUTER', 'Computer function, main control room', CAT, { kind: 'instrument', ports: ports([-R, 0], [R, 0], [0, -hy], [0, hy]), tagPrefix: 'UY' }));
  }
  // Interlock / logic: diamond
  {
    const b = new SB();
    const d = 6.5;
    b.pl([[-d, 0], [0, d], [d, 0], [0, -d]], true);
    funcLoop(b, 'I');
    out.push(b.build('PID_INST_INTERLOCK', 'Interlock / binary logic', CAT, { kind: 'instrument', ports: ports([-d, 0], [d, 0], [0, -d], [0, d]), tagPrefix: 'I' }));
  }
  // Pilot light
  {
    const b = new SB();
    b.circle(0, 0, 2.5);
    for (const a of [45, 135, 225, 315]) {
      const r = (a * Math.PI) / 180;
      b.line(Math.cos(r) * 3.1, Math.sin(r) * 3.1, Math.cos(r) * 4.4, Math.sin(r) * 4.4);
    }
    b.att('TAG', 'Pilot light tag', '', 0, -4.8, 2.3, 'center', 'top');
    out.push(b.build('PID_INST_PILOT_LIGHT', 'Pilot light', CAT, { kind: 'instrument', ports: ports([-2.5, 0], [2.5, 0]), tagPrefix: 'YL' }));
  }
  // Orifice plate
  {
    const b = new SB();
    b.line(-0.5, -2.6, -0.5, 2.6).line(0.5, -2.6, 0.5, 2.6);
    tagAbove(b, 3.4);
    out.push(b.build('PID_INST_ORIFICE', 'Orifice plate (flow element)', CAT, flowEl(0.5)));
  }
  // Venturi tube
  {
    const b = new SB();
    b.line(-3, -2, -3, 2).line(3, -2, 3, 2);
    b.pl([[-3, 2], [-1, 0.9], [1, 0.9], [3, 2]]);
    b.pl([[-3, -2], [-1, -0.9], [1, -0.9], [3, -2]]);
    tagAbove(b, 2.8);
    out.push(b.build('PID_INST_VENTURI', 'Venturi tube / flow nozzle', CAT, flowEl(3)));
  }
  const meterBody = (b: SB, half = 2.5, h = 2.2) => {
    b.line(-half, -h, -half, h).line(half, -h, half, h);
    b.line(-half, h, half, h).line(-half, -h, half, -h);
  };
  // Magnetic flowmeter
  {
    const b = new SB();
    meterBody(b);
    b.text(0, 0, 'M', 2.2, 'center', 'middle');
    tagAbove(b, 3.0);
    out.push(b.build('PID_INST_MAGNETIC', 'Magnetic flowmeter', CAT, flowEl(2.5)));
  }
  // Vortex shedding
  {
    const b = new SB();
    meterBody(b);
    b.fill([[-1.4, 0], [-0.3, 1.1], [-0.3, -1.1]]);
    b.arc(0.9, 0.7, 0.55, 90, 360);
    b.arc(1.5, -0.7, 0.55, 0, 270);
    tagAbove(b, 3.0);
    out.push(b.build('PID_INST_VORTEX', 'Vortex shedding flowmeter', CAT, flowEl(2.5)));
  }
  // Turbine
  {
    const b = new SB();
    meterBody(b);
    b.pl([[-0.9, 1.8], [0.9, 1.8], [-0.9, -1.8], [0.9, -1.8]], true);
    b.line(-1.8, 0, 1.8, 0);
    tagAbove(b, 3.0);
    out.push(b.build('PID_INST_TURBINE', 'Turbine flowmeter', CAT, flowEl(2.5)));
  }
  // Coriolis
  {
    const b = new SB();
    b.line(-3, -1.2, -3, 1.2).line(3, -1.2, 3, 1.2);
    b.line(-3, 0, -2, 0).line(2, 0, 3, 0);
    b.line(-2, 0, -2, 2).arc(0, 2, 2, 0, 180).line(2, 2, 2, 0);
    b.line(-1.2, 0, -1.2, 2).arc(0, 2, 1.2, 0, 180).line(1.2, 2, 1.2, 0);
    b.line(-2, 0, -1.2, 0).line(1.2, 0, 2, 0);
    b.att('TAG', 'Instrument tag', '', 0, 4.6, 2.5, 'center', 'bottom');
    out.push(b.build('PID_INST_CORIOLIS', 'Coriolis mass flowmeter', CAT, flowEl(3)));
  }
  // Variable-area (rotameter): narrow inlet on the left (vertical in service)
  {
    const b = new SB();
    b.pl([[-4, -1], [-4, 1], [4, 1.9], [4, -1.9]], true);
    b.fill([[-1.9, 0], [-0.7, 0.75], [-0.7, -0.75]]);
    b.att('TAG', 'Instrument tag', '', 0, 2.6, 2.5, 'center', 'bottom');
    out.push(b.build('PID_INST_ROTAMETER', 'Variable-area flowmeter (rotameter), inlet left', CAT, flowEl(4, 'FI')));
  }
  // Ultrasonic
  {
    const b = new SB();
    meterBody(b);
    b.fillRect(-1.7, 1.2, -0.9, 2.0);
    b.fillRect(0.9, -2.0, 1.7, -1.2);
    b.dash(-1.0, 1.1, 1.0, -1.1, 0.5, 0.35);
    tagAbove(b, 3.0);
    out.push(b.build('PID_INST_ULTRASONIC', 'Ultrasonic flowmeter', CAT, flowEl(2.5)));
  }
  // Thermowell (crosses the pipe)
  {
    const b = new SB();
    b.line(-0.6, 2.6, -0.6, -1.2);
    b.arc(0, -1.2, 0.6, 180, 360);
    b.line(0.6, -1.2, 0.6, 2.6);
    b.line(-1.3, 2.6, 1.3, 2.6);
    b.att('TAG', 'Thermowell tag', '', 1.6, 1.6, 2.3, 'left', 'middle');
    out.push(b.build('PID_INST_THERMOWELL', 'Thermowell', CAT, { kind: 'instrument', ports: ports([0, 2.6]), tagPrefix: 'TW' }));
  }
  // Pressure gauge (connection at the bottom of the stem)
  {
    const b = new SB();
    b.line(0, 0, 0, 2.5);
    b.circle(0, 4.5, 2);
    b.line(0, 4.5, 1.15, 5.65);
    b.fillCircle(0, 4.5, 0.3);
    b.att('TAG', 'Gauge tag', '', 2.6, 4.5, 2.3, 'left', 'middle');
    out.push(b.build('PID_INST_PRESSURE_GAUGE', 'Pressure gauge', CAT, { kind: 'instrument', ports: ports([0, 0]), tagPrefix: 'PI' }));
  }
  // Level gauge glass
  {
    const b = new SB();
    b.rect(-0.8, -5, 0.8, 5);
    b.line(-0.8, 4, -3, 4).line(-0.8, -4, -3, -4);
    for (let y = -2; y <= 2; y += 1) b.line(-0.8, y, -0.2, y);
    b.att('TAG', 'Gauge tag', '', 1.5, 0, 2.3, 'left', 'middle');
    out.push(b.build('PID_INST_LEVEL_GAUGE', 'Level gauge (gauge glass)', CAT, { kind: 'instrument', ports: ports([-3, 4], [-3, -4]), tagPrefix: 'LG' }));
  }
  // Displacer level switch (external chamber)
  {
    const b = new SB();
    b.rect(-1.6, -5, 1.6, 5);
    b.line(0, 5, 0, 0.8);
    b.fillRect(-0.5, -3.2, 0.5, 0.8);
    b.line(-1.6, 4, -4, 4).line(-1.6, -4, -4, -4);
    b.att('TAG', 'Switch tag', '', 2.2, 0, 2.3, 'left', 'middle');
    out.push(b.build('PID_INST_LEVEL_SWITCH', 'Displacer level switch (external chamber)', CAT, { kind: 'instrument', ports: ports([-4, 4], [-4, -4]), tagPrefix: 'LS' }));
  }
  // Analyzer with sample probe
  {
    const b = new SB();
    b.rect(-6, -3.5, 6, 3.5);
    b.line(0, -3.5, 0, -6.5);
    b.fill([[0, -6.5], [-0.6, -5.3], [0.6, -5.3]]);
    funcLoop(b, 'AT');
    out.push(b.build('PID_INST_ANALYZER', 'Analyzer (with sample probe)', CAT, { kind: 'instrument', ports: ports([0, -6.5]), tagPrefix: 'AT' }));
  }
  // Purge / flushing device
  {
    const b = new SB();
    b.rect(-2, -2, 2, 2);
    b.text(0, 0, 'P', 2.2, 'center', 'middle');
    out.push(b.build('PID_INST_PURGE', 'Purge or flushing device', CAT, { kind: 'instrument', ports: ports([-2, 0], [2, 0]) }));
  }
  // Instrument air supply
  {
    const b = new SB();
    b.line(-6, 0, -1.6, 0);
    b.fill([[0, 0], [-1.6, 0.65], [-1.6, -0.65]]);
    b.att('SUPPLY', 'Supply (IA, AS, ES, NS)', 'IA', -6.6, 0, 2.3, 'right', 'middle');
    out.push(b.build('PID_INST_AIR_SUPPLY', 'Instrument air supply', CAT, { kind: 'instrument', ports: ports([0, 0], [-6, 0]) }));
  }
  return out;
}

export const ALIGN_ONLY_INST = ['PID_INST_THERMOWELL'];
export const DIRECTIONAL_INST = ['PID_INST_ROTAMETER'];

// re-export for tests
export type { P };
