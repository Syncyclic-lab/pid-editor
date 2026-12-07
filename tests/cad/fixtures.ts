// Programmatic DXF fixtures written the way AutoCAD writes them (independent of our exporter).

export class DxfBuilder {
  out: string[] = [];
  private h = 0x100;
  constructor(public eol = '\r\n') {}
  g(code: number, v: string | number) {
    this.out.push(String(code).padStart(3, ' '), String(v));
    return this;
  }
  handle(): string {
    return (this.h++).toString(16).toUpperCase();
  }
  /** Raw pairs: [code, value, code, value, ...] */
  pairs(...kv: (string | number)[]) {
    for (let i = 0; i < kv.length; i += 2) this.g(kv[i] as number, kv[i + 1]);
    return this;
  }
  ent(type: string, layer = '0', ...kv: (string | number)[]) {
    this.g(0, type).g(5, this.handle()).g(100, 'AcDbEntity').g(8, layer);
    return this.pairs(...kv);
  }
  section(name: string, body: () => void) {
    this.g(0, 'SECTION').g(2, name);
    body();
    this.g(0, 'ENDSEC');
    return this;
  }
  toString() {
    return this.out.join(this.eol) + this.eol;
  }
}

/** A realistic AutoCAD 2000 P&ID-ish drawing exercising most entity types. */
export function realisticDxf(eol = '\r\n'): string {
  const b = new DxfBuilder(eol);
  b.section('HEADER', () => {
    b.pairs(9, '$ACADVER', 1, 'AC1015');
    b.pairs(9, '$DWGCODEPAGE', 3, 'ANSI_1252');
    b.pairs(9, '$INSBASE', 10, 0, 20, 0, 30, 0);
    b.pairs(9, '$EXTMIN', 10, 0, 20, 0, 30, 0);
    b.pairs(9, '$EXTMAX', 10, 841, 20, 594, 30, 0);
    b.pairs(9, '$LTSCALE', 40, 10);
    b.pairs(9, '$CLAYER', 8, 'PIPE');
    b.pairs(9, '$INSUNITS', 70, 4);
    b.pairs(9, '$MEASUREMENT', 70, 1);
  });
  b.section('CLASSES', () => {});
  b.section('TABLES', () => {
    b.pairs(0, 'TABLE', 2, 'LTYPE', 5, '5', 70, 3);
    b.pairs(0, 'LTYPE', 5, '14', 100, 'AcDbSymbolTableRecord', 100, 'AcDbLinetypeTableRecord', 2, 'Continuous', 70, 0, 3, 'Solid line', 72, 65, 73, 0, 40, 0);
    b.pairs(0, 'LTYPE', 5, '15', 2, 'DASHED', 70, 0, 3, 'Dashed __ __ __', 72, 65, 73, 2, 40, 19.05, 49, 12.7, 74, 0, 49, -6.35, 74, 0);
    b.pairs(0, 'LTYPE', 5, '16', 2, 'PHANTOM2', 70, 0, 3, 'Phantom (.5x)', 72, 65, 73, 6, 40, 31.75, 49, 15.875, 49, -3.175, 49, 3.175, 49, -3.175, 49, 3.175, 49, -3.175);
    b.pairs(0, 'ENDTAB');
    b.pairs(0, 'TABLE', 2, 'LAYER', 5, '2', 70, 8);
    b.pairs(0, 'LAYER', 5, '10', 2, '0', 70, 0, 62, 7, 6, 'Continuous', 370, -3);
    b.pairs(0, 'LAYER', 5, '11', 2, 'PIPE', 70, 0, 62, 1, 6, 'Continuous', 370, 50);
    b.pairs(0, 'LAYER', 5, '12', 2, 'INSTR', 70, 0, 62, -3, 6, 'DASHED', 370, 25);
    b.pairs(0, 'LAYER', 5, '13', 2, 'FROZEN', 70, 1, 62, 4, 6, 'Continuous');
    b.pairs(0, 'LAYER', 5, '17', 2, 'LOCKED', 70, 4, 62, 5, 6, 'Continuous');
    b.pairs(0, 'LAYER', 5, '18', 2, 'NOPLOT', 70, 0, 62, 8, 6, 'Continuous', 290, 0);
    b.pairs(0, 'LAYER', 5, '19', 2, 'TRUECOLOR', 70, 0, 62, 5, 420, 0x123456, 6, 'Continuous');
    b.pairs(0, 'LAYER', 5, '1A', 2, 'Defpoints', 70, 0, 62, 7, 6, 'Continuous', 290, 0);
    b.pairs(0, 'ENDTAB');
    b.pairs(0, 'TABLE', 2, 'STYLE', 5, '3', 70, 2);
    b.pairs(0, 'STYLE', 5, '20', 2, 'Standard', 70, 0, 40, 0, 41, 1, 50, 0, 71, 0, 42, 2.5, 3, 'arial.ttf', 4, '');
    b.pairs(0, 'STYLE', 5, '21', 2, 'NARROW', 70, 0, 40, 0, 41, 0.8, 50, 15, 71, 0, 42, 2.5, 3, 'romans.shx', 4, '');
    b.pairs(0, 'ENDTAB');
    b.pairs(0, 'TABLE', 2, 'BLOCK_RECORD', 5, '1', 70, 3);
    b.pairs(0, 'BLOCK_RECORD', 5, '1F', 2, '*Model_Space');
    b.pairs(0, 'BLOCK_RECORD', 5, '1B', 2, '*Paper_Space');
    b.pairs(0, 'BLOCK_RECORD', 5, '30', 2, 'VALVE');
    b.pairs(0, 'ENDTAB');
  });
  b.section('BLOCKS', () => {
    b.pairs(0, 'BLOCK', 5, '22', 8, '0', 2, '*Model_Space', 70, 0, 10, 0, 20, 0, 30, 0, 3, '*Model_Space', 1, '');
    b.pairs(0, 'ENDBLK', 5, '23', 8, '0');
    b.pairs(0, 'BLOCK', 5, '24', 67, 1, 8, '0', 2, '*Paper_Space', 70, 0, 10, 0, 20, 0, 30, 0, 3, '*Paper_Space', 1, '');
    b.pairs(0, 'ENDBLK', 5, '25', 67, 1, 8, '0');
    // gate valve: two triangles (bow tie) + stem, tag attribute + constant attribute
    b.pairs(0, 'BLOCK', 5, '31', 8, '0', 2, 'VALVE', 70, 2, 10, 0, 20, 0, 30, 0, 3, 'VALVE', 1, '');
    b.ent('LWPOLYLINE', '0', 100, 'AcDbPolyline', 90, 4, 70, 1, 10, -3, 20, -2, 10, 3, 20, 2, 10, 3, 20, -2, 10, -3, 20, 2);
    b.ent('LINE', '0', 100, 'AcDbLine', 10, 0, 20, 0, 30, 0, 11, 0, 21, 3, 31, 0);
    b.ent('ATTDEF', '0', 100, 'AcDbText', 10, -4, 20, 4, 30, 0, 40, 2.5, 1, 'XV-100', 72, 1, 11, 0, 21, 5, 31, 0, 100, 'AcDbAttributeDefinition', 3, 'Valve tag', 2, 'TAG', 70, 0, 74, 0);
    b.ent('ATTDEF', '0', 100, 'AcDbText', 10, -2, 20, -5, 30, 0, 40, 1.5, 1, 'GATE', 100, 'AcDbAttributeDefinition', 3, 'Type', 2, 'TYPE', 70, 2);
    b.ent('ATTDEF', '0', 100, 'AcDbText', 10, -2, 20, -7, 30, 0, 40, 1.5, 1, 'SECRET', 100, 'AcDbAttributeDefinition', 3, 'Hidden', 2, 'HIDDEN', 70, 1);
    b.pairs(0, 'ENDBLK', 5, '32', 8, '0');
    // dimension block
    b.pairs(0, 'BLOCK', 5, '33', 8, '0', 2, '*D1', 70, 1, 10, 0, 20, 0, 30, 0, 3, '*D1', 1, '');
    b.ent('LINE', '0', 100, 'AcDbLine', 10, 400, 20, 520, 30, 0, 11, 500, 21, 520, 31, 0);
    b.ent('SOLID', '0', 100, 'AcDbTrace', 10, 400, 20, 520, 30, 0, 11, 403, 21, 521, 31, 0, 12, 403, 22, 519, 32, 0, 13, 403, 23, 519, 33, 0);
    b.ent('MTEXT', '0', 100, 'AcDbMText', 10, 450, 20, 522, 30, 0, 40, 2.5, 71, 8, 1, '100');
    b.pairs(0, 'ENDBLK', 5, '34', 8, '0');
  });
  b.section('ENTITIES', () => {
    b.ent('LINE', 'PIPE', 100, 'AcDbLine', 10, 50, 20, 300, 30, 0, 11, 750, 21, 300, 31, 0);
    // line with explicit color, linetype, lineweight, ltscale and our xdata
    b.ent('LINE', 'PIPE', 6, 'DASHED', 62, 3, 370, 35, 48, 2, 100, 'AcDbLine', 10, 50, 20, 280, 30, 0, 11, 750, 21, 280, 31, 0, 1001, 'PIDSTUDIO', 1000, 'lineNo=100-P-001', 1000, 'service=Cooling water');
    b.ent('LWPOLYLINE', 'PIPE', 100, 'AcDbPolyline', 90, 4, 70, 1, 43, 0.5, 10, 100, 20, 100, 42, 0.414213562, 10, 200, 20, 100, 10, 200, 20, 150, 10, 100, 20, 150);
    // arrow-like tapered polyline (varying widths)
    b.ent('LWPOLYLINE', 'PIPE', 100, 'AcDbPolyline', 90, 3, 70, 0, 10, 300, 20, 100, 10, 320, 20, 100, 40, 4, 41, 0, 10, 330, 20, 100);
    b.ent('POLYLINE', 'PIPE', 100, 'AcDb2dPolyline', 66, 1, 10, 0, 20, 0, 30, 0, 70, 0);
    b.ent('VERTEX', 'PIPE', 100, 'AcDbVertex', 100, 'AcDb2dVertex', 10, 400, 20, 100, 30, 0, 42, 1);
    b.ent('VERTEX', 'PIPE', 100, 'AcDbVertex', 100, 'AcDb2dVertex', 10, 420, 20, 100, 30, 0);
    b.ent('VERTEX', 'PIPE', 100, 'AcDbVertex', 100, 'AcDb2dVertex', 10, 420, 20, 130, 30, 0);
    b.ent('SEQEND', 'PIPE');
    b.ent('CIRCLE', 'INSTR', 100, 'AcDbCircle', 10, 500, 20, 400, 30, 0, 40, 6);
    b.ent('ARC', '0', 100, 'AcDbCircle', 10, 600, 20, 400, 30, 0, 40, 10, 100, 'AcDbArc', 50, 0, 51, 90);
    // OCS mirrored arc: center x=10 in OCS (-Z) -> world (-10, 0); angles 0..90 -> world 90..180
    b.ent('ARC', '0', 100, 'AcDbCircle', 10, 10, 20, 0, 30, 0, 40, 5, 210, 0, 220, 0, 230, -1, 100, 'AcDbArc', 50, 0, 51, 90);
    b.ent('ELLIPSE', '0', 100, 'AcDbEllipse', 10, 650, 20, 400, 30, 0, 11, 20, 21, 0, 31, 0, 210, 0, 220, 0, 230, 1, 40, 0.5, 41, 0, 42, Math.PI);
    b.ent('SPLINE', '0', 100, 'AcDbSpline', 210, 0, 220, 0, 230, 1, 70, 8, 71, 3, 72, 8, 73, 4, 74, 0, 40, 0, 40, 0, 40, 0, 40, 0, 40, 1, 40, 1, 40, 1, 40, 1, 10, 0, 20, 500, 30, 0, 10, 10, 20, 520, 30, 0, 10, 20, 20, 480, 30, 0, 10, 30, 20, 500, 30, 0);
    b.ent('SPLINE', '0', 100, 'AcDbSpline', 70, 8, 71, 3, 72, 0, 73, 0, 74, 3, 11, 40, 21, 500, 31, 0, 11, 50, 21, 510, 31, 0, 11, 60, 21, 500, 31, 0);
    b.ent('TEXT', '0', 100, 'AcDbText', 10, 50, 20, 50, 30, 0, 40, 3.5, 1, 'LEFT %%c50 90%%d %%p1', 100, 'AcDbText');
    b.ent('TEXT', '0', 100, 'AcDbText', 10, 0, 20, 0, 30, 0, 40, 2.5, 1, 'CENTER', 50, 90, 7, 'NARROW', 72, 1, 11, 100, 21, 60, 31, 0, 100, 'AcDbText', 73, 2);
    b.ent('TEXT', '0', 100, 'AcDbText', 10, 200, 20, 50, 30, 0, 40, 2.5, 1, 'ALIGNED', 72, 3, 11, 260, 21, 50, 31, 0, 100, 'AcDbText');
    b.ent(
      'MTEXT',
      '0',
      100,
      'AcDbMText',
      10,
      300,
      20,
      60,
      30,
      0,
      40,
      2.5,
      41,
      80,
      71,
      1,
      72,
      1,
      3,
      '{\\fArial|b1|i0|c0|p34;\\C1;LINE 1}\\PSecond \\S1/2; li',
      1,
      'ne\\~end',
      7,
      'Standard',
      11,
      0,
      21,
      1,
      31,
      0,
    );
    b.ent('INSERT', 'PIPE', 100, 'AcDbBlockReference', 66, 1, 2, 'VALVE', 10, 100, 20, 300, 30, 0, 41, 2, 42, 2, 43, 2, 50, 90);
    // attribute in world coordinates: block (0,5) center -> rotated 90 & scaled 2 -> (90, 300)
    b.ent('ATTRIB', 'PIPE', 100, 'AcDbText', 10, 90, 20, 290, 30, 0, 40, 5, 1, 'XV-101', 50, 90, 72, 1, 11, 90, 21, 300, 31, 0, 100, 'AcDbAttribute', 2, 'TAG', 70, 0, 74, 0);
    b.ent('SEQEND', 'PIPE');
    b.ent('INSERT', 'PIPE', 100, 'AcDbMInsertBlock', 2, 'VALVE', 10, 600, 20, 200, 30, 0, 70, 2, 71, 3, 44, 20, 45, 30);
    b.ent('HATCH', '0', 100, 'AcDbHatch', 10, 0, 20, 0, 30, 0, 210, 0, 220, 0, 230, 1, 2, 'SOLID', 70, 1, 71, 0, 91, 1, 92, 3, 72, 1, 73, 1, 93, 3, 10, 700, 20, 100, 42, 0, 10, 720, 20, 100, 42, 0.5, 10, 710, 20, 120, 42, 0, 97, 0, 75, 1, 76, 1, 98, 1, 10, 710, 20, 105);
    b.ent(
      'HATCH',
      '0',
      100,
      'AcDbHatch',
      10,
      0,
      20,
      0,
      30,
      0,
      210,
      0,
      220,
      0,
      230,
      1,
      2,
      'ANSI31',
      70,
      0,
      71,
      0,
      91,
      1,
      92,
      1,
      93,
      4,
      72,
      1,
      10,
      600,
      20,
      500,
      11,
      640,
      21,
      500,
      72,
      2,
      10,
      640,
      20,
      510,
      40,
      10,
      50,
      270,
      51,
      90,
      73,
      1,
      72,
      1,
      10,
      640,
      20,
      520,
      11,
      600,
      21,
      520,
      72,
      1,
      10,
      600,
      20,
      520,
      11,
      600,
      21,
      500,
      97,
      0,
      75,
      1,
      76,
      1,
      52,
      0,
      41,
      2,
      77,
      0,
      78,
      1,
      53,
      45,
      43,
      0,
      44,
      0,
      45,
      -4.490128,
      46,
      4.490128,
      79,
      0,
      98,
      0,
    );
    // hatch with a full ellipse edge
    b.ent('HATCH', '0', 100, 'AcDbHatch', 10, 0, 20, 0, 30, 0, 2, 'SOLID', 70, 1, 71, 0, 91, 1, 92, 1, 93, 1, 72, 3, 10, 780, 20, 500, 11, 10, 21, 0, 40, 0.5, 50, 0, 51, 360, 73, 1, 97, 0, 75, 1, 76, 1, 98, 0);
    b.ent('SOLID', '0', 100, 'AcDbTrace', 10, 700, 20, 300, 30, 0, 11, 710, 21, 300, 31, 0, 12, 700, 22, 310, 32, 0, 13, 710, 23, 310, 33, 0);
    b.ent('POINT', '0', 100, 'AcDbPoint', 10, 5, 20, 5, 30, 0);
    b.ent('DIMENSION', '0', 100, 'AcDbDimension', 2, '*D1', 10, 500, 20, 520, 30, 0, 11, 450, 21, 522, 31, 0, 70, 32, 1, '', 3, 'Standard', 100, 'AcDbAlignedDimension', 13, 400, 23, 500, 33, 0, 14, 500, 24, 500, 34, 0, 50, 0, 100, 'AcDbRotatedDimension');
    b.ent('LEADER', '0', 100, 'AcDbLeader', 3, 'Standard', 71, 1, 72, 0, 73, 3, 74, 1, 75, 0, 40, 0, 41, 0, 76, 3, 10, 520, 20, 420, 30, 0, 10, 540, 20, 440, 30, 0, 10, 560, 20, 440, 30, 0);
    b.ent('WIPEOUT', '0', 100, 'AcDbWipeout', 90, 0, 10, 300, 20, 450, 30, 0, 11, 40, 21, 0, 31, 0, 12, 0, 22, 20, 32, 0, 13, 1, 23, 1, 340, '0', 70, 7, 280, 1, 281, 50, 282, 50, 283, 0, 360, '0', 71, 1, 91, 2, 14, -0.5, 24, -0.5, 14, 0.5, 24, 0.5);
    b.ent('XLINE', '0', 100, 'AcDbXline', 10, 0, 20, 250, 30, 0, 11, 1, 21, 0, 31, 0);
    b.ent('RAY', '0', 100, 'AcDbRay', 10, 400, 20, 0, 30, 0, 11, 0, 21, 1, 31, 0);
    b.ent('3DFACE', '0', 100, 'AcDbFace', 10, 0, 20, 0, 30, 0, 11, 10, 21, 0, 31, 0, 12, 10, 22, 10, 32, 0, 13, 0, 23, 10, 33, 0);
    b.ent('IMAGE', '0', 100, 'AcDbRasterImage', 10, 0, 20, 0, 30, 0);
    b.ent('OLE2FRAME', '0', 100, 'AcDbOle2Frame', 70, 2);
    // a paper-space line (not imported by default)
    b.g(0, 'LINE').g(5, b.handle()).g(100, 'AcDbEntity').g(67, 1).g(8, '0').pairs(100, 'AcDbLine', 10, 0, 20, 0, 30, 0, 11, 100, 21, 0, 31, 0);
  });
  b.section('OBJECTS', () => {
    b.pairs(0, 'DICTIONARY', 5, 'C', 330, '0', 100, 'AcDbDictionary', 281, 1);
  });
  b.g(0, 'EOF');
  return b.toString();
}

