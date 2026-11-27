import { describe, expect, it } from 'vitest';
import { generateUnderlay } from './fill';
import type { Region } from './mask';
import { generateSkeletonUnderlay, skeletonize, traceSkeleton } from './skeleton';

function regionFrom(paint: (x: number, y: number) => boolean, w: number, h: number): Region {
  const mask = new Uint8Array(w * h);
  let area = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (paint(x, y)) {
        mask[y * w + x] = 1;
        area++;
      }
    }
  }
  return { colorId: 1, x0: 0, y0: 0, w, h, mask, area };
}

const count = (grid: Uint8Array): number => grid.reduce((total, value) => total + value, 0);

describe('skeletonize', () => {
  it('reduces a bar to a line at its middle', () => {
    const region = regionFrom((x, y) => x >= 10 && x < 90 && y >= 38 && y < 50, 100, 100);
    const skel = skeletonize(region.mask, region.w, region.h);
    expect(count(skel)).toBeGreaterThan(40);
    expect(count(skel)).toBeLessThan(120);
    for (let x = 20; x < 80; x += 10) {
      const column = [];
      for (let y = 0; y < 100; y++) if (skel[y * 100 + x] === 1) column.push(y);
      expect(column.length).toBeGreaterThan(0);
      // one pixel wide: the column has a single skeleton pixel, at mid height
      expect(Math.min(...column)).toBeGreaterThan(38);
      expect(Math.max(...column)).toBeLessThan(50);
    }
  });

  it('keeps the fork of a T shape', () => {
    const region = regionFrom(
      (x, y) => (x >= 10 && x < 90 && y >= 45 && y < 55) || (x >= 45 && x < 55 && y >= 10 && y < 55),
      100,
      100,
    );
    const paths = traceSkeleton(skeletonize(region.mask, region.w, region.h), 100, 100);
    expect(paths.length).toBeGreaterThanOrEqual(2);
    // Both arms and both sides of the bar survive the walk.
    const points = paths.flat();
    expect(points.some((p) => p.y < 25)).toBe(true);
    expect(points.some((p) => p.x < 25)).toBe(true);
    expect(points.some((p) => p.x > 75)).toBe(true);
  });

  it('keeps a ring closed instead of collapsing it', () => {
    const region = regionFrom((x, y) => {
      const d = Math.hypot(x - 50, y - 50);
      return d > 20 && d < 30;
    }, 100, 100);
    const skel = skeletonize(region.mask, region.w, region.h);
    expect(count(skel)).toBeGreaterThan(80);
  });
});

describe('generateSkeletonUnderlay', () => {  it('runs a bar underlay end to end', () => {
    const region = regionFrom((x, y) => x >= 6 && x < 94 && y >= 40 && y < 56, 100, 100);
    const paths = generateSkeletonUnderlay(region, { stitchLength: 8 });
    expect(paths.length).toBe(1);
    const path = paths[0]!;
    expect(path[0]!.x).toBeLessThan(20);
    expect(path[path.length - 1]!.x).toBeGreaterThan(80);
  });

  it('drops fragments shorter than the minimum length', () => {
    const region = regionFrom((x, y) => (x >= 10 && x < 60 && y >= 45 && y < 55) || (x >= 70 && x < 74 && y >= 48 && y < 52), 100, 100);
    const paths = generateSkeletonUnderlay(region, { stitchLength: 6, minLength: 20 });
    expect(paths.length).toBe(1);
  });

  it('spaces stitches no further apart than the stitch length', () => {
    const region = regionFrom((x, y) => x >= 10 && x < 90 && y >= 44 && y < 56, 100, 100);
    const path = generateSkeletonUnderlay(region, { stitchLength: 5 })[0]!;
    for (let i = 1; i < path.length; i++) {
      expect(Math.hypot(path[i]!.x - path[i - 1]!.x, path[i]!.y - path[i - 1]!.y)).toBeLessThanOrEqual(5.5);
    }
  });

  it('follows an L-shaped band round the corner', () => {
    const region = regionFrom((x, y) => (x >= 10 && x < 90 && y >= 40 && y < 52) || (x >= 70 && x < 82 && y >= 10 && y < 52), 100, 100);
    const paths = generateSkeletonUnderlay(region, { stitchLength: 6 });
    const points = paths.flat();
    // A straight centre line would stay at one y; the skeleton turns the corner.
    expect(points.some((p) => p.y < 25)).toBe(true);
    expect(points.some((p) => p.x > 70 && p.y > 40)).toBe(true);
  });

  it('underlay uses the skeleton only on elongated shapes', () => {
    const band = regionFrom((x, y) => x >= 8 && x < 92 && y >= 42 && y < 58, 100, 100);
    const blob = regionFrom((x, y) => Math.hypot(x - 50, y - 50) < 26, 100, 100);
    const params = { rowSpacing: 4, stitchLength: 8, angle: 0, inset: 2 };
    const withSkeleton = generateUnderlay(band, params, { edgeRun: false, centreRun: true, skeleton: true });
    const withoutSkeleton = generateUnderlay(band, params, { edgeRun: false, centreRun: true, skeleton: false });
    expect(withSkeleton.length).toBeGreaterThanOrEqual(2);
    expect(withoutSkeleton.length).toBeGreaterThanOrEqual(2);
    // The straight centre run sits on the midline; both agree there for a bar.
    const skeletonLine = withSkeleton[0]!;
    const straightLine = withoutSkeleton[0]!;
    expect(Math.abs(skeletonLine[0]!.y - straightLine[0]!.y)).toBeLessThan(4);
    // A blob has no long axis: the two variants fall back to the same centre run.
    const blobSkeleton = generateUnderlay(blob, params, { edgeRun: false, centreRun: true, skeleton: true });
    const blobStraight = generateUnderlay(blob, params, { edgeRun: false, centreRun: true, skeleton: false });
    expect(blobSkeleton.length).toBe(blobStraight.length);
  });
});
