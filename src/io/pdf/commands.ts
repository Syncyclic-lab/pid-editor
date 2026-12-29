// Import-side commands: PDFIMPORT, PDFATTACH, IMAGEATTACH, IMAGEREPLACE, UNDERLAYFADE.

import type { App } from '../../app/app';
import type { CommandContext, CommandDef } from '../../app/commands';
import { type Vec2, rotate } from '../../core/geom';
import type { Entity, ImageEnt } from '../../core/types';
import { pickFile } from '../../ui/dialog';
import { ensureUnderlayLayer, pdfInsert, pdfOpen, pdfUnderlayFromFile } from './import-ui';
import { IMAGE_LAYER, imageKey, imageLayer } from './images';
import { PDF_LAYERS } from './options';

export const ICON_PDF = '<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4"/><path d="M9 13h1.5a1.5 1.5 0 0 0 0-3H9v6"/><path d="M14 10v6"/>';
export const ICON_PDF_IMPORT = '<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4"/><path d="M12 10v7"/><path d="M9 14l3 3 3-3"/>';
export const ICON_UNDERLAY = '<rect x="3" y="5" width="14" height="11" rx="1"/><path d="M7 19h14V9"/><path d="M5 13l4-4 3 3 2-2 3 3"/>';
export const ICON_IMAGE = '<rect x="3" y="4" width="18" height="16" rx="1"/><circle cx="9" cy="9" r="1.6"/><path d="M4 18l6-6 4 4 2-2 4 4"/>';
export const ICON_FADE = '<rect x="3" y="3" width="18" height="18" rx="1"/><path d="M3 21L21 3"/><path d="M9 21L21 9" opacity=".6"/><path d="M15 21l6-6" opacity=".35"/>';

const IMAGE_FILES = 'image/png,image/jpeg,image/webp,image/gif,image/bmp,.png,.jpg,.jpeg,.webp,.gif,.bmp';

/** Outline preview of an image frame. */
function frame(p: Vec2, w: number, h: number, rot: number): Entity {
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const P = (x: number, y: number): Vec2 => ({ x: p.x + x * c - y * s, y: p.y + x * s + y * c });
  return { id: '_imgframe', type: 'polyline', layer: '0', color: '#4f8cff', closed: true, pts: [P(0, 0), P(w, 0), P(w, h), P(0, h)] };
}

function readDataUrl(f: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(r.error ?? new Error('Could not read file'));
    r.readAsDataURL(f);
  });
}

async function loadImage(src: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = src;
  await img.decode();
  return img;
}

/** Read an image file as a PNG/JPEG data URL (other formats are converted to PNG). */
export async function readImageFile(f: File): Promise<{ dataUrl: string; pxW: number; pxH: number }> {
  let dataUrl = await readDataUrl(f);
  const img = await loadImage(dataUrl);
  const pxW = img.naturalWidth;
  const pxH = img.naturalHeight;
  if (!pxW || !pxH) throw new Error(`"${f.name}" is not a readable image.`);
  if (!/^data:image\/(png|jpe?g);/i.test(dataUrl)) {
    const cv = document.createElement('canvas');
    cv.width = pxW;
    cv.height = pxH;
    cv.getContext('2d')!.drawImage(img, 0, 0);
    dataUrl = cv.toDataURL('image/png');
  }
  return { dataUrl, pxW, pxH };
}

/** Place a page as an underlay: insertion point, rotation. */
async function placeImage(ctx: CommandContext, asset: string, dataUrl: string, w: number, h: number, name: string) {
  const doc = ctx.doc;
  const ins = await ctx.getPoint({ prompt: 'Specify insertion point <0,0>', allowEnter: true, preview: (p) => [frame(p, w, h, 0)] });
  if (ins.kind === 'keyword') return;
  const p = ins.kind === 'point' ? ins.p : { x: 0, y: 0 };
  const ra = await ctx.getNumber({ prompt: 'Specify rotation angle <0>', default: 0, base: p, mode: 'angle' });
  const rot = typeof ra === 'number' && Number.isFinite(ra) ? (ra * Math.PI) / 180 : 0;
  let id = '';
  doc.tx('Attach image', () => {
    ensureUnderlayLayer(ctx.app);
    doc.setAsset(asset, dataUrl);
    const im: Omit<ImageEnt, 'id'> = { type: 'image', layer: PDF_LAYERS.underlay, p, w, h, rot, asset, opacity: 1, name };
    id = doc.add(im).id;
    doc.sendToBack([id]);
  });
  ctx.print(`Attached ${name} (${+w.toFixed(2)} × ${+h.toFixed(2)}) on layer ${PDF_LAYERS.underlay}.`);
}

