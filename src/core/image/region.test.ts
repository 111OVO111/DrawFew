import { describe, expect, it } from 'vitest';
import { fillEnclosedHoles, growRegion, type SmartRegionOptions } from './region';

/**
 * Picture where a soft gradient is fenced off from white by a dark line.
 *
 * The ramp spans 60 grey levels, which is far more than a wand's seed tolerance
 * would allow, and the ink line at x=26 is a hard step — the exact situation
 * where "click once and get the object" has to grow along the surface.
 */
function painted(width: number, height: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      let value = 90 + Math.round((x / width) * 60);
      if (x === 26) value = 10; // the ink outline
      if (x > 26) value = 255; // background
      data[o] = value;
      data[o + 1] = value;
      data[o + 2] = value;
      data[o + 3] = 255;
    }
  }
  return data;
}

const OPTS: SmartRegionOptions = { tolerance: 60, edge: 70, rim: 0 };
const W = 40;
const H = 20;

describe('growRegion', () => {
  it('takes the whole shaded area in one click', () => {
    const data = painted(W, H);
    const result = growRegion(data, W, H, 12, 10, OPTS);
    // The seed limit alone would stop around x=17; growing along the surface has
    // to carry the selection the rest of the way to the outline.
    expect(result.mask[10 * W + 2]).toBe(1);
    expect(result.mask[10 * W + 25]).toBe(1);
    expect(result.count).toBeGreaterThan(20 * 24);
  });

  it('stops at the dark outline instead of leaking into the background', () => {
    const data = painted(W, H);
    const result = growRegion(data, W, H, 12, 10, OPTS);
    expect(result.mask[10 * W + 26]).toBe(0);
    expect(result.mask[10 * W + 30]).toBe(0);
  });

  it('names the thread after the area it grew, not the seed pixel', () => {
    const data = painted(W, H);
    const result = growRegion(data, W, H, 4, 10, OPTS);
    // The seed pixel is ~96 grey; the area averages ~109.
    expect(result.colour[0]).toBeGreaterThan(104);
    expect(result.colour[0]).toBeLessThan(114);
  });

  it('grows over the anti-aliased rim when asked to', () => {
    const data = painted(W, H);
    const plain = growRegion(data, W, H, 12, 10, OPTS);
    const rimmed = growRegion(data, W, H, 12, 10, { ...OPTS, rim: 2 });
    expect(rimmed.count).toBeGreaterThan(plain.count);
    expect(rimmed.mask[10 * W + 26]).toBe(1);
  });

  it('sews shut the holes inside the area only when told to', () => {
    const data = painted(W, H);
    // Punch a bright hole in the middle of the shaded blob.
    for (let y = 8; y <= 12; y++) {
      for (let x = 10; x <= 14; x++) {
        const o = (y * W + x) * 4;
        data[o] = 255;
        data[o + 1] = 255;
        data[o + 2] = 255;
      }
    }
    const hole = 10 * W + 12;
    expect(growRegion(data, W, H, 3, 10, OPTS).mask[hole]).toBe(0);
    expect(growRegion(data, W, H, 3, 10, { ...OPTS, ignoreHoles: true }).mask[hole]).toBe(1);
  });
});

describe('fillEnclosedHoles', () => {
  it('fills interior holes but not ones open to the border', () => {
    const w = 6;
    const h = 6;
    const mask = new Uint8Array(w * h).fill(1);
    mask[2 * w + 2] = 0; // interior
    mask[0] = 0; // touches the border
    fillEnclosedHoles(mask, w, h);
    expect(mask[2 * w + 2]).toBe(1);
    expect(mask[0]).toBe(0);
  });
});
