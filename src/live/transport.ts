// Peer-to-peer transport for the live view. Production uses Trystero (WebRTC data channels,
// signaling over public Nostr relays, encrypted with the link's key). Tests can switch to a
// BroadcastChannel transport (same browser only) with localStorage 'pid-editor.live.transport' = 'local'.

import { LIVE_APP_ID, type LiveLink, type LiveMsg, isLiveMsg } from './protocol';

export interface LiveTransport {
  /**
   * This peer's id, the `from` that others see. Over Trystero it is derived from a key pair the peer
   * proves to hold when it connects, so a peer cannot pass itself off as another.
   */
  self(): Promise<string>;
  /** Send to every peer, or to the given ones. */
  send(msg: LiveMsg, to?: string | string[]): void;
  onMessage(fn: (msg: LiveMsg, from: string) => void): void;
  onJoin(fn: (peer: string) => void): void;
  onLeave(fn: (peer: string) => void): void;
  peers(): string[];
  leave(): Promise<void>;
}

export async function openTransport(link: LiveLink): Promise<LiveTransport> {
  let kind: string | null = null;
  try {
    kind = localStorage.getItem('pid-editor.live.transport');
  } catch {
    /* ignore */
  }
  return kind === 'local' ? localTransport(link) : trysteroTransport(link);
}

async function trysteroTransport(link: LiveLink): Promise<LiveTransport> {
  const { joinRoom } = await import('trystero');
  const room = joinRoom({ appId: LIVE_APP_ID, password: link.key, identity: 'none' } as any, link.room);
  const action = room.makeAction<any>('msg');
  const msgFns: ((m: LiveMsg, from: string) => void)[] = [];
  action.onMessage((data: unknown, ctx: { peerId: string }) => {
    if (isLiveMsg(data)) for (const fn of msgFns) fn(data, ctx.peerId);
  });
  return {
    self: async () => (await room.getSelf()).peerId,
    send: (msg, to) => {
      action.send(msg as any, to ? { target: to } : undefined).catch((e: unknown) => console.warn('live send failed', e));
    },
    onMessage: (fn) => void msgFns.push(fn),
    onJoin: (fn) => void room.onPeerJoin((c) => fn(c.peerId)),
    onLeave: (fn) => void room.onPeerLeave((c) => fn(c.peerId)),
    peers: () => Object.keys(room.getPeers()),
    leave: () => room.leave(),
  };
}

/** Same-browser transport over BroadcastChannel, with the same join/leave semantics. */
function localTransport(link: LiveLink): LiveTransport {
  const me = Math.random().toString(36).slice(2, 10);
  const ch = new BroadcastChannel('pid-live-' + link.room + '.' + link.key);
  const known = new Set<string>();
  const msgFns: ((m: LiveMsg, from: string) => void)[] = [];
  const joinFns: ((p: string) => void)[] = [];
  const leaveFns: ((p: string) => void)[] = [];
  const meet = (p: string) => {
    if (known.has(p)) return;
    known.add(p);
    for (const fn of joinFns) fn(p);
  };
  ch.onmessage = (e) => {
    const d = e.data as { from: string; kind: string; to?: string[]; msg?: LiveMsg };
    if (!d || d.from === me) return;
    if (d.kind === 'announce') {
      const fresh = !known.has(d.from);
      meet(d.from);
      if (fresh) ch.postMessage({ from: me, kind: 'announce' });
    } else if (d.kind === 'leave') {
      if (known.delete(d.from)) for (const fn of leaveFns) fn(d.from);
    } else if (d.kind === 'msg' && d.msg && (!d.to || d.to.includes(me))) {
      meet(d.from);
      for (const fn of msgFns) fn(d.msg, d.from);
    }
  };
  const bye = () => ch.postMessage({ from: me, kind: 'leave' });
  window.addEventListener('pagehide', bye);
  setTimeout(() => ch.postMessage({ from: me, kind: 'announce' }), 0);
  return {
    self: async () => me,
    send: (msg, to) => ch.postMessage({ from: me, kind: 'msg', to: to ? ([] as string[]).concat(to) : undefined, msg }),
    onMessage: (fn) => void msgFns.push(fn),
    onJoin: (fn) => void joinFns.push(fn),
    onLeave: (fn) => void leaveFns.push(fn),
    peers: () => [...known],
    leave: async () => {
      bye();
      window.removeEventListener('pagehide', bye);
      ch.close();
    },
  };
}
