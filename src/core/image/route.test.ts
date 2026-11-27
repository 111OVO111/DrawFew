import { describe, expect, it } from 'vitest';
import type { Pt } from './trace';
import { bridgeAroundHole, crossesBareFabric, holeLoops } from './route';

/** Rectangle traced the way `traceMask` does it: a vertex every few pixels. */
function loop(x0: number, y0: number, x1: number, y1: number, step = 1): Pt[] {
  const out: Pt[] = [];
  for (let x = x0; x < x1; x += step) out.push({ x, y: y0 });
  for (let y = y0; y < y1; y += step) out.push({ x: x1, y });
  for (let x = x1; x > x0; x -= step) out.push({ x, y: y1 });
  for (let y = y1; y > y0; y -= step) out.push({ x: x0, y });
  return out;
}

const OUTER = loop(0, 0, 100, 100, 5);
const HOLE = loop(40, 40, 60, 60, 1);

describe('holeLoops', () => {
  it('keeps the inner loops and drops the outer one', () => {
    const holes = holeLoops([OUTER, HOLE]);
    expect(holes).toHaveLength(1);
    expect(holes[0]![0]).toEqual({ x: 40, y: 40 });
  });

  it('treats a loop outside the biggest one as another shape, not a hole', () => {
    const far = loop(200, 200, 220, 220, 5);
    expect(holeLoops([OUTER, HOLE, far])).toHaveLength(1);
  });
});

describe('bridgeAroundHole', () => {
  it('walks around the hole between two stitches on opposite sides', () => {
    const points = bridgeAroundHole({ x: 39, y: 50 }, { x: 61, y: 50 }, [OUTER, HOLE], {
      stitchLength: 10,
    });
    expect(points).not.toBeNull();
    expect(points!.length).toBeGreaterThanOrEqual(2);
    // Every step stays on the hole's edge, never through the bare middle.
    for (const point of points!) {
      const onEdge =
        (point.x >= 40 && point.x <= 60 && (point.y === 40 || point.y === 60)) ||
        (point.y >= 40 && point.y <= 60 && (point.x === 40 || point.x === 60));
      expect(onEdge).toBe(true);
    }
  });

  it('refuses when the stitches are nowhere near the same hole', () => {
    expect(bridgeAroundHole({ x: 5, y: 5 }, { x: 95, y: 95 }, [OUTER, HOLE], { stitchLength: 5 })).toBeNull();
  });

  it('thins the detour to the sewing pitch', () => {
    const coarse = bridgeAroundHole({ x: 39, y: 50 }, { x: 61, y: 50 }, [OUTER, HOLE], { stitchLength: 25 });
    const fine = bridgeAroundHole({ x: 39, y: 50 }, { x: 61, y: 50 }, [OUTER, HOLE], { stitchLength: 4 });
    expect(coarse!.length).toBeLessThan(fine!.length);
  });
});

describe('crossesBareFabric', () => {
  const width = 12;
  const height = 12;
  const mask = new Uint8Array(width * height).fill(1);
  // Punch a 4×4 hole in the middle.
  for (let y = 4; y < 8; y++) for (let x = 4; x < 8; x++) mask[y * width + x] = 0;

  it('sees a stroke across the hole', () => {
    expect(crossesBareFabric({ x: 2, y: 6 }, { x: 10, y: 6 }, mask, width, height)).toBe(true);
  });

  it('ignores a stroke along the edge of the fabric', () => {
    expect(crossesBareFabric({ x: 2, y: 1 }, { x: 10, y: 1 }, mask, width, height)).toBe(false);
  });
});
