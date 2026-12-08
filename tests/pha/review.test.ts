import { describe, expect, it } from 'vitest';
import { Drawing } from '../../src/core/document';
import { normalizeRegister } from '../../src/pha/register';
import { validStyle } from '../../src/pha/styles';

describe('silent drawing metadata', () => {
  it('setInfoSilent marks the drawing unsaved, emits, and is not undoable', () => {
    const d = new Drawing();
    d.add({ type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } } as any);
    d.savedRevision = d.revision;
    const seen: boolean[] = [];
    d.on('change', (ch) => seen.push(ch.info));
    d.setInfoSilent({ props: { pha: '{"v":1}' } });
    expect(d.dirty).toBe(true);
    expect(seen).toEqual([true]);
    expect(d.info.props?.pha).toBe('{"v":1}');
    d.undo();
    // the undo removed the line, not the metadata
    expect(d.entities.size).toBe(0);
    expect(d.info.props?.pha).toBe('{"v":1}');
  });

  it('setInfoSilent inside a transaction reports with it', () => {
    const d = new Drawing();
    const seen: boolean[] = [];
    d.on('change', (ch) => seen.push(ch.info));
    d.tx('x', () => d.setInfoSilent({ props: { a: '1' } }));
    expect(seen).toEqual([true]);
    expect(d.dirty).toBe(true);
  });

  it('setSettingsSilent emits a settings change without making the drawing unsaved', () => {
    const d = new Drawing();
    d.setLayer({ name: 'REDLINE', color: '#ff0000', linetype: 'CONTINUOUS', lineweight: 0.25, on: true, frozen: false, locked: false, plot: true } as any);
    d.savedRevision = d.revision;
    const depth = (d as any).undoStack.length;
    const keys: string[][] = [];
    d.on('change', (ch) => ch.settings && keys.push([...ch.settingKeys]));
    d.setSettingsSilent({ currentLayer: 'REDLINE' });
    d.setSettingsSilent({ currentLayer: 'REDLINE' }); // no change, no event
    expect(keys).toEqual([['currentLayer']]);
    expect(d.settings.currentLayer).toBe('REDLINE');
    expect(d.dirty).toBe(false);
    expect((d as any).undoStack.length).toBe(depth);
  });
});

describe('PHA register from untrusted sources', () => {
  it('drops node styles that are not a hex color and a known line type', () => {
    const r = normalizeRegister({
      nodes: [
        { id: 'N-1', name: 'a', style: { color: '"><img src=x onerror=alert(1)>', linetype: 'CONTINUOUS' } },
        { id: 'N-2', name: 'b', style: { color: '#12ab9f', linetype: 'DASHED' } },
        { id: 'N-3', name: 'c', style: { color: '#123456', linetype: 'url(javascript:x)' } },
      ],
    } as any);
    expect(r.nodes[0].style).toBeUndefined();
    expect(r.nodes[1].style).toEqual({ color: '#12ab9f', linetype: 'DASHED' });
    expect(r.nodes[2].style).toBeUndefined();
    expect(validStyle(null)).toBeUndefined();
  });
});

describe('undo restores only what a step changed in drawing info', () => {
  const phaOf = (d: Drawing) => d.info.props?.pha;

  it('a title rename undone and redone keeps the current PHA register', () => {
    const d = new Drawing();
    d.setInfoSilent({ props: { pha: 'P1' } });
    d.setInfo({ title: 'Cooling water' });
    d.setInfoSilent({ props: { ...d.info.props, pha: 'P2' } });
    d.undo();
    expect(d.info.title).toBe('Untitled');
    expect(phaOf(d)).toBe('P2');
    d.redo();
    expect(d.info.title).toBe('Cooling water');
    expect(phaOf(d)).toBe('P2');
  });

  it('a props write that copies the register (revision log) keeps the current one', () => {
    const d = new Drawing();
    d.setInfoSilent({ props: { pha: 'P1' } });
    d.setInfo({ props: { ...(d.info.props ?? {}), revlog: '[1]' } });
    d.setInfoSilent({ props: { ...d.info.props, pha: 'P2' } });
    d.undo();
    expect(d.info.props?.revlog).toBeUndefined();
    expect(phaOf(d)).toBe('P2');
    d.redo();
    expect(d.info.props?.revlog).toBe('[1]');
    expect(phaOf(d)).toBe('P2');
  });

  it('two info edits in one transaction end on the second, and undo returns to the start', () => {
    const d = new Drawing();
    d.tx('t', () => {
      d.setInfo({ title: 'A' });
      d.setInfo({ title: 'Untitled' });
    });
    expect(d.info.title).toBe('Untitled');
    d.tx('t2', () => {
      d.setInfo({ title: 'B' });
      d.setInfo({ title: 'C' });
    });
    expect(d.info.title).toBe('C');
    d.undo();
    expect(d.info.title).toBe('Untitled');
  });

  it('a key removed by a step is removed again on redo and comes back on undo', () => {
    const d = new Drawing();
    d.setInfo({ fileName: 'a.pidx', props: { x: '1', y: '2' } });
    d.setInfo({ fileName: undefined, props: { y: '2' } });
    expect(d.info.fileName).toBeUndefined();
    expect(d.info.props).toEqual({ y: '2' });
    d.undo();
    expect(d.info.fileName).toBe('a.pidx');
    expect(d.info.props).toEqual({ x: '1', y: '2' });
    d.redo();
    expect('fileName' in d.info && d.info.fileName !== undefined).toBe(false);
    expect(d.info.props).toEqual({ y: '2' });
  });
});
