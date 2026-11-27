import { describe, expect, it } from 'vitest';
import { planRegionDirections, regionDirection } from './direction';
import type { Region } from './mask';

/** Filled rotated rectangle, in a 140×140 crop. */
function bar(angleDeg: number, length = 90, thickness = 16): Region {
  const w = 140;
  const h = 140;
  const mask = new Uint8Array(w * h);
  const a = (angleDeg * Math.PI) / 180;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  let area = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - w / 2;
      const dy = y - h / 2;
      const u = dx * ca + dy * sa;
      const v = -dx * sa + dy * ca;
      if (Math.abs(u) <= length / 2 && Math.abs(v) <= thickness / 2) {
        mask[y * w + x] = 1;
        area++;
      }
    }
  }
  return { colorId: 0, x0: 0, y0: 0, w, h, mask, area };
}

describe('regionDirection', () => {
  it('finds the long axis of a rotated bar', () => {
    const dir = regionDirection(bar(30));
    expect(dir).not.toBeNull();
    const deg = (dir!.angle * 180) / Math.PI;
    expect(Math.abs(((deg - 30 + 90) % 180) - 90)).toBeLessThan(2);
    expect(dir!.elongation).toBeGreaterThan(3);
  });

  it('refuses a square', () => {
    expect(regionDirection(bar(0, 40, 40))).toBeNull();
  });
});

describe('planRegionDirections', () => {
  it('puts nearby angles in one bucket and far ones apart', () => {
    const a = bar(4);
    const b = bar(9);
    const c = bar(40);
    const plan = planRegionDirections([a, b, c], 0);
    expect(plan.get(a)).toBeCloseTo(plan.get(b)!, 6);
    expect(Math.abs(plan.get(a)! - plan.get(c)!)).toBeGreaterThan(0.2);
  });

  it('keeps the fallback for square regions', () => {
    const square = bar(0, 40, 40);
    const fallback = Math.PI / 4;
    const plan = planRegionDirections([square], fallback);
    expect(plan.get(square)).toBe(fallback);
  });
});
