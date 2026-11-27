import { describe, expect, it } from 'vitest';
import { autoResolutionFactor, imageToPattern } from './pipeline';

/** Grey square picture, big enough to quantise but too small for 100 mm. */
function tiny(size = 40): { data: Uint8ClampedArray; width: number; height: number } {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const o = (y * size + x) * 4;
      const dark = x > size / 3 && x < (size * 2) / 3;
      const value = dark ? 40 : 200;
      data[o] = value;
      data[o + 1] = value;
      data[o + 2] = value;
      data[o + 3] = 255;
    }
  }
  return { data, width: size, height: size };
}

describe('autoResolutionFactor', () => {
  it('leaves a picture alone when it already has enough pixels per millimetre', () => {
    expect(autoResolutionFactor(12, 6, 1)).toBe(1);
    expect(autoResolutionFactor(6, 6, 1)).toBe(1);
    // Merely a bit under target is still left alone: doubling it buys nothing.
    expect(autoResolutionFactor(4, 6, 1)).toBe(1);
    expect(autoResolutionFactor(3, 6, 1)).toBe(1);
  });

  it('doubles a coarse picture, triples a hopeless one', () => {
    expect(autoResolutionFactor(2.6, 6, 1)).toBe(2);
    expect(autoResolutionFactor(2, 6, 1)).toBe(2);
    expect(autoResolutionFactor(1.2, 6, 1)).toBe(3);
    expect(autoResolutionFactor(0.5, 6, 1)).toBe(3);
  });

  it('honours the manual precision even when the picture is already dense', () => {
    // The user asked for 3× tracing; detail is good but the finer grid is wanted.
    expect(autoResolutionFactor(20, 6, 3)).toBe(3);
    expect(autoResolutionFactor(20, 6, 2)).toBe(2);
  });

  it('never exceeds the cap', () => {
    expect(autoResolutionFactor(0.5, 6, 1, 3)).toBe(3);
    expect(autoResolutionFactor(0.5, 6, 1, 4)).toBe(4);
  });

  it('backs off when the upscale would exceed the pixel budget', () => {
    // 900 × 900 at 3× is 7.3 M pixels: over a 6 M budget, so 2× is the ceiling.
    expect(autoResolutionFactor(1, 6, 1, 3, 6_000_000, 900, 900)).toBe(2);
    expect(autoResolutionFactor(1, 6, 1, 3, 6_000_000, 300, 300)).toBe(3);
  });
});

describe('imageToPattern auto resolution', () => {
  it('reports the source density and the factor it applied', () => {
    const result = imageToPattern(tiny(40), { designWidthMm: 100, maxColors: 2 });
    // The white border is knocked out, so the design is the dark band: a handful
    // of pixels across 100 mm, far below the 8 px/mm target — pushed to the cap.
    expect(result.source.pxPerMm).toBeLessThan(1);
    expect(result.source.resolutionFactor).toBe(3);
  });

  it('skips the upscale when the switch is off', () => {
    const result = imageToPattern(tiny(40), { designWidthMm: 100, maxColors: 2, autoResolution: false });
    expect(result.source.resolutionFactor).toBe(1);
  });

  it('still sews the picture after the upscale', () => {
    const result = imageToPattern(tiny(40), { designWidthMm: 100, maxColors: 2 });
    expect(result.blocks.length).toBeGreaterThan(0);
    expect(result.stats.stitchCount).toBeGreaterThan(0);
    // Not exactly 100: the colour smoothing shaves the sides of a band this thin,
    // which is the very erosion the upscale is there to soften.
    expect(result.stats.widthMm).toBeGreaterThan(60);
    expect(result.stats.widthMm).toBeLessThanOrEqual(100);
  });
});