/** Classic R12 file (no handles / subclass markers) with POLYLINE/VERTEX and an attribute block. */
export function r12Dxf(): string {
  const b = new DxfBuilder('\n');
  const e = (type: string, layer: string, ...kv: (string | number)[]) => b.g(0, type).g(8, layer).pairs(...kv);
  b.section('HEADER', () => {
    b.pairs(9, '$ACADVER', 1, 'AC1009', 9, '$EXTMIN', 10, 0, 20, 0, 9, '$EXTMAX', 10, 17, 20, 11);
  });
  b.section('TABLES', () => {
    b.pairs(0, 'TABLE', 2, 'LAYER', 70, 1, 0, 'LAYER', 2, 'LINES', 70, 64, 62, 2, 6, 'CONTINUOUS', 0, 'ENDTAB');
  });
  b.section('BLOCKS', () => {
    b.pairs(0, 'BLOCK', 8, '0', 2, 'TAGBUBBLE', 70, 2, 10, 0, 20, 0, 30, 0, 3, 'TAGBUBBLE');
    e('CIRCLE', '0', 10, 0, 20, 0, 30, 0, 40, 0.25);
    e('ATTDEF', '0', 10, 0, 20, 0, 30, 0, 40, 0.1, 1, 'FT', 3, 'Function', 2, 'FUNC', 70, 0, 72, 1, 11, 0, 21, 0, 31, 0, 74, 2);
    b.pairs(0, 'ENDBLK', 8, '0');
  });
  b.section('ENTITIES', () => {
    e('POLYLINE', 'LINES', 66, 1, 10, 0, 20, 0, 30, 0, 70, 1);
    e('VERTEX', 'LINES', 10, 1, 20, 1, 30, 0);
    e('VERTEX', 'LINES', 10, 5, 20, 1, 30, 0, 42, -1);
    e('VERTEX', 'LINES', 10, 5, 20, 5, 30, 0);
    e('SEQEND', 'LINES');
    e('INSERT', 'LINES', 66, 1, 2, 'TAGBUBBLE', 10, 8, 20, 8, 30, 0);
    e('ATTRIB', 'LINES', 10, 8, 20, 8, 30, 0, 40, 0.1, 1, 'PT', 2, 'FUNC', 70, 0, 72, 1, 11, 8, 21, 8, 31, 0, 74, 2);
    e('SEQEND', 'LINES');
    e('TEXT', 'LINES', 10, 1, 20, 9, 30, 0, 40, 0.125, 1, 'R12 TEXT');
  });
  b.g(0, 'EOF');
  return b.toString();
}

