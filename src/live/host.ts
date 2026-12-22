// Live view, host side: LIVESHARE starts a peer-to-peer room and streams the open drawing,
// sheet switches, the PHA register and the host's view to everyone holding the link.

import type { App } from '../app/app';
import type { ChangeSet } from '../core/document';
import type { BBox } from '../core/geom';
import { PHA_ICONS } from '../pha/icons';
import type { PhaStore } from '../pha/register';
import { type SheetManager, sheetName } from '../sheets/manager';
import { confirmDialog, openDialog, toast } from '../ui/dialog';
import { h } from '../ui/dom';
import type { Shell } from '../ui/shell';
import { ChangeTracker, LIVE_VERSION, type LiveLink, type LiveMsg, type SheetInfo, liveUrl, newLiveLink } from './protocol';
import { type LiveTransport, openTransport } from './transport';

const FLUSH_MS = 150;
const VIEW_MS = 200;

class HostSession {
  readonly url: string;
  private tracker = new ChangeTracker();
  private offs: (() => void)[] = [];
  private flushTimer = 0;
  private phaTimer = 0;
  private viewTimer = 0;
  private lastBox = '';
  private viewers = new Set<string>();
  onViewers: ((n: number) => void) | null = null;

  constructor(
    private app: App,
    private t: LiveTransport,
    link: LiveLink,
  ) {
    this.url = liveUrl(location.href, link);
    this.offs.push(
      app.doc.on('change', (ch: ChangeSet) => {
        this.tracker.add(ch);
        if (!this.flushTimer) this.flushTimer = window.setTimeout(() => this.flush(), FLUSH_MS);
      }),
    );
    const pha = this.pha();
    if (pha) this.offs.push(pha.on(() => this.schedulePha()));
    t.onJoin((p) => {
      this.viewers.add(p);
      this.onViewers?.(this.viewers.size);
      // bring existing viewers up to date first: the snapshot marks every asset as sent
      this.flush();
      this.sendFull(p);
    });
    t.onLeave((p) => {
      this.viewers.delete(p);
      this.onViewers?.(this.viewers.size);
    });
    t.onMessage((m, from) => {
      if (m.t === 'hello') {
        // a viewer whose join we missed: count it, or the snapshot would not be sent
        if (!this.viewers.has(from)) {
          this.viewers.add(from);
          this.onViewers?.(this.viewers.size);
        }
        this.flush();
        this.sendFull(from);
      }
    });
    this.viewTimer = window.setInterval(() => this.sendView(), VIEW_MS);
    const bye = () => this.send({ t: 'bye', v: LIVE_VERSION });
    window.addEventListener('pagehide', bye);
    this.offs.push(() => window.removeEventListener('pagehide', bye));
  }

  get count() {
    return this.viewers.size;
  }

  private pha(): PhaStore | undefined {
    return (window as any).pha;
  }

  private send(m: LiveMsg, to?: string) {
    if (!this.viewers.size) return;
    this.t.send(m, to);
  }

  private sheet(): SheetInfo | undefined {
    const mgr = (window as any).sheets as SheetManager | undefined;
    if (!mgr?.set || !mgr.attached || !mgr.active) return undefined;
    const s = mgr.set.sheets.find((x) => x.page === mgr.active);
    return s ? { name: sheetName(s), index: mgr.active, count: mgr.set.sheets.length } : undefined;
  }

  private sendFull(to?: string) {
    const doc = this.app.doc;
    this.send({ t: 'full', v: LIVE_VERSION, doc: this.tracker.snapshot(doc), sheet: this.sheet(), title: doc.info.title }, to);
    const pha = this.pha();
    if (pha) this.send({ t: 'pha', v: LIVE_VERSION, reg: pha.toJSON() }, to);
    this.lastBox = '';
    this.sendView(to);
  }

  private flush() {
    clearTimeout(this.flushTimer);
    this.flushTimer = 0;
    const r = this.tracker.flush(this.app.doc);
    if (!r) return;
    if ('full' in r) this.sendFull();
    else this.send({ t: 'ops', v: LIVE_VERSION, patch: r.patch });
  }

  private schedulePha() {
    clearTimeout(this.phaTimer);
    this.phaTimer = window.setTimeout(() => {
      const pha = this.pha();
      if (pha) this.send({ t: 'pha', v: LIVE_VERSION, reg: pha.toJSON() });
    }, 200);
  }

