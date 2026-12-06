// Browser-test helpers for the smart P&ID module (on top of scripts/e2e-helpers.mjs).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { clickWorld, worldToClient } from '../../scripts/e2e-helpers.mjs';

export const SHOTS = process.env.SHOTS ?? join(process.env.LOCALAPPDATA ?? '.', 'Temp', 'claude', 's', '100677057088', 'scratchpad', 'pid-smart');
mkdirSync(SHOTS, { recursive: true });

let failures = 0;
export function check(cond, msg, extra) {
  if (cond) console.log('  ok   ' + msg);
  else {
    failures++;
    console.log('  FAIL ' + msg + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : ''));
  }
}
export function summary(errors) {
  const errs = (errors ?? []).filter((e) => !/favicon|ERR_CONNECTION|net::/i.test(e));
  check(errs.length === 0, 'no console / page errors', errs);
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
  return failures;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Start a command without waiting for it. */
export async function start(page, name) {
  await page.evaluate((name) => {
    window.__cmdDone = false;
    window.app.run(name).then(() => (window.__cmdDone = true));
  }, name);
  await sleep(30);
}

/** Wait until the running command waits for input; returns {kind, prompt}. */
export async function waitInput(page, timeout = 3000) {
  await page.waitForFunction(() => !!window.app.input.pending || window.__cmdDone, null, { timeout });
  return page.evaluate(() => {
    const p = window.app.input.pending;
    return p ? { kind: p.req.kind, prompt: p.req.opts?.prompt ?? '' } : null;
  });
}

export async function type(page, text) {
  await waitInput(page);
  await page.evaluate((t) => window.app.input.submitText(t), text);
  await sleep(40);
}

export async function pick(page, p, opts) {
  await waitInput(page);
  await clickWorld(page, p, opts);
  await sleep(40);
}

export async function waitDone(page, timeout = 4000) {
  await page.waitForFunction(() => window.__cmdDone === true, null, { timeout });
  await sleep(30);
}

export async function waitDialog(page, timeout = 3000) {
  await page.waitForSelector('.dlg', { timeout });
}

export async function clickDialogButton(page, label) {
  await page.click(`.dlg-foot button:has-text("${label}")`);
  await sleep(60);
}

export async function zoom(page, box) {
  await page.evaluate((b) => window.app.view.fit(b, 0.05), box);
  await sleep(60);
}

export async function shot(page, name) {
  const path = join(SHOTS, name);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.screenshot({ path });
  console.log('  shot ' + path);
  return path;
}

/** Test symbols that follow the library contract (block units = plotted mm). */
export async function defineTestBlocks(page) {
  await page.evaluate(() => {
    const doc = window.app.doc;
    const L = (x1, y1, x2, y2) => ({ id: 'e' + Math.random().toString(36).slice(2, 8), type: 'line', layer: '0', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
    const att = (tag, value, x, y, h = 2.5, valign = 'bottom') => ({ tag, prompt: tag, value, p: { x, y }, height: h, rot: 0, align: 'center', valign });
    const defs = [
      {
        name: 'TST_GATE',
        base: { x: 0, y: 0 },
        description: 'Gate valve',
        category: 'Valves',
        entities: [{ id: 'g', type: 'polyline', layer: '0', closed: true, pts: [{ x: -4, y: -2.5 }, { x: 4, y: 2.5 }, { x: 4, y: -2.5 }, { x: -4, y: 2.5 }] }],
        attdefs: [att('TAG', 'HV-???', 0, 4)],
        pid: { kind: 'valve', inline: true, gap: [-4, 4], ports: [{ x: -4, y: 0 }, { x: 4, y: 0 }], tagPrefix: 'HV' },
      },
      {
        name: 'TST_CV',
        base: { x: 0, y: 0 },
        description: 'Control valve',
        category: 'Valves',
        entities: [
          { id: 'g', type: 'polyline', layer: '0', closed: true, pts: [{ x: -4, y: -2.5 }, { x: 4, y: 2.5 }, { x: 4, y: -2.5 }, { x: -4, y: 2.5 }] },
          L(0, 0, 0, 6),
          { id: 'a', type: 'arc', layer: '0', c: { x: 0, y: 6 }, r: 3, a0: 0, a1: Math.PI },
        ],
        attdefs: [att('TAG', 'FV-???', 0, -4, 2.5, 'top')],
        pid: { kind: 'valve', inline: true, gap: [-4, 4], ports: [{ x: -4, y: 0 }, { x: 4, y: 0 }], tagPrefix: 'FV' },
      },
      {
        name: 'TST_PT',
        base: { x: 0, y: 0 },
        description: 'Field instrument',
        category: 'Instruments',
        entities: [{ id: 'c', type: 'circle', layer: '0', c: { x: 0, y: 0 }, r: 5 }],
        attdefs: [att('FUNC', 'PT', 0, 0.6, 2.5, 'baseline'), att('LOOP', '', 0, -0.6, 2.5, 'top')],
        pid: { kind: 'instrument', ports: [{ x: 0, y: -5 }, { x: -5, y: 0 }, { x: 5, y: 0 }], tagPrefix: 'PT' },
      },
      {
        name: 'TST_TANK',
        base: { x: 0, y: 0 },
        description: 'Vertical vessel',
        category: 'Equipment',
        entities: [{ id: 'r', type: 'polyline', layer: '0', closed: true, pts: [{ x: -15, y: -25 }, { x: 15, y: -25 }, { x: 15, y: 25 }, { x: -15, y: 25 }] }],
        attdefs: [att('TAG', 'V-???', 0, 27), att('DESC', 'FEED DRUM', 0, -28, 2.5, 'top')],
        pid: { kind: 'equipment', ports: [{ x: 15, y: 10 }, { x: 15, y: -20 }, { x: -15, y: 0 }], tagPrefix: 'V' },
      },
      {
        name: 'TST_PUMP',
        base: { x: 0, y: 0 },
        description: 'Centrifugal pump',
        category: 'Equipment',
        entities: [{ id: 'c', type: 'circle', layer: '0', c: { x: 0, y: 0 }, r: 7 }, L(0, 7, 10, 7)],
        attdefs: [att('TAG', 'P-???', 0, -9, 2.5, 'top')],
        pid: { kind: 'pump', ports: [{ x: -7, y: 0 }, { x: 10, y: 7 }], tagPrefix: 'P' },
      },
    ];
    doc.tx('Test blocks', () => defs.forEach((d) => doc.setBlock(d)));
    doc.clearHistory();
  });
}

/** Insert a symbol the way the library does: in an undo group, then emit 'symbol-inserted'. */
export async function placeSymbol(page, block, p, rot = 0, attribs = {}, layer) {
  return page.evaluate(
    ({ block, p, rot, attribs, layer }) => {
      const app = window.app;
      const doc = app.doc;
      const def = doc.blocks.get(block);
      const s = doc.settings.symbolScale || 1;
      const kindLayer = { valve: 'VALVES', instrument: 'INSTRUMENTS', equipment: 'EQUIPMENT', pump: 'EQUIPMENT' }[def.pid?.kind] ?? '0';
      doc.beginGroup('Insert ' + block);
      let id;
      try {
        doc.tx('Insert', () => {
          id = doc.add({
            type: 'insert',
            layer: layer ?? kindLayer,
            block,
            p,
            sx: s,
            sy: s,
            rot,
            attribs: def.attdefs.map((a) => ({ tag: a.tag, value: attribs[a.tag] ?? a.value, p: { ...a.p }, height: a.height, rot: a.rot, align: a.align, valign: a.valign })),
          }).id;
        });
        app.emit('symbol-inserted', { id, block: def });
      } finally {
        doc.endGroup();
      }
      return id;
    },
    { block, p, rot, attribs, layer },
  );
}

/** Entities as plain data. */
export async function ents(page, filter = 'true') {
  return page.evaluate((f) => {
    const fn = new Function('e', 'return ' + f);
    return [...window.app.doc.entities.values()].filter((e) => fn(e));
  }, filter);
}

export { clickWorld, worldToClient };
