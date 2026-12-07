// A P&ID Studio drawing using every entity type, for export round-trip tests.

import { Drawing, defaultLayer } from '../../src/core/document';
import type { Entity } from '../../src/core/types';

export function sampleDrawing(units: 'mm' | 'in' = 'mm'): Drawing {
  const d = new Drawing();
  const k = units === 'in' ? 1 / 25.4 : 1;
  d.tx('build', () => {
    d.setSettings({ units, symbolScale: k, ltscale: 1 });
    d.setLayer({ ...defaultLayer('PIPE', '#ff0000', 'CONTINUOUS', 0.5) });
    d.setLayer({ ...defaultLayer('SIGNAL', '#00ffff', 'ISA_PNEUMATIC', 0.25) });
    d.setLayer({ ...defaultLayer('OFF', '#0000ff', 'DASHED', 0.35), on: false, frozen: true, locked: true, plot: false, description: 'Hidden stuff' });
    d.setLayer(defaultLayer('Mixed Case', '#123456'));
    d.setBlock({
      name: 'VALVE',
      base: { x: 0, y: 0 },
      entities: [
        { id: 'b1', type: 'polyline', layer: '0', pts: [{ x: -3, y: -2 }, { x: 3, y: 2 }, { x: 3, y: -2 }, { x: -3, y: 2 }], closed: true, color: 'BYBLOCK' },
        { id: 'b2', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 0, y: 3 } },
      ] as Entity[],
      attdefs: [{ tag: 'TAG', prompt: 'Valve tag', value: 'XV-1', p: { x: 0, y: 5 }, height: 2.5, rot: 0, align: 'center', valign: 'bottom' }],
      description: 'Gate valve',
      pid: { kind: 'valve', ports: [{ x: -3, y: 0 }, { x: 3, y: 0 }], inline: true },
    });
    const s = (x: number) => x * k;
    const P = (x: number, y: number) => ({ x: s(x), y: s(y) });
    d.add({ type: 'line', layer: 'PIPE', p1: P(0, 0), p2: P(100, 0), data: { lineNo: '100-P-001', service: 'Cooling water' } });
    d.add({ type: 'polyline', layer: 'PIPE', pts: [P(0, 20), P(50, 20), P(50, 60), P(100, 60)], bulges: [0, 0.5, 0, 0], closed: false, width: s(0.7), arrows: { end: true, mid: true } });
    d.add({ type: 'polyline', layer: 'SIGNAL', pts: [P(0, 80), P(100, 80)], closed: false });
    d.add({ type: 'circle', layer: '0', c: P(150, 50), r: s(8), color: '#123456' });
    d.add({ type: 'arc', layer: '0', c: P(150, 100), r: s(10), a0: 0.3, a1: 2.5, color: 'FG' });
    d.add({ type: 'ellipse', layer: '0', c: P(200, 50), rx: s(20), ry: s(10), rot: 0.3, a0: 0, a1: Math.PI });
    d.add({ type: 'ellipse', layer: '0', c: P(200, 100), rx: s(5), ry: s(15), rot: 0, a0: 0, a1: Math.PI * 2 });
    d.add({ type: 'text', layer: 'Mixed Case', p: P(10, 120), text: 'TAG Ø50 ±1 90°', height: s(3), rot: 0.5, align: 'center', valign: 'middle', widthFactor: 0.8 });
    d.add({ type: 'text', layer: '0', p: P(10, 140), text: 'left baseline', height: s(2.5), rot: 0, align: 'left', valign: 'baseline' });
    d.add({ type: 'mtext', layer: '0', p: P(60, 140), text: 'Line 1\nLine 2 {braces} back\\slash', height: s(2.5), rot: 0, width: s(50), attach: 5 });
    d.add({
      type: 'insert',
      layer: 'PIPE',
      block: 'VALVE',
      p: P(200, 150),
      sx: 2,
      sy: 2,
      rot: Math.PI / 2,
      attribs: [{ tag: 'TAG', value: 'XV-101', p: { x: 0, y: 5 }, height: 2.5, rot: 0, align: 'center', valign: 'bottom' }],
      data: { tag: 'XV-101' },
    });
    d.add({ type: 'insert', layer: 'PIPE', block: 'VALVE', p: P(250, 150), sx: -1, sy: 1, rot: 0, attribs: [] });
    d.add({ type: 'hatch', layer: '0', loops: [[P(300, 0), P(320, 0), P(320, 20), P(300, 20)]], pattern: 'SOLID', color: '#00ff00' });
    d.add({
      type: 'hatch',
      layer: '0',
      loops: [
        [P(300, 40), P(340, 40), P(340, 80), P(300, 80)],
        [P(310, 50), P(330, 50), P(330, 70), P(310, 70)],
      ],
      pattern: 'ANSI31',
      patternScale: 2,
      patternAngle: 0,
    });
    d.add({ type: 'wipeout', layer: '0', pts: [P(300, 100), P(330, 100), P(330, 120), P(300, 120)], frame: true });
    d.add({ type: 'point', layer: '0', p: P(5, 5) });
    d.add({ type: 'dimension', layer: '0', kind: 'aligned', p1: P(0, -20), p2: P(100, -20), pos: P(50, -30) });
    d.add({ type: 'dimension', layer: '0', kind: 'horizontal', p1: P(0, -40), p2: P(80, -50), pos: P(40, -60), text: '<> TYP' });
    d.add({ type: 'image', layer: '0', p: P(0, 200), w: s(10), h: s(10), rot: 0, asset: 'img1' });
    d.add({ type: 'line', layer: 'OFF', p1: P(0, 300), p2: P(10, 300), linetype: 'HIDDEN', lineweight: 0.7, ltscale: 2 });
  });
  return d;
}
