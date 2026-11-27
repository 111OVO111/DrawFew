/**
 * "Click once, get the whole shape": the region-growing step behind the
 * Wilcom-style tatami object.
 *
 * A magic wand floods pixels whose colour is close to the *seed*. That works on
 * flat artwork and fails on anything painted: the moment a face is shaded or a
 * gradient runs through it, the wander stops halfway and the operator has to
 * patch the rest with the brush — which is exactly the manual work this is meant
 * to remove.
 *
 * This version grows along the surface instead of in colour space: a pixel is
 * taken when it is both close to the seed (so growth cannot hop across the
 * drawing) and close to the pixel it grew from (so a painted gradient is fine
 * but the ink outline is a wall). One click inside a shaded area therefore
 * yields the whole area, closed by its own outline.
 */

import { labDistanceSq, type Lab, type RGB } from './color';
import { colourDistance, patchBounds, type MaskPatch } from './manual';

export interface SmartRegionOptions {
  /** UI tolerance, 0..100: how far the colour may drift from the seed pixel. */
  tolerance: number;
  /** UI edge sensitivity, 0..100: how big a step between two pixels is a line. */
  edge?: number;
  /**
   * Sew over enclosed holes instead of leaving them bare.
   *
   * Wilcom ships the fill twice for this reason: "Fill large areas with Tatami
   * stitching, preserving any holes" and "... ignoring any holes". Preserving is
   * the default, because a hole is usually a highlight or an eye, not fabric.
   */
  ignoreHoles?: boolean;
  /**
   * Pixels of growth around the finished area, in picture pixels.
   *
   * Anti-aliasing blends the shape into its outline for a pixel or two, so the
   * grown area stops just short of the ink and a fill built from it leaves a
   * pale seam. Growing over that rim tucks the fill under the outline.
   */
  rim?: number;
  /** Drop blobs smaller than this many pixels (specks, dust, JPEG noise). */
  minArea?: number;
}

/** The pixel's own colour, so the caller can name the thread after it. */
export interface SmartRegionResult extends MaskPatch {
  colour: RGB;
}

const EMPTY = { x0: 0, y0: 0, w: 0, h: 0, count: 0 };

/**
 * Grow the region under `(seedX, seedY)`.
 *
 * 4-connected on purpose, like the wand: 8-connectivity slips through the
 * one-pixel diagonal gaps that anti-aliased line art leaves at every corner.
 */
export function growRegion(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  seedX: number,
  seedY: number,
  options: SmartRegionOptions,
): SmartRegionResult {
  const mask = new Uint8Array(width * height);
  const sx = Math.floor(seedX);
  const sy = Math.floor(seedY);
  if (sx < 0 || sy < 0 || sx >= width || sy >= height) {
    return { mask, colour: [0, 0, 0], ...EMPTY };
  }

  const seedIndex = sy * width + sx;
  const so = seedIndex * 4;
  const sr = data[so]!;
  const sg = data[so + 1]!;
  const sb = data[so + 2]!;
  // Same scale the wand uses, so the tolerance slider means the same thing in
  // both tools.
  const seedLimit = Math.max(1, options.tolerance) * 2.2;
  // Edge sensitivity is inverted: a high sensitivity means a small colour step
  // already counts as a boundary.
  const sensitivity = Math.max(0, Math.min(100, options.edge ?? 50));
  const stepLimit = Math.max(3, (100 - sensitivity) * 0.9);

  // A typed queue rather than array push/pop: a full-resolution click on a
  // 4000 px picture can touch millions of pixels and the JS array would thrash.
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;
  mask[seedIndex] = 1;
  queue[tail++] = seedIndex;

  /** Take a neighbour if it is both near its parent and near the seed. */
  const consider = (next: number, cr: number, cg: number, cb: number): void => {
    if (mask[next] === 1) return;
    const no = next * 4;
    if (data[no + 3]! < 8) return;
    if (colourDistance(data[no]!, data[no + 1]!, data[no + 2]!, cr, cg, cb) > stepLimit) return;
    if (colourDistance(data[no]!, data[no + 1]!, data[no + 2]!, sr, sg, sb) > seedLimit) return;
    mask[next] = 1;
    queue[tail++] = next;
  };

  while (head < tail) {
    const index = queue[head++]!;
    const x = index % width;
    const y = (index - x) / width;
    const o = index * 4;
    const cr = data[o]!;
    const cg = data[o + 1]!;
    const cb = data[o + 2]!;

    // Unrolled neighbours: this loop runs once per pixel of the shape.
    if (x > 0) consider(index - 1, cr, cg, cb);
    if (x < width - 1) consider(index + 1, cr, cg, cb);
    if (y > 0) consider(index - width, cr, cg, cb);
    if (y < height - 1) consider(index + width, cr, cg, cb);
  }

  if (options.ignoreHoles) fillEnclosedHoles(mask, width, height);
  const rim = Math.max(0, Math.round(options.rim ?? 0));
  if (rim > 0) dilateMask(mask, width, height, rim);
  const minArea = Math.max(0, Math.round(options.minArea ?? 12));
  if (minArea > 0) dropSmallBlobs(mask, width, height, minArea);

  const patch = patchBounds(mask, width, height);
  // The colour under the seed is only a starting point; averaging the grown area
  // gives the thread the colour the operator can actually see.
  return { ...patch, colour: averageColour(data, mask) };
}

