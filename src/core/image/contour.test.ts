import { describe, expect, it } from 'vitest';
import { generateContourFill, insideDistance } from './contour';
import type { Region } from './mask';

/** Solid rectangle as a Region, the way the mask stage would hand it over. */
function rect(w: number, h: number, pad = 0): Region {
  const width = w + pad * 2;
  const height = h + pad * 2;
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) mask[(y + pad) * width + (x + pad)] = 1;
  }
  return { colorId: 1, x0: 0, y0: 0, w: width, h: height, mask, area: w * h };
}

/** Rings come back closed (last point repeats the first); core rows do not. */
function isClosed(path: readonly { x: number; y: number }[]): boolean {
  const first = path[0]!;
  const last = path[path.length - 1]!;
  return Math.hypot(last.x - first.x, last.y - first.y) < 0.001;
}

describe('insideDistance', () => {
  it('is zero outside the shape and grows towards the middle', () => {
    const region = rect(40, 40, 4);
    const dist = insideDistance(region.mask, region.w, region.h);
    const at = (x: number, y: number) => dist[y * region.w + x]!;

    expect(at(0, 0)).toBe(0);
    expect(at(region.w / 2, region.h / 2)).toBeGreaterThan(at(8, 8));
    // A pixel right on the boundary is one step from the outside.
    expect(at(4, 20)).toBeCloseTo(1, 1);
  });

  it('measures depth from the nearest edge, not from the bounding box', () => {
    const region = rect(40, 10, 4);
    const dist = insideDistance(region.mask, region.w, region.h);
    const middleY = Math.floor(region.h / 2);
    // Halfway down a 10 px tall bar, the closest outside pixel is 5 px away.
    expect(dist[middleY * region.w + 20]!).toBeCloseTo(5, 1);
  });

  it('is Euclidean, not the eight-direction chamfer (no octagon bias)', () => {
    const region = rect(60, 60, 2);
    const dist = insideDistance(region.mask, region.w, region.h);
    const cx = region.w / 2;
    const cy = region.h / 2;
    const diagonal = dist[(cy + 20) * region.w + (cx + 20)]!;
    const straight = dist[cy * region.w + (cx + 20)]!;
    // On a 45° line the chamfer distance overshoots by ~8%; exact Euclidean
    // keeps both points at the same distance from the square's centre.
    expect(Math.abs(diagonal - straight)).toBeLessThan(0.5);
  });
});

describe('generateContourFill', () => {
  const params = { rowSpacing: 4, stitchLength: 6 };
  const square = () => generateContourFill(rect(60, 60, 6), params);

  it('makes concentric rings spaced by the row spacing', () => {
    const paths = square().filter(isClosed);
    expect(paths.length).toBeGreaterThan(3);
    const spans = paths.map((path) => {
      const xs = path.map((p) => p.x);
      return Math.max(...xs) - Math.min(...xs);
    });
    // Every ring is strictly smaller than the one before it.
    for (let i = 1; i < spans.length; i++) expect(spans[i]!).toBeLessThan(spans[i - 1]!);
    // One step of the row spacing between neighbours, give or take smoothing.
    expect(spans[0]! - spans[1]!).toBeCloseTo(8, 0);
  });

  it('closes every ring on itself', () => {
    for (const path of square().filter(isClosed)) {
      expect(path.length).toBeGreaterThan(3);
    }
  });

  it('keeps the stitches on the shape', () => {
    const region = rect(60, 60, 6);
    for (const path of generateContourFill(region, params)) {
      for (const p of path) {
        const x = Math.round(p.x);
        const y = Math.round(p.y);
        const inside = x >= 6 && y >= 6 && x < 66 && y < 66;
        expect(inside).toBe(true);
      }
    }
  });

  it('fills the core the rings cannot reach with flat rows', () => {
    // A wide bar: the level sets stop being loops long before the middle, so the
    // leftover strip has to be sewn some other way or the design has a hole.
    const paths = generateContourFill(rect(160, 24, 6), params);
    const core = paths.filter((path) => !isClosed(path));
    expect(core.length).toBeGreaterThan(0);
    const middle = 12 + 6;
    const reachesMiddle = core.some((path) =>
      path.some((p) => Math.abs(p.y - middle) < 4 && p.x > 40 && p.x < 130),
    );
    expect(reachesMiddle).toBe(true);
  });

  it('pulls the first ring further in when an inset is asked for', () => {
    const plain = square();
    const inset = generateContourFill(rect(60, 60, 6), { ...params, inset: 6 });
    const span = (paths: typeof plain) => {
      const xs = paths.find(isClosed)!.map((p) => p.x);
      return Math.max(...xs) - Math.min(...xs);
    };
    expect(span(inset)).toBeLessThan(span(plain) - 8);
  });
});
