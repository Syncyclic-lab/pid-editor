import { describe, expect, it } from 'vitest';
import { isHand } from '../../src/app/palm';

const pen = { used: true, down: false, since: 5000 };
describe('telling the hand from a finger', () => {
  it('takes everything for a finger until a pencil was used', () => {
    expect(isHand(140, { used: false, down: false, since: Infinity })).toBe(false);
  });
  it('takes a wide contact for the hand, a thumb not', () => {
    expect(isHand(140, pen)).toBe(true);
    expect(isHand(60, pen)).toBe(false);
  });
  it('takes any contact for the hand while the pencil is down, and just after', () => {
    expect(isHand(20, { ...pen, down: true })).toBe(true);
    expect(isHand(20, { ...pen, since: 100 })).toBe(true);
  });
});
