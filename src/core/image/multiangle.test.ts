import { describe, expect, it } from 'vitest';
import { generateFill, type FillParams } from './fill';
import type { Region } from './mask';
import { generateMultiAngle } from './multiangle';

const PARAMS: FillParams = { rowSpacing: 4, stitchLength: 8, angle: 0, inset: 0 };

/** Solid rectangle, optionally rotated by placing it as a parallelogram. */
function bar(length: number, thickness: number, bend = 0): Region {
  const w = length + 20;
  const h = thickness + 20 + bend;
  const mask = new Uint8Array(w * h);
  // A quarter arc: the centre line is a circle of radius `bend`, so the shape
  // turns as it goes — the case a single fill angle cannot follow.
  const radius = bend > 0 ? bend + thickness / 2 : 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (radius === 0) {
        const inside = y >= 10 && y < 10 + thickness && x >= 10 && x < 10 + length;
        if (inside) mask[y * w + x] = 1;
        continue;
      }
      const cx = 10;
      const cy = Math.min(h - 10, 10 + radius);
      const dx = x - cx;
      const dy = cy - y;
      const distance = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx);
      if (distance <= radius + thickness / 2 && distance >= radius - thickness / 2 && angle >= 0 && angle <= Math.PI / 2) {
        mask[y * w + x] = 1;
      }
    }
  }
  let area = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) area++;
  return { colorId: 1, x0: 0, y0: 0, w, h, mask, area };
}

/** Median row direction of a set of paths, in radians, folded to [0, π). */
function rowAngles(paths: readonly { x: number; y: number }[][], minLength = 6): number[] {
  const angles: number[] = [];
  for (const path of paths) {
    for (let i = 1; i < path.length; i++) {
      const dx = path[i]!.x - path[i - 1]!.x;
      const dy = path[i]!.y - path[i - 1]!.y;
      // Row-end bounces cross from one row to the next and are perpendicular to
      // the rows; only the along-row stitches say anything about the angle.
      if (Math.hypot(dx, dy) < minLength) continue;
      let a = Math.atan2(dy, dx);
      // A row sewn right-to-left points at π, which is the same line as 0.
      a = ((a % Math.PI) + Math.PI) % Math.PI;
      angles.push(a);
    }
  }
  return angles;
}

describe('generateMultiAngle', () => {
  it('sews every stitch inside the shape', () => {
    const region = bar(80, 24);
    const outside: string[] = [];
    for (const path of generateMultiAngle(region, PARAMS)) {
      for (const p of path) {
        const x = Math.round(p.x);
        const y = Math.round(p.y);
        if (region.mask[y * region.w + x] !== 1) {
          // Row ends sit exactly on the boundary and may round one pixel out.
          const near = [
            region.mask[y * region.w + x - 1],
            region.mask[y * region.w + x + 1],
            region.mask[(y - 1) * region.w + x],
            region.mask[(y + 1) * region.w + x],
          ];
          if (near.includes(1)) continue;
          outside.push(`${x},${y}`);
        }
      }
    }
    expect(outside.slice(0, 5)).toEqual([]);
  });

  it('keeps one angle on a straight bar, like plain tatami', () => {
    const region = bar(80, 24);
    const rows = rowAngles(generateMultiAngle(region, PARAMS));
    expect(rows.length).toBeGreaterThan(0);
    // Every row of a straight bar is horizontal; slicing must not bend them.
    for (const angle of rows) expect(Math.abs(angle % Math.PI)).toBeLessThan(0.05);
  });

  it('turns the rows to follow a curved shape', () => {
    const region = bar(90, 22, 90);
    const plain = rowAngles(generateFill(region, PARAMS));
    const multi = rowAngles(generateMultiAngle(region, PARAMS, { slices: 6 }));
    const spread = (angles: number[]) => Math.max(...angles) - Math.min(...angles);
    // The crescent covers a quarter turn, so its local angles differ by a lot;
    // one fixed angle cannot do that, and the sliced fill can.
    expect(spread(multi)).toBeGreaterThan(spread(plain) + 0.2);
  });

  it('covers the shape rather than leaving slices empty', () => {
    const region = bar(90, 22, 90);
    const sliced = generateMultiAngle(region, PARAMS, { slices: 6 });
    const plain = generateFill(region, PARAMS);
    const count = (paths: { x: number; y: number }[][]) =>
      paths.reduce((total, path) => total + path.length, 0);
    expect(count(sliced)).toBeGreaterThan(count(plain) * 0.5);
    expect(count(sliced)).toBeLessThan(count(plain) * 1.6);
  });

  it('falls back to one angle when the shape is too small to cut', () => {
    const region = bar(6, 6);
    const sliced = generateMultiAngle(region, PARAMS, { slices: 6 });
    const plain = generateFill(region, PARAMS);
    expect(sliced.length).toBe(plain.length);
  });
});
