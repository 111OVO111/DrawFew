import { describe, expect, it } from 'vitest';
import { blockBounds, cloneBlock, type DesignBlock } from './design';

function block(): DesignBlock {
  // A 40 × 20 unit rectangle whose left edge sits at x = 10 and bottom at y = 5.
  const contour = [
    { x: 10, y: 5 },
    { x: 50, y: 5 },
    { x: 50, y: 25 },
    { x: 10, y: 25 },
  ];
  const paths = [
    [
      { x: 12, y: 10 },
      { x: 48, y: 10 },
    ],
    [
      { x: 48, y: 20 },
      { x: 12, y: 20 },
    ],
  ];
  return {
    id: 'orig',
    color: [200, 30, 40],
    kind: 'fill',
    paths,
    fillPaths: paths,
    contour: [contour],
    area: 800,
    top: 25,
    left: 10,
  };
}

describe('blockBounds', () => {
  it('measures the extent of the paths', () => {
    expect(blockBounds(block())).toEqual({ minX: 10, maxX: 50, minY: 5, maxY: 25 });
  });
});

describe('cloneBlock', () => {
  it('keeps the original untouched and gives the copy a new id', () => {
    const source = block();
    const copy = cloneBlock(source, { id: 'copy-1', dx: 70 });
    expect(copy.id).toBe('copy-1');
    expect(source.paths[0]![0]).toEqual({ x: 12, y: 10 });
    expect(copy.paths[0]![0]).toEqual({ x: 82, y: 10 });
    expect(copy.color).toEqual(source.color);
  });

  it('mirrors left-right inside the block box', () => {
    const copy = cloneBlock(block(), { id: 'm', mirrorX: true });
    // x = 10 ↔ 50 about the centre x = 30.
    expect(copy.contour![0]!.map((p) => p.x).sort((a, b) => a - b)).toEqual([10, 10, 50, 50]);
    // The path is mirrored and reversed, so its start is the mirror of the old end.
    expect(copy.paths[0]![0]!.x).toBe(12);
    expect(copy.paths[0]![1]!.x).toBe(48);
  });

  it('mirrors up-down inside the block box', () => {
    const copy = cloneBlock(block(), { id: 'm', mirrorY: true });
    // y = 5 ↔ 25 about the centre y = 15.
    expect(copy.paths[0]![0]!.y).toBe(20);
    // The box itself does not move, so `top` still marks the highest stitch.
    expect(copy.top).toBe(25);
    expect(blockBounds(copy).maxY).toBe(25);
  });

  it('mirrors and shifts at the same time', () => {
    const copy = cloneBlock(block(), { id: 'm', mirrorX: true, dx: 70 });
    expect(copy.paths[0]![0]!.x).toBe(82);
    expect(copy.left).toBe(80);
  });

  it('copies fill paths and contour too', () => {
    const copy = cloneBlock(block(), { id: 'c', dy: -40 });
    expect(copy.fillPaths).toHaveLength(2);
    expect(copy.contour).toHaveLength(1);
    expect(copy.fillPaths![0]![0]).toEqual({ x: 12, y: -30 });
  });
});
