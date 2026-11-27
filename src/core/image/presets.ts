/**
 * Six starting points instead of one.
 *
 * Every image wants a different trade-off: a flat cartoon must not spend colour
 * changes on gradients, a photo cannot survive on six flat colours, and line art
 * must not be smoothed into mush. A preset is just a bundle of pipeline options,
 * so picking one is the same as dragging every slider at once.
 */

import { DEFAULT_OPTIONS, type PipelineOptions } from './pipeline';
import { DENSITY_KEYS } from './fabrics';

export interface Preset {
  id: string;
  label: string;
  /** One line shown under the buttons: what kind of picture this suits. */
  hint: string;
  /** Only the fields this preset changes; the rest come from the current options. */
  options: Partial<PipelineOptions>;
}

export const PRESETS: readonly Preset[] = [
  {
    id: 'auto',
    label: '智能默认',
    hint: '不知道选哪个就用这个：自动判断平涂、渐变和线条混合的图',
    options: { ...DEFAULT_OPTIONS },
  },
  {
    id: 'cartoon',
    label: '卡通平涂',
    hint: '色块干净、边界分明的贴纸和表情包：加深描边、少用色',
    options: {
      maxColors: 8,
      gradient: false,
      gradientBands: 3,
      smoothPasses: 2,
      satinMaxWidthMm: 3.4,
      strokeMaxWidthMm: 1.6,
      minRegionRatio: 0.0006,
      rowSpacingMm: 0.4,
      stitchLengthMm: 4,
      angleDeg: 45,
      outline: true,
      underlay: true,
    },
  },
  {
    id: 'lineart',
    label: '线条线稿',
    hint: '手绘线稿、单线插画：不降噪免得吃掉细线，细线走中缝描线',
    options: {
      maxColors: 6,
      gradient: false,
      smoothPasses: 0,
      strokeMaxWidthMm: 2.8,
      satinMaxWidthMm: 2,
      minRegionRatio: 0.0002,
      rowSpacingMm: 0.3,
      stitchLengthMm: 3,
      outline: true,
      underlay: false,
    },
  },
  {
    id: 'text',
    label: '文字描边',
    hint: '小字、单线 logo：笔画走往返描边不填死，只有宽笔画才包针',
    options: {
      maxColors: 4,
      gradient: false,
      smoothPasses: 0,
      strokeMaxWidthMm: 2.6,
      satinMaxWidthMm: 2.2,
      simplifyTolerance: 0.5,
      minRegionRatio: 0.0001,
      rowSpacingMm: 0.32,
      stitchLengthMm: 2.8,
      angleDeg: 0,
      outline: true,
      underlay: false,
    },
  },
  {
    id: 'wing',
    label: '翅膀渐变',
    hint: '蝴蝶翅膀、昆虫这类窄带渐变：色多、行距细，所有色带同一排线方向',
    options: {
      maxColors: 12,
      gradient: true,
      gradientBands: 8,
      smoothPasses: 1,
      satinMaxWidthMm: 3.2,
      strokeMaxWidthMm: 0,
      minRegionRatio: 0.0003,
      rowSpacingMm: 0.3,
      stitchLengthMm: 3.2,
      angleDeg: 0,
      autoAngle: true,
      outline: false,
      underlay: true,
    },
  },
  {
    id: 'photo',
    label: '照片写实',
    hint: '真实照片、宠物照：颜色多、开渐变、加大降噪让面平滑',
    options: {
      maxColors: 20,
      gradient: true,
      gradientBands: 6,
      smoothPasses: 2,
      satinMaxWidthMm: 2,
      strokeMaxWidthMm: 0,
      minRegionRatio: 0.001,
      rowSpacingMm: 0.3,
      stitchLengthMm: 3,
      angleDeg: 45,
      outline: true,
      underlay: true,
    },
  },
  {
    id: 'poster',
    label: '渐变海报',
    hint: '大面积渐变的插画海报：色阶多、行距细，渐变拆成 8 层',
    options: {
      maxColors: 16,
      gradient: true,
      gradientBands: 8,
      smoothPasses: 1,
      satinMaxWidthMm: 2.6,
      strokeMaxWidthMm: 1.8,
      minRegionRatio: 0.0004,
      rowSpacingMm: 0.32,
      stitchLengthMm: 4,
      angleDeg: 0,
      outline: false,
      underlay: true,
    },
  },
  {
    id: 'logo',
    label: '徽章文字',
    hint: 'Logo、文字、徽章：色少、边框宽，小字也能包针压住',
    options: {
      maxColors: 6,
      gradient: false,
      smoothPasses: 1,
      satinMaxWidthMm: 4.5,
      strokeMaxWidthMm: 1,
      simplifyTolerance: 0.6,
      minRegionRatio: 0.0002,
      rowSpacingMm: 0.38,
      stitchLengthMm: 3.2,
      angleDeg: 45,
      outline: true,
      underlay: true,
    },
  },
  {
    id: 'appliqué',
    label: '贴布配色',
    hint: '做贴布绣的图：少色、大色块先定位线，满版背景不当贴布',
    options: {
      maxColors: 6,
      gradient: false,
      smoothPasses: 1,
      applique: true,
      appliqueTackWidthMm: 1.8,
      appliquePlacementSpacingMm: 3,
      appliqueSkipEdge: true,
      strokeMaxWidthMm: 1.2,
      satinMaxWidthMm: 3,
      rowSpacingMm: 0.4,
      stitchLengthMm: 4,
      outline: true,
    },
  },
];

export function getPreset(id: string): Preset | undefined {
  return PRESETS.find((preset) => preset.id === id);
}

/** The options a preset produces, keeping everything it does not mention. */
export function applyPreset(current: PipelineOptions, preset: Preset): PipelineOptions {
  return { ...current, ...preset.options };
}

/**
 * Which preset (if any) the current options exactly match.
 *
 * Density fields are ignored on purpose: they belong to the fabric axis (see
 * `fabrics.ts`). Picking 皮革 must not make the style row claim the artwork is
 * "自定义" — the picture is still 智能默认, only the cloth changed.
 */
export function matchPreset(current: PipelineOptions): string | null {
  for (const preset of PRESETS) {
    const keys = (Object.keys(preset.options) as Array<keyof PipelineOptions>).filter(
      (key) => !DENSITY_KEYS.includes(key),
    );
    const same = keys.every((key) => {
      const a = current[key];
      const b = preset.options[key];
      if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length;
      return a === b;
    });
    if (same) return preset.id;
  }
  return null;
}
