// A magnifier beside the finger while a point is being placed: the finger hides the very spot.

import type { App } from '../app/app';
import type { Vec2 } from '../core/geom';
import { h } from './dom';

const SIZE = 132;
const ZOOM = 2;

export function installLoupe(app: App) {
  const canvas = h('canvas', { class: 'loupe', hidden: true });
  app.canvasHost.append(canvas);
  let now: { finger: Vec2; at: Vec2 } | null = null;
  const draw = () => {
    if (!now) return;
    const dpr = app.renderer.over.width / app.view.width || 1;
    canvas.width = canvas.height = SIZE * dpr;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = app.renderer.colors.bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const src = (SIZE * dpr) / ZOOM;
    for (const c of app.canvasHost.querySelectorAll<HTMLCanvasElement>('canvas:not(.loupe)')) ctx.drawImage(c, now.at.x * dpr - src / 2, now.at.y * dpr - src / 2, src, src, 0, 0, canvas.width, canvas.height);
    // above the finger; at the top of the screen, to its side
    const top = now.finger.y - SIZE - 48;
    const x = top > 4 ? now.finger.x - SIZE / 2 : now.finger.x > app.view.width / 2 ? now.finger.x - SIZE - 56 : now.finger.x + 56;
    canvas.style.transform = `translate(${Math.max(6, Math.min(app.view.width - SIZE - 6, x))}px, ${Math.max(6, top)}px)`;
  };
  app.on('loupe', (p: typeof now) => {
    now = p;
    canvas.hidden = !p;
    if (p) requestAnimationFrame(draw);
  });
  app.renderer.hooks.push(() => now && requestAnimationFrame(draw));
}
