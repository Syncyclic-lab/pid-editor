// Pictures live in the drawing's assets under 'image-…' keys; image entities refer to them.

import type { DrawingJSON, Entity } from './types';

export const isImageKey = (key: string) => key.startsWith('image-');

export const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'];
export const isImageFile = (f: File) => /^image\/(png|jpe?g|webp|gif|bmp)$/.test(f.type) || IMAGE_EXTS.some((x) => f.name.toLowerCase().endsWith(x));

/** For storing: pictures no image shows any more are left out (undo keeps them while the drawing is open). */
export function dropUnusedImages(json: DrawingJSON): DrawingJSON {
  const keys = Object.keys(json.assets ?? {}).filter(isImageKey);
  if (!keys.length) return json;
  const used = new Set<string>();
  const scan = (ents: Entity[]) => ents.forEach((e) => e.type === 'image' && used.add(e.asset));
  scan(json.entities);
  json.blocks.forEach((b) => scan(b.entities));
  if (keys.every((k) => used.has(k))) return json;
  return { ...json, assets: Object.fromEntries(Object.entries(json.assets).filter(([k]) => !isImageKey(k) || used.has(k))) };
}
