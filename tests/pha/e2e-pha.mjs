// Browser test for the PHA module: workspaces, node tools, redlines + tag card, panel, CSV,
// drawing-set persistence and package round trip (including a scanned sheet).
//   node tests/pha/e2e-pha.mjs   (app server must be running; APP_URL overrides the URL)
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { closeApp, openApp } from '../../scripts/e2e-helpers.mjs';

let failures = 0;
const check = (cond, msg) => {
  if (cond) console.log('  ok   ' + msg);
  else {
    failures++;
    console.log('  FAIL ' + msg);
  }
};

/** 2-sheet package: a vector sheet and an image-only (scanned) sheet. */
async function makeSet() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([1191, 842]);
  p1.drawRectangle({ x: 20, y: 20, width: 1151, height: 802, borderWidth: 1.5 });
  for (let i = 0; i < 12; i++) p1.drawLine({ start: { x: 100, y: 200 + i * 40 }, end: { x: 900, y: 200 + i * 40 }, thickness: 1 });
  p1.drawText('PID-100-001', { x: 1000, y: 40, size: 12, font });
  const p2 = doc.addPage([1191, 842]);
  // tiny 2x2 grey PNG stretched over the page = a "scan"
  const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAAAAABX3VL4AAAADklEQVR4nGNgYGD4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'), (c) => c.charCodeAt(0));
  const img = await doc.embedPng(png);
  p2.drawImage(img, { x: 0, y: 0, width: 1191, height: 842 });
  return Array.from(await doc.save());
}

