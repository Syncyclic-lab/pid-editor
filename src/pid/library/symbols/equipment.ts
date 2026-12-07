// Equipment symbols. Plotted mm, base point at the equipment centre (agitator: mounting flange).
// Attributes: TAG (equipment number) + DESC (service description).

import type { BlockDef, PidKind, PidMeta } from '../../../core/types';
import { type P, SB, ports } from './builder';

const CAT = 'Equipment';

function tagDesc(b: SB, x: number, y: number, desc: string, inside = false) {
  if (inside) {
    b.att('TAG', 'Equipment number', '', x, y + 0.6, 3.0, 'center', 'baseline');
    b.att('DESC', 'Service description', desc, x, y - 0.6, 2.2, 'center', 'top');
  } else {
    b.att('TAG', 'Equipment number', '', x, y, 3.0, 'center', 'top');
    b.att('DESC', 'Service description', desc, x, y - 4.0, 2.2, 'center', 'top');
  }
}

const meta = (prefix: string, pts: P[], kind: PidKind = 'equipment', extra: Partial<PidMeta> = {}): PidMeta => ({ kind, ports: ports(...pts), tagPrefix: prefix, ...extra });

/** Pump feet below a circle of radius r. */
function feet(b: SB, r: number) {
  const a = (-50 * Math.PI) / 180;
  const x = r * Math.cos(a);
  const y = r * Math.sin(a);
  b.pl([[-x, y], [-x - 1.6, -r - 1.5], [x + 1.6, -r - 1.5], [x, y]]);
}

/** Tangential discharge nozzle at the top of a circle of radius r, pointing right. */
function tangential(b: SB, r: number, len = 6.5, w = 2) {
  const xi = Math.sqrt(r * r - (r - w) ** 2);
  b.pl([[0, r], [len, r], [len, r - w], [xi, r - w]]);
  return [len, r - w / 2] as P;
}

/** Vertical vessel shell with 2:1 elliptical heads. */
function vShell(b: SB, rx: number, hy: number, ry: number) {
  b.line(-rx, -hy, -rx, hy).line(rx, -hy, rx, hy);
  b.ellipse(0, hy, rx, ry, 0, 180);
  b.ellipse(0, -hy, rx, ry, 180, 360);
}

function skirt(b: SB, rx: number, hy: number, ry: number, depth: number) {
  const sx = rx * 0.8;
  const sy = -hy - ry * Math.sqrt(1 - 0.64);
  b.line(-sx, sy, -sx, sy - depth).line(sx, sy, sx, sy - depth);
  b.line(-sx - 1.5, sy - depth, sx + 1.5, sy - depth);
  return sy - depth;
}

