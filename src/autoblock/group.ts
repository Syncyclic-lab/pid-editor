// Add to / remove from a group. A group is an insert with a definition of its own; both functions
// here work out the new definition and insert, the commands around them are in group-tools.ts.
// Parts that stay are left exactly as they are: only what comes in or goes out is transformed.

import { transformEntity } from '../core/entity-utils';
import { type Vec2, matApply, matApplyVec, matInvert, matScaleFactor } from '../core/geom';
import type { AttDef, AttribVal, BlockDef, Entity, InsertEnt, NewEntity } from '../core/types';
import type { Drawing } from '../core/document';
import { GROUPED, explodeInsert, freeGroupName, insertMatrix } from '../pid/library/logic';
import { layoutMText } from '../render/flatten';
import { textAttr } from './apply';

/** Redline markups and node highlights belong to the PHA register, which finds them by their data. */
const isPha = (e: Entity) => Object.keys(e.data ?? {}).some((k) => k.startsWith('rl.') || k.startsWith('pha.'));

/** Can be changed with Add and Remove. */
export const isGroup = (e: Entity | undefined): e is InsertEnt => e?.type === 'insert' && !isPha(e);

/** Can become part of a group. */
export const canJoin = (e: Entity, group?: InsertEnt) => e.id !== group?.id && !isPha(e);

/** A text that reads like a tag: P-101, HV 2034A. */
const TAG_LIKE = /^[A-Z]{1,5}[\s-]?\d{2,5}[A-Z]?$/;

/** A text as attributes, one per line as it is drawn: wrapped text is no exception. */
function attributeLines(e: Entity) {
  if (e.type !== 'text' && e.type !== 'mtext') return null;
  const lines = e.type === 'text' ? e.text.split(/\r?\n/).map((_, i) => textAttr(e, i)) : layoutMText(e).map((l) => ({ value: l.text, p: l.p, height: e.height, rot: e.rot, align: l.align, valign: 'baseline' as const, widthFactor: undefined }));
  return lines.filter((a) => a.value.trim());
}

/** The group with more in it. `colorOf` gives the color something is drawn in. */
export function addToGroup(ins: InsertEnt, def: BlockDef, ents: Entity[], colorOf: (e: Entity) => string | undefined): { def: BlockDef; ins: InsertEnt } {
  const Mi = matInvert(insertMatrix(ins, def));
  const k = matScaleFactor(Mi);
  const under: Entity[] = [];
  const over: Entity[] = [];
  const attdefs: AttDef[] = [...def.attdefs];
  const attribs: AttribVal[] = [...ins.attribs];
  const tags = new Set([...attdefs, ...attribs].map((a) => a.tag.toUpperCase()));
  const ids = new Set(def.entities.map((e) => e.id));
  let id = 0;
  for (const src of [...ents].sort((a, b) => (a.z ?? 0) - (b.z ?? 0))) {
    const lines = attributeLines(src);
    if (lines) {
      const color = colorOf(src);
      for (const l of lines) {
        // the first thing that reads like a tag is one, so that the lists find it
        let tag = 'TAG';
        if (tags.has('TAG') || tags.has('LOOP') || !TAG_LIKE.test(l.value.trim())) for (let n = 1; tags.has((tag = `TEXT${n}`)); n++);
        tags.add(tag);
        const dir = matApplyVec(Mi, { x: Math.cos(l.rot), y: Math.sin(l.rot) });
        const at = { tag, value: l.value, p: matApply(Mi, l.p), height: l.height * k, rot: Math.atan2(dir.y, dir.x), align: l.align, valign: l.valign, ...(color !== colorOf(ins) ? { color } : {}) };
        attdefs.push({ ...at, prompt: tag });
        attribs.push({ ...at, ...(l.widthFactor && l.widthFactor !== 1 ? { widthFactor: l.widthFactor } : {}) });
      }
      continue;
    }
    const e = transformEntity(structuredClone(src), Mi);
    do e.id = 'e' + ++id;
    while (ids.has(e.id));
    ids.add(e.id);
    delete e.z;
    // (what is on layer 0 would take the color of the group)
    if (src.layer === '0' && !src.color && colorOf(src) !== colorOf(ins)) e.color = colorOf(src);
    if (e.type === 'insert') e.data = { ...e.data, [GROUPED]: '1' };
    ((src.z ?? 0) < (ins.z ?? 0) ? under : over).push(e);
  }
  return { def: { ...def, entities: [...under, ...def.entities, ...over], attdefs }, ins: { ...ins, block: def.name, attribs } };
}

