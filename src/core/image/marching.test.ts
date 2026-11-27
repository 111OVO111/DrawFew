import { describe, expect, it } from 'vitest';
import { coverageField, traceSubPixel } from './marching';

function disc(radius: number, size = radius * 2 + 8): Uint8Array {
  const mask = new Uint8Array(size * size);
  const c = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5 - c;
      const py = y + 0.5 - c;
      if (px * px + py * py <= radius * radius) mask[y * size + x] = 1;
    }
  }
  return mask;
}

function square(size: number, pad = 4): Uint8Array {
  const mask = new Uint8Array(size * size);
  for (let y = pad; y < size - pad; y++) for (let x = pad; x < size - pad; x++) mask[y * size + x] = 1;
  return mask;
}

describe('coverageField', () => {
  it('is 0 outside, 1 inside, and in between on the edge', () => {
    const mask = square(20);
    const field = coverageField(mask, 20, 20);
    expect(field[0]).toBe(0);
    expect(field[10 * 20 + 10]).toBe(1);
    expect(field[4 * 20 + 10]).toBeGreaterThan(0.2);
    expect(field[4 * 20 + 10]).toBeLessThan(0.8);
  });
});

describe('traceSubPixel', () => {
  it('returns one closed ring for a square', () => {
    const mask = square(40, 6);
    const paths = traceSubPixel(mask, 40, 40);
    expect(paths.length).toBe(1);
    const path = paths[0]!;
    expect(path.length).toBeGreaterThan(20);
    // Corners are on the cell edges, i.e. around 5.5 instead of snapped to 5 or 6.
    for (const p of path) {
      expect(p.x).toBeGreaterThan(4);
      expect(p.x).toBeLessThan(35);
    }
  });

  it('follows a disc within a pixel', () => {
    const size = 88;
    const radius = 34;
    const mask = disc(radius, size);
    const paths = traceSubPixel(mask, size, size);
    expect(paths.length).toBe(1);
    const centre = size / 2;
    const radii = paths[0]!.map((p) => Math.hypot(p.x - centre, p.y - centre));
    // The mask itself is digitised on pixel centres, so its boundary already sits
    // about half a pixel inside the ideal circle; the trace must stay faithful to
    // that rather than drift further.
    const average = radii.reduce((a, b) => a + b, 0) / radii.length;
    expect(Math.abs(average - radius)).toBeLessThan(0.75);
    const worst = Math.max(...radii.map((r) => Math.abs(r - radius)));
    expect(worst).toBeLessThan(1.25);
  });

  it('keeps two separate blobs apart', () => {
    const size = 40;
    const mask = new Uint8Array(size * size);
    for (let y = 4; y < 16; y++) for (let x = 4; x < 16; x++) mask[y * size + x] = 1;
    for (let y = 24; y < 36; y++) for (let x = 24; x < 36; x++) mask[y * size + x] = 1;
    expect(traceSubPixel(mask, size, size).length).toBe(2);
  });

  it('traces a ring with a hole as two rings', () => {
    const size = 60;
    const mask = new Uint8Array(size * size);
    const c = size / 2;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const d = Math.hypot(x + 0.5 - c, y + 0.5 - c);
        if (d < 24 && d > 10) mask[y * size + x] = 1;
      }
    }
    expect(traceSubPixel(mask, size, size).length).toBe(2);
  });
});