/**
 * Mark everything that is *inside* but not selected as inside too, i.e. sew the
 * holes shut. Background is found by flooding the unselected pixels from the
 * border, so a hole that touches the border is not a hole.
 */
export function fillEnclosedHoles(mask: Uint8Array, width: number, height: number): number {
  const outside = new Uint8Array(mask.length);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;
  const push = (index: number): void => {
    if (mask[index] === 1 || outside[index] === 1) return;
    outside[index] = 1;
    queue[tail++] = index;
  };
  for (let x = 0; x < width; x++) {
    push(x);
    push((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    push(y * width);
    push(y * width + width - 1);
  }
  while (head < tail) {
    const index = queue[head++]!;
    const x = index % width;
    const y = (index - x) / width;
    if (x > 0) push(index - 1);
    if (x < width - 1) push(index + 1);
    if (y > 0) push(index - width);
    if (y < height - 1) push(index + width);
  }
  let count = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 1) {
      count++;
      continue;
    }
    if (outside[i] === 1) continue;
    mask[i] = 1;
    count++;
  }
  return count;
}

/** Square dilation, separable so a 12 px rim costs two passes, not 625 taps. */
export function dilateMask(mask: Uint8Array, width: number, height: number, radius: number): void {
  const r = Math.max(1, Math.round(radius));
  const scratch = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[row + x] === 1) {
        scratch[row + x] = 1;
        continue;
      }
      const from = Math.max(0, x - r);
      const to = Math.min(width - 1, x + r);
      for (let k = from; k <= to; k++) {
        if (mask[row + k] === 1) {
          scratch[row + x] = 1;
          break;
        }
      }
    }
  }
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      if (scratch[y * width + x] === 1) {
        mask[y * width + x] = 1;
        continue;
      }
      const from = Math.max(0, y - r);
      const to = Math.min(height - 1, y + r);
      for (let k = from; k <= to; k++) {
        if (scratch[k * width + x] === 1) {
          mask[y * width + x] = 1;
          break;
        }
      }
    }
  }
}

/** Mean colour of the selected pixels, in the same 0..255 space as the image. */
export function averageColour(data: Uint8ClampedArray, mask: Uint8Array): RGB {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 0) continue;
    const o = i * 4;
    r += data[o]!;
    g += data[o + 1]!;
    b += data[o + 2]!;
    n++;
  }
  if (n === 0) return [0, 0, 0];
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}

/** Erase every 4-connected blob smaller than `minArea` pixels. */
export function dropSmallBlobs(mask: Uint8Array, width: number, height: number, minArea: number): void {
  const seen = new Uint8Array(mask.length);
  const stack: number[] = [];
  const blob: number[] = [];
  for (let start = 0; start < mask.length; start++) {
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
      if (x > 0 && mask[index - 1] === 1 && seen[index - 1] === 0) {
        seen[index - 1] = 1;
        stack.push(index - 1);
      }
      if (x < width - 1 && mask[index + 1] === 1 && seen[index + 1] === 0) {
        seen[index + 1] = 1;
        stack.push(index + 1);
      }
      if (y > 0 && mask[index - width] === 1 && seen[index - width] === 0) {
        seen[index - width] = 1;
        stack.push(index - width);
      }
      if (y < height - 1 && mask[index + width] === 1 && seen[index + width] === 0) {
        seen[index + width] = 1;
        stack.push(index + width);
      }
    }
    if (blob.length < minArea) for (const index of blob) mask[index] = 0;
  }
}