export function equipmentSymbols(): BlockDef[] {
  const out: BlockDef[] = [];

  // ---------------------------------------------------------------- pumps
  {
    const b = new SB();
    b.circle(0, 0, 5);
    const d = tangential(b, 5);
    feet(b, 5);
    tagDesc(b, 0, -7.8, 'PUMP');
    out.push(b.build('PID_EQ_PUMP_CENTRIFUGAL', 'Centrifugal pump', CAT, meta('P', [[-5, 0], d], 'pump')));
  }
  {
    // Reciprocating (positive displacement) pump: cylinder, piston, rod, crank
    const b = new SB();
    b.rect(-7, -3, 1, 3);
    b.fillRect(-2.6, -2.5, -1.9, 2.5);
    b.line(-1.9, 0, 4.2, 0);
    b.circle(5.7, 0, 1.5);
    b.line(-5, 3, -5, 4.5).line(-5, -3, -5, -4.5);
    tagDesc(b, -1, -6.0, 'PD PUMP');
    out.push(b.build('PID_EQ_PUMP_PD', 'Positive displacement (reciprocating) pump', CAT, meta('P', [[-5, -4.5], [-5, 4.5]], 'pump')));
  }
  {
    const b = new SB();
    b.circle(0, 0, 5);
    b.circle(0, 1.75, 1.75).circle(0, -1.75, 1.75);
    feet(b, 5);
    tagDesc(b, 0, -7.8, 'GEAR PUMP');
    out.push(b.build('PID_EQ_PUMP_GEAR', 'Gear pump (rotary positive displacement)', CAT, meta('P', [[-5, 0], [5, 0]], 'pump')));
  }
  {
    const b = new SB();
    b.circle(0, 0, 5);
    b.sarc([0, -4], [0, 4], -1.6);
    b.line(1.6, 0, 5, 0);
    feet(b, 5);
    tagDesc(b, 0, -7.8, 'DIAPHRAGM PUMP');
    out.push(b.build('PID_EQ_PUMP_DIAPHRAGM', 'Diaphragm pump', CAT, meta('P', [[-5, 0], [0, 5]], 'pump')));
  }
  {
    // Vertical in-line pump with motor
    const b = new SB();
    b.circle(0, 0, 4);
    b.line(-6, 0, -4, 0).line(4, 0, 6, 0);
    b.line(0, 4, 0, 5);
    b.rect(-2.6, 5, 2.6, 10);
    b.text(0, 7.5, 'M', 2.5, 'center', 'middle');
    b.att('TAG', 'Equipment number', '', 3.4, 8.6, 3.0, 'left', 'baseline');
    b.att('DESC', 'Service description', 'IN-LINE PUMP', 3.4, 7.4, 2.2, 'left', 'top');
    out.push(b.build('PID_EQ_PUMP_INLINE', 'Vertical in-line pump', CAT, meta('P', [[-6, 0], [6, 0]], 'pump', { inline: true, gap: [-6, 6] })));
  }
  // ---------------------------------------------------------------- compressors / fans
  {
    const b = new SB();
    b.pl([[-6, -6], [-6, 6], [6, 3], [6, -3]], true);
    tagDesc(b, 0, -7.5, 'COMPRESSOR');
    out.push(b.build('PID_EQ_COMPRESSOR_CENTRIFUGAL', 'Centrifugal compressor', CAT, meta('C', [[-6, 0], [6, 0]])));
  }
  {
    const b = new SB();
    b.rect(-7, -4, 4, 4);
    b.fillRect(-1.6, -3.4, -0.6, 3.4);
    b.line(-0.6, 0, 7.4, 0);
    b.circle(8.9, 0, 1.5);
    b.line(-4, 4, -4, 5.5).line(-4, -4, -4, -5.5);
    tagDesc(b, 0, -7.0, 'RECIP. COMPRESSOR');
    out.push(b.build('PID_EQ_COMPRESSOR_RECIP', 'Reciprocating compressor', CAT, meta('C', [[-4, -5.5], [-4, 5.5]])));
  }
  {
    const b = new SB();
    b.circle(0, 0, 5);
    const d = tangential(b, 5);
    for (const a of [90, 210, 330]) {
      const r = (a * Math.PI) / 180;
      b.pl([[0, 0], [Math.cos(r - 0.35) * 3.8, Math.sin(r - 0.35) * 3.8], [Math.cos(r + 0.1) * 3.6, Math.sin(r + 0.1) * 3.6]], true);
    }
    feet(b, 5);
    tagDesc(b, 0, -7.8, 'BLOWER');
    out.push(b.build('PID_EQ_BLOWER', 'Blower / fan', CAT, meta('B', [[-5, 0], d])));
  }
  // ---------------------------------------------------------------- vessels & tanks
  {
    const b = new SB();
    vShell(b, 10, 15, 5);
    skirt(b, 10, 15, 5, 5);
    tagDesc(b, 0, 0, 'VESSEL', true);
    out.push(b.build('PID_EQ_VESSEL_VERTICAL', 'Vertical vessel, 2:1 elliptical heads', CAT, meta('V', [[0, 20], [0, -20], [-10, 10], [10, 10], [-10, -10], [10, -10]])));
  }
  const hDrum = (b: SB, bootX?: number) => {
    const L = 18;
    const r = 8;
    b.line(-L, r, L, r);
    if (bootX === undefined) b.line(-L, -r, L, -r);
    else b.line(-L, -r, bootX - 2.5, -r).line(bootX + 2.5, -r, L, -r);
    b.ellipse(L, 0, 4, r, 270, 450);
    b.ellipse(-L, 0, 4, r, 90, 270);
    const saddle = (x: number) => b.pl([[x - 2, -r], [x - 3, -r - 3], [x + 3, -r - 3], [x + 2, -r]]);
    if (bootX === undefined) {
      saddle(-11);
      saddle(11);
    } else {
      saddle(-11);
      saddle(1);
      b.line(bootX - 2.5, -r, bootX - 2.5, -r - 6).line(bootX + 2.5, -r, bootX + 2.5, -r - 6);
      b.ellipse(bootX, -r - 6, 2.5, 1.25, 180, 360);
    }
  };
  {
    const b = new SB();
    hDrum(b);
    tagDesc(b, 0, 0, 'DRUM', true);
    out.push(b.build('PID_EQ_DRUM_HORIZONTAL', 'Horizontal drum, 2:1 elliptical heads', CAT, meta('D', [[0, 8], [0, -8], [-22, 0], [22, 0], [-10, 8], [10, 8]])));
  }
  {
    const b = new SB();
    hDrum(b, 11);
    tagDesc(b, -2, 0, 'DRUM', true);
    out.push(b.build('PID_EQ_DRUM_BOOT', 'Horizontal drum with boot', CAT, meta('D', [[0, 8], [-22, 0], [22, 0], [11, -15.25], [-10, 8]])));
  }
  {
    const b = new SB();
    b.pl([[-20, 13], [-20, -13], [20, -13], [20, 13]], true);
    b.pl([[-20, 13], [0, 16.5], [20, 13]]);
    tagDesc(b, 0, 0, 'TANK', true);
    out.push(b.build('PID_EQ_TANK_CONE_ROOF', 'Cone-roof storage tank', CAT, meta('TK', [[-20, -10], [20, -10], [0, 16.5], [-20, 10], [0, -13]])));
  }
  {
    const b = new SB();
    b.pl([[-20, 13], [-20, -13], [20, -13], [20, 13]]);
    b.line(-21.2, 13, -20, 13).line(20, 13, 21.2, 13);
    b.dash(-19.5, 9, 19.5, 9, 2, 1.2);
    tagDesc(b, 0, -2, 'OPEN TANK', true);
    out.push(b.build('PID_EQ_TANK_OPEN', 'Open-top tank', CAT, meta('TK', [[-20, -10], [20, -10], [0, 13], [0, -13]])));
  }
  {
    const b = new SB();
    b.pl([[-20, 13], [-20, -13], [20, -13], [20, 13]]);
    b.line(-21.2, 13, -20, 13).line(20, 13, 21.2, 13);
    b.pl([[-19.4, 7.5], [-19.4, 6.3], [0, 5.2], [19.4, 6.3], [19.4, 7.5]]);
    b.line(-19.4, 7.5, 19.4, 7.5);
    b.line(-19.4, 7.5, -20, 8.6).line(19.4, 7.5, 20, 8.6);
    tagDesc(b, 0, -3, 'FLOATING ROOF TANK', true);
    out.push(b.build('PID_EQ_TANK_FLOATING_ROOF', 'Floating-roof storage tank', CAT, meta('TK', [[-20, -10], [20, -10], [0, -13]])));
  }
  // ---------------------------------------------------------------- columns
  {
    const b = new SB();
    const rx = 8;
    const hy = 30;
    vShell(b, rx, hy, 4);
    for (let i = 0; i <= 10; i++) {
      const y = -25 + i * 5;
      if (i % 2) {
        b.line(-rx + 4, y, rx, y).line(-rx + 4, y, -rx + 4, y - 1.6);
      } else {
        b.line(-rx, y, rx - 4, y).line(rx - 4, y, rx - 4, y - 1.6);
      }
    }
    const bot = skirt(b, rx, hy, 4, 5);
    tagDesc(b, 0, bot - 1.5, 'COLUMN');
    out.push(b.build('PID_EQ_COLUMN_TRAYED', 'Trayed column (distillation tower)', CAT, meta('T', [[0, 34], [0, -34], [-8, 20], [8, 10], [-8, -20], [8, -27]])));
  }
  {
    const b = new SB();
    const rx = 8;
    const hy = 30;
    vShell(b, rx, hy, 4);
    for (const [y0, y1] of [[-20, -4], [4, 20]]) {
      b.line(-rx, y0, rx, y0).line(-rx, y1, rx, y1);
      b.line(-rx, y0, rx, y1).line(-rx, y1, rx, y0);
      // liquid distributor above the bed
      b.line(-5.5, y1 + 2.2, 5.5, y1 + 2.2);
      for (const x of [-4, -1.3, 1.3, 4]) b.line(x, y1 + 2.2, x, y1 + 1.4);
    }
    const bot = skirt(b, rx, hy, 4, 5);
    tagDesc(b, 0, bot - 1.5, 'PACKED COLUMN');
    out.push(b.build('PID_EQ_COLUMN_PACKED', 'Packed column', CAT, meta('T', [[0, 34], [0, -34], [-8, 24], [8, 0], [-8, -24]])));
  }
  // ---------------------------------------------------------------- heat exchangers
  {
    const b = new SB();
    b.rect(-19, -5, -15, 5);
    b.line(-19, 0, -15, 0);
    b.line(-15, 5, 13, 5).line(-15, -5, 13, -5);
    b.arc(13, 0, 5, -90, 90);
    b.pl([[-15, 2.4], [10, 2.4]]);
    b.arc(10, 0, 2.4, -90, 90);
    b.pl([[10, -2.4], [-15, -2.4]]);
    tagDesc(b, 0, -7, 'EXCHANGER');
    out.push(b.build('PID_EQ_HX_SHELL_TUBE', 'Shell and tube heat exchanger (U-tube)', CAT, meta('E', [[-17, 5], [-17, -5], [-8, 5], [8, -5]])));
  }
  {
    const b = new SB();
    b.rect(-22, -4, -18, 4);
    b.line(-22, 0, -18, 0);
    b.line(-18, 4, -12, 4);
    b.line(-12, 4, -7, 10);
    b.line(-7, 10, 14, 10);
    b.line(-18, -4, 14, -4);
    b.ellipse(14, 3, 3, 7, 270, 450);
    b.pl([[-18, 2], [6, 2]]);
    b.arc(6, 0, 2, -90, 90);
    b.pl([[6, -2], [-18, -2]]);
    b.line(10, -4, 10, 4.5);
    tagDesc(b, 0, -6, 'REBOILER');
    out.push(b.build('PID_EQ_REBOILER_KETTLE', 'Kettle reboiler', CAT, meta('E', [[-20, 4], [-20, -4], [0, -4], [3, 10], [13, -4]])));
  }
  {
    const b = new SB();
    b.rect(-5, -10, 5, 10);
    b.rect(-6, -10.6, -5, 10.6);
    b.rect(5, -10.6, 6, 10.6);
    for (const x of [-3, -1.5, 0, 1.5, 3]) b.line(x, -8.5, x, 8.5);
    tagDesc(b, 0, -12, 'PLATE EXCHANGER');
    out.push(b.build('PID_EQ_HX_PLATE', 'Plate heat exchanger', CAT, meta('E', [[-6, 8], [-6, -8], [6, 8], [6, -8]])));
  }
  {
    const b = new SB();
    b.line(-14, 5, 8, 5).line(-14, -5, 8, -5);
    b.arc(8, 0, 5, -90, 90);
    b.line(-14, -5, -14, 5);
    b.line(-17, 2.2, 8, 2.2);
    b.arc(8, 0, 2.2, -90, 90);
    b.line(8, -2.2, -17, -2.2);
    b.line(-11, 5, -11, 7).line(-11, -5, -11, -7);
    tagDesc(b, -3, -8, 'DOUBLE PIPE EXCH.');
    out.push(b.build('PID_EQ_HX_DOUBLE_PIPE', 'Double-pipe (hairpin) heat exchanger', CAT, meta('E', [[-17, 2.2], [-17, -2.2], [-11, 7], [-11, -7]])));
  }
  {
    const b = new SB();
    b.rect(-15, 0, 15, 6);
    b.line(-15, 2, 15, 2).line(-15, 4, 15, 4);
    b.rect(-17, -0.5, -15, 6.5);
    b.rect(15, -0.5, 17, 6.5);
    b.pl([[-7, -3.4], [-7, -1.6], [7, -3.4], [7, -1.6]], true);
    b.line(0, -2.5, 0, -5);
    b.circle(0, -7, 2);
    b.text(0, -7, 'M', 2.0, 'center', 'middle');
    tagDesc(b, 0, -10, 'AIR COOLER');
    out.push(b.build('PID_EQ_AIR_COOLER', 'Air-cooled heat exchanger (fin-fan)', CAT, meta('AC', [[-17, 3], [17, 3]])));
  }
  // ---------------------------------------------------------------- fired / cooling / misc
  {
    const b = new SB();
    b.rect(-12, -14, 12, 8);
    b.pl([[-12, 8], [-5, 14], [5, 14], [12, 8]]);
    b.line(-2.5, 14, -2.5, 26).line(2.5, 14, 2.5, 26);
    b.pl([[-14, 4], [-9, 4], [-9, -8], [-5, -8], [-5, 4], [-1, 4], [-1, -8], [3, -8], [3, 4], [7, 4], [7, -8], [14, -8]]);
    for (const x of [-6, 0, 6]) b.pl([[x - 1.2, -14], [x - 0.5, -11.6], [x, -12.6], [x + 0.5, -11.2], [x + 1.2, -14]]);
    tagDesc(b, 0, -16.5, 'FIRED HEATER');
    out.push(b.build('PID_EQ_FIRED_HEATER', 'Fired heater (box furnace)', CAT, meta('H', [[-14, 4], [14, -8], [0, 26]])));
  }
  {
    const b = new SB();
    b.pl([[-14, -12], [14, -12], [11, 10], [-11, 10]], true);
    b.rect(-6, 10, 6, 13.5);
    b.pl([[-5, 11.2], [-5, 12.4], [5, 11.2], [5, 12.4]], true);
    for (const x of [-11, -5.5, 0, 5.5]) {
      b.line(x, -4, x + 5.5, 4).line(x + 5.5, -4, x, 4);
    }
    b.line(-11, -4, 11, -4).line(-11, 4, 11, 4);
    b.line(-10, 6.5, 10, 6.5);
    for (const x of [-7, -3.5, 0, 3.5, 7]) b.line(x, 6.5, x, 5.4);
    b.pl([[-15.5, -10], [-15.5, -14], [15.5, -14], [15.5, -10]]);
    tagDesc(b, 0, -16, 'COOLING TOWER');
    out.push(b.build('PID_EQ_COOLING_TOWER', 'Cooling tower (mechanical draft)', CAT, meta('CT', [[-10.5, 6.5], [15.5, -12]])));
  }
  {
    // Agitator: base point at the mounting flange (top head of the vessel)
    const b = new SB();
    b.line(-2.5, 0, 2.5, 0);
    b.line(0, 0, 0, 2);
    b.rect(-2.6, 2, 2.6, 7.2);
    b.text(0, 4.6, 'M', 2.5, 'center', 'middle');
    b.line(0, 0, 0, -20);
    b.fill([[-5, -19.2], [-0.4, -19.2], [-0.4, -20.8], [-5, -20.8]]);
    b.fill([[0.4, -19.2], [5, -19.2], [5, -20.8], [0.4, -20.8]]);
    b.att('TAG', 'Equipment number', '', 3.6, 5.2, 3.0, 'left', 'baseline');
    b.att('DESC', 'Service description', 'AGITATOR', 3.6, 4.0, 2.2, 'left', 'top');
    out.push(b.build('PID_EQ_AGITATOR', 'Agitator / mixer (base point at mounting flange)', CAT, meta('AG', [[0, 0]])));
  }
  {
    const b = new SB();
    b.circle(0, 0, 4);
    b.text(0, 0, 'M', 3.5, 'center', 'middle');
    b.line(4, 0, 6, 0);
    tagDesc(b, 0, -5.5, 'MOTOR');
    out.push(b.build('PID_EQ_MOTOR', 'Electric motor', CAT, meta('PM', [[6, 0]])));
  }
  {
    const b = new SB();
    b.pl([[-6, -3], [-6, 3], [6, 6], [6, -6]], true);
    b.line(6, 0, 9, 0);
    b.text(0, 0, 'ST', 2.5, 'center', 'middle');
    tagDesc(b, 0, -7.5, 'STEAM TURBINE');
    out.push(b.build('PID_EQ_STEAM_TURBINE', 'Steam turbine driver', CAT, meta('KT', [[-6, 0], [0, -4.5], [9, 0]])));
  }
  {
    const b = new SB();
    b.pl([[-6, 0], [-6, 8], [6, 8], [6, 0]]);
    b.pl([[-6, 0], [-1.2, -14], [1.2, -14], [6, 0]]);
    b.line(-1.2, -14, -1.2, -16).line(1.2, -14, 1.2, -16);
    b.line(-2, 11, -2, 3.5).line(2, 11, 2, 3.5);
    b.line(-9, 7.4, -6, 7.4).line(-9, 4.4, -6, 4.4);
    tagDesc(b, 0, -17.5, 'CYCLONE');
    out.push(b.build('PID_EQ_CYCLONE', 'Cyclone separator', CAT, meta('S', [[-9, 5.9], [0, 11], [0, -16]])));
  }
  {
    const b = new SB();
    b.rect(-10, 0, 10, 20);
    b.pl([[-10, 0], [-2, -8], [2, -8], [10, 0]]);
    b.line(-2, -8, -2, -10).line(2, -8, 2, -10);
    b.line(-10, 17, 10, 17);
    for (const x of [-6, -2, 2, 6]) {
      b.line(x - 1, 17, x - 1, 4.5).arc(x, 4.5, 1, 180, 360).line(x + 1, 4.5, x + 1, 17);
    }
    tagDesc(b, 0, -11.5, 'BAG FILTER');
    out.push(b.build('PID_EQ_BAG_FILTER', 'Bag filter (baghouse)', CAT, meta('F', [[-10, 6], [10, 18.5], [0, -10]])));
  }
  {
    // body: suction chamber, converging section, throat, diffuser; motive nozzle inside
    const b = new SB();
    b.line(-9, -2.2, -9, 2.2).line(9, -2.8, 9, 2.8);
    b.pl([[-9, 2.2], [-3, 2.2], [0, 0.8], [2, 0.8], [9, 2.8]]);
    b.pl([[-9, -2.2], [-5.2, -2.2], [-5.2, -6]]);
    b.pl([[-3.2, -6], [-3.2, -2.2], [-3, -2.2], [0, -0.8], [2, -0.8], [9, -2.8]]);
    b.line(-6.2, -6, -2.2, -6);
    b.pl([[-9, 0.9], [-4.5, 0.9], [-2.4, 0.3]]);
    b.pl([[-9, -0.9], [-4.5, -0.9], [-2.4, -0.3]]);
    b.att('TAG', 'Equipment number', '', 0, 3.4, 3.0, 'center', 'bottom');
    b.att('DESC', 'Service description', 'EJECTOR', 0, -7.0, 2.2, 'center', 'top');
    out.push(b.build('PID_EQ_EJECTOR', 'Ejector / eductor (motive left, suction below)', CAT, meta('EJ', [[-9, 0], [-4.2, -6], [9, 0]])));
  }
  {
    const b = new SB();
    b.line(-6, 2.5, 6, 2.5).line(-6, -2.5, 6, -2.5);
    b.arc(6, 0, 2.5, -90, 90).arc(-6, 0, 2.5, 90, 270);
    for (const x of [-3, 0, 3]) b.dash(x, -2.5, x, 2.5, 0.8, 0.5);
    b.att('TAG', 'Equipment number', '', 0, 3.3, 3.0, 'center', 'bottom');
    out.push(b.build('PID_EQ_SILENCER', 'Silencer', CAT, meta('SL', [[-8.5, 0], [8.5, 0]], 'equipment', { inline: true, gap: [-8.5, 8.5] })));
  }
  {
    const b = new SB();
    b.pl([[-10, 12], [-10, 0], [-2, -10], [2, -10], [10, 0], [10, 12]], true);
    b.line(-2, -10, -2, -12).line(2, -10, 2, -12);
    tagDesc(b, 0, 4.5, 'HOPPER', true);
    out.push(b.build('PID_EQ_HOPPER', 'Hopper / bin', CAT, meta('HP', [[0, 12], [0, -12]])));
  }
  {
    const b = new SB();
    b.circle(-15, 0, 2).circle(15, 0, 2);
    b.line(-15, 2, 15, 2).line(-15, -2, 15, -2);
    for (const x of [-7.5, 0, 7.5]) b.circle(x, -2.7, 0.6);
    tagDesc(b, 0, -4.5, 'CONVEYOR');
    out.push(b.build('PID_EQ_CONVEYOR', 'Belt conveyor', CAT, meta('CNV', [[-17, 0], [17, 0]])));
  }
  return out;
}