  private sendView(to?: string) {
    const b: BBox = this.app.view.visibleBBox();
    const key = [b.minX, b.minY, b.maxX, b.maxY].map((n) => n.toPrecision(6)).join(',');
    if (!to && key === this.lastBox) return;
    if (!to) this.lastBox = key;
    this.send({ t: 'view', v: LIVE_VERSION, box: b }, to);
  }

  async stop() {
    clearTimeout(this.flushTimer);
    clearTimeout(this.phaTimer);
    clearInterval(this.viewTimer);
    for (const off of this.offs) off();
    this.send({ t: 'bye', v: LIVE_VERSION });
    // give the goodbye a moment to leave before the channels close
    await new Promise((r) => setTimeout(r, 150));
    await this.t.leave().catch(() => undefined);
  }
}

export function installLiveHost(app: App, shell: Shell) {
  let session: HostSession | null = null;
  let starting = false;

  const badge = h('button', { class: 'stoggle live-badge', title: 'Live view: click for the link or to stop sharing', onclick: () => app.run('LIVESHARE') });
  badge.hidden = true;
  shell.addStatusItem(badge, 'left');
  const updBadge = () => {
    badge.hidden = !session;
    if (session) badge.textContent = `● LIVE · ${session.count} viewer${session.count === 1 ? '' : 's'}`;
    document.body.classList.toggle('live-hosting', !!session);
  };

  const stop = async () => {
    const s = session;
    if (!s) return;
    session = null;
    updBadge();
    await s.stop();
    app.message('Live view stopped.');
  };

  const showDialog = async (s: HostSession) => {
    const input = h('input', { class: 'live-url', readonly: true, value: s.url, onfocus: (e: Event) => (e.target as HTMLInputElement).select() });
    const count = h('div', { class: 'live-count' });
    const updCount = () => (count.textContent = s.count ? `${s.count} viewer${s.count === 1 ? '' : 's'} connected` : 'Waiting for viewers…');
    updCount();
    const prev = s.onViewers;
    s.onViewers = (n) => {
      prev?.(n);
      updCount();
    };
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(s.url);
        toast('Link copied', 'success', 1800);
      } catch {
        input.focus();
        input.select();
        toast('Press Ctrl+C to copy the link', 'info', 2500);
      }
    };
    const content = h(
      'div',
      { class: 'live-dlg' },
      h('p', null, 'Anyone with this link can watch the drawing as you work: redlines, node highlights, sheet changes and the PHA register. They cannot edit.'),
      h('div', { class: 'live-row' }, input, h('button', { class: 'btn primary', onclick: copy }, 'Copy link')),
      count,
      h('p', { class: 'live-note' }, 'Connections are peer to peer (WebRTC). Keep this tab open; closing it ends the session.'),
    );
    const r = await openDialog({ title: 'Share live view', content, width: 560, buttons: [{ label: 'Stop sharing', value: 'stop', danger: true }, { label: 'Done', value: 'ok', primary: true }] });
    s.onViewers = prev;
    if (r === 'stop' && (await confirmDialog('Stop sharing', 'End the live view for everyone watching?', 'Stop sharing', true))) await stop();
  };

  app.register({
    name: 'LIVESHARE',
    aliases: ['SHARELIVE', 'LIVE'],
    label: 'Share live',
    description: 'Share a live, read-only view of this drawing with a link (peer to peer)',
    icon: PHA_ICONS.share,
    transparent: true,
    repeatable: false,
    run: async () => {
      if (session) return showDialog(session);
      if (starting) return;
      starting = true;
      let s: HostSession | null = null;
      try {
        const link = newLiveLink();
        const t = await openTransport(link);
        // viewers follow the peer named in the link, so another viewer cannot take over the session
        link.host = await t.self();
        s = new HostSession(app, t, link);
        session = s;
        s.onViewers = () => updBadge();
        updBadge();
        app.message('Live view started. Share the link to let others watch.', 'success');
      } catch (e) {
        app.reportError(e);
        toast('Could not start the live view: ' + ((e as Error)?.message ?? e), 'error', 6000);
        return;
      } finally {
        starting = false;
      }
      if (s && session === s) await showDialog(s);
    },
  });
  app.register({
    name: 'LIVESTOP',
    label: 'Stop sharing',
    description: 'End the live view session',
    icon: PHA_ICONS.share,
    transparent: true,
    repeatable: false,
    run: () => stop(),
  });
  shell.addButton('output', 'export', { cmd: 'LIVESHARE', size: 'lg' });
  (window as any).liveHost = { get session() { return session; }, stop };
}
