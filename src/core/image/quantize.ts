import { labDistanceSq, labToRgb, mulberry32, rgbToLab, type Lab, type RGB } from './color';

/**
 * Palette reduction.
 *
 * k-means in Lab space, fitted on a sample of the image and then applied to
 * every pixel through a 15-bit (32x32x32) lookup table. Using a lookup table
 * instead of a per-pixel nearest-neighbour search is what keeps a 1200px image
 * at a few tens of milliseconds on a phone.
 */

export interface QuantizeOptions {
  /** Number of colours to keep (2..64). */
  count: number;
  /** Pixels with alpha below this are treated as background. */
  alphaThreshold?: number;
  seed?: number;
  iterations?: number;
  /**
   * Swatches the operator chose: when set, clustering is skipped and every pixel
   * snaps to the nearest of these colours.
   */
  palette?: readonly RGB[];
  /**
   * Two palette entries closer than this (CIE76 ΔE in Lab) are the same thread.
   *
   * Wilcom works this distance out per colour space instead of using a slider
   * ("CalculateDefaultMinColorDistances"): the eye cannot tell ΔE 2 from ΔE 4, so
   * spending a colour change on both of them wastes a needle and leaves a seam
   * wherever the picture wobbles between the two. 0 disables the merge; a
   * hand-picked palette is never merged, because those swatches are a decision.
   */
  minColourDelta?: number;
}

export interface QuantizeResult {
  /** One RGB per palette slot. */
  palette: RGB[];
  paletteLab: Lab[];
  /** Per-pixel palette index, or 255 for transparent. */
  indices: Uint8Array;
  width: number;
  height: number;
}

/** Sentinel stored in `indices` for fully transparent pixels. */
export const TRANSPARENT = 255;

export function quantize(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: QuantizeOptions,
): QuantizeResult {
  const alphaThreshold = options.alphaThreshold ?? 128;
  const pixelCount = width * height;
  const indices = new Uint8Array(pixelCount);

  // Sample opaque pixels; cap the sample so large photos stay fast.
  const maxSamples = 24000;
  const step = Math.max(1, Math.floor(pixelCount / maxSamples));
  const samples: number[] = [];
  for (let p = 0; p < pixelCount; p += step) {
    if (rgba[p * 4 + 3] < alphaThreshold) continue;
    samples.push(p);
  }

  if (samples.length === 0) {
    return {
      palette: [[255, 255, 255]],
      paletteLab: [rgbToLab(255, 255, 255)],
      indices: indices.fill(TRANSPARENT),
      width,
      height,
    };
  }

  const sampleLabs: Lab[] = samples.map((p) =>
    rgbToLab(rgba[p * 4], rgba[p * 4 + 1], rgba[p * 4 + 2]),
  );

  let k = Math.max(1, Math.min(options.count, samples.length));
  let centers: Lab[];
  if (options.palette && options.palette.length > 0) {
    // The operator picked the colours by hand: no clustering at all, just map
    // every pixel onto their swatches. This is the "Wilcom" way of working —
    // the palette is a decision, not a guess.
    centers = options.palette.slice(0, 64).map((rgb) => rgbToLab(rgb[0], rgb[1], rgb[2]));
    k = centers.length;
  } else {
    centers = kmeans(sampleLabs, k, options.seed ?? 1234567, options.iterations ?? 14);
  }

  // Drop duplicate centroids (a flat logo with count=12 should not spend 8
  // colour changes on the same white). A hand-picked palette is left alone: two
  // identical swatches are the operator's business, not a clustering artefact.
  if (!options.palette || options.palette.length === 0) {
    const kept: Lab[] = [];
    for (const c of centers) {
      if (kept.every((other) => labDistanceSq(other, c) > 4)) kept.push(c);
    }
    centers = kept;
    const delta = options.minColourDelta ?? 0;
    if (delta > 0 && centers.length > 1) {
      centers = mergeCloseCenters(centers, sampleLabs, delta);
    }
    k = centers.length;
  }

  const paletteLab = centers;
  const palette = centers.map(([l, a, b]) => labToRgb(l, a, b));

  // 15-bit colour cube cache: -2 = not computed yet.
  const cache = new Int16Array(1 << 15).fill(-2);
  const cacheKey = (r: number, g: number, b: number) => ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);

  for (let p = 0; p < pixelCount; p++) {
    const o = p * 4;
    if (rgba[o + 3] < alphaThreshold) {
      indices[p] = TRANSPARENT;
      continue;
    }
    const key = cacheKey(rgba[o], rgba[o + 1], rgba[o + 2]);
    let best = cache[key];
    if (best === -2) {
      const lab = rgbToLab(rgba[o], rgba[o + 1], rgba[o + 2]);
      best = nearestIndex(lab, paletteLab);
      cache[key] = best;
    }
    indices[p] = best;
  }

  return { palette, paletteLab, indices, width, height };
}