/** A new group made of these, with `at` as the point it is placed by. It looks exactly like they did. */
export function makeGroup(doc: Pick<Drawing, 'blocks'>, ents: Entity[], at: Vec2, colorOf: (e: Entity) => string | undefined): { def: BlockDef; ins: InsertEnt } {
  // on the layer most of it is on (things on layer 0 would take the look of any other)
  const shapes = ents.filter((e) => e.type !== 'text' && e.type !== 'mtext');
  const count = new Map<string, number>();
  for (const e of shapes.length ? shapes : ents) count.set(e.layer, (count.get(e.layer) ?? 0) + 1);
  const layer = count.has('0') ? '0' : [...count].sort((a, b) => b[1] - a[1])[0][0];
  const name = freeGroupName(doc, 'GROUP');
  const z = Math.min(...ents.map((e) => e.z ?? 0));
  return addToGroup({ id: '', type: 'insert', layer, block: name, p: at, sx: 1, sy: 1, rot: 0, attribs: [], z }, { name, base: { x: 0, y: 0 }, entities: [], attdefs: [], auto: true }, ents, colorOf);
}

export interface Part {
  /** What it is in the group: the id of an entity of the definition, or the tag of an attribute. */
  key: string;
  entity: NewEntity;
}

/** Everything that can be seen in a group, as loose objects where they are on the sheet. */
export function groupParts(ins: InsertEnt, def: BlockDef): Part[] {
  const keys = [...def.entities.map((e) => 'e:' + e.id), ...ins.attribs.filter((a) => !a.invisible && a.value).map((a) => 'a:' + a.tag)];
  return explodeInsert(ins, def).map((entity, i) => {
    const data = { ...entity.data };
    delete data[GROUPED];
    const e = { ...entity, z: ins.z } as NewEntity;
    if (Object.keys(data).length) e.data = data;
    else delete e.data;
    return { key: keys[i], entity: e };
  });
}

/** The group without some of its parts; null when nothing that can be seen is left. */
export function removeFromGroup(ins: InsertEnt, def: BlockDef, out: Set<string>): { def: BlockDef; ins: InsertEnt } | null {
  const entities = def.entities.filter((e) => !out.has('e:' + e.id));
  const attribs = ins.attribs.filter((a) => !out.has('a:' + a.tag));
  if (!entities.length && !attribs.some((a) => a.value && !a.invisible)) return null;
  const attdefs = def.attdefs.filter((a) => !out.has('a:' + a.tag));
  return { def: { ...def, entities, attdefs }, ins: { ...ins, block: def.name, attribs } };
}

/** On the parts of a group that is open for Remove: the group itself, and which part this is. */
export const OPEN_GROUP = 'grp.open';
export const OPEN_PART = 'grp.part';

/** A drawing that was saved while a group was open (the tab was closed): the group is whole again. */
export function closeOpenGroups<T extends { entities: Entity[] }>(json: T): T {
  if (!json.entities?.some((e) => e.data?.[OPEN_PART])) return json;
  return {
    ...json,
    entities: json.entities.flatMap((e) => (e.data?.[OPEN_GROUP] ? [JSON.parse(e.data[OPEN_GROUP]) as Entity] : e.data?.[OPEN_PART] ? [] : [e])),
  };
}
