import { describe, expect, it } from 'vitest';
import { smoothContours } from './applique';

describe('smoothContours', () => {
  it('keeps the square corners of a shape cut off by the image edge', () => {
    const width = 24;
    const height = 24;
    const mask = new Uint8Array(width * height).fill(1);
    const contours = smoothContours(mask, width, height, 0.5);
    expect(contours.length).toBeGreaterThan(0);
    const corner = contours[0]!.some((point) => point.x <= 1.5 && point.y <= 1.5);
    expect(corner).toBe(true);
  });

  it('still rounds the corners of a shape that floats inside the image', () => {
    const width = 40;
    const height = 40;
    const mask = new Uint8Array(width * height);
    for (let y = 12; y < 28; y++) for (let x = 12; x < 28; x++) mask[y * width + x] = 1;
    const contours = smoothContours(mask, width, height, 0.5);
    expect(contours.length).toBe(1);
    const hasSharpCorner = contours[0]!.some((point) => point.x <= 12.2 && point.y <= 12.2);
    expect(hasSharpCorner).toBe(false);
  });
});
