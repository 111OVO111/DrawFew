import { describe, expect, it } from 'vitest';
import { generateFill, type FillParams } from './fill';
import type { Region } from './mask';

/** Axis-aligned rectangle region, fill-ready. */
function rect(w: number, h: number): Region {
  return { colorId: 0, x0: 0, y0: 0, w, h, mask: new Uint8Array(w * h).fill(1), area: w * h };
}

const BASE: FillParams = {
  rowSpacing: 8,
  stitchLength: 20,
  angle: 0,
  inset: 0,
};

interface Row {
  y: number;
  xs: number[];
}

/**
 * Rows of the fill, with the bounce connectors dropped.
 *
 * generateFill links neighbouring rows into one polyline, so the result is a
 * handful of paths rather than one per row — and the link stitches sit between
 * two rows, at y values that belong to no row. Grouping by y and keeping the
 * groups that hold several stitches recovers the actual rows.
 */
function rowsOf(params: FillParams): Row[] {
  const paths = generateFill(rect(200, 120), params);
  const groups = new Map<number, number[]>();
  for (const path of paths) {
    for (const point of path) {
      const key = Math.round(point.y * 100) / 100;
      const list = groups.get(key);
      if (list) list.push(point.x);
      else groups.set(key, [point.x]);
    }
  }
  return [...groups.entries()]
    .filter(([, xs]) => xs.length >= 3)
    .map(([y, xs]) => ({ y, xs }))
    .sort((a, b) => a.y - b.y);
}

describe('tatami stitch offset', () => {
  it('aligns every row when the offset is zero', () => {
    const rows = rowsOf({ ...BASE, stitchOffset: 0 });
    expect(rows.length).toBeGreaterThan(4);
    // Interior stations of two consecutive rows sit at the same x: that is the
    // ribbing the offset setting exists to remove. Endpoints are deliberately
    // skipped — they are anchored to the shape edge.
    const first = rows[0]!.xs.slice(1, -1);
    const second = rows[1]!.xs.slice(1, -1);
    const shared = second.filter((x) => first.some((y) => Math.abs(x - y) < 0.01));
    expect(shared.length).toBeGreaterThan(0);
  });

  it('staggers consecutive rows by a third of a stitch', () => {
    const rows = rowsOf({ ...BASE, stitchOffset: 1 / 3 });
    expect(rows.length).toBeGreaterThan(1);
    const pitch = BASE.stitchLength;
    const first = rows[0]!.xs.slice(1, -1);
    const second = rows[1]!.xs.slice(1, -1);
    // No station of row 1 sits on a station of row 0 (that was the ribbing),
    // and the displacement is about a third of the pitch.
    for (const x of second) {
      expect(first.some((y) => Math.abs(x - y) < 0.01)).toBe(false);
    }
    const shift = Math.abs(second[0]! - first[0]!) % pitch;
    const distance = Math.min(shift, pitch - shift);
    expect(distance).toBeGreaterThan(pitch * 0.15);
  });

  it('keeps every station inside the shape', () => {
    for (const offset of [0, 1 / 3, 2 / 3]) {
      for (const row of rowsOf({ ...BASE, stitchOffset: offset })) {
        for (const x of row.xs) {
          expect(x).toBeGreaterThanOrEqual(-0.01);
          expect(x).toBeLessThanOrEqual(200.01);
        }
      }
    }
  });
});

describe('tatami row jitter', () => {
  it('is deterministic: the same region sews the same stitches', () => {
    expect(rowsOf({ ...BASE, rowJitter: 0.4 })).toEqual(rowsOf({ ...BASE, rowJitter: 0.4 }));
  });

  it('moves rows off the exact grid without reordering them', () => {
    const rows = rowsOf({ ...BASE, rowJitter: 0.4 });
    expect(rows.length).toBeGreaterThan(4);
    const ys = rows.map((row) => row.y);
    // At least one row left the integer grid the un-jittered fill would use…
    expect(ys.some((y) => Math.abs(y / BASE.rowSpacing - Math.round(y / BASE.rowSpacing)) > 0.01)).toBe(true);
    // …but rows stay ordered, so the fill still reads as rows, not a shuffle.
    for (let i = 1; i < ys.length; i++) expect(ys[i]!).toBeGreaterThan(ys[i - 1]!);
    // And the wobble is bounded by the requested fraction of a spacing.
    for (let i = 0; i < ys.length; i++) {
      const expected = BASE.rowSpacing / 2 + i * BASE.rowSpacing;
      expect(Math.abs(ys[i]! - expected)).toBeLessThanOrEqual(BASE.rowSpacing * 0.4 + 0.01);
    }
  });
});

/** A ring: the middle is a hole of another colour. */
function ring(w: number, h: number, hole: number): Region {
  const mask = new Uint8Array(w * h).fill(1);
  const x0 = (w - hole) / 2;
  const y0 = (h - hole) / 2;
  for (let y = y0; y < y0 + hole; y++) {
    for (let x = x0; x < x0 + hole; x++) mask[y * w + x] = 0;
  }
  return { colorId: 0, x0: 0, y0: 0, w, h, mask, area: w * h - hole * hole };
}

describe('fill continuity', () => {
  it('sews each side of a ring as one run, not one run per row', () => {
    const params: FillParams = { rowSpacing: 4, stitchLength: 16, angle: 0, inset: 0 };
    const paths = generateFill(ring(160, 160, 60), params);
    // A ring sewn row by row used to give one path per row (dozens) and a jump
    // for each; chains follow each side, and the full rows above and below the
    // hole tie them together.
    expect(paths.length).toBeLessThanOrEqual(6);
  });

  it('never sews through the hole', () => {
    const params: FillParams = { rowSpacing: 4, stitchLength: 16, angle: 0, inset: 0 };
    const region = ring(160, 160, 60);
    for (const path of generateFill(region, params)) {
      for (const point of path) {
        const inside =
          point.x > 50 && point.x < 110 && point.y > 50 && point.y < 110;
        expect(inside).toBe(false);
      }
    }
  });

  it('keeps separate bands separate when another colour lies between them', () => {
    const w = 100;
    const h = 40;
    const mask = new Uint8Array(w * h).fill(1);
    for (let y = 0; y < h; y++) for (let x = 46; x < 54; x++) mask[y * w + x] = 0;
    const region: Region = { colorId: 0, x0: 0, y0: 0, w, h, mask, area: w * h - 8 * h };
    const paths = generateFill(region, { rowSpacing: 4, stitchLength: 16, angle: 0, inset: 0 });
    // Walking between them would cross the neighbour's colour, so the gap stays.
    expect(paths.length).toBeGreaterThanOrEqual(2);
  });
});
