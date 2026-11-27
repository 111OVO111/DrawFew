import { describe, expect, it } from 'vitest';
import { fillCoveredHoles, type Region } from './mask';

/** A 10 x 10 region with a mask built from 0/1 rows, indices 0 (thread) or 255. */
function makeRegion(rows: string[], indices: number[][]): Region {
  const h = rows.length;
  const w = rows[0]!.length;
  const mask = new Uint8Array(w * h);
  const flat = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      mask[y * w + x] = rows[y]![x] === '#' ? 1 : 0;
      flat[y * w + x] = indices[y]![x]!;
    }
  }
  return { colorId: 0, x0: 0, y0: 0, w, h, mask, area: 1 };
}

const ringRows = [
  '##########',
  '##########',
  '##......##',
  '##......##',
  '##########',
  '##########',
];
const ringIndices = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 1, 1, 1, 1, 1, 1, 0, 0],
  [0, 0, 1, 1, 1, 1, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
];

describe('fillCoveredHoles', () => {
  it('fills a hole that another thread covers', () => {
    const region = makeRegion(ringRows, ringIndices);
    const filled = fillCoveredHoles(region, Uint8Array.from(ringIndices.flat()), 10);
    expect(filled).not.toBe(region);
    expect(filled.mask[2 * 10 + 2]).toBe(1);
    expect(filled.mask[3 * 10 + 7]).toBe(1);
  });

  it('leaves a transparent hole alone', () => {
    const indices = ringIndices.map((row) => row.map((value) => (value === 0 ? 0 : 255)));
    const region = makeRegion(ringRows, indices);
    const filled = fillCoveredHoles(region, Uint8Array.from(indices.flat()), 10);
    expect(filled).toBe(region);
  });

  it('does not fill a bay that reaches the bounding box', () => {
    const rows = ['#########.', '#########.', '#########.', '#########.'];
    const indices = [
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 255],
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 255],
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 255],
      [0, 0, 0, 0, 0, 0, 0, 0, 0, 255],
    ];
    const region = makeRegion(rows, indices);
    const filled = fillCoveredHoles(region, Uint8Array.from(indices.flat()), 10);
    expect(filled).toBe(region);
  });

  it('returns the same region when there is nothing to fill', () => {
    const rows = ['####', '####', '####'];
    const indices = [
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ];
    const region = makeRegion(rows, indices);
    expect(fillCoveredHoles(region, Uint8Array.from(indices.flat()), 4)).toBe(region);
  });
});
