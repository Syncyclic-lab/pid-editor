import { describe, expect, it } from 'vitest';
import { Drawing } from '../../src/core/document';
import { ChangeTracker, applyLiveDoc, liveUrl, newLiveLink, parseLiveHash } from '../../src/live/protocol';
import { PhaStore } from '../../src/pha/register';

const line = (x: number) => ({ type: 'line' as const, layer: '0', p1: { x, y: 0 }, p2: { x, y: 10 } });

/** Host drawing + tracker, and a viewer drawing that received the first snapshot. */
function pair() {
  const host = new Drawing();
  host.add(line(1));
  host.setAsset('img1', 'AAAA');
  const tr = new ChangeTracker();
  host.on('change', (ch) => tr.add(ch));
  const viewer = new Drawing();
  viewer.readOnly = true;
  applyLiveDoc(viewer, { t: 'full', v: 1, doc: tr.snapshot(host), title: 'x' }, false);
  const sync = () => {
    const r = tr.flush(host);
    if (!r) return null;
    if ('full' in r) applyLiveDoc(viewer, { t: 'full', v: 1, doc: tr.snapshot(host), title: 'x' }, true);
    else applyLiveDoc(viewer, { t: 'ops', v: 1, patch: r.patch }, true);
    return r;
  };
  const same = () => {
    const a = host.toJSON();
    const b = viewer.toJSON();
    expect(b.entities).toEqual(a.entities);
    expect(b.layers).toEqual(a.layers);
    expect(b.blocks).toEqual(a.blocks);
    expect(b.assets).toEqual(a.assets);
    expect(b.settings).toEqual(a.settings);
  };
  return { host, viewer, tr, sync, same };
}

describe('live links', () => {
  it('round-trips a room and key through the URL hash', () => {
    const l = newLiveLink();
    const url = liveUrl('https://x.test/pid-editor/#old', l);
    expect(url.startsWith('https://x.test/pid-editor/#live=')).toBe(true);
    expect(parseLiveHash(new URL(url).hash)).toEqual(l);
    const named = { ...l, host: 'Peer1234567890abcdef' };
    expect(parseLiveHash(new URL(liveUrl('https://x.test/', named)).hash)).toEqual(named);
  });
  it('rejects malformed hashes', () => {
    expect(parseLiveHash('#live=abcdefg.hijklmn.')).toBeNull();
    expect(parseLiveHash('#live=abcdefg.hijklmn.a b c d e f')).toBeNull();
    expect(parseLiveHash('')).toBeNull();
    expect(parseLiveHash('#live=abc')).toBeNull();
    expect(parseLiveHash('#live=a b c.defghijk')).toBeNull();
    expect(parseLiveHash('#other=abcdefg.hijklmn')).toBeNull();
  });
});

describe('live sync', () => {
  it('mirrors adds, edits, deletes, layers, settings and assets with patches', () => {
    const { host, viewer, sync, same } = pair();
    same();
    const a = host.add(line(2));
    host.tx('t', () => {
      host.add(line(3));
      host.modify(a.id, (e) => ({ ...e, color: '#ff0000' }) as any);
    });
    host.setLayer({ name: 'REDLINE', color: '#e0201b', linetype: 'CONTINUOUS', lineweight: 0.5, on: true, frozen: false, locked: false, plot: true });
    host.setSettings({ currentLayer: 'REDLINE' });
    host.setAsset('img2', 'BBBB');
    const r = sync();
    expect(r && 'patch' in r && r.patch.ents?.length).toBe(2);
    same();
    expect(viewer.dirty).toBe(false);
    host.remove(a.id);
    host.setAsset('img1', null);
    host.deleteLayer('REDLINE');
    sync();
    same();
    expect(viewer.entities.has(a.id)).toBe(false);
    expect(viewer.assets.has('img1')).toBe(false);
  });

  it('keeps z order so redlines draw on top', () => {
    const { host, viewer, sync } = pair();
    const top = host.add(line(5));
    const under = host.add(line(6));
    host.sendToBack([under.id]);
    sync();
    expect(viewer.sorted().map((e) => e.id)).toEqual(host.sorted().map((e) => e.id));
    expect(viewer.sorted().at(-1)!.id).toBe(top.id);
  });

  it('sends a full snapshot after the drawing is replaced (sheet switch)', () => {
    const { host, sync, same } = pair();
    const other = new Drawing();
    other.add(line(42));
    host.load(other.toJSON());
    const r = sync();
    expect(r).toEqual({ full: true });
    same();
  });

  it('only sends assets a viewer does not have yet', () => {
    const { host, tr } = pair();
    host.setAsset('img3', 'CCCC');
    const r = tr.flush(host);
    expect(r && 'patch' in r && r.patch.assets).toEqual({ img3: 'CCCC' });
  });

  it('ignores patches that arrive before the first snapshot', () => {
    const d = new Drawing();
    expect(applyLiveDoc(d, { t: 'ops', v: 1, patch: { ents: [{ ...line(1), id: 'zz', z: 1 } as any] } }, false)).toBe(false);
    expect(d.entities.has('zz')).toBe(false);
  });

  it('refuses local edits in a read-only drawing but still applies remote patches', () => {
    const d = new Drawing();
    d.readOnly = true;
    expect(() => d.add(line(1))).toThrow(/read-only/);
    d.applyRemote({ ents: [{ ...line(1), id: 'r1', z: 1 } as any] });
    expect(d.entities.has('r1')).toBe(true);
    expect(d.canUndo()).toBe(false);
  });

  it('a read-only PHA register only changes by load()', () => {
    const s = new PhaStore();
    s.readOnly = true;
    expect(() => s.addNode('Feed')).toThrow(/read-only/);
    s.load({ nodes: [{ id: 'N-1', name: 'Feed' }] });
    expect(s.reg.nodes.length).toBe(1);
  });
});
