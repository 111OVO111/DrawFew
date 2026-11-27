import { describe, expect, it } from 'vitest';
import { canSewSatin, convertBlock, type DesignBlock } from './design';

function rect(x0: number, y0: number, x1: number, y1: number) {
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

function block(contours: { x: number; y: number }[][]): DesignBlock {
  const outer = contours[0]!;
  const xs = outer.map((p) => p.x);
  const ys = outer.map((p) => p.y);
  return {
    id: 'b',
    color: [255, 0, 0],
    kind: 'fill',
    paths: [outer],
    area: 1000,
    top: Math.max(...ys),
    left: Math.min(...xs),
    contour: contours,
  };
}

describe('satin conversion guard', () => {
  it('accepts a long narrow band', () => {
    expect(canSewSatin(block([rect(0, 0, 120, 12)]))).toBe(true);
  });

  it('rejects a fat square, where a ring zigzag would chord across it', () => {
    expect(canSewSatin(block([rect(0, 0, 100, 100)]))).toBe(false);
  });

  it('rejects a shape with a hole', () => {
    expect(canSewSatin(block([rect(0, 0, 120, 20), rect(40, 4, 60, 16)]))).toBe(false);
  });

  it('converts an unsafe block back to a fill instead of sewing a mess', () => {
    const fat = block([rect(0, 0, 100, 100)]);
    const [converted] = convertBlock(fat, 'satin');
    expect(converted?.kind).toBe('fill');
    expect(converted?.paths).toEqual(fat.paths);
  });

  it('keeps the tack a border even on a very wide block', () => {
    const wide = block([rect(0, 0, 500, 200)]);
    wide.widthEu = 500;
    const parts = convertBlock(wide, 'patch', { stitchLengthEu: 40, rowSpacingEu: 4, tackWidthEu: 20 });
    const tack = parts.find((part) => part.kind === 'tack');
    expect(tack).toBeTruthy();
    const xs = (tack?.paths ?? []).flat().map((point) => point.x);
    // 20 eu border = ±10 eu around the outline, not the block's 500 eu width.
    expect(Math.max(...xs)).toBeLessThanOrEqual(511);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(-11);
  });
});