function nearestIndex(lab: Lab, centers: readonly Lab[]): number {
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < centers.length; i++) {
    const d = labDistanceSq(lab, centers[i]);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}

/** k-means++ seeding followed by Lloyd iterations. */function kmeans(points: readonly Lab[], k: number, seed: number, iterations: number): Lab[] {
  const random = mulberry32(seed);
  const centers: Lab[] = [];

  // k-means++: first centre random, each next centre sampled by distance².
  centers.push(points[Math.floor(random() * points.length)].slice() as Lab);
  const dists = new Float64Array(points.length).fill(Infinity);

  while (centers.length < k) {
    let total = 0;
    for (let i = 0; i < points.length; i++) {
      const d = labDistanceSq(points[i], centers[centers.length - 1]);
      if (d < dists[i]) dists[i] = d;
      total += dists[i];
    }
    if (total <= 0) break;
    let target = random() * total;
    let chosen = points.length - 1;
    for (let i = 0; i < points.length; i++) {
      target -= dists[i];
      if (target <= 0) {
        chosen = i;
        break;
      }
    }
    centers.push(points[chosen].slice() as Lab);
  }

  const sums = new Float64Array(centers.length * 3);
  const counts = new Uint32Array(centers.length);

  for (let iter = 0; iter < iterations; iter++) {
    sums.fill(0);
    counts.fill(0);
    for (const point of points) {
      let best = 0;
      let bestDist = Infinity;
      for (let c = 0; c < centers.length; c++) {
        const d = labDistanceSq(point, centers[c]);
        if (d < bestDist) {
          bestDist = d;
          best = c;
        }
      }
      sums[best * 3] += point[0];
      sums[best * 3 + 1] += point[1];
      sums[best * 3 + 2] += point[2];
      counts[best]++;
    }
    for (let c = 0; c < centers.length; c++) {
      if (counts[c] === 0) continue;
      centers[c] = [
        sums[c * 3] / counts[c],
        sums[c * 3 + 1] / counts[c],
        sums[c * 3 + 2] / counts[c],
      ];
    }
  }

  return centers;
}

/**
 * Fold centres whose distance is below `delta` (ΔE) into their sample-weighted
 * average, closest pair first, until no pair is left.
 *
 * The weight matters: merging two clusters of 5000 and 50 pixels must land near
 * the big one, otherwise a large area changes colour to accommodate a speck.
 */
function mergeCloseCenters(centers: readonly Lab[], samples: readonly Lab[], delta: number): Lab[] {
  let work = centers.map((c) => c.slice() as Lab);
  const counts = new Float64Array(work.length);
  for (const sample of samples) {
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < work.length; i++) {
      const d = labDistanceSq(sample, work[i]);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    counts[best] = counts[best]! + 1;
  }

  const minDistSq = delta * delta;
  for (;;) {
    if (work.length < 2) break;
    let bestA = -1;
    let bestB = -1;
    let bestDist = Infinity;
    for (let a = 0; a < work.length; a++) {
      for (let b = a + 1; b < work.length; b++) {
        const d = labDistanceSq(work[a], work[b]);
        if (d < bestDist) {
          bestDist = d;
          bestA = a;
          bestB = b;
        }
      }
    }
    if (bestA < 0 || bestDist >= minDistSq) break;

    const wa = Math.max(1e-6, counts[bestA]!);
    const wb = Math.max(1e-6, counts[bestB]!);
    const total = wa + wb;
    const merged: Lab = [
      (work[bestA]![0] * wa + work[bestB]![0] * wb) / total,
      (work[bestA]![1] * wa + work[bestB]![1] * wb) / total,
      (work[bestA]![2] * wa + work[bestB]![2] * wb) / total,
    ];
    const next: Lab[] = [];
    const nextCounts: number[] = [];
    for (let i = 0; i < work.length; i++) {
      if (i === bestA) {
        next.push(merged);
        nextCounts.push(total);
      } else if (i === bestB) {
        continue;
      } else {
        next.push(work[i]!);
        nextCounts.push(counts[i]!);
      }
    }
    work = next;
    counts.set(nextCounts);
  }
  return work;
}
