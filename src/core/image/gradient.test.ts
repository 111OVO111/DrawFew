import { describe, expect, it } from 'vitest';
import { labDistanceSq, mixLab, rgbToLab, type RGB } from './color';
import { splitRegionBetweenColours } from './gradient';
import type { Region } from './mask';

const W = 120;
const H = 40;
const FROM: RGB = [200, 40, 40];
const TO: RGB = [40, 70, 200];

function region(): Region {
  return {
    colorId: 0,
    x0: 0,
    y0: 0,
    w: W,
    h: H,
    mask: new Uint8Array(W * H).fill(1),
    area: W * H,
  };
}

/** A horizontal ramp between two colours, sampled in Lab like a real fade. */
function ramp(): Uint8ClampedArray {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const rgb = mixLab(FROM, TO, x / (W - 1));
      const o = (y * W + x) * 4;
      data[o] = rgb[0];
      data[o + 1] = rgb[1];
      data[o + 2] = rgb[2];
      data[o + 3] = 255;
    }
  }
  return data;
}

function flat(rgb: RGB): Uint8ClampedArray {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    data[i * 4] = rgb[0];
    data[i * 4 + 1] = rgb[1];
    data[i * 4 + 2] = rgb[2];
    data[i * 4 + 3] = 255;
  }
  return data;
}

describe('splitRegionBetweenColours', () => {
  it('cuts a matching ramp into the requested bands, from→to', () => {
    const split = splitRegionBetweenColours(region(), ramp(), W, { bands: 4, from: FROM, to: TO, minArea: 100 });
    expect(split).not.toBeNull();
    expect(split!.masks).toHaveLength(4);
    const fromLab = rgbToLab(...FROM);
    const toLab = rgbToLab(...TO);
    // Band colours sit inside the ramp (band centres), not exactly on its ends,
    // but the first must be nearer `from` and the last nearer `to`.
    expect(labDistanceSq(rgbToLab(...split!.colors[0]), fromLab)).toBeLessThan(
      labDistanceSq(rgbToLab(...split!.colors[0]), toLab),
    );
    expect(labDistanceSq(rgbToLab(...split!.colors[3]), toLab)).toBeLessThan(
      labDistanceSq(rgbToLab(...split!.colors[3]), fromLab),
    );
    // Every band is a horizontal strip and together they cover the region.
    const union = new Uint8Array(W * H);
    for (const mask of split!.masks) {
      for (let i = 0; i < mask.length; i++) {
        expect(mask[i] === 0 || union[i] === 0).toBe(true);
        if (mask[i]) union[i] = 1;
      }
    }
    expect(union.every((v) => v === 1)).toBe(true);
  });

  it('rejects a region whose colours are nowhere near the chosen ramp', () => {
    const green = flat([40, 180, 60]);
    expect(splitRegionBetweenColours(region(), green, W, { bands: 3, from: FROM, to: TO, minArea: 100 })).toBeNull();
  });

  it('rejects a flat region: one colour is not a gradient', () => {
    expect(splitRegionBetweenColours(region(), flat(FROM), W, { bands: 4, from: FROM, to: TO, minArea: 100 })).toBeNull();
  });

  it('keeps only pixels close to the ramp when the region mixes in another hue', () => {
    const data = ramp();
    // Paint the right quarter a green that is far off the red→blue line.
    for (let y = 0; y < H; y++) {
      for (let x = W * 0.75; x < W; x++) {
        const o = (y * W + Math.floor(x)) * 4;
        data[o] = 40;
        data[o + 1] = 200;
        data[o + 2] = 60;
      }
    }
    const split = splitRegionBetweenColours(region(), data, W, {
      bands: 4,
      from: FROM,
      to: TO,
      minArea: 100,
      coverage: 0.6,
    });
    expect(split).not.toBeNull();
    let covered = 0;
    for (const mask of split!.masks) for (const v of mask) covered += v;
    expect(covered).toBeLessThan(W * H);
  });
});
