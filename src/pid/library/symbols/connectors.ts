// Line connectors and annotation symbols (plotted mm).

import type { BlockDef } from '../../../core/types';
import { SB, ports } from './builder';

export function connectorSymbols(): BlockDef[] {
  const CAT = 'Lines & Connectors';
  const out: BlockDef[] = [];
  // Flow arrow (centre on the line, points along +X)
  {
    const b = new SB();
    b.fill([[1.6, 0], [-1.6, 1.05], [-1.6, -1.05]]);
    out.push(b.build('PID_FLOW_ARROW', 'Flow direction arrow', CAT, { kind: 'line' }));
  }
  // Off-page connector, incoming: tip touches the start of the line, box extends away (+X)
  {
    const b = new SB();
    b.pl([[0, 0], [5, 4], [26, 4], [26, -4], [5, -4]], true);
    b.att('DWG_NO', 'Continued from drawing no.', '', 15.5, 0, 2.5, 'center', 'middle');
    b.att('FROM_TO', 'From (equipment / line)', '', 13, 5, 2.0, 'center', 'bottom');
    out.push(b.build('PID_OPC_IN', 'Off-page connector in, incoming (line starts at the tip)', CAT, { kind: 'line', ports: ports([0, 0]) }));
  }
  // Off-page connector, outgoing: line ends at the flat side, arrow points away (+X)
  {
    const b = new SB();
    b.pl([[0, 4], [21, 4], [26, 0], [21, -4], [0, -4]], true);
    b.att('DWG_NO', 'Continued on drawing no.', '', 10.5, 0, 2.5, 'center', 'middle');
    b.att('FROM_TO', 'To (equipment / line)', '', 13, 5, 2.0, 'center', 'bottom');
    out.push(b.build('PID_OPC_OUT', 'Off-page connector out, outgoing (line ends at the flat side)', CAT, { kind: 'line', ports: ports([0, 0]) }));
  }
  // On-page connector
  {
    const b = new SB();
    b.circle(0, 0, 3);
    b.att('REF', 'Connector letter / number', 'A', 0, 0, 2.5, 'center', 'middle');
    out.push(b.build('PID_ONPAGE_CONN', 'On-page connector', CAT, { kind: 'line', ports: ports([-3, 0], [3, 0], [0, 3], [0, -3]) }));
  }
  // Utility connection (line ends at the left point)
  {
    const b = new SB();
    b.pl([[0, 0], [2.2, 3], [14, 3], [16.2, 0], [14, -3], [2.2, -3]], true);
    b.att('UTIL', 'Utility code (LPS, CWS, N2, IA...)', 'LPS', 8.1, 0, 2.5, 'center', 'middle');
    b.att('SIZE', 'Connection size', '', 8.1, 3.8, 1.8, 'center', 'bottom');
    out.push(b.build('PID_UTILITY_CONN', 'Utility connection', CAT, { kind: 'line', ports: ports([0, 0]) }));
  }
  // Battery-limit flag
  {
    const b = new SB();
    b.line(0, 0, 0, 11);
    b.pl([[0, 11], [8.5, 8.5], [0, 6]], true);
    b.text(2.9, 8.5, 'BL', 1.8, 'center', 'middle');
    b.att('NOTE', 'Battery limit note', '', 1.0, -0.8, 2.0, 'left', 'top');
    out.push(b.build('PID_BL_FLAG', 'Battery-limit flag', CAT, { kind: 'annotation', ports: ports([0, 0]) }));
  }
  return out;
}

export function annotationSymbols(): BlockDef[] {
  const CAT = 'Annotation';
  const out: BlockDef[] = [];
  // Revision delta (base point at the centroid)
  {
    const b = new SB();
    const s = 7.5;
    const hgt = (s * Math.sqrt(3)) / 2;
    b.pl([[-s / 2, -hgt / 3], [s / 2, -hgt / 3], [0, (2 * hgt) / 3]], true);
    b.att('REV', 'Revision', '1', 0, -0.35, 2.5, 'center', 'middle');
    out.push(b.build('PID_REV_DELTA', 'Revision triangle (delta)', CAT, { kind: 'annotation' }));
  }
  // Note flag
  {
    const b = new SB();
    b.pl([[-3, -2.3], [3, -2.3], [4.4, 0], [3, 2.3], [-3, 2.3]], true);
    b.att('NOTE', 'Note number', '1', 0.4, 0, 2.5, 'center', 'middle');
    out.push(b.build('PID_NOTE_FLAG', 'Note flag', CAT, { kind: 'annotation' }));
  }
  // Hold marker
  {
    const b = new SB();
    b.rect(-11, -3, 11, 3);
    b.line(-8, -3, -8, 3).line(8, -3, 8, 3);
    for (const x0 of [-11, 8]) for (let i = 0; i < 3; i++) b.line(x0 + i, -3, x0 + i + 1, 3);
    b.att('TEXT', 'Hold text', 'HOLD', 0, 0, 2.5, 'center', 'middle');
    out.push(b.build('PID_HOLD', 'Hold marker', CAT, { kind: 'annotation' }));
  }
  // North arrow
  {
    const b = new SB();
    b.circle(0, 0, 8);
    b.pl([[0, 7], [2.6, -5], [0, -2.6], [-2.6, -5]], true);
    b.fill([[0, 7], [2.6, -5], [0, -2.6]], false);
    b.text(0, 9, 'N', 3.5, 'center', 'bottom');
    out.push(b.build('PID_NORTH_ARROW', 'North arrow', CAT, { kind: 'annotation' }));
  }
  // Equipment tag box
  {
    const b = new SB();
    b.rect(-25, -7, 25, 7);
    b.line(-25, 2, 25, 2).line(-25, -2.6, 25, -2.6);
    b.att('TAG', 'Equipment number', 'EQUIP NO.', 0, 4.5, 3.5, 'center', 'middle');
    b.att('DESC', 'Service description', 'DESCRIPTION', 0, -0.3, 2.5, 'center', 'middle');
    b.att('DATA', 'Design data (e.g. 10 BARG / 150 C)', 'DESIGN DATA', 0, -4.8, 2.0, 'center', 'middle');
    out.push(b.build('PID_EQUIP_TAG_BOX', 'Equipment tag box (number, service, design data)', CAT, { kind: 'annotation' }));
  }
  // Instrument tag label
  {
    const b = new SB();
    b.line(-6, 2.5, 6, 2.5).line(-6, -2.5, 6, -2.5);
    b.arc(6, 0, 2.5, -90, 90).arc(-6, 0, 2.5, 90, 270);
    b.att('TAG', 'Instrument tag', 'TAG NO.', 0, 0, 2.5, 'center', 'middle');
    out.push(b.build('PID_INST_TAG_LABEL', 'Instrument tag label', CAT, { kind: 'annotation' }));
  }
  return out;
}

export const DIRECTIONAL_CONN = ['PID_FLOW_ARROW'];
export const ALIGN_ONLY_CONN = ['PID_FLOW_ARROW'];
export const END_CONN = ['PID_OPC_IN', 'PID_OPC_OUT', 'PID_UTILITY_CONN'];
