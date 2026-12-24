// Tells the hand that rests on a tablet from a finger that means something. It listens before
// everything else on the page, so a hand neither draws on the sheet nor presses a button.

/** A contact wider than this (px) is a hand once a pencil is in use; a thumb pressed flat is about 60. */
const HAND = 80;
/** How long after the pencil was at the screen a new contact on the sheet is still the hand that held it (ms). */
const AFTER = 300;

/** Is a new contact, `size` px wide, the hand? `sincePen`: ms since the pencil was at the screen. */
export function isHand(size: number, pen: { used: boolean; down: boolean; since: number }): boolean {
  return pen.used && (pen.down || pen.since < AFTER || size > HAND);
}

export class PalmGuard {
  private down = false;
  private last = -Infinity;
  private lastAt = { x: NaN, y: NaN };
  /** Contacts that go on now, by pointer id. */
  private live = new Map<number, { target: EventTarget; hand: boolean }>();
  /** The same as touches: their ids are not the pointer ids. */
  private touching: number[] = [];
  private hands = new Set<number>();

  /** `used`: whether this device has a pencil; `found`: called when one touches the screen. */
  constructor(
    private sheet: EventTarget,
    private used: () => boolean,
    private found: () => void,
  ) {
    const on = <K extends keyof WindowEventMap>(type: K, fn: (e: WindowEventMap[K]) => void) => window.addEventListener(type, fn, { capture: true, passive: false });
    on('pointerdown', (e) => {
      if (e.pointerType === 'pen') return this.penDown(e);
      if (e.pointerType !== 'touch') return;
      const hand = this.isHand(Math.max(e.width, e.height), e.target);
      this.live.set(e.pointerId, { target: e.target!, hand });
      if (hand) e.stopImmediatePropagation();
    });
    on('pointermove', (e) => {
      if (e.pointerType === 'pen') {
        this.seen(e);
        if (!e.buttons) this.down = false; // it hovers
        return;
      }
      const c = this.live.get(e.pointerId);
      if (!c) return;
      // a hand comes down edge first
      if (!c.hand && this.used() && Math.max(e.width, e.height) > HAND) this.drop(e.pointerId);
      if (c.hand) e.stopImmediatePropagation();
    });
    for (const type of ['pointerup', 'pointercancel'] as const)
      on(type, (e) => {
        if (e.pointerType === 'pen') {
          this.seen(e);
          this.down = false;
          return;
        }
        // (not the one sent by drop)
        if (!e.isTrusted) return;
        if (this.live.get(e.pointerId)?.hand) e.stopImmediatePropagation();
        this.live.delete(e.pointerId);
      });
    // Without this a hand on a button would still click it.
    on('touchstart', (e) => {
      this.touching = [...e.touches].filter((t) => !this.isPen(t)).map((t) => t.identifier);
      for (const t of e.changedTouches) if (!this.isPen(t) && this.isHand(2 * Math.max(t.radiusX, t.radiusY), t.target)) this.hands.add(t.identifier);
      if ([...e.changedTouches].some((t) => this.hands.has(t.identifier)) && e.cancelable) e.preventDefault();
    });
    for (const type of ['touchend', 'touchcancel'] as const)
      on(type, (e) => {
        for (const t of e.changedTouches) if (this.hands.delete(t.identifier) && e.cancelable) e.preventDefault();
        this.touching = [...e.touches].filter((t) => !this.isPen(t)).map((t) => t.identifier);
      });
    // the end of a stroke is not told when another app comes to the front
    window.addEventListener('blur', () => (this.down = false));
  }

  private isHand(size: number, on: EventTarget | null): boolean {
    // (Done is often tapped as soon as the pencil is up)
    const since = on === this.sheet ? performance.now() - this.last : Infinity;
    return isHand(size, { used: this.used(), down: this.down, since });
  }

  private seen(e: PointerEvent) {
    this.last = performance.now();
    this.lastAt = { x: e.clientX, y: e.clientY };
  }

  /** A pencil is a touch too. Safari says so; elsewhere it is the one where the pencil is. */
  private isPen(t: Touch): boolean {
    const type = (t as Touch & { touchType?: string }).touchType;
    if (type) return type === 'stylus';
    return Math.abs(t.clientX - this.lastAt.x) < 2 && Math.abs(t.clientY - this.lastAt.y) < 2;
  }

  /** What touches the screen when the pencil comes down is the hand, whatever it seemed to be. */
  private penDown(e: PointerEvent) {
    this.seen(e);
    this.down = true;
    this.found();
    for (const id of this.touching) this.hands.add(id);
    for (const id of this.live.keys()) this.drop(id);
  }

  /** Take back what a contact began. */
  private drop(id: number) {
    const c = this.live.get(id)!;
    if (c.hand) return;
    c.hand = true;
    c.target.dispatchEvent(new PointerEvent('pointercancel', { pointerId: id, pointerType: 'touch', bubbles: true }));
  }
}
