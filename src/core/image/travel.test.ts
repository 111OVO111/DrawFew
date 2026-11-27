import { describe, expect, it } from 'vitest';
import { CMD } from '../types';
import { composePattern, type DesignBlock } from './design';

function block(
  id: string,
  colour: [number, number, number],
  x: number,
  y: number,
  extra: Partial<DesignBlock> = {},
): DesignBlock {
  return {
    id,
    color: colour,
    kind: 'fill',
    paths: [[{ x, y }, { x: x + 50, y }]],
    area: 900,
    top: y,
    left: x,
    ...extra,
  };
}

const RED: [number, number, number] = [200, 40, 40];
const BLUE: [number, number, number] = [40, 80, 200];
const GREEN: [number, number, number] = [40, 200, 80];

describe('min stitch removal', () => {
  const dense: DesignBlock = {
    id: 'dense',
    color: RED,
    kind: 'fill',
    paths: [[{ x: 10, y: 0 }, { x: 12, y: 0 }, { x: 14, y: 0 }, { x: 110, y: 0 }]],
    area: 900,
    top: 0,
    left: 0,
  };

  it('drops needle drops that are closer than the limit', () => {
    const kept = composePattern([dense], { minStitchEu: 5 }).pattern.stitches.filter(
      (stitch) => stitch.command === CMD.STITCH,
    );
    // The jump lands on 10, the two 0.2 mm steps that follow are unsewable, so
    // the first stitch is the far end of the path.
    expect(kept).toHaveLength(1);
    expect(kept[0]!.x).toBe(110);
  });

  it('sews every point when the limit is off', () => {
    const kept = composePattern([dense], { minStitchEu: 0 }).pattern.stitches.filter(
      (stitch) => stitch.command === CMD.STITCH,
    );
    expect(kept).toHaveLength(3);
  });

  it('always keeps the end of a path so the shape does not shrink', () => {
    const short: DesignBlock = {
      ...dense,
      paths: [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 102, y: 0 }]],
    };
    const kept = composePattern([short], { minStitchEu: 5 }).pattern.stitches.filter(
      (stitch) => stitch.command === CMD.STITCH,
    );
    expect(kept[kept.length - 1]!.x).toBe(102);
  });
});

describe('travel order', () => {
  // Array order is red, blue, green — but blue sits past green, so sewing them
  // in that order crosses the whole design twice.
  const scatter = [
    block('r', RED, 0, 0),
    block('b', BLUE, 2000, 0),
    block('g', GREEN, 600, 0),
  ];

  it('picks the nearest colour pass instead of the array order', () => {
    const plain = composePattern(scatter, { optimiseTravel: false });
    const smart = composePattern(scatter, {});
    expect(smart.stats.travelMm).toBeLessThan(plain.stats.travelMm);
    // Reordering must not cost a thread: same needles in both runs.
    expect(smart.stats.colorChanges).toBe(plain.stats.colorChanges - 0);
  });

  it('keeps appliqué patches at the front even when far away', () => {
    const patch = block('p', RED, 5000, 0, { patch: true, kind: 'placement' });
    const composed = composePattern([block('r', RED, 0, 0), patch]);
    const order = composed.stats.blocks.map((entry) => entry.id);
    expect(order[0]).toBe('p');
  });

  it('sews hand order verbatim, without reordering', () => {
    const composed = composePattern(scatter, { manualOrder: true });
    expect(composed.stats.blocks.map((entry) => entry.id)).toEqual(['r', 'b', 'g']);
  });
});