/**
 * Small areas join their neighbour instead of disappearing.
 *
 * Dropping regions under `minArea` is what leaves pin-holes in a finished
 * design: a two-pixel speck between two bigger areas is a hole in the picture,
 * not dirt, and no amount of stitching can cover it. Wilcom merges instead
 * ("MergerBitmapAreasToNearestColorNeighbor"), picking the neighbouring area
 * whose colour is closest — so the speck becomes part of the shape it belongs to
 * and the boundary moves a pixel or two.
 *
 * Runs on the index map before regions are cut, so the merge is invisible to
 * everything downstream.
 */
export function absorbSmallComponents(
  indices: Uint8Array,
  width: number,
  height: number,
  options: AbsorbOptions,
): number {
  const minArea = Math.max(2, Math.round(options.minArea));
  const passes = Math.max(1, Math.round(options.passes ?? 2));
  const labels = new Int32Array(width * height);
  const queue = new Int32Array(width * height);
  const blob: number[] = [];
  let absorbed = 0;

  for (let pass = 0; pass < passes; pass++) {
    labels.fill(0);
    let changed = 0;
    for (let start = 0; start < indices.length; start++) {
      if (labels[start] !== 0) continue;
      const colour = indices[start]!;
      labels[start] = 1;
      blob.length = 0;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      while (head < tail) {
        const index = queue[head++]!;
        blob.push(index);
        const x = index % width;
        const y = (index - x) / width;
        const visit = (q: number): void => {
          if (labels[q] !== 0 || indices[q] !== colour) return;
          labels[q] = 1;
          queue[tail++] = q;
        };
        if (x > 0) visit(index - 1);
        if (x < width - 1) visit(index + 1);
        if (y > 0) visit(index - width);
        if (y < height - 1) visit(index + width);
      }
      if (colour === TRANSPARENT_INDEX || blob.length >= minArea) continue;

      // Which colours does this speck touch, and how much of its border is each?
      const contacts = new Map<number, number>();
      for (const index of blob) {
        const x = index % width;
        const y = (index - x) / width;
        const note = (q: number): void => {
          const other = indices[q]!;
          if (other === colour || other === TRANSPARENT_INDEX) return;
          contacts.set(other, (contacts.get(other) ?? 0) + 1);
        };
        if (x > 0) note(index - 1);
        if (x < width - 1) note(index + 1);
        if (y > 0) note(index - width);
        if (y < height - 1) note(index + width);
      }
      if (contacts.size === 0) continue;

      const own = options.paletteLab[colour];
      let target = -1;
      let bestScore = Infinity;
      for (const [candidate, weight] of contacts) {
        const other = options.paletteLab[candidate];
        // Colour distance dominates; contact length only breaks near-ties, so a
        // speck surrounded by one shade goes there even if a distant blip of a
        // closer colour touches a single pixel of its edge.
        const distance = own && other ? Math.sqrt(labDistanceSq(own, other)) : 0;
        const score = distance - Math.min(2.5, weight * 0.25);
        if (score < bestScore) {
          bestScore = score;
          target = candidate;
        }
      }
      if (target < 0) continue;
      for (const index of blob) indices[index] = target;
      absorbed++;
      changed++;
    }
    if (changed === 0) break;
  }
  return absorbed;
}

export interface AbsorbOptions {
  /** Specks smaller than this many pixels are absorbed (same number the cutter uses). */
  minArea: number;
  /** Lab colour per palette index, so "closest neighbour colour" is perceptual. */
  paletteLab: readonly Lab[];
  /** How many merge rounds; 2 catches specks created by the first round. */
  passes?: number;
}

/** Quantiser sentinel for "not part of the picture"; kept literal to stay decoupled. */
const TRANSPARENT_INDEX = 255;
