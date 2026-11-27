import { describe, expect, it } from 'vitest';
import { orderIslandsLast, type DesignBlock } from './design';

function block(id: string, area: number, x0: number, y0: number, x1: number, y1: number): DesignBlock {
  const contour = [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
  return {
    id,
    color: [255, 255, 255],
    kind: 'fill',
    paths: [contour],
    area,
    top: y1,
    left: x0,
    contour: [contour],
  };
}

describe('orderIslandsLast', () => {
  it('moves an island behind the block that surrounds it', () => {
    const outer = block('outer', 10_000, 0, 0, 100, 100);
    const inner = block('inner', 400, 40, 40, 60, 60);
    const other = block('other', 2_000, 200, 0, 240, 40);
    const ordered = orderIslandsLast([inner, outer, other]);
    expect(ordered.map((item) => item.id)).toEqual(['outer', 'inner', 'other']);
  });

  it('leaves an island that is already after its container alone', () => {
    const outer = block('outer', 10_000, 0, 0, 100, 100);
    const inner = block('inner', 400, 40, 40, 60, 60);
    const ordered = orderIslandsLast([outer, inner]);
    expect(ordered.map((item) => item.id)).toEqual(['outer', 'inner']);
  });

  it('does not treat a neighbour that only overlaps an edge as an island', () => {
    const outer = block('outer', 10_000, 0, 0, 100, 100);
    const stripe = block('stripe', 2_000, 40, 60, 60, 160);
    const ordered = orderIslandsLast([stripe, outer]);
    expect(ordered.map((item) => item.id)).toEqual(['stripe', 'outer']);
  });

  it('moves a small edge detail onto its parent', () => {
    const face = block('face', 10_000, 0, 0, 100, 100);
    const eye = block('eye', 300, 88, 40, 108, 60);
    const ordered = orderIslandsLast([eye, face]);
    expect(ordered.map((item) => item.id)).toEqual(['face', 'eye']);
  });

  it('uses the innermost container when islands are nested', () => {
    const outer = block('outer', 40_000, 0, 0, 200, 200);
    const middle = block('middle', 10_000, 20, 20, 120, 120);
    const inner = block('inner', 400, 60, 60, 80, 80);
    const ordered = orderIslandsLast([inner, middle, outer]);
    expect(ordered.map((item) => item.id)).toEqual(['outer', 'middle', 'inner']);
  });
});