/** Size of a new image: a scan at 150 dpi, but not so big that it covers a sheet that has something on it. */
function firstSize(app: App, pxW: number, pxH: number): { w: number; h: number } {
  const s = app.doc.settings.symbolScale || 1;
  const w = (pxW * 25.4) / 150 * s;
  const h = (pxH * 25.4) / 150 * s;
  if (!app.doc.entities.size) return { w, h };
  const b = app.scene.getExtents();
  const k = Math.min(1, (0.25 * (b.maxX - b.minX)) / w, (0.25 * (b.maxY - b.minY)) / h);
  return k > 0 && Number.isFinite(k) ? { w: w * k, h: h * k } : { w, h };
}

/** Put a picture on the sheet with its middle at c, and pick it so that its handles show. */
function addImage(app: App, im: { dataUrl: string }, name: string, c: Vec2, w: number, h: number) {
  let id = '';
  app.doc.tx('Add image', () => {
    if (!app.doc.layers.has(IMAGE_LAYER)) app.doc.setLayer(imageLayer());
    const asset = imageKey(im.dataUrl);
    if (!app.doc.assets.has(asset)) app.doc.setAsset(asset, im.dataUrl);
    id = app.doc.add({ type: 'image', layer: IMAGE_LAYER, p: { x: c.x - w / 2, y: c.y - h / 2 }, w, h, rot: 0, asset, opacity: 1, name }).id;
  });
  app.select([id], false);
}

async function pickOne(ctx: CommandContext, accept: string, what: string): Promise<File | null> {
  ctx.print(`Select ${what}…`);
  const [f] = await pickFile(accept);
  if (ctx.cancelled) return null;
  if (!f) {
    ctx.print('No file selected.');
    return null;
  }
  return f;
}

