// Telling a trackpad from a mouse wheel: two fingers on a trackpad slide the sheet, a wheel zooms.

export type WheelMode = 'auto' | 'zoom' | 'pan';
/** As offered in the menu. */
export const WHEEL_MODES: Record<WheelMode, string> = { auto: 'Automatic', zoom: 'Always zooms', pan: 'Always moves the sheet' };

export interface WheelLike {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  shiftKey?: boolean;
  timeStamp: number;
  wheelDeltaY?: number;
}

export class WheelReader {
  private last = -Infinity;
  private pad = false;

  /** 'pinch' is a trackpad pinch or Ctrl + wheel. */
  read(e: WheelLike, mode: WheelMode = 'auto'): 'pinch' | 'pan' | 'zoom' {
    if (e.ctrlKey) return 'pinch';
    if (mode !== 'auto') return mode;
    // one swipe stays what it started as, also when it speeds up
    const going = e.timeStamp - this.last < 220;
    this.last = e.timeStamp;
    if (!going || !this.pad) this.pad = looksLikePad(e) && !(going && !this.pad && Math.abs(e.deltaY) >= 50);
    return this.pad ? 'pan' : 'zoom';
  }
}

function looksLikePad(e: WheelLike): boolean {
  if (e.deltaMode !== 0) return false; // lines or pages: a wheel
  if (e.deltaX !== 0 && !e.shiftKey) return true;
  // a wheel turns in notches of 120
  if (e.wheelDeltaY && Math.abs(e.wheelDeltaY) >= 120 && e.wheelDeltaY % 120 === 0 && Math.abs(e.deltaY) >= 50) return false;
  return !Number.isInteger(e.deltaY) || Math.abs(e.deltaY) < 50;
}