/** Large drawing: n mixed entities (lines, polylines, text, inserts). */
export function bigDxf(n: number): string {
  const b = new DxfBuilder('\r\n');
  b.section('HEADER', () => b.pairs(9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, 4));
  b.section('TABLES', () => {
    b.pairs(0, 'TABLE', 2, 'LAYER', 70, 2, 0, 'LAYER', 2, '0', 70, 0, 62, 7, 6, 'Continuous', 0, 'LAYER', 2, 'P', 70, 0, 62, 1, 6, 'Continuous', 0, 'ENDTAB');
  });
  b.section('BLOCKS', () => {
    b.pairs(0, 'BLOCK', 8, '0', 2, 'SYM', 70, 0, 10, 0, 20, 0, 30, 0, 3, 'SYM');
    b.ent('CIRCLE', '0', 10, 0, 20, 0, 30, 0, 40, 2);
    b.ent('LINE', '0', 10, -2, 20, 0, 30, 0, 11, 2, 21, 0, 31, 0);
    b.pairs(0, 'ENDBLK', 8, '0');
  });
  b.section('ENTITIES', () => {
    for (let i = 0; i < n; i++) {
      const x = (i % 200) * 4;
      const y = Math.floor(i / 200) * 4;
      switch (i % 4) {
        case 0:
          b.ent('LINE', 'P', 100, 'AcDbLine', 10, x, 20, y, 30, 0, 11, x + 3, 21, y + 1, 31, 0);
          break;
        case 1:
          b.ent('LWPOLYLINE', 'P', 100, 'AcDbPolyline', 90, 3, 70, 0, 10, x, 20, y, 10, x + 1, 20, y + 2, 42, 0.2, 10, x + 3, 20, y);
          break;
        case 2:
          b.ent('TEXT', '0', 100, 'AcDbText', 10, x, 20, y, 30, 0, 40, 0.8, 1, 'T' + i, 100, 'AcDbText');
          break;
        default:
          b.ent('INSERT', 'P', 100, 'AcDbBlockReference', 2, 'SYM', 10, x, 20, y, 30, 0);
      }
    }
  });
  b.g(0, 'EOF');
  return b.toString();
}

