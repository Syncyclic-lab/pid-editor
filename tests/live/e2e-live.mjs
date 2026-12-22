// Browser test for the live view: a host page shares, a second page opens the link read-only and
// mirrors drawing edits, redlines + PHA register, sheet replacement, the host's view, and the end.
//   node tests/live/e2e-live.mjs              same-browser transport (BroadcastChannel)
//   LIVE_NET=1 node tests/live/e2e-live.mjs   real peer-to-peer transport (needs internet)
import { BASE_URL, launch } from '../../scripts/e2e-helpers.mjs';

const NET = process.env.LIVE_NET === '1';
let failures = 0;
const check = (cond, msg) => {
  if (cond) console.log('  ok   ' + msg);
  else {
    failures++;
    console.log('  FAIL ' + msg);
  }
};

const browser = await launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 850 } });
await ctx.addInitScript((net) => {
  try {
    indexedDB.deleteDatabase('pid-editor');
    if (!net) localStorage.setItem('pid-editor.live.transport', 'local');
    else localStorage.removeItem('pid-editor.live.transport');
  } catch {}
}, NET);
const errors = [];
const watch = (p, who) => {
  p.on('console', (m) => m.type() === 'error' && errors.push(who + ': ' + m.text()));
  p.on('pageerror', (e) => errors.push(who + ': ' + String(e?.stack ?? e)));
};
const helpers = () => {
  const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
  window.__t = {
    tick,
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
    async until(fn, ms = 8000) {
      const t0 = performance.now();
      while (performance.now() - t0 < ms) {
        try {
          if (fn()) return true;
        } catch {}
        await tick(50);
      }
      return false;
    },
  };
};

const host = await ctx.newPage();
watch(host, 'host');
await host.goto(BASE_URL);
await host.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 30000 });
await host.evaluate(helpers);

