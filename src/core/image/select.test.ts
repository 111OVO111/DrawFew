import { describe, expect, it } from 'vitest';
import type { DesignBlock } from './design';
import { medianArea, selectBlocks } from './select';

function block(id: string, kind: DesignBlock['kind'], area: number, patch = false): DesignBlock {
  return {
    id,
    color: [10, 20, 30],
    kind,
    paths: [],
    area,
    top: 0,
    left: 0,
    ...(patch ? { patch: true } : {}),
  };
}

const BLOCKS: DesignBlock[] = [
  block('a', 'fill', 400),
  block('b', 'fill', 500, true),
  block('c', 'satin', 120),
  block('d', 'run', 20),
  block('e', 'fill', 10),
];

describe('selectBlocks', () => {
  it('takes everything in sewing order for "all"', () => {
    expect(selectBlocks(BLOCKS, 'all')).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('filters by needle kind', () => {
    expect(selectBlocks(BLOCKS, 'fill')).toEqual(['a', 'b', 'e']);
    expect(selectBlocks(BLOCKS, 'satin')).toEqual(['c']);
    expect(selectBlocks(BLOCKS, 'run')).toEqual(['d']);
  });

  it('finds appliqué patches even though they are sewn as fills', () => {
    expect(selectBlocks(BLOCKS, 'patch')).toEqual(['b']);
  });

  it('calls blocks below half the median area scraps', () => {
    // Areas sorted: 10, 20, 120, 400, 500 → median 120, limit 60.
    expect(medianArea(BLOCKS)).toBe(120);
    expect(selectBlocks(BLOCKS, 'small')).toEqual(['d', 'e']);
  });

  it('honours a different scrap ratio', () => {
    // 1.05 × median(120) = 126, which now also catches the 120-area satin block.
    expect(selectBlocks(BLOCKS, 'small', { smallRatio: 1.05 })).toEqual(['c', 'd', 'e']);
  });

  it('prefers real stitch counts when the caller has them', () => {
    const counts: Record<string, number> = { a: 900, b: 800, c: 120, d: 40, e: 90 };
    // 150 stitches by default: the 120-stitch satin block still qualifies.
    expect(selectBlocks(BLOCKS, 'small', { stitches: (id) => counts[id] ?? 0 })).toEqual(['c', 'd', 'e']);
    expect(
      selectBlocks(BLOCKS, 'small', { stitches: (id) => counts[id] ?? 0, smallStitches: 100 }),
    ).toEqual(['d', 'e']);
  });

  it('returns nothing when the list is empty', () => {
    for (const criterion of ['all', 'fill', 'patch', 'small'] as const) {
      expect(selectBlocks([], criterion)).toEqual([]);
    }
    expect(medianArea([])).toBe(0);
  });
});
