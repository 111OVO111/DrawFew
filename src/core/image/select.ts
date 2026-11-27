import type { BlockKind, DesignBlock } from './design';

/**
 * What the "select by type" chips ask for. Mirrors Wilcom's
 * `Select by Stitch Type...`, minus the dialog: the same question — "give me
 * every satin column / every small scrap" — answered without clicking each block.
 */
export type SelectCriterion = 'all' | 'patch' | 'small' | BlockKind;

export interface SelectOptions {
  /**
   * Fraction of the median block area below which a block counts as a scrap.
   * Default 0.5. Only used when the caller cannot supply stitch counts.
   */
  smallRatio?: number;
  /** Stitch count per block id, when the UI already knows it. */
  stitches?: (id: string) => number;
  /**
   * Blocks at or below this many stitches count as scraps. Default 150: about
   * two seconds of sewing, less than one colour change is worth.
   */
  smallStitches?: number;
}

export const SELECT_CRITERIA: { id: SelectCriterion; label: string; hint: string }[] = [
  { id: 'all', label: '全部', hint: '选中所有色块' },
  { id: 'fill', label: '填充', hint: '大面积榻榻米 / 放射 / 螺旋等填充块' },
  { id: 'satin', label: '包针', hint: '窄条与环形，用包针绣' },
  { id: 'run', label: '走线', hint: '细线、轮廓，只走一条线' },
  { id: 'patch', label: '贴布', hint: '贴布绣的底块（含定位线与包边）' },
  { id: 'small', label: '小碎块', hint: '比一般色块小得多的碎块，最容易吃线头' },
];

/** Median block area, or 0 when there is nothing to measure. */
export function medianArea(blocks: readonly DesignBlock[]): number {
  const areas = blocks.map((block) => block.area).sort((a, b) => a - b);
  if (areas.length === 0) return 0;
  const mid = areas.length >> 1;
  return areas.length % 2 === 0 ? ((areas[mid - 1] ?? 0) + (areas[mid] ?? 0)) / 2 : (areas[mid] ?? 0);
}

/**
 * Block ids matching a criterion, kept in sewing order so a bulk edit behaves
 * like clicking them one after another.
 */
export function selectBlocks(
  blocks: readonly DesignBlock[],
  criterion: SelectCriterion,
  options: SelectOptions = {},
): string[] {
  if (criterion === 'all') return blocks.map((block) => block.id);
  if (criterion === 'patch') return blocks.filter((block) => block.patch === true).map((block) => block.id);
  if (criterion === 'small') {
    if (options.stitches) {
      const limit = options.smallStitches ?? 150;
      return blocks.filter((block) => options.stitches!(block.id) <= limit).map((block) => block.id);
    }
    const limit = medianArea(blocks) * (options.smallRatio ?? 0.5);
    if (limit <= 0) return [];
    return blocks.filter((block) => block.area <= limit).map((block) => block.id);
  }
  return blocks.filter((block) => block.kind === criterion).map((block) => block.id);
}
