/**
 * Manual region selection ("Wilcom 模式").
 *
 * The automatic pipeline decides the regions for you. In manual mode the
 * operator draws them: a magic wand floods an area of similar colour, a brush
 * and an eraser correct the edges by hand, and the finished selection becomes one
 * design block with whatever colour the operator assigns — which is the point:
 * the region comes from the picture, the colour does not have to.
 */

import { polygonArea } from './trace';
import { buildBlockFromRegion, DEFAULT_OPTIONS, type PipelineOptions } from './pipeline';
import type { BlockKind, DesignBlock } from './design';
import type { RGB } from './color';
import type { Region } from './mask';

/** A working mask always covers the whole picture, one byte per pixel. */
export interface MaskPatch {
  mask: Uint8Array;
  /** Bounding box of the non-zero pixels; w/h are 0 when the mask is empty. */
  x0: number;
  y0: number;
  w: number;
  h: number;
  count: number;
}

export function emptyPatch(width: number, height: number): MaskPatch {
  return { mask: new Uint8Array(width * height), x0: 0, y0: 0, w: 0, h: 0, count: 0 };
}

export function patchBounds(mask: Uint8Array, width: number, height: number): MaskPatch {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  let count = 0;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[row + x] === 0) continue;
      count += 1;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (count === 0) return { mask, x0: 0, y0: 0, w: 0, h: 0, count: 0 };
  return { mask, x0, y0, w: x1 - x0 + 1, h: y1 - y0 + 1, count };
}

/** redmean colour distance, the same metric the thread chart uses. */
export function colourDistance(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number,
): number {
  const rmean = (r1 + r2) >> 1;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt((((512 + rmean) * dr * dr) >> 8) + 4 * dg * dg + (((767 - rmean) * db * db) >> 8));
}

/**
 * Flood fill from one pixel, keeping neighbours within `tolerance` of the seed
 * colour. 4-connected on purpose: 8-connectivity leaks through one-pixel
 * diagonal gaps in anti-aliased line art.
 */
export function magicWand(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  seedX: number,
  seedY: number,
  tolerance: number,
): MaskPatch {
  const mask = new Uint8Array(width * height);
  if (seedX < 0 || seedY < 0 || seedX >= width || seedY >= height) {
    return { mask, x0: 0, y0: 0, w: 0, h: 0, count: 0 };
  }
  const seed = (seedY * width + seedX) * 4;
  const sr = data[seed]!;
  const sg = data[seed + 1]!;
  const sb = data[seed + 2]!;
  const limit = Math.max(1, tolerance) * 2.2;

  const stack: number[] = [seedY * width + seedX];
  mask[seedY * width + seedX] = 1;
  while (stack.length > 0) {
    const index = stack.pop()!;
    const x = index % width;
    const y = (index - x) / width;
    const neighbours = [
      x > 0 ? index - 1 : -1,
      x < width - 1 ? index + 1 : -1,
      y > 0 ? index - width : -1,
      y < height - 1 ? index + width : -1,
    ];
    for (const next of neighbours) {
      if (next < 0 || mask[next] === 1) continue;
      const o = next * 4;
      if (data[o + 3]! < 8) continue;
      if (colourDistance(data[o]!, data[o + 1]!, data[o + 2]!, sr, sg, sb) > limit) continue;
      mask[next] = 1;
      stack.push(next);
    }
  }
  return patchBounds(mask, width, height);
}

/**
 * Clean the edges of a wand selection.
 *
 * Anti-aliased or slightly shaded artwork gives a mask whose border is ragged:
 * single pixels poking out into the neighbouring colour ("溢出的像素") and
 * single pixels missing from the inside ("缺失的像素"). Both are noise, not
 * shape, so two rounds of a 3x3 majority vote (open + close in one pass) are
 * applied, then components smaller than `minArea` are dropped.
 */
export function smoothMask(mask: Uint8Array, width: number, height: number, passes = 2, minArea = 12): void {
  const copy = new Uint8Array(mask.length);
  for (let pass = 0; pass < passes; pass += 1) {
    copy.set(mask);
    for (let y = 1; y < height - 1; y += 1) {
      const row = y * width;
      for (let x = 1; x < width - 1; x += 1) {
        const index = row + x;
        let votes = 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            if (dx === 0 && dy === 0) continue;
            votes += copy[index + dy * width + dx]!;
          }
        }
        if (mask[index] === 1) {
          // A selected pixel with almost no selected neighbours is a speck.
          if (votes <= 2) mask[index] = 0;
        } else if (votes >= 6) {
          // A hole almost surrounded by the selection is part of the shape.
          mask[index] = 1;
        }
      }
    }
  }
  if (minArea > 0) dropSmallComponents(mask, width, height, minArea);
}