/** Encode ASCII DXF text as binary DXF (AC1015 style, 2-byte group codes). */
export function toBinaryDxf(text: string): Uint8Array {
  const lines = text.split(/\r?\n/);
  const chunks: number[] = [];
  const sentinel = 'AutoCAD Binary DXF\r\n\x1a\0';
  for (const ch of sentinel) chunks.push(ch.charCodeAt(0));
  const f64 = new DataView(new ArrayBuffer(8));
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i].trim(), 10);
    const val = lines[i + 1];
    chunks.push(code & 255, (code >> 8) & 255);
    if ((code >= 10 && code <= 59) || (code >= 110 && code <= 149) || (code >= 210 && code <= 239) || (code >= 460 && code <= 469) || (code >= 1010 && code <= 1059)) {
      f64.setFloat64(0, parseFloat(val), true);
      for (let k = 0; k < 8; k++) chunks.push(f64.getUint8(k));
    } else if ((code >= 60 && code <= 79) || (code >= 170 && code <= 179) || (code >= 270 && code <= 279) || (code >= 370 && code <= 389) || (code >= 400 && code <= 409) || (code >= 1060 && code <= 1070)) {
      const v = parseInt(val, 10);
      chunks.push(v & 255, (v >> 8) & 255);
    } else if ((code >= 90 && code <= 99) || (code >= 420 && code <= 429) || (code >= 440 && code <= 449) || code === 1071) {
      const v = parseInt(val, 10) >>> 0;
      chunks.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255);
    } else if (code >= 280 && code <= 299) {
      // 8-bit integers (280-289) and booleans (290-299) are single bytes in binary DXF
      chunks.push(parseInt(val, 10) & 255);
    } else {
      for (const c of new TextEncoder().encode(val)) chunks.push(c);
      chunks.push(0);
    }
  }
  return new Uint8Array(chunks);
}
