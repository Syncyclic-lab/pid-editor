// Prompts in the words of someone who has never used CAD. Commands keep their precise prompts
// (they are in the message log); the hint bar shows these.

import type { PromptState } from '../app/app';

const SAY: [RegExp, string][] = [
  [/^Specify start point$/, '{Click} where the line starts'],
  [/^Specify next point( or .*)?$|^Next point$|^Enter next point$|^Specify endpoint of line.*$/, '{Click} the next corner, or where it ends'],
  [/^Specify where the image goes$/, '{Click} where the image goes'],
  [/^Specify insertion point for (.*)$/, '{Click} where the $1 goes'],
  [/^Next insertion point for .*$/, '{Click} to place another one'],
  [/^Specify first corner( point)?$|^First corner$/, 'Drag a box around it'],
  [/^First corner of what to remove$/, 'Drag a box around what should be removed'],
  [/^(Specify )?opposite corner$|^Specify other corner point.*$/i, '{Click} the opposite corner'],
  [/^Point the note refers to$/, '{Click} what the note is about'],
  [/^Text location$/, '{Click} where the note goes'],
  [/^Type the note.*$/, 'Type the note'],
  [/^Enter text.*$/, 'Type the text'],
  [/^Specify start point of text$/, '{Click} where the text goes'],
  [/^Drag to pan.*$/, 'Drag to move, double-{Click} to zoom. Nothing can be changed'],
  [/^Specify where the new text goes$/, '{Click} where the new text goes'],
  [/^Specify where the next text goes$/, '{Click} where the next text goes, or press Done'],
  [/^Specify where the text goes at the part$/, 'Point to a side of it, or its middle, then {Click}'],
  [/^Specify base point$/, '{Click} a point to hold it by'],
  [/^Specify second point.*$/, '{Click} where it goes'],
  [/^Specify first point$/, '{Click} the first point'],
  [/^First point of the line to highlight$/, '{Click} where the highlight starts'],
  [/^First point of the new line$/, '{Click} where the new line starts'],
  [/^Pick a highlight, boundary, checkbox or note to erase$/, '{Click} a highlight, boundary, checkbox or note to erase it'],
  [/^Checkbox location$/, '{Click} where the checkbox goes, or a checkbox to tick it'],
  [/^Working note location$/, '{Click} where the note goes, or a note to change it'],
  [/^Pick a (.*), or type its name$/, 'Pick a $1'],
  [/^Specify rotation angle( .*)?$/, '{Click} to set the angle, or type degrees'],
  [/^Specify scale factor$/, 'Type how many times bigger, e.g. 1.5'],
  [/^Specify first point of mirror line$/, '{Click} one end of the mirror line'],
  [/^Specify second point of mirror line$/, '{Click} the other end of the mirror line'],
  [/^Select objects$/, '{Click} things or drag a box around them'],
  [/^Select objects to put in the new group$/, '{Click} what belongs together, or drag a box around it'],
  [/^Select objects to put in the new group \((\d+) found\)$/, '$1 for the new group. {Click} more, or press Done'],
  [/^Select objects to (add to|remove from) the group$/, '{Click} what to $1 the group, or drag a box around it'],
  [/^Select objects to (add to|remove from) the group \((\d+) found\)$/, '$2 to $1 the group. {Click} more, or press Done'],
  [/^Select objects to (.*)$/, '{Click} what to $1'],
  [/^Select objects \((\d+) selected\)$/, '$1 picked. {Click} more, or press Done'],
];

/** The words for a prompt; `verb` is Click or Tap. */
export function plainPrompt(text: string, verb: 'Click' | 'Tap' = 'Click'): string {
  const lower = verb.toLowerCase();
  // settings and what Enter does are shown as buttons
  let t = text
    .replace(/\s*\((Enter|rot |pick|press)[^)]*\)/gi, '')
    .replace(/\s*\((process|minor|utility|[A-Z][a-z]+)\)$/, '')
    .replace(/\s*\([A-Z0-9_]+\)/g, '')
    .replace(/ or Enter to finish.*$/, '')
    .replace(/\s*\(rot [^)]*\)/, '')
    .trim();
  for (const [re, say] of SAY)
    if (re.test(t)) {
      t = t.replace(re, say);
      return t.replace(/(^|\. )\{Click\}/g, `$1${verb}`).replace(/\{Click\}/g, lower);
    }
  t = t
    .replace(/<[^<>]*>/g, '')
    .replace(/^(Specify|Pick|Select|Guide) (the |a |an )?/, (_m, w: string, art?: string) => (w === 'Specify' ? 'Choose ' : `${verb} `) + (art ?? 'the '))
    .replace(/^Enter (the )?/, 'Type the ')
    .replace(/\bblock reference\b/g, 'symbol')
    .replace(/\bobject(\(s\))?/g, 'thing')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return t;
}

/** An option as a button: "aLign" is Align, "ELectric" is Electric. */
export function plainOption(o: string): string {
  const map: Record<string, string> = { aLign: 'Follow pipe', Basepoint: 'Hold by', eXit: 'Exit', Undo: 'Undo last point', Arrows: 'Flow arrows', Data: 'Line data', Rotate: 'Turn', Angle: 'Angle', Scale: 'Size', Polygon: 'Any shape', Close: 'Close shape' };
  return map[o] ?? o[0].toUpperCase() + o.slice(1).toLowerCase();
}

/** Messages that only echo what is on the screen anyway. */
export const isChatter = (text: string) => /^(Command:|\*Cancel\*|<|Workspace:|Welcome|Current |Node |\d+ .* placed\.$|\d+ object\(s\) (erased|selected)|Nothing selected|Opened |Change-tracking baseline|Drag\b)/.test(text);

/** What the Done button is called for a prompt. */
export const doneLabel = (p: PromptState) => (p.def !== undefined && p.def !== '' && p.kind !== 'point' ? `Use ${p.def}` : 'Done');