/** Erase every 4-connected blob of `mask` smaller than `minArea` pixels. */
function dropSmallComponents(mask: Uint8Array, width: number, height: number, minArea: number): void {
  const seen = new Uint8Array(mask.length);
  const stack: number[] = [];
  const blob: number[] = [];
  for (let start = 0; start < mask.length; start += 1) {
    if (mask[start] !== 1 || seen[start] === 1) continue;
    blob.length = 0;
    stack.length = 0;
    stack.push(start);
    seen[start] = 1;
    while (stack.length > 0) {
      const index = stack.pop()!;
      blob.push(index);
      const x = index % width;
      const y = (index - x) / width;
      const neighbours = [
        x > 0 ? index - 1 : -1,
        x < width - 1 ? index + 1 : -1,
        y > 0 ? index - width : -1,
        y < height - 1 ? index + width : -1,
      ];
      for (const next of neighbours) {
        if (next < 0 || mask[next] !== 1 || seen[next] === 1) continue;
        seen[next] = 1;
        stack.push(next);
      }
    }
    if (blob.length < minArea) for (const index of blob) mask[index] = 0;
  }
}

/** Brush or eraser: stamps a disc of radius r into the mask. */
export function paintDisc(
  mask: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number,
  value: number,
): void {
  const r = Math.max(1, radius);
  const r2 = r * r;
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(width - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(height - 1, Math.ceil(cy + r));
  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      if (dx * dx + dy * dy <= r2) mask[y * width + x] = value;
    }
  }
}

export interface ManualBlockOptions {
  /** Picture pixels per machine unit: scale = (designWidthMm * 10) / width. */
  designWidthMm: number;
  stitchLengthMm: number;
  rowSpacingMm: number;
  angleDeg: number;
  outline: boolean;
  underlay: boolean;
  simplifyTolerance: number;
  trimThresholdMm: number;
}

/**
 * Turn one finished selection into a design block.
 *
 * Geometry goes through exactly the same path the automatic pipeline uses
 * (trace → simplify → Chaikin → tatami rows), so a hand-drawn region behaves like
 * a recognised one: it can be reordered, recoloured, converted and hidden.
 */
export function blockFromMask(
  id: string,
  patch: MaskPatch,
  width: number,
  height: number,
  colour: RGB,
  /** Kept for call-site compatibility; the shape itself decides how it is sewn. */
  _kind: BlockKind,
  opts: ManualBlockOptions,
): DesignBlock | null {
  if (patch.w <= 0 || patch.h <= 0 || patch.count < 12) return null;

  const crop = new Uint8Array(patch.w * patch.h);
  for (let y = 0; y < patch.h; y++) {
    const src = (patch.y0 + y) * width + patch.x0;
    crop.set(patch.mask.subarray(src, src + patch.w), y * patch.w);
  }

  // A hand-drawn region goes through the same classifier and the same sewing
  // code as a recognised one. Building its tatami by hand meant a crescent-shaped
  // selection (an eye, a curl) was hatched edge to edge and lost to the inset,
  // which is exactly what looked wrong.
  const region: Region = {
    colorId: 0,
    x0: patch.x0,
    y0: patch.y0,
    w: patch.w,
    h: patch.h,
    mask: crop,
    area: patch.count,
  };
  const pipelineOptions: PipelineOptions = {
    ...DEFAULT_OPTIONS,
    designWidthMm: opts.designWidthMm,
    stitchLengthMm: opts.stitchLengthMm,
    rowSpacingMm: opts.rowSpacingMm,
    angleDeg: opts.angleDeg,
    outline: opts.outline,
    underlay: opts.underlay,
    simplifyTolerance: opts.simplifyTolerance,
    trimThresholdMm: opts.trimThresholdMm,
  };
  const built = buildBlockFromRegion('', region, colour, pipelineOptions, width, height);
  if (!built) return null;
  return { ...built, id };
}

/** Total area of the traced contours, used to report how much was selected. */
export function patchAreaEuclidean(patch: MaskPatch): number {
  return patch.count;
}

export { polygonArea };
