// Live view, viewer side: opened from a `#live=<room>.<key>` link. The app runs read-only and
// mirrors the host's drawing, sheet, PHA register and (while following) the host's view.

import type { App } from '../app/app';
import type { PhaStore } from '../pha/register';
import { h } from '../ui/dom';
import type { Shell } from '../ui/shell';
import { LIVE_VERSION, type LiveLink, type LiveMsg, applyLiveDoc } from './protocol';
import { type LiveTransport, openTransport } from './transport';
import './live.css';

/** Commands a viewer may run: looking, measuring and exporting the PHA register. */
const VIEW_COMMANDS = new Set([
  'ZOOM', 'ZOOMEXTENTS', 'ZOOMWINDOW', 'ZOOMPREVIOUS', 'ZOOMIN', 'ZOOMOUT', 'PAN', 'REGEN', 'GRID', 'LWDISPLAY', 'THEME',
  'HELP', 'DIST', 'ID', 'LIST', 'SELECT', 'SELECTALL', 'PHAPANEL', 'PHANODES', 'PHACSV', 'PHANODECSV', 'LIVEFOLLOW',
]);
/** Commands that move the view: running one stops following the host. */
const NAV_COMMANDS = new Set(['ZOOM', 'ZOOMEXTENTS', 'ZOOMWINDOW', 'ZOOMPREVIOUS', 'ZOOMIN', 'ZOOMOUT', 'PAN']);

const CONNECT_TIMEOUT_MS = 20000;

/** Lock the app down before modules register: no edits, no autosave, no file drops. */
export function prepareViewer(app: App) {
  document.body.classList.add('live-viewer');
  const run = app.run.bind(app);
  app.run = (name: string) => {
    const def = app.commands.get(name);
    if (def && !VIEW_COMMANDS.has(def.name)) {
      app.message(`${def.name} is not available in a live view (read-only).`, 'warn');
      return Promise.resolve();
    }
    if (def && NAV_COMMANDS.has(def.name)) app.emit('live-unfollow');
    return run(name);
  };
  // editing paths that do not go through commands: grips, double-click editors, opening files
  app.startGripEdit = () => {};
  app.editEntity = async () => {};
  app.openFile = async () => {};
}

export async function startViewer(app: App, shell: Shell, link: LiveLink) {
  // modules have set up their defaults by now; from here only the host changes the drawing
  app.doc.readOnly = true;
  let follow = true;
  let haveFull = false;
  // named in the link; a link without it is bound to the first peer that sends a drawing
  let hostId: string | null = link.host ?? null;
  let ended = false;
  let lastBox: LiveMsg & { t: 'view' } | null = null;

  const state = h('span', { class: 'live-state' }, 'Connecting…');
  const where = h('span', { class: 'live-where' });
  const followBtn = h('button', { class: 'live-follow on', title: 'Follow the host’s view', onclick: () => setFollow(!follow) }, 'Following host');
  const phaBtn = h('button', { class: 'live-pha', title: 'Show the PHA register', onclick: () => app.run('PHAPANEL') }, 'PHA register');
  const banner = h('div', { class: 'live-banner' }, h('span', { class: 'live-dot' }), h('b', null, 'Live view'), state, where, h('span', { class: 'live-sp' }), phaBtn, followBtn);
  shell.canvasHost.append(banner);

  const setState = (text: string, kind: 'ok' | 'wait' | 'bad' = 'ok') => {
    state.textContent = text;
    banner.dataset.state = kind;
  };
  const applyView = () => {
    if (follow && lastBox) app.view.fit(lastBox.box, 0, false);
  };
  const setFollow = (on: boolean) => {
    follow = on;
    followBtn.classList.toggle('on', on);
    followBtn.textContent = on ? 'Following host' : 'Follow host';
    applyView();
  };
  app.on('live-unfollow', () => setFollow(false));
  app.register({ name: 'LIVEFOLLOW', label: 'Follow host', description: 'Follow the host’s view in a live session', transparent: true, run: () => setFollow(true) });
  // the viewer's own zoom / pan stops following
  const host = shell.canvasHost;
  host.addEventListener('wheel', () => follow && setFollow(false), { capture: true, passive: true });
  host.addEventListener('pointerdown', (e) => e.button === 1 && follow && setFollow(false), { capture: true });

  // only the PHA panel: the symbol library, properties and layer panels are for editing
  const panels: Map<string, { tab: HTMLElement }> | undefined = (shell as any).panels;
  for (const [id, p] of panels ?? []) if (id !== 'pha') p.tab.style.display = 'none';
  shell.showPanel('pha');
  app.renderer.resize();

  // the PHA register is the host's: no edits from the panel
  const pha = (window as any).pha as PhaStore | undefined;
  if (pha) pha.readOnly = true;
  document.addEventListener(
    'contextmenu',
    (e) => {
      if ((e.target as Element)?.closest?.('.pha-panel')) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true,
  );

  setState('Connecting to the host…', 'wait');
  let t: LiveTransport;
  try {
    t = await openTransport(link);
  } catch (e) {
    console.error(e);
    setState('Could not start the live connection: ' + ((e as Error)?.message ?? e), 'bad');
    return;
  }
  const timeout = window.setTimeout(() => {
    if (!haveFull && !ended) setState('Can’t reach the host. Check the link, or ask the host to keep the drawing open and share again.', 'bad');
  }, CONNECT_TIMEOUT_MS);
  // ask for a snapshot if joining did not bring one (the host missed our join)
  let helloTimer = 0;
  let hostConnected = false;
  t.onJoin(() => {
    clearTimeout(helloTimer);
    helloTimer = window.setTimeout(() => !hostConnected && !ended && t.send({ t: 'hello', v: LIVE_VERSION }), 4000);
  });
  t.onLeave((p) => {
    if (p !== hostId) return;
    hostConnected = false;
    if (!ended) setState('Host disconnected. Waiting for it to come back…', 'wait');
  });
  t.onMessage((m, from) => {
    if (ended || m.t === 'hello') return;
    // everyone with the link is in the room: only the host may change what is shown
    if (hostId && from !== hostId) return;
    if (m.t === 'bye') {
      if (!hostId) return;
      ended = true;
      setState('The host ended the live session. What you see is the last state shared.', 'bad');
      followBtn.disabled = true;
      void t.leave();
      return;
    }
    if (m.t === 'full') {
      hostId = from;
      hostConnected = true;
      clearTimeout(helloTimer);
      clearTimeout(timeout);
      const first = !haveFull;
      applyLiveDoc(app.doc, m, haveFull);
      haveFull = true;
      setState(m.sheet?.name || m.title || 'Untitled');
      where.textContent = m.sheet?.count ? `· sheet ${m.sheet.index} of ${m.sheet.count}` : '';
      document.title = `Live: ${m.sheet?.name ?? m.title} – P&ID Studio`;
      if (first && !lastBox) app.zoomExtents();
      applyView();
      return;
    }
    if (!hostId) return;
    if (m.t === 'ops') applyLiveDoc(app.doc, m, haveFull);
    else if (m.t === 'pha') pha?.load(m.reg as any);
    else if (m.t === 'view') {
      lastBox = m;
      applyView();
    }
  });
  (window as any).liveViewer = {
    get follow() { return follow; },
    get hostId() { return hostId; },
    get connected() { return haveFull; },
    /** Ask the host for a fresh snapshot (the same request sent when a join is missed). */
    requestSnapshot: () => t.send({ t: 'hello', v: LIVE_VERSION }),
  };
}
