// Valve symbols (ANSI/ISA-5.1 / ISO 10628 appearance). Plotted mm, pipe along local X.
// Body: two triangles tip-to-tip, 6 mm long x 3.5 mm high, base point at the centre.

import type { BlockDef } from '../../../core/types';
import { type P, SB, arcPts, ports } from './builder';

const CAT = 'Valves';
const W = 3; // half length
const H = 1.75; // half height
const TAG_H = 2.5;

function body(b: SB) {
  b.pl([[-W, -H], [-W, H], [W, -H], [W, H]], true);
}

/** Valve tag above the symbol (bottom of text at y). */
function tag(b: SB, y: number, x = 0, align: 'center' | 'left' = 'center') {
  b.att('TAG', 'Valve tag', '', x, y, TAG_H, align, 'bottom');
}

/** Truncated bow-tie halves meeting a centre circle of radius r. */
function halves(b: SB, r: number) {
  const L = Math.hypot(W, H);
  const ux = (W / L) * r;
  const uy = (H / L) * r;
  b.pl([[-ux, uy], [-W, H], [-W, -H], [-ux, -uy]]);
  b.pl([[ux, uy], [W, H], [W, -H], [ux, -uy]]);
  return { ux, uy };
}

/** Diaphragm actuator on a stem: stem from y0 to ys, flat plate and dome of radius r. */
function diaphragm(b: SB, y0: number, ys: number, r = 2.5) {
  b.line(0, y0, 0, ys);
  b.line(-r, ys, r, ys);
  b.arc(0, ys, r, 0, 180);
  return ys + r;
}

const inlineMeta = (prefix: string, half = W) => ({
  kind: 'valve' as const,
  ports: ports([-half, 0], [half, 0]),
  inline: true,
  gap: [-half, half] as [number, number],
  tagPrefix: prefix,
});