const { browser, page, errors } = await openApp();
try {
  // helpers in the page
  await page.evaluate(() => {
    const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
    window.__t = {
      tick,
      /** Start a command, feed command-line inputs, return the running promise. */
      async start(name, inputs = []) {
        const app = window.app;
        const run = app.run(name);
        for (const inp of inputs) {
          for (let i = 0; i < 200 && !app.input.pending; i++) await tick(10);
          app.input.submitText(inp);
          await tick();
        }
        return run;
      },
      async dialog() {
        for (let i = 0; i < 200 && !document.querySelector('.dlg'); i++) await tick(15);
        return document.querySelector('.dlg');
      },
      key(k) {
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
      },
      async idle() {
        for (let i = 0; i < 300 && window.app.active; i++) await tick(15);
      },
      ents(pred) {
        return [...window.app.doc.entities.values()].filter(pred);
      },
    };
  });

  console.log('workspaces');
  const ws = await page.evaluate(async () => {
    document.querySelector('.ws-btn[data-ws="prep"]').click();
    await __t.tick(50);
    const prep = { ws: document.body.dataset.workspace, ribbon: getComputedStyle(document.querySelector('nav.ribbon')).display, bar: getComputedStyle(document.querySelector('.pha-toolbar')).display, tools: [...document.querySelectorAll('.pha-toolbar .pha-tool')].map((b) => b.dataset.cmd) };
    return { prep, last: localStorage.getItem('pid-editor.pha.workspace') };
  });
  check(ws.prep.ws === 'prep' && ws.prep.ribbon === 'none' && ws.prep.bar === 'flex', 'PHA Prep hides the ribbon and shows the PHA toolbar');
  check(ws.prep.tools.includes('NODELINE') && !ws.prep.tools.includes('RLCLOUD'), 'Prep toolbar has node tools only ' + JSON.stringify(ws.prep.tools));
  check(ws.last === 'prep', 'workspace remembered');

  console.log('nodes');
  const nodes = await page.evaluate(async () => {
    const run = __t.start('NODELINE');
    const dlg = await __t.dialog(); // no node yet -> new node dialog
    const inputs = dlg.querySelectorAll('input');
    inputs[1].value = 'Cooling water supply';
    [...dlg.querySelectorAll('button')].find((b) => b.textContent === 'OK').click();
    for (const p of ['100,100', '300,100', '300,200', '']) {
      for (let i = 0; i < 200 && !window.app.input.pending; i++) await __t.tick(10);
      window.app.input.submitText(p);
      await __t.tick();
    }
    await run;
    const line = __t.ents((e) => e.data?.['pha.kind'] === 'line')[0];
    await __t.start('NODEAREA', ['400,100', '500,180']);
    await __t.start('NODEFLAG', ['100,100']);
    const pha = window.pha;
    const n2 = pha.addNode('Tower basin');
    await __t.start('NODELINE', ['100,300', '400,300', '']);
    const lines = __t.ents((e) => e.data?.['pha.kind'] === 'line');
    const area = __t.ents((e) => e.data?.['pha.kind'] === 'area');
    const flag = __t.ents((e) => e.data?.['pha.kind'] === 'boundary');
    // erase the area
    const areaPoly = area.find((e) => e.type === 'polyline');
    __t.start('NODEERASE');
    for (let i = 0; i < 200 && window.app.input.pending?.req.kind !== 'entity'; i++) await __t.tick(10);
    const s = window.app.view.toScreen({ x: 400, y: 140 });
    const r = window.app.renderer.over.getBoundingClientRect();
    return { node1: pha.reg.nodes[0], n2: n2.id, line: line && { layer: line.layer, color: line.color, linetype: line.linetype, opacity: line.opacity, pts: line.pts.length }, lines: lines.map((l) => [l.data['pha.node'], l.color, l.linetype]), area: area.map((e) => e.type), flag: flag.map((e) => e.type), areaClient: { x: r.left + s.x, y: r.top + s.y }, areaId: areaPoly?.id };
  });
  check(nodes.node1.id === 'N-1' && nodes.node1.name === 'Cooling water supply', 'first node created from the prompt: N-1 Cooling water supply');
  check(nodes.line && nodes.line.layer === 'PHA-NODES' && nodes.line.color === '#2563eb' && nodes.line.linetype === 'CONTINUOUS' && nodes.line.opacity === 0.45 && nodes.line.pts === 3, 'line highlight in node 1 style, translucent ' + JSON.stringify(nodes.line));
  check(nodes.lines.length === 2 && nodes.lines[1][0] === 'N-2' && nodes.lines[1][1] === '#f97316', 'second node gets the next distinct color');
  check(nodes.area.includes('hatch') && nodes.area.includes('polyline'), 'area highlight = translucent fill + outline');
  check(nodes.flag.includes('text') && nodes.flag.length >= 4, 'boundary flag with node number');
  await page.mouse.move(nodes.areaClient.x, nodes.areaClient.y);
  await page.mouse.click(nodes.areaClient.x, nodes.areaClient.y);
  const erased = await page.evaluate(async () => {
    window.app.run('NODESELECT');
    await __t.idle();
    return { area: __t.ents((e) => e.data?.['pha.kind'] === 'area').length, others: __t.ents((e) => e.data?.['pha.kind'] === 'line').length };
  });
  check(erased.area === 0 && erased.others === 2, 'NODEERASE removes the picked highlight group only');

  const limit = await page.evaluate(async () => {
    const pha = window.pha;
    while (pha.reg.nodes.length < 60) pha.addNode('n');
    let msg = '';
    try {
      pha.addNode('61st');
    } catch (e) {
      msg = e.message;
    }
    const run = __t.start('PHANODE');
    await __t.tick(200);
    const dlg = document.querySelector('.dlg');
    await run;
    const toast = document.querySelector('.toast')?.textContent ?? '';
    for (const n of pha.reg.nodes.slice(2)) pha.removeNode(n.id);
    pha.setCurrentNode('N-1');
    return { count: 60, msg, dlg: !!dlg, toast };
  });
  check(/up to 60 nodes/.test(limit.msg) && !limit.dlg && /60 nodes/.test(limit.toast), 'the 61st node is refused (no dialog, message shown)');

  console.log('redlines');
  const rl = await page.evaluate(async () => {
    document.querySelector('.ws-btn[data-ws="update"]').click();
    await __t.tick(50);
    const tools = [...document.querySelectorAll('.pha-toolbar .pha-tool')].map((b) => b.dataset.cmd);
    const curLayer = window.app.doc.settings.currentLayer;
    // cloud -> tag as new recommendation
    let run = __t.start('RLCLOUD', ['600,500', '700,560']);
    let dlg = await __t.dialog();
    const ref1 = dlg.querySelector('.pha-ref').value;
    dlg.querySelector('.pha-text').value = 'Add high level alarm on V-2601';
    dlg.querySelector('.pha-prio').value = 'H';
    [...dlg.querySelectorAll('button')].find((b) => b.textContent === 'Tag').click();
    await run;
    // second cloud: card pre-filled with the last ref; Enter accepts
    run = __t.start('RLCLOUD', ['750,500', '820,540']);
    dlg = await __t.dialog();
    const pre = dlg.querySelector('.pha-ref').value;
    dlg.querySelector('.pha-ref').focus();
    __t.key('Enter');
    await run;
    // delete markup -> clarification
    run = __t.start('RLDELETE', ['200,600', '260,650']);
    dlg = await __t.dialog();
    [...dlg.querySelectorAll('.pha-seg')].find((b) => b.textContent === 'Clarification').click();
    const cref = dlg.querySelector('.pha-ref').value;
    dlg.querySelector('.pha-text').value = 'Valve shown twice';
    [...dlg.querySelectorAll('button')].find((b) => b.textContent === 'Tag').click();
    await run;
    // note -> Esc leaves it untagged
    run = __t.start('RLNOTE', ['900,600', '950,640', 'Check line size']);
    dlg = await __t.dialog();
    __t.key('Escape');
    await run;
    // add (red linework): Enter re-uses the last choice (C-1)
    run = __t.start('RLADD', ['100,700', '200,700', '200,750', '']);
    dlg = await __t.dialog();
    dlg.querySelector('.pha-ref').focus();
    __t.key('Enter');
    await run;
    const red = __t.ents((e) => e.data?.['rl.id']);
    const groups = {};
    for (const e of red) (groups[e.data['rl.id']] ??= []).push(e);
    const g = Object.values(groups).map((es) => ({ kind: es[0].data['rl.kind'], ref: es.find((e) => e.data['rl.ref'])?.data['rl.ref'] ?? null, bubble: es.filter((e) => e.data['rl.part'] === 'bubble').map((e) => e.type + (e.text ? ':' + e.text : '')), layer: [...new Set(es.map((e) => e.layer))] }));
    const items = window.pha.reg.items.map((i) => [i.ref, i.type, i.priority ?? '', i.text]);
    // undo removes the whole last markup (one step)
    const before = __t.ents((e) => e.data?.['rl.id']).length;
    await window.app.run('U');
    const after = __t.ents((e) => e.data?.['rl.id']).length;
    await window.app.run('REDO');
    const afterRedo = __t.ents((e) => e.data?.['rl.id']).length;
    return { tools, curLayer, ref1, pre, cref, g, items, before, after, afterRedo, layerColor: window.app.doc.layers.get('REDLINE')?.color };
  });
  check(rl.tools.includes('RLCLOUD') && rl.tools.includes('RLNOTE') && !rl.tools.some((t) => t.startsWith('NODE')), 'PHA Update toolbar has the redline tools and no node tools');
  check(rl.curLayer === 'REDLINE' && rl.layerColor === '#e0201b', 'Update draws on the red REDLINE layer');
  check(rl.ref1 === 'R-1' && rl.pre === 'R-1' && rl.cref === 'C-1', 'card suggests R-1, then re-offers the last ref, C-1 for clarifications');
  const clouds = rl.g.filter((x) => x.kind === 'cloud');
  check(clouds.length === 2 && clouds.every((x) => x.ref === 'R-1' && x.bubble.includes('text:R-1')), 'both clouds tagged R-1 with a bubble');
  check(rl.g.some((x) => x.kind === 'delete' && x.ref === 'C-1'), 'delete markup tagged as clarification C-1');
  check(rl.g.some((x) => x.kind === 'note' && x.ref === null && x.bubble.length === 0), 'Esc leaves the note untagged');
  check(rl.g.some((x) => x.kind === 'add' && x.ref === 'C-1'), 'Enter tags the next markup with the last choice (C-1)');
  check(rl.g.every((x) => x.layer.length === 1 && x.layer[0] === 'REDLINE'), 'all markups on REDLINE');
  check(JSON.stringify(rl.items) === JSON.stringify([['R-1', 'recommendation', 'H', 'Add high level alarm on V-2601'], ['C-1', 'clarification', '', 'Valve shown twice']]), 'register: ' + JSON.stringify(rl.items));
  check(rl.after < rl.before && rl.afterRedo === rl.before, `undo removes the last markup in one step (${rl.before} -> ${rl.after} -> ${rl.afterRedo})`);

  console.log('node list button');
  const nl = await page.evaluate(async () => {
    const tabOn = () => document.querySelector('.pha-tab.on')?.textContent ?? '';
    const right = document.querySelector('.pha-panel')?.closest('.dock');
    window.app.run('PHAPANEL');
    await __t.tick(100);
    const first = tabOn();
    right?.classList.add('collapsed');
    await window.app.run('PHANODES');
    await __t.tick(100);
    const second = tabOn();
    const open = !right?.classList.contains('collapsed');
    // already on the PHA panel: Node list still switches tabs
    window.app.run('PHAPANEL');
    await __t.tick(100);
    await window.app.run('PHANODES');
    await __t.tick(100);
    return { first, second, third: tabOn(), open };
  });
  check(nl.first.startsWith('Recommendations') && nl.second.startsWith('Nodes') && nl.third.startsWith('Nodes') && nl.open, 'Node list opens the Nodes tab ' + JSON.stringify(nl));

  console.log('panel + CSV');
  const panel = await page.evaluate(async () => {
    window.app.run('PHAPANEL');
    await __t.tick(400);
    const p = document.querySelector('.pha-panel');
    const secs = [...p.querySelectorAll('.pha-sec')].map((s) => s.textContent);
    const r1 = [...p.querySelectorAll('.pha-item')].find((i) => i.querySelector('b')?.textContent === 'R-1');
    const count = r1?.querySelector('.pha-count')?.textContent;
    window.app.clearSelection();
    r1.click();
    await __t.tick(100);
    const sel = [...window.app.selection].map((id) => window.app.doc.entities.get(id)?.data?.['rl.ref']);
    let saved = null;
    window.app.saveBlob = async (blob, name) => (saved = { name, text: await blob.text() });
    await window.app.run('PHACSV');
    const csv = saved;
    await window.app.run('PHANODECSV');
    return { secs, count, sel, csv, nodes: saved };
  });
  check(panel.secs.some((s) => s.startsWith('Recommendations')) && panel.secs.some((s) => s.startsWith('Untagged')), 'panel sections ' + JSON.stringify(panel.secs));
  check(panel.count === '2 markups', 'R-1 lists its 2 markups (' + panel.count + ')');
  check(panel.sel.length > 0 && panel.sel.every((r) => r === 'R-1'), 'clicking R-1 selects its markup');
  check(/^﻿?Ref,Type,Node,Node name,Priority,Text,Markups,Sheets\r\nR-1,Recommendation,N-1,Cooling water supply,H,Add high level alarm on V-2601,2,/.test(panel.csv.text), 'recommendations CSV');
  check(/N-2,Tower basin,#f97316,CONTINUOUS/.test(panel.nodes.text), 'node CSV');
  const props = await page.evaluate(() => JSON.parse(window.app.doc.info.props?.pha ?? 'null'));
  check(props && props.items.length === 2 && props.nodes.length === 2 && props.workspace === 'update', 'single drawing keeps the register in the drawing (saved with .pidx)');

  console.log('drawing set: scan sheet, persistence, package round trip');
  const bytes = await makeSet();
  const set = await page.evaluate(async (bytes) => {
    const app = window.app;
    const file = new File([new Uint8Array(bytes)], 'PHA test set.pdf', { type: 'application/pdf' });
    // the current drawing has unsaved markups: the discard question must be reachable (not under the spinner)
    const opening = app.openFile(file, 'open');
    const ask = await __t.dialog();
    const askText = ask?.textContent ?? '';
    const busyShown = [...document.querySelectorAll('.busy')].some((b) => getComputedStyle(b).display !== 'none');
    [...ask.querySelectorAll('button')].find((b) => b.textContent === 'Discard').click();
    await opening;
    const mgr = window.sheets;
    const ws0 = window.pha.reg.workspace;
    const fresh = window.pha.reg.items.length === 0 && window.pha.reg.nodes.length === 0;
    window.pha.addNode('Feed');
    // markup on the scanned sheet 2 (underlay only)
    await mgr.openSheet(2);
    const scanTypes = [...new Set(__t.ents(() => true).map((e) => e.type))];
    let run = __t.start('RLCLOUD', ['300,300', '400,380']);
    let dlg = await __t.dialog();
    dlg.querySelector('.pha-text').value = 'Scan sheet recommendation';
    [...dlg.querySelectorAll('button')].find((b) => b.textContent === 'Tag').click();
    await run;
    // a node tool typed in PHA Update goes on in PHA Prep
    await __t.start('NODELINE', ['100,100', '200,100', '']);
    const wsTyped = window.pha.reg.workspace;
    document.querySelector('.ws-btn[data-ws="update"]').click();
    await __t.idle();
    await mgr.openSheet(1);
    run = __t.start('RLCLOUD', ['100,100', '150,150']);
    dlg = await __t.dialog();
    dlg.querySelector('.pha-ref').focus();
    __t.key('Enter');
    await run;
    await __t.tick(600);
    // an edit is in the stored sheet as soon as it is asked for (no wait for the 2.5 s timer)
    app.doc.add({ type: 'line', layer: '0', p1: { x: 11, y: 13 }, p2: { x: 61, y: 13 } });
    const stored = await mgr.sheetJSON(1);
    const persisted = !!stored?.entities.some((e) => e.type === 'line' && e.p1.x === 11 && e.p1.y === 13);
    const cleanAfter = !app.doc.dirty;
    // workspace layer switch: a settings change the layer UI hears, not an unsaved edit
    let layerChanges = 0;
    const off = app.doc.on('change', (ch) => ch.settings && ch.settingKeys.has('currentLayer') && layerChanges++);
    document.querySelector('.ws-btn[data-ws="edit"]').click();
    await __t.tick(50);
    const editLayer = app.doc.settings.currentLayer;
    document.querySelector('.ws-btn[data-ws="update"]').click();
    await __t.tick(50);
    const updLayer = app.doc.settings.currentLayer;
    const layerDirty = app.doc.dirty;
    off();
    const panelSheets =[...document.querySelectorAll('.pha-panel .pha-item')].find((i) => i.querySelector('b')?.textContent === 'R-1')?.querySelector('.pha-item-sheets')?.textContent;
    const meta = mgr.set.pha;
    // export full package
    let saved = null;
    app.saveBlob = async (blob, name) => (saved = { name, bytes: Array.from(new Uint8Array(await blob.arrayBuffer())) });
    const exp = app.run('SHEETEXPORT');
    const d = await __t.dialog();
    const sel = d.querySelector('select');
    if (sel) {
      sel.value = 'full';
      sel.dispatchEvent(new Event('change'));
    }
    [...d.querySelectorAll('button')].find((b) => /export/i.test(b.textContent)).click();
    for (let i = 0; i < 400 && !saved; i++) await __t.tick(50);
    await exp;
    return { wsTyped, persisted, cleanAfter, layerChanges, editLayer, updLayer, layerDirty, askText, busyShown, ws0, fresh, scanTypes, panelSheets, meta: meta && { items: meta.items.map((i) => i.ref), nodes: meta.nodes.map((n) => n.id), ws: meta.workspace }, pkg: saved?.bytes ?? null };
  }, bytes);
  check(/Discard unsaved changes/.test(set.askText) && !set.busyShown, 'opening a set over unsaved work asks once, above the spinner');
  check(set.ws0 === 'update' && set.fresh, 'a new set starts empty in the last-used workspace');
  check(set.scanTypes.join() === 'image' || set.scanTypes.includes('image'), 'sheet 2 is a scan (underlay) ' + set.scanTypes);
  check(set.meta && set.meta.items.join() === 'R-1' && set.meta.nodes.join() === 'N-1' && set.meta.ws === 'update', 'register stored with the set ' + JSON.stringify(set.meta));
  check(/^PID-100-001, Page 2$|^Page 2, PID-100-001$/.test(set.panelSheets ?? ''), 'R-1 markups listed on both sheets: ' + set.panelSheets);
  check(set.wsTyped === 'prep', 'a node tool typed in PHA Update switches to PHA Prep');
  check(!!set.pkg, 'package exported');
  check(set.persisted && set.cleanAfter, 'an edit is stored with the sheet as soon as it is read back');
  check(set.layerChanges === 2 && set.editLayer !== 'REDLINE' && set.updLayer === 'REDLINE' && !set.layerDirty, `workspace switches the current layer as a settings change (${set.editLayer} → ${set.updLayer}, ${set.layerChanges} changes, dirty=${set.layerDirty})`);

  const back = await page.evaluate(async (bytes) => {
    const app = window.app;
    // forget the set in this browser so the package itself must restore it
    const mgr = window.sheets;
    const id = mgr.set.id;
    await mgr.close();
    {
      await new Promise((res) => {
        const r = indexedDB.open('pid-editor');
        r.onsuccess = () => {
          const db = r.result;
          const tx = db.transaction('kv', 'readwrite');
          const st = tx.objectStore('kv');
          const req = st.getAllKeys();
          req.onsuccess = () => {
            for (const k of req.result) if (String(k).startsWith('set')) st.delete(k);
          };
          tx.oncomplete = () => (db.close(), res());
        };
      });
    }
    window.pha.load(null);
    await app.openFile(new File([new Uint8Array(bytes)], 'PHA test set (updated).pdf', { type: 'application/pdf' }), 'open');
    await __t.tick(300);
    const reg = window.pha.reg;
    const s1 = __t.ents((e) => e.data?.['rl.ref'] === 'R-1').length;
    await mgr.openSheet(2);
    const s2 = __t.ents((e) => e.data?.['rl.ref'] === 'R-1').length;
    const nodesOn2 = __t.ents((e) => e.data?.['pha.node'] === 'N-1').length;
    return { sameId: mgr.set.id !== id, items: reg.items.map((i) => i.ref + ':' + i.text), nodes: reg.nodes.map((n) => n.id + ':' + n.name), s1, s2, nodesOn2 };
  }, set.pkg);
  check(back.items.join('|') === 'R-1:Scan sheet recommendation' && back.nodes.join() === 'N-1:Feed', 'reopened package restores the register ' + JSON.stringify(back));
  check(back.s1 > 0 && back.s2 > 0 && back.nodesOn2 > 0, 'reopened package restores markups and highlights on both sheets');

  console.log('console errors:', errors.length ? errors : 'none');
  check(errors.length === 0, 'no console errors');
} finally {
  await closeApp(browser);
}
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