try {
  console.log(`transport: ${NET ? 'peer to peer (Trystero)' : 'same browser'}`);
  // some content, then share from the PHA Update toolbar
  const url = await host.evaluate(async () => {
    await __t.start('LINE', ['0,0', '400,0', '400,250', '']);
    await __t.start('RECTANG', ['50,50', '150,120']);
    document.querySelector('.ws-btn[data-ws="update"]').click();
    await __t.tick(50);
    const btn = document.querySelector('.pha-toolbar [data-cmd="LIVESHARE"]');
    if (!btn) return 'no Share live button in the PHA Update toolbar';
    btn.click();
    const dlg = await __t.dialog();
    return dlg?.querySelector('.live-url')?.value;
  });
  check(/#live=[\w-]+\.[\w-]+\.[\w-]+$/.test(url ?? ''), 'Share live (PHA Update toolbar) shows a live link: ' + url);
  const badge = await host.evaluate(() => !document.querySelector('.live-badge').hidden && document.querySelector('.live-badge').textContent);
  check(/LIVE/.test(badge || ''), 'status bar shows the LIVE badge: ' + badge);

  const viewer = await ctx.newPage();
  watch(viewer, 'viewer');
  await viewer.goto(url);
  await viewer.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 30000 });
  await viewer.evaluate(helpers);
  const joined = await viewer.evaluate((ms) => __t.until(() => window.liveViewer?.connected, ms), NET ? 45000 : 8000);
  check(joined, 'viewer connects and receives the drawing');
  const hostCount = await host.evaluate(() => document.querySelector('.live-count')?.textContent);
  check(/1 viewer/.test(hostCount || ''), 'host dialog counts the viewer: ' + hostCount);
  await host.evaluate(() => [...document.querySelectorAll('.dlg button')].find((b) => b.textContent === 'Done').click());

  const hostN = await host.evaluate(() => app.doc.entities.size);
  const v1 = await viewer.evaluate(() => ({
    n: app.doc.entities.size,
    ro: app.doc.readOnly,
    ribbon: getComputedStyle(document.querySelector('.ribbon')).display,
    banner: document.querySelector('.live-banner')?.textContent,
    dirty: app.doc.dirty,
  }));
  check(v1.n === hostN && hostN > 0, `viewer mirrors the drawing (${v1.n}/${hostN} entities)`);
  check(v1.ro && v1.ribbon === 'none' && !v1.dirty, 'viewer is read-only with no ribbon and a clean drawing');
  check(/Live view/.test(v1.banner || ''), 'viewer banner: ' + v1.banner);

  // live edits: a tagged redline cloud on the host appears on the viewer with the register item
  await host.evaluate(async () => {
    const run = __t.start('RLCLOUD', ['200,100', '300,180']);
    const dlg = await __t.dialog();
    [...dlg.querySelectorAll('.pha-seg')].find((b) => b.textContent === 'Recommendation').click();
    dlg.querySelector('.pha-text').value = 'Add high level alarm';
    [...dlg.querySelectorAll('button')].find((b) => b.textContent === 'Tag').click();
    await run;
  });
  const synced = await viewer.evaluate(async (n) => {
    const ok = await __t.until(() => app.doc.entities.size > n && window.pha.reg.items.length === 1);
    const rl = [...app.doc.entities.values()].filter((e) => e.data?.['rl.id']);
    return { ok, rl: rl.length, ref: rl.find((e) => e.data['rl.ref'])?.data['rl.ref'], item: window.pha.reg.items[0], dirty: app.doc.dirty };
  }, hostN);
  check(synced.ok && synced.rl > 0 && synced.ref === 'R-1', `redline + register reach the viewer (${synced.rl} markup entities, ref ${synced.ref})`);
  check(synced.item?.text === 'Add high level alarm', 'register item text mirrored ' + JSON.stringify(synced.item));
  check(!synced.dirty, 'viewer drawing stays clean after patches');

  // deletes and undo on the host
  await host.evaluate(async () => {
    app.run('UNDO');
    await __t.tick(100);
  });
  const afterUndo = await viewer.evaluate(async (n) => {
    await __t.until(() => app.doc.entities.size === n);
    return app.doc.entities.size;
  }, hostN);
  check(afterUndo === hostN, 'host undo removes the markup on the viewer');

  // the viewer follows the host's view, until it zooms itself
  await host.evaluate(() => app.view.fit({ minX: 40, minY: 40, maxX: 160, maxY: 130 }, 0, false));
  const followed = await viewer.evaluate(async () => {
    const ok = await __t.until(() => {
      const b = app.view.visibleBBox();
      return Math.abs((b.minX + b.maxX) / 2 - 100) < 5 && Math.abs((b.minY + b.maxY) / 2 - 85) < 5;
    });
    return ok;
  });
  check(followed, 'viewer follows the host view');
  const unfollow = await viewer.evaluate(async () => {
    document.getElementById('canvas-host').dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true }));
    await __t.tick(50);
    return { follow: window.liveViewer.follow, btn: document.querySelector('.live-follow').textContent };
  });
  check(!unfollow.follow && unfollow.btn === 'Follow host', 'zooming on the viewer stops following');
  await host.evaluate(() => app.view.fit({ minX: 300, minY: 200, maxX: 420, maxY: 260 }, 0, false));
  await host.waitForTimeout(500);
  const stayed = await viewer.evaluate(() => {
    const b = app.view.visibleBBox();
    return Math.abs((b.minX + b.maxX) / 2 - 360) > 20;
  });
  check(stayed, 'viewer keeps its own view while not following');
  await viewer.evaluate(() => document.querySelector('.live-follow').click());
  const refollow = await viewer.evaluate(() => __t.until(() => Math.abs((app.view.visibleBBox().minX + app.view.visibleBBox().maxX) / 2 - 360) < 5));
  check(refollow, 'Follow host jumps back to the host view');

  // read-only: editing commands are refused, local doc edits throw
  const ro = await viewer.evaluate(async () => {
    const n = app.doc.entities.size;
    await app.run('LINE');
    await app.run('ERASE');
    let threw = false;
    try {
      app.doc.add({ type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } });
    } catch {
      threw = true;
    }
    return { same: app.doc.entities.size === n, threw, active: !!app.active };
  });
  check(ro.same && ro.threw && !ro.active, 'viewer refuses LINE / ERASE and direct edits');

  // a replaced drawing (like a sheet switch) arrives as a full snapshot
  await host.evaluate(async () => {
    app.doc.newDrawing();
    await __t.start('CIRCLE', ['10,10', '5']);
  });
  const replaced = await viewer.evaluate(() => __t.until(() => app.doc.entities.size === 1 && [...app.doc.entities.values()][0].type === 'circle'));
  check(replaced, 'drawing replacement reaches the viewer');

  // a second viewer joins mid-session and gets the current state
  const v2 = await ctx.newPage();
  watch(v2, 'viewer2');
  await v2.goto(url);
  await v2.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 30000 });
  await v2.evaluate(helpers);
  const v2ok = await v2.evaluate((net) => __t.until(() => window.liveViewer?.connected && app.doc.entities.size === 1, net ? 45000 : 8000), NET);
  check(v2ok, 'a second viewer joins mid-session');
  const count2 = await host.evaluate(() => __t.until(() => /2 viewers/.test(document.querySelector('.live-badge').textContent)));
  check(count2, 'host badge counts 2 viewers');

  // a viewer the host does not know about (its join was missed) still gets a snapshot on request
  await host.evaluate(async () => {
    const s = window.liveHost.session;
    s.viewers.clear();
    s.onViewers?.(0);
    await __t.start('LINE', ['-50,-50', '-20,-40', '']);
  });
  const hostN2 = await host.evaluate(() => app.doc.entities.size);
  const missed = await viewer.evaluate((n) => app.doc.entities.size !== n, hostN2);
  await viewer.evaluate(() => window.liveViewer.requestSnapshot());
  const caught = await viewer.evaluate((n) => __t.until(() => app.doc.entities.size === n), hostN2);
  const known = await host.evaluate(() => window.liveHost.session.viewers.size);
  check(missed && caught && known >= 1, `a viewer missed by the host recovers with a snapshot request (${known} viewer(s) known)`);

  // another peer with the link cannot replace the drawing, change it or end the session
  if (!NET) {
    await v2.evaluate((hash) => {
      const [room, key] = hash.replace('#live=', '').split('.');
      const ch = new BroadcastChannel(`pid-live-${room}.${key}`);
      const send = (msg) => ch.postMessage({ from: 'intruder', kind: 'msg', msg: { v: 1, ...msg } });
      const doc = app.doc.snapshotJSON();
      send({ t: 'full', title: 'Taken over', doc: { ...doc, assets: {}, entities: [] } });
      send({ t: 'ops', patch: { removed: [...app.doc.entities.keys()] } });
      send({ t: 'bye' });
    }, new URL(url).hash);
    await viewer.waitForTimeout(500);
    const kept = await viewer.evaluate(() => ({ n: app.doc.entities.size, host: window.liveViewer.hostId, banner: document.querySelector('.live-banner').textContent }));
    check(kept.n === hostN2 && kept.host !== 'intruder' && !/Taken over|ended/.test(kept.banner), `another peer cannot take over the session (${JSON.stringify(kept)})`);
  }

  // stop sharing: viewers are told the session ended
  await host.evaluate(() => window.liveHost.stop());
  const ended = await viewer.evaluate(() => __t.until(() => /ended/.test(document.querySelector('.live-banner').textContent)));
  check(ended, 'viewer shows that the host ended the session');
  const badgeGone = await host.evaluate(() => document.querySelector('.live-badge').hidden);
  check(badgeGone, 'LIVE badge cleared on the host');

  // a link with no host times out with a message (shortened wait: only check the connecting state)
  const lonely = await ctx.newPage();
  watch(lonely, 'lonely');
  await lonely.goto(BASE_URL + '#live=nobodyhere1.secretkey12345678');
  await lonely.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 30000 });
  const waiting = await lonely.evaluate(() => document.querySelector('.live-banner')?.dataset.state);
  check(waiting === 'wait', 'a link without a host shows it is connecting');
} catch (e) {
  failures++;
  console.log('  FAIL exception: ' + (e?.stack ?? e));
} finally {
  // a public signaling relay being down is expected: Trystero uses several
  const real = errors.filter((e) => !/favicon|Failed to load resource|WebSocket connection to 'wss:/.test(e));
  check(real.length === 0, 'no page errors' + (real.length ? ': ' + real.slice(0, 5).join(' | ') : ''));
  await browser.close();
}
console.log(failures ? `${failures} FAILED` : 'ALL PASSED');
process.exit(failures ? 1 : 0);