export function importCommands(app: App): CommandDef[] {
  return [
    {
      name: 'PDFIMPORT',
      aliases: ['PDFI', 'IMPORTPDF'],
      label: 'PDF Import',
      icon: ICON_PDF_IMPORT,
      repeatable: false,
      description: 'Convert a PDF page into editable lines, arcs, circles, fills and text (or a raster underlay)',
      run: async (ctx) => {
        let insert = false;
        if (ctx.doc.entities.size) {
          const k = await ctx.getKeyword('Import PDF as [New drawing/Insert into current] <New drawing>', ['New', 'Insert'], 'New');
          insert = k === 'Insert';
        }
        const f = await pickOne(ctx, '.pdf,application/pdf', 'a PDF file');
        if (!f) return;
        try {
          await (insert ? pdfInsert(f, app) : pdfOpen(f, app));
        } finally {
          app.emit('busy', null);
        }
      },
    },
    {
      name: 'PDFATTACH',
      aliases: ['PDFUNDERLAY', 'ATTACHPDF'],
      label: 'Attach PDF Underlay',
      icon: ICON_UNDERLAY,
      repeatable: false,
      description: 'Attach a PDF page as a raster underlay image at a picked point',
      run: async (ctx) => {
        const f = await pickOne(ctx, '.pdf,application/pdf', 'a PDF file');
        if (!f) return;
        const u = await pdfUnderlayFromFile(app, f);
        if (!u) return ctx.print('*Cancel*');
        await placeImage(ctx, u.asset, u.dataUrl, u.w, u.h, u.name);
      },
    },
    {
      name: 'IMAGEATTACH',
      aliases: ['IAT', 'IMAGE'],
      label: 'Image',
      icon: ICON_IMAGE,
      repeatable: false,
      description: 'Add a picture (PNG, JPG…): a logo, a seal, a photo. Move, size and turn it like a symbol',
      run: async (ctx) => {
        const f = await pickOne(ctx, IMAGE_FILES, 'an image file');
        if (!f) return;
        const im = await readImageFile(f);
        const { w, h } = firstSize(app, im.pxW, im.pxH);
        const c = await ctx.point('Specify where the image goes', null, (p) => [frame({ x: p.x - w / 2, y: p.y - h / 2 }, w, h, 0)]);
        addImage(app, im, f.name, c, w, h);
      },
    },
    {
      name: 'IMAGEREPLACE',
      label: 'Replace Image',
      icon: ICON_IMAGE,
      repeatable: false,
      description: 'Put another picture in the place of a picked image',
      run: async (ctx) => {
        const [id] = await ctx.getSelection({ prompt: 'Select an image', filter: (e) => e.type === 'image', single: true });
        const e = id ? ctx.doc.get(id) : undefined;
        if (e?.type !== 'image') return;
        const f = await pickOne(ctx, IMAGE_FILES, 'an image file');
        if (!f) return;
        const im = await readImageFile(f);
        // as big as fits where the old one was, around the same middle
        const k = Math.min(e.w / im.pxW, e.h / im.pxH);
        const w = im.pxW * k;
        const h = im.pxH * k;
        const d = rotate({ x: (e.w - w) / 2, y: (e.h - h) / 2 }, e.rot);
        ctx.doc.tx('Replace image', () => {
          const asset = imageKey(im.dataUrl);
          if (!ctx.doc.assets.has(asset)) ctx.doc.setAsset(asset, im.dataUrl);
          ctx.doc.update({ ...e, p: { x: e.p.x + d.x, y: e.p.y + d.y }, w, h, asset, name: f.name });
        });
        app.select([id], false);
      },
    },
    {
      name: 'UNDERLAYFADE',
      aliases: ['FADE', 'IMAGEFADE', 'PDFADJUST', 'IMAGEADJUST'],
      label: 'Underlay Fade',
      icon: ICON_FADE,
      description: 'Set the fade (transparency) of selected images / underlays (Enter = all)',
      run: async (ctx) => {
        const doc = ctx.doc;
        const isImg = (e: Entity) => e.type === 'image';
        let ids = await ctx.getSelection({ prompt: 'Select images / underlays <All>', filter: isImg });
        ids = ids.filter((id) => doc.get(id)?.type === 'image');
        if (!ids.length) ids = [...doc.entities.values()].filter(isImg).map((e) => e.id);
        if (!ids.length) return ctx.print('No images or underlays in the drawing.');
        const first = doc.get(ids[0]) as ImageEnt;
        const cur = Math.round((1 - (first.opacity ?? 1)) * 100);
        for (;;) {
          const v = await ctx.getNumber({ prompt: `Enter fade value (0-90) <${cur}>`, default: cur });
          if (v === null) return;
          if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 90) {
            ctx.print('Value must be between 0 and 90.');
            continue;
          }
          const op = Math.round((1 - v / 100) * 100) / 100;
          doc.tx('Underlay fade', () => {
            for (const id of ids) doc.modify(id, (e) => void ((e as ImageEnt).opacity = op));
          });
          ctx.print(`Fade ${v} applied to ${ids.length} image${ids.length === 1 ? '' : 's'}.`);
          return;
        }
      },
    },
  ];
}

/** An image file that was dropped (at that point), pasted or imported: in the middle of the view. */
export async function imageInsert(file: File, app: App, at?: Vec2) {
  const im = await readImageFile(file);
  const empty = !app.doc.entities.size;
  const { w, h } = firstSize(app, im.pxW, im.pxH);
  const { left, right, bottom } = app.view.insets;
  addImage(app, im, file.name, at ?? (empty ? { x: w / 2, y: h / 2 } : app.view.toWorld({ x: (left + app.view.width - right) / 2, y: (app.view.height - bottom) / 2 })), w, h);
  if (empty) app.zoomExtents();
}
