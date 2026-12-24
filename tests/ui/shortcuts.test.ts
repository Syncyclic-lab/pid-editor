import { describe, expect, it } from 'vitest';
import type { CommandDef } from '../../src/app/commands';
import { COMMON, boundKeys, commonKeys, filterSections, shortForm, toolKeys, typedForms } from '../../src/ui/shortcuts';

const def = (name: string, ...aliases: string[]) => ({ name, aliases, label: name.toLowerCase(), run: () => {} }) as CommandDef;
const cmds = (sections: { items: { cmd?: string }[] }[]) => sections.flatMap((s) => s.items.map((i) => i.cmd));

describe('shortcut index', () => {
  it('lists every key the keyboard answers to', () => {
    const listed = COMMON.flatMap((s) => s.items.map((i) => `${i.cmd} ${i.keys.join('+')}`));
    for (const k of boundKeys()) expect(listed).toContain(`${k.cmd} ${k.keys.join('+')}`);
  });

  it('gives each workspace its own tool letters, each used once', () => {
    for (const w of ['edit', 'prep', 'update'] as const) {
      const keys = toolKeys(w).items.map((i) => i.keys[0]);
      expect(new Set(keys).size).toBe(keys.length);
    }
    const label = (w: 'edit' | 'prep' | 'update', k: string) => toolKeys(w).items.find((i) => i.keys[0] === k)?.label;
    expect([label('edit', 'A'), label('prep', 'A'), label('update', 'A')]).toEqual(['Valve', 'Highlight area', 'Valve']);
  });

  it('leaves out of PHA Prep what cannot run there', () => {
    expect(cmds(commonKeys('edit'))).toContain('PASTECLIP');
    expect(cmds(commonKeys('prep'))).not.toContain('PASTECLIP');
    expect(cmds(commonKeys('prep'))).toContain('UNDO');
  });

  it('sorts typed forms by workspace and subject, each command once', () => {
    const all = [def('TRIM', 'TR'), def('ZOOM', 'Z'), def('RLPEN', 'PEN'), def('PHANODE', 'NODE'), def('CADPLACE'), def('EDITMODE')];
    const subjects = [{ title: 'Modify', cmds: ['TRIM'] }, { title: 'Again', cmds: ['TRIM', 'RLPEN'] }];
    expect(typedForms('edit', all, subjects).map((s) => [s.title, cmds([s])])).toEqual([['Workspaces', ['EDITMODE']], ['Modify', ['TRIM']], ['More', ['ZOOM']]]);
    expect(cmds(typedForms('prep', all, subjects))).toEqual(['PHANODE', 'EDITMODE', 'ZOOM']);
    expect(cmds(typedForms('update', all, subjects))).toEqual(['RLPEN', 'EDITMODE']);
  });

  it('shows the shortest form and finds by name, key or subject', () => {
    expect(shortForm(def('ERASE', 'E', 'DELETE'))).toBe('E');
    expect(shortForm(def('REVERSE'))).toBe('REVERSE');
    expect(cmds(filterSections(COMMON, 'ctrl+d'))).toEqual(['DUPLICATE']);
    expect(cmds(filterSections(COMMON, 'files save'))).toEqual(['SAVE', 'SAVEAS']);
    expect(filterSections(COMMON, 'nothing like it')).toEqual([]);
  });
});