export function valveSymbols(): BlockDef[] {
  const out: BlockDef[] = [];

  // Gate
  {
    const b = new SB();
    body(b);
    tag(b, H + 0.8);
    out.push(b.build('PID_VALVE_GATE', 'Gate valve', CAT, inlineMeta('HV')));
  }
  // Globe: solid dot at the centre
  {
    const b = new SB();
    body(b);
    b.fillCircle(0, 0, 0.85);
    tag(b, H + 0.8);
    out.push(b.build('PID_VALVE_GLOBE', 'Globe valve', CAT, inlineMeta('HV')));
  }
  // Ball: open circle between the triangles
  {
    const b = new SB();
    halves(b, 1.2);
    b.circle(0, 0, 1.2);
    tag(b, H + 0.8);
    out.push(b.build('PID_VALVE_BALL', 'Ball valve', CAT, inlineMeta('HV')));
  }
  // Butterfly: end faces, disc on stem
  {
    const b = new SB();
    const w = 2;
    b.line(-w, -2, -w, 2).line(w, -2, w, 2);
    b.line(-w, 0, w, 0);
    b.line(-1.1, -1.7, 1.1, 1.7);
    b.fillCircle(0, 0, 0.55);
    tag(b, 2.8);
    out.push(b.build('PID_VALVE_BUTTERFLY', 'Butterfly valve', CAT, inlineMeta('HV', w)));
  }
  // Swing check: downstream triangle solid (flow left -> right)
  {
    const b = new SB();
    body(b);
    b.fill([[0, 0], [W, -H], [W, H]], false);
    tag(b, H + 0.8);
    out.push(b.build('PID_VALVE_CHECK', 'Check valve (swing), flow left to right', CAT, inlineMeta('CK')));
  }
  // Lift / ball check: ball between triangles, downstream half solid
  {
    const b = new SB();
    const r = 1.2;
    const { ux, uy } = halves(b, r);
    const a = (Math.atan2(uy, ux) * 180) / Math.PI;
    const inner = arcPts(0, 0, r, -a, a, 8);
    b.fill([[W, H], [W, -H], ...inner], false);
    b.circle(0, 0, r);
    tag(b, H + 0.8);
    out.push(b.build('PID_VALVE_CHECK_LIFT', 'Lift / ball check valve, flow left to right', CAT, inlineMeta('CK')));
  }
  // Plug: solid plug at the centre
  {
    const b = new SB();
    body(b);
    b.fillRect(-0.5, -1.15, 0.5, 1.15);
    tag(b, H + 0.8);
    out.push(b.build('PID_VALVE_PLUG', 'Plug valve', CAT, inlineMeta('HV')));
  }
  // Needle: needle (solid wedge) entering from above
  {
    const b = new SB();
    body(b);
    b.line(0, 2.6, 0, 3.4).line(-1, 3.4, 1, 3.4);
    b.fill([[-0.75, 2.6], [0.75, 2.6], [0, 0.15]]);
    tag(b, 4.0);
    out.push(b.build('PID_VALVE_NEEDLE', 'Needle valve', CAT, inlineMeta('HV')));
  }
  // Diaphragm: dome over the body
  {
    const b = new SB();
    body(b);
    b.sarc([-W, H], [W, H], 1.3);
    tag(b, H + 1.9);
    out.push(b.build('PID_VALVE_DIAPHRAGM', 'Diaphragm valve', CAT, inlineMeta('HV')));
  }
  // Pinch: end faces with pinched sleeve
  {
    const b = new SB();
    b.line(-W, -H, -W, H).line(W, -H, W, H);
    b.sarc([-W, H], [W, H], -1.25);
    b.sarc([-W, -H], [W, -H], 1.25);
    tag(b, H + 0.8);
    out.push(b.build('PID_VALVE_PINCH', 'Pinch valve', CAT, inlineMeta('HV')));
  }
  // Knife gate: blade through the body
  {
    const b = new SB();
    body(b);
    b.fillRect(-0.3, -2.4, 0.3, 2.6);
    b.line(-1, 2.6, 1, 2.6);
    tag(b, 3.3);
    out.push(b.build('PID_VALVE_KNIFE_GATE', 'Knife gate valve', CAT, inlineMeta('HV')));
  }
  // Angle valve: inlet from the left, outlet down
  {
    const b = new SB();
    b.pl([[-W, -H], [-W, H], [0, 0]], true);
    b.pl([[-H, -W], [H, -W], [0, 0]], true);
    tag(b, H + 0.8, -1.5);
    out.push(b.build('PID_VALVE_ANGLE', 'Angle valve', CAT, { kind: 'valve', ports: ports([-W, 0], [0, -W]), tagPrefix: 'HV' }));
  }
  // 3-way
  {
    const b = new SB();
    b.pl([[-W, -H], [-W, H], [0, 0]], true);
    b.pl([[W, -H], [W, H], [0, 0]], true);
    b.pl([[-H, -W], [H, -W], [0, 0]], true);
    tag(b, H + 0.8);
    out.push(b.build('PID_VALVE_3WAY', 'Three-way valve', CAT, { ...inlineMeta('HV'), ports: ports([-W, 0], [W, 0], [0, -W]) }));
  }
  // 4-way
  {
    const b = new SB();
    b.pl([[-W, -H], [-W, H], [0, 0]], true);
    b.pl([[W, -H], [W, H], [0, 0]], true);
    b.pl([[-H, -W], [H, -W], [0, 0]], true);
    b.pl([[-H, W], [H, W], [0, 0]], true);
    tag(b, 1.6, 2.4, 'left');
    out.push(b.build('PID_VALVE_4WAY', 'Four-way valve', CAT, { ...inlineMeta('HV'), ports: ports([-W, 0], [W, 0], [0, -W], [0, W]) }));
  }
  // Pressure relief / safety valve: inlet from below, outlet to the right, spring bonnet
  {
    const b = new SB();
    b.pl([[-H, -W], [H, -W], [0, 0]], true);
    b.pl([[W, -H], [W, H], [0, 0]], true);
    b.line(0, 0, 0, 1.0);
    const zz: P[] = [[0, 1.0]];
    for (let i = 0; i < 6; i++) zz.push([i % 2 ? 1.0 : -1.0, 1.4 + i * 0.65]);
    zz.push([0, 1.4 + 6 * 0.65 - 0.25]);
    b.pl(zz);
    const top = 1.4 + 6 * 0.65 - 0.25;
    b.line(-1.3, top, 1.3, top);
    b.att('TAG', 'Valve tag', '', 1.9, 3.2, TAG_H, 'left', 'middle');
    out.push(b.build('PID_VALVE_PSV', 'Pressure relief / safety valve (PSV)', CAT, { kind: 'valve', ports: ports([0, -W], [W, 0]), tagPrefix: 'PSV' }));
  }
  // Self-contained pressure regulator (downstream sensing)
  for (const up of [false, true]) {
    const b = new SB();
    body(b);
    const ys = 3.2;
    const top = diaphragm(b, 0, ys, 2.2);
    const sx = up ? -5.2 : 5.2;
    b.pl([[up ? -2.2 : 2.2, ys], [sx, ys], [sx, 0]]);
    tag(b, top + 0.7);
    out.push(
      b.build(
        up ? 'PID_VALVE_BPR' : 'PID_VALVE_REGULATOR',
        up ? 'Back-pressure regulator (upstream sensing)' : 'Self-contained pressure regulator (downstream sensing)',
        CAT,
        inlineMeta('PCV'),
      ),
    );
  }
  // Control valve: globe body + diaphragm actuator
  {
    const b = new SB();
    body(b);
    const top = diaphragm(b, 0, 3.6);
    tag(b, top + 0.7);
    out.push(b.build('PID_VALVE_CONTROL', 'Control valve (diaphragm actuated)', CAT, inlineMeta('CV')));
  }
  // Control valve with positioner
  {
    const b = new SB();
    body(b);
    const top = diaphragm(b, 0, 3.6);
    b.rect(-0.8, 1.3, 0.8, 2.7);
    b.line(0.8, 2.0, 2.4, 2.0);
    b.text(3.0, 2.0, 'P', 1.6, 'left', 'middle');
    tag(b, top + 0.7);
    out.push(b.build('PID_VALVE_CONTROL_POS', 'Control valve with positioner', CAT, inlineMeta('CV')));
  }
  // Butterfly control valve
  {
    const b = new SB();
    const w = 2;
    b.line(-w, -2, -w, 2).line(w, -2, w, 2);
    b.line(-w, 0, w, 0);
    b.line(-1.1, -1.7, 1.1, 1.7);
    b.fillCircle(0, 0, 0.55);
    const top = diaphragm(b, 0.55, 3.8);
    tag(b, top + 0.7);
    out.push(b.build('PID_VALVE_BUTTERFLY_CONTROL', 'Butterfly control valve', CAT, inlineMeta('CV', w)));
  }
  // Motor-operated valve
  {
    const b = new SB();
    body(b);
    b.line(0, 0, 0, 3.0);
    b.circle(0, 4.8, 1.8);
    b.text(0, 4.8, 'M', 1.8, 'center', 'middle');
    tag(b, 7.3);
    out.push(b.build('PID_VALVE_MOV', 'Motor-operated valve (MOV)', CAT, inlineMeta('MOV')));
  }
  // Solenoid valve
  {
    const b = new SB();
    body(b);
    b.line(0, 0, 0, 3.0);
    b.rect(-1.7, 3.0, 1.7, 6.2);
    b.text(0, 4.6, 'S', 2.0, 'center', 'middle');
    tag(b, 7.0);
    out.push(b.build('PID_VALVE_SOLENOID', 'Solenoid valve', CAT, inlineMeta('XV')));
  }
  // Normally-closed hand valve: solid body
  {
    const b = new SB();
    b.fill([[-W, -H], [-W, H], [0, 0]]);
    b.fill([[W, -H], [W, H], [0, 0]]);
    b.text(0, -H - 0.7, 'NC', 1.8, 'center', 'top');
    tag(b, H + 0.8);
    out.push(b.build('PID_VALVE_HAND_NC', 'Hand valve, normally closed', CAT, inlineMeta('HV')));
  }
  // Pressure / vacuum breather valve (conservation vent)
  {
    const b = new SB();
    b.line(0, -4.5, 0, -2.2);
    b.rect(-2.6, -2.2, 2.6, 2.2);
    b.fill([[-1.9, -1.0], [-0.3, -1.0], [-1.1, 1.2]]);
    b.fill([[0.3, 1.0], [1.9, 1.0], [1.1, -1.2]]);
    b.pl([[-3.4, 2.2], [-3.4, 3.4], [3.4, 3.4], [3.4, 2.2]]);
    b.att('TAG', 'Valve tag', '', 4.2, 0, TAG_H, 'left', 'middle');
    out.push(b.build('PID_VALVE_BREATHER', 'Pressure / vacuum breather valve (conservation vent)', CAT, { kind: 'valve', ports: ports([0, -4.5]), tagPrefix: 'PVRV' }));
  }
  // Rupture disk: disc domed in the burst direction (left to right) between two holder flanges
  {
    const b = new SB();
    b.line(-1.2, -2.6, -1.2, 2.6).line(1.2, -2.6, 1.2, 2.6);
    b.sarc([-0.5, -2.0], [-0.5, 2.0], -1.2);
    tag(b, 3.4);
    out.push(
      b.build('PID_VALVE_RUPTURE_DISK', 'Rupture disk (burst direction left to right)', CAT, {
        kind: 'valve',
        ports: ports([-1.2, 0], [1.2, 0]),
        inline: true,
        gap: [-1.2, 1.2],
        tagPrefix: 'PSE',
      }),
    );
  }
  // Flame arrestor
  {
    const b = new SB();
    b.rect(-W, -2, W, 2);
    for (const k of [-2, 0, 2]) {
      b.line(k - 1, -2, k + 1, 2);
      b.line(k + 1, -2, k - 1, 2);
    }
    tag(b, 2.8);
    out.push(b.build('PID_VALVE_FLAME_ARRESTOR', 'Flame arrestor', CAT, inlineMeta('FA')));
  }
  return out;
}

/** Valve symbols whose orientation along the pipe carries meaning (flow direction). */
export const DIRECTIONAL_VALVES = ['PID_VALVE_CHECK', 'PID_VALVE_CHECK_LIFT', 'PID_VALVE_REGULATOR', 'PID_VALVE_BPR', 'PID_VALVE_RUPTURE_DISK'];
