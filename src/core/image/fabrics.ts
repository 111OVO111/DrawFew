/**
 * Fabric presets: the density side of the design, not the artwork side.
 *
 * The 针法方案 presets answer "what kind of picture is this" — how many colours,
 * whether gradients become bands, whether thin lines are sewn as lines. This file
 * answers a different question: what is it being sewn onto. A jersey T-shirt and a
 * tote bag can take the exact same artwork and still want different row spacing,
 * underlay and pull compensation.
 *
 * Wilcom ships the same idea as a fabric list inside its density settings; keeping
 * it as a separate axis avoids the combinatorial mess of presets that encode both
 * at once.
 */

import { DEFAULT_OPTIONS, type PipelineOptions } from './pipeline';

export interface FabricPreset {
  id: string;
  label: string;
  /** One line under the buttons: what this cloth does to the stitches. */
  hint: string;
  /** Only the density/underlay fields this fabric changes. */
  options: Partial<PipelineOptions>;
}

export const FABRICS: readonly FabricPreset[] = [
  {
    id: 'default',
    label: '默认',
    hint: '不改密度，用当前参数；不确定面料时用这个',
    options: {},
  },
  {
    id: 'jersey',
    label: '汗布',
    hint: '薄针织 T 恤：行距密、收缩补偿大，洗后不露布',
    options: {
      rowSpacingMm: 0.4,
      stitchLengthMm: 3.5,
      underlay: true,
      underlayLines: true,
      underlaySkeleton: true,
      pullCompensationMm: 0.2,
      minStitchMm: 0.5,
      satinMaxWidthMm: 2.4,
    },
  },
  {
    id: 'sweatshirt',
    label: '卫衣布',
    hint: '毛圈/抓绒：表面不平，行距放宽一点、补偿照旧',
    options: {
      rowSpacingMm: 0.45,
      stitchLengthMm: 4,
      underlay: true,
      underlayLines: true,
      underlaySkeleton: true,
      pullCompensationMm: 0.2,
      minStitchMm: 0.6,
      satinMaxWidthMm: 2.6,
    },
  },
  {
    id: 'canvas',
    label: '帆布',
    hint: '棉麻/帆布包：布纹粗、几乎不收缩，行距可以再宽',
    options: {
      rowSpacingMm: 0.5,
      stitchLengthMm: 4.5,
      underlay: true,
      underlayLines: true,
      underlaySkeleton: true,
      pullCompensationMm: 0.1,
      minStitchMm: 0.6,
      satinMaxWidthMm: 3,
    },
  },
  {
    id: 'leather',
    label: '皮革',
    hint: '皮革/仿皮：针孔不会合上，关打底、少扎针、不加补偿',
    options: {
      rowSpacingMm: 0.55,
      stitchLengthMm: 5,
      underlay: false,
      underlayLines: false,
      underlaySkeleton: false,
      pullCompensationMm: 0.05,
      minStitchMm: 0.8,
      satinMaxWidthMm: 3.2,
    },
  },
  {
    id: 'terry',
    label: '毛巾布',
    hint: '毛圈毛巾：圈高会埋线，行距密、补偿最大才盖得住',
    options: {
      rowSpacingMm: 0.35,
      stitchLengthMm: 4,
      underlay: true,
      underlayLines: true,
      underlaySkeleton: true,
      pullCompensationMm: 0.3,
      minStitchMm: 0.5,
      satinMaxWidthMm: 4,
    },
  },
];

export function getFabric(id: string): FabricPreset | undefined {
  return FABRICS.find((fabric) => fabric.id === id);
}

/** The options a fabric produces, keeping everything it does not mention. */
export function applyFabric(current: PipelineOptions, fabric: FabricPreset): PipelineOptions {
  return { ...current, ...fabric.options };
}

/** Which fabric (if any) the current options exactly match. */
export function matchFabric(current: PipelineOptions): string | null {
  for (const fabric of FABRICS) {
    // "默认" changes nothing, so its key list is empty and it would match every
    // option set; it only matches while the density is still untouched.
    if (fabric.id === 'default') continue;
    const keys = Object.keys(fabric.options) as Array<keyof PipelineOptions>;
    const same = keys.every((key) => current[key] === fabric.options[key]);
    if (same) return fabric.id;
  }
  return isDefaultDensity(current) ? 'default' : null;
}

/** The pipeline fields the fabric axis owns. Everything else is the artwork's. */
export const DENSITY_KEYS: ReadonlyArray<keyof PipelineOptions> = [
  'rowSpacingMm',
  'stitchLengthMm',
  'underlay',
  'underlayLines',
  'underlaySkeleton',
  'pullCompensationMm',
  'minStitchMm',
  'satinMaxWidthMm',
];

/** True when the density fields still carry the stock values. */
export function isDefaultDensity(current: PipelineOptions): boolean {
  return DENSITY_KEYS.every((key) => current[key] === DEFAULT_OPTIONS[key]);
}
