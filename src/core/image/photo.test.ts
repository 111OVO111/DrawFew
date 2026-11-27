import { describe, expect, it } from 'vitest';
import { generatePhotoFill, luminanceField, sampleLuma, type PhotoField } from './photo';
import type { Region } from './mask';

const W = 80;
const H = 40;

/** Half-dark / half-bright field: left is black, right is white. */
function halfLit(): PhotoField {
  const luma = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) luma[y * W + x] = x < W / 2 ? 0.05 : 0.97;
  }
  return { luma, width: W };
}

function rect(w: number, h: number): Region {
  const mask = new Uint8Array(w * h).fill(1);
  return { colorId: 0, x0: 0, y0: 0, w, h, mask, area: w * h };
}

function count(paths: { x: number; y: number }[][]): number {
  return paths.reduce((sum, path) => sum + path.length, 0);
}

describe('luminanceField', () => {
  it('maps white to 1 and black to 0', () => {
    const data = new Uint8ClampedArray([
      0, 0, 0, 255, 255, 255, 255, 255,
    ]);
    const field = luminanceField(data, 2, 1);
    expect(field[0]).toBeCloseTo(0, 2);
    expect(field[1]).toBeCloseTo(1, 2);
  });

  it('samples between pixels instead of snapping', () => {
    const luma = new Float32Array([0, 1, 0, 1]);
    const field = { luma, width: 2 };
    expect(sampleLuma(field, 0.5, 0)).toBeCloseTo(0.5, 2);
    expect(sampleLuma(field, 0, 0)).toBeCloseTo(0, 2);
  });
});

describe('generatePhotoFill', () => {
  const params = { rowSpacing: 2, stitchLength: 10, angle: 0, inset: 0 };

  it('puts more stitches in the dark half than in the bright half', () => {
    const region = rect(W, H);
    const paths = generatePhotoFill(region, params, halfLit());
    const left = count(paths.map((p) => p.filter((pt) => pt.x < W / 2)));
    const right = count(paths.map((p) => p.filter((pt) => pt.x >= W / 2)));
    expect(left).toBeGreaterThan(right);
  });

  it('keeps every stitch inside the shape', () => {
    const region = rect(W, H);
    for (const path of generatePhotoFill(region, params, halfLit())) {
      for (const point of path) {
        expect(point.x).toBeGreaterThanOrEqual(-0.01);
        expect(point.x).toBeLessThanOrEqual(W + 0.01);
        expect(point.y).toBeGreaterThanOrEqual(-0.01);
        expect(point.y).toBeLessThanOrEqual(H + 0.01);
      }
    }
  });

  it('leaves a white area bare on purpose', () => {
    const white: PhotoField = { luma: new Float32Array(W * H).fill(1), width: W };
    expect(count(generatePhotoFill(rect(W, H), params, white))).toBe(0);
  });

  it('is deterministic', () => {
    const region = rect(W, H);
    const a = generatePhotoFill(region, params, halfLit());
    const b = generatePhotoFill(region, params, halfLit());
    expect(a).toEqual(b);
  });
});
