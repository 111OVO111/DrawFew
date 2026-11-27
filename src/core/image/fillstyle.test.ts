import { describe, expect, it } from 'vitest';
import {
  generateMotif,
  generateRadial,
  generateSpiral,
  regionCentroid,
} from './fill';
import type { Region } from './mask';

/** A disc, so rings and spirals have a clean edge to respect. */
function disc(radius: number): Region {
  const size = radius * 2 + 1;
  const mask = new Uint8Array(size * size);
  let area = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (Math.hypot(x - radius, y - radius) <= radius) {
        mask[y * size + x] = 1;
        area++;
      }
    }
  }
  return { colorId: 0, x0: 0, y0: 0, w: size, h: size, mask, area };
}

function inside(region: Region, x: number, y: number): boolean {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  if (ix < 0 || iy < 0 || ix >= region.w || iy >= region.h) return false;
  return region.mask[iy * region.w + ix] === 1;
}

describe('regionCentroid', () => {
  it('lands in the middle of a disc', () => {
    const region = disc(20);
    const centre = regionCentroid(region);
    expect(centre.x).toBeCloseTo(20.5, 0);
    expect(centre.y).toBeCloseTo(20.5, 0);
  });
});

describe('radial fill', () => {
  const region = disc(30);

  it('emits several concentric rings', () => {
    const paths = generateRadial(region, { spacing: 6, stitchLength: 8 });
    expect(paths.length).toBeGreaterThanOrEqual(4);
    // Each ring keeps a different distance from the centre.
    const radii = paths.map((path) =>
      Math.hypot(path[0].x - 30.5, path[0].y - 30.5),
    );
    expect(new Set(radii.map((r) => Math.round(r))).size).toBeGreaterThan(2);
  });

  it('keeps every stitch inside the shape', () => {
    for (const path of generateRadial(region, { spacing: 6, stitchLength: 8 })) {
      for (const point of path) expect(inside(region, point.x, point.y)).toBe(true);
    }
  });

  it('pulls the rings inside the edge when an inset is set', () => {
    const plain = generateRadial(region, { spacing: 6, stitchLength: 8 });
    const inset = generateRadial(region, { spacing: 6, stitchLength: 8, inset: 10 });
    const reach = (paths: { x: number; y: number }[][]): number =>
      Math.max(...paths.map((path) => Math.max(...path.map((p) => Math.hypot(p.x - 30.5, p.y - 30.5)))));
    expect(reach(inset)).toBeLessThan(reach(plain));
    expect(reach(plain) - reach(inset)).toBeGreaterThan(4);
  });
});

describe('spiral fill', () => {
  const region = disc(30);

  it('stays inside the shape and visits more than one turn', () => {
    const paths = generateSpiral(region, { spacing: 5, stitchLength: 7 });
    expect(paths.length).toBeGreaterThan(0);
    const longest = paths.reduce((best, path) => (path.length > best.length ? path : best), paths[0]);
    expect(longest.length).toBeGreaterThan(20);
    for (const path of paths) {
      for (const point of path) expect(inside(region, point.x, point.y)).toBe(true);
    }
  });

  it('sweeps a growing radius', () => {
    const paths = generateSpiral(region, { spacing: 5, stitchLength: 7 });
    const longest = paths.reduce((best, path) => (path.length > best.length ? path : best), paths[0]);
    const first = Math.hypot(longest[0].x - 30.5, longest[0].y - 30.5);
    const last = Math.hypot(
      longest[longest.length - 1].x - 30.5,
      longest[longest.length - 1].y - 30.5,
    );
    expect(last).toBeGreaterThan(first);
  });
});

describe('motif fill', () => {
  const region = disc(30);

  it('sews whole motifs, never a partial one', () => {
    const paths = generateMotif(region, { cell: 12, motif: 'cross' });
    expect(paths.length).toBeGreaterThan(4);
    for (const path of paths) {
      for (const point of path) expect(inside(region, point.x, point.y)).toBe(true);
    }
  });

  it('covers more ground with a bigger cell', () => {
    const small = generateMotif(region, { cell: 8, motif: 'grid' });
    const big = generateMotif(region, { cell: 16, motif: 'grid' });
    expect(small.length).toBeGreaterThan(big.length);
  });

  it('draws a closed diamond for the diamond motif', () => {
    const paths = generateMotif(region, { cell: 12, motif: 'diamond' });
    expect(paths.length).toBeGreaterThan(0);
    const diamond = paths.find((path) => path.length === 5);
    expect(diamond).toBeDefined();
    expect(diamond![0]).toEqual(diamond![4]);
  });
});
