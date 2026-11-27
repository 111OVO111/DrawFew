import { describe, expect, it } from 'vitest';
import { isUsablePolygon, maskFromPolygon, sampleNodePath, toMachine, toPixels, type Projection } from './reshape';

const PROJ: Projection = { width: 400, height: 300, designWidthMm: 100 };
// 100 mm across 400 px → 0.25 mm per px → 1 px = 2.5 machine units.

function square(cx: number, cy: number, half: number) {
  return [
    { x: cx - half, y: cy - half },
    { x: cx + half, y: cy - half },
    { x: cx + half, y: cy + half },
    { x: cx - half, y: cy + half },
  ];
}

describe('projection', () => {
  it('round-trips through machine units', () => {
    const pixels = [{ x: 100, y: 50 }, { x: 320, y: 260 }];
    for (const point of pixels) {
      const back = toPixels([toMachine(point, PROJ)], PROJ)[0]!;
      expect(back.x).toBeCloseTo(point.x, 0);
      expect(back.y).toBeCloseTo(point.y, 0);
    }
  });

  it('puts the design centre at the machine origin', () => {
    expect(toMachine({ x: 200, y: 150 }, PROJ)).toEqual({ x: 0, y: 0 });
  });

  it('flips Y, because machine space counts up', () => {
    // A pixel above the centre is +Y in machine units.
    expect(toMachine({ x: 200, y: 100 }, PROJ).y).toBeGreaterThan(0);
  });
});

describe('maskFromPolygon', () => {
  it('fills the inside and nothing else', () => {
    const mask = maskFromPolygon(square(100, 100, 20), 400, 300);
    expect(mask[100 * 400 + 100]).toBe(1); // centre
    expect(mask[85 * 400 + 85]).toBe(1); // inside corner
    expect(mask[100 * 400 + 300]).toBe(0); // far right
    expect(mask[20 * 400 + 20]).toBe(0); // far away
  });

  it('is roughly the area of the square', () => {
    const mask = maskFromPolygon(square(200, 150, 30), 400, 300);
    let count = 0;
    for (const value of mask) count += value;
    expect(count).toBeGreaterThan(60 * 60 * 0.85);
    expect(count).toBeLessThan(60 * 60 * 1.15);
  });

  it('ignores a polygon that is not a polygon', () => {
    expect(maskFromPolygon([{ x: 1, y: 1 }, { x: 9, y: 9 }], 40, 40).some((v) => v === 1)).toBe(
      false,
    );
  });

  it('clips to the canvas instead of throwing', () => {
    const mask = maskFromPolygon(square(-10, -10, 40), 60, 60);
    expect(mask[2 * 60 + 2]).toBe(1);
  });

  it('handles a concave shape (even-odd crossings)', () => {
    // An L: the notch must stay empty.
    const l = [
      { x: 10, y: 10 },
      { x: 50, y: 10 },
      { x: 50, y: 25 },
      { x: 25, y: 25 },
      { x: 25, y: 50 },
      { x: 10, y: 50 },
    ];
    const mask = maskFromPolygon(l, 80, 80);
    expect(mask[15 * 80 + 15]).toBe(1); // arm
    expect(mask[40 * 80 + 15]).toBe(1); // other arm
    expect(mask[40 * 80 + 40]).toBe(0); // the notch
  });
});

describe('isUsablePolygon', () => {
  it('needs three points', () => {
    expect(isUsablePolygon(square(0, 0, 1))).toBe(true);
    expect(isUsablePolygon([{ x: 0, y: 0 }, { x: 1, y: 1 }])).toBe(false);
  });
});

describe('sampleNodePath', () => {
  it('leaves an all-corner loop as the same polygon', () => {
    const nodes = square(0, 0, 50).map((point) => ({ ...point, smooth: false }));
    expect(sampleNodePath(nodes).map((point) => [point.x, point.y])).toEqual(
      nodes.map((point) => [point.x, point.y]),
    );
  });

  it('bulges the segments on either side of a smooth node', () => {
    const nodes = square(0, 0, 50).map((point, index) => ({ ...point, smooth: index === 0 }));
    const sampled = sampleNodePath(nodes, 12);
    // Two segments touch node 0, so both become curves; the other two stay straight.
    expect(sampled.length).toBe(2 + 12 * 2);
    // The curve leaves the straight edge it replaced.
    const curved = sampled.slice(0, 12);
    const outside = curved.some((point) => point.y < -50.5 || point.x < -50.5);
    expect(outside).toBe(true);
  });

  it('keeps the loop closed', () => {
    const nodes = square(0, 0, 50).map((point) => ({ ...point, smooth: true }));
    const sampled = sampleNodePath(nodes, 8);
    const first = sampled[0]!;
    const last = sampled[sampled.length - 1]!;
    // Last sample is the segment before the first node, not on top of it.
    expect(Math.hypot(last.x - first.x, last.y - first.y)).toBeGreaterThan(1);
    expect(sampled.length).toBe(nodes.length * 8);
  });
});
