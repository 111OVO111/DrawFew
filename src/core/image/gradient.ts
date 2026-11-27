/**
 * Pseudo-gradients.
 *
 * A needle cannot vary colour inside one stitch, so a smooth ramp has to become
 * a series of flat bands in neighbouring thread colours. The trick to making
 * that read as a gradient (rather than as stripes) is to cut the bands along the
 * *actual* colour ramp of the source region and order them so the machine sews
 * them in ramp order — the eye fills in the steps.
 *
 * The ramp direction comes from a PCA of the region's pixels in Lab space. If
 * the strongest direction explains only a little of the variance, the region is
 * not really a gradient and no bands are produced.
 */

import { labDistanceSq, mixLab, rgbToLab, type Lab, type RGB } from './color';
import type { Region } from './mask';

export interface GradientBands {
  /** One cropped mask per band, ordered from the low end of the ramp. */
  masks: Uint8Array[];
  /** Mean source colour of each band. */
  colors: RGB[];
  /** How strongly the region varies, 0..1-ish; higher means a ramp is present. */
  strength: number;
}

export interface GradientOptions {
  /** Number of flat bands to cut the ramp into (2..8 is sane). */
  bands: number;
  /** Minimum Lab spread along the ramp axis before banding is attempted. */
  minSpread?: number;
  /** Minimum region size in pixels. */
  minArea?: number;
}

export function splitRegionByGradient(
  region: Region,
  rgba: Uint8ClampedArray,
  imageWidth: number,
  options: GradientOptions,
): GradientBands | null {
  const minSpread = options.minSpread ?? 7;
  const minArea = options.minArea ?? 400;
  const bandCount = Math.max(2, Math.min(8, Math.round(options.bands)));

  if (region.w * region.h < minArea) return null;

  // Collect the source pixels of this region in Lab.
  const localIndex: number[] = [];
  const labs: Lab[] = [];
  const rgbs: RGB[] = [];

  for (let y = 0; y < region.h; y++) {
    for (let x = 0; x < region.w; x++) {
      const p = y * region.w + x;
      if (region.mask[p] === 0) continue;
      const o = ((region.y0 + y) * imageWidth + region.x0 + x) * 4;
      const r = rgba[o];
      const g = rgba[o + 1];
      const b = rgba[o + 2];
      localIndex.push(p);
      rgbs.push([r, g, b]);
      labs.push(rgbToLab(r, g, b));
    }
  }

  const n = labs.length;
  if (n < 40) return null;

  // Mean in Lab, then the principal direction of the point cloud.
  let ml = 0;
  let ma = 0;
  let mb = 0;
  for (const lab of labs) {
    ml += lab[0];
    ma += lab[1];
    mb += lab[2];
  }
  ml /= n;
  ma /= n;
  mb /= n;

  let cxx = 0;
  let cyy = 0;
  let czz = 0;
  let cxy = 0;
  let cxz = 0;
  let cyz = 0;
  for (const [l, a, b] of labs) {
    const dl = l - ml;
    const da = a - ma;
    const db = b - mb;
    cxx += dl * dl;
    cyy += da * da;
    czz += db * db;
    cxy += dl * da;
    cxz += dl * db;
    cyz += da * db;
  }

  const axis = principalAxis(
    cxx / n,
    cyy / n,
    czz / n,
    cxy / n,
    cxz / n,
    cyz / n,
  );

  // Project, then measure the spread. A flat region has almost none.
  const projections = new Float64Array(n);
  let minP = Infinity;
  let maxP = -Infinity;
  for (let i = 0; i < n; i++) {
    const [l, a, b] = labs[i];
    const p = (l - ml) * axis[0] + (a - ma) * axis[1] + (b - mb) * axis[2];
    projections[i] = p;
    if (p < minP) minP = p;
    if (p > maxP) maxP = p;
  }

  const spread = maxP - minP;
  if (spread < minSpread) return null;

  // Sort pixel indices by projection so equal-count bands follow the ramp.
  const order = Array.from({ length: n }, (_, i) => i);
  order.sort((i, j) => projections[i] - projections[j]);

  const masks: Uint8Array[] = [];
  const colors: RGB[] = [];

  for (let band = 0; band < bandCount; band++) {
    const from = Math.floor((band * n) / bandCount);
    const to = Math.floor(((band + 1) * n) / bandCount);
    if (to - from < 8) continue;

    const mask = new Uint8Array(region.w * region.h);
    let r = 0;
    let g = 0;
    let b = 0;
    for (let i = from; i < to; i++) {
      const idx = order[i];
      mask[localIndex[idx]] = 1;
      const rgb = rgbs[idx];
      r += rgb[0];
      g += rgb[1];
      b += rgb[2];
    }
    const count = to - from;
    masks.push(mask);
    colors.push([Math.round(r / count), Math.round(g / count), Math.round(b / count)]);
  }

  if (masks.length < 2) return null;

  // Merge neighbouring bands that are visually identical; bands that differ by
  // less than a thread's worth just cost a colour change for nothing.
  const merged: { mask: Uint8Array; color: RGB }[] = [];
  for (let i = 0; i < masks.length; i++) {
    const previous = merged[merged.length - 1];
    if (previous) {
      const d = labDistanceSq(rgbToLab(...previous.color), rgbToLab(...colors[i]));
      if (d < 9) {
        for (let p = 0; p < previous.mask.length; p++) {
          if (masks[i][p]) previous.mask[p] = 1;
        }
        continue;
      }
    }
    merged.push({ mask: masks[i], color: colors[i] });
  }

  if (merged.length < 2) return null;

  return {
    masks: merged.map((m) => m.mask),
    colors: merged.map((m) => m.color),
    strength: Math.min(1, spread / 40),
  };
}

export interface GradientPairOptions {
  /** How many flat bands to cut the ramp into (2..8). */
  bands: number;
  /** Ramp start and end, in sRGB. Bands are interpolated between them. */
  from: RGB;
  to: RGB;
  /**
   * Maximum Lab distance from the from→to line for a pixel to count as part of
   * this ramp. Pixels further off the line (a different hue) are ignored; if too
   * few pixels remain the region is not this ramp at all.
   */
  tolerance?: number;
  /** Fraction of the region that must sit on the ramp before banding it. */
  coverage?: number;
  minSpread?: number;
  minArea?: number;
}

/**
 * Cut a region along an explicitly chosen two-colour ramp.
 *
 * The automatic split follows the region's own principal colour axis, which is
 * the right default but cannot express "only fade these two colours". Here the
 * ramp is given: pixels are projected onto the Lab segment from→to, pixels too
 * far off that segment are ignored, and the band colours are interpolated
 * between the two endpoints rather than sampled from the source. That is what
 * lets an operator pick, say, red → blue and get exactly those threads.
 */
export function splitRegionBetweenColours(
  region: Region,
  rgba: Uint8ClampedArray,
  imageWidth: number,
  options: GradientPairOptions,
): GradientBands | null {
  const minArea = options.minArea ?? 400;
  const minSpread = options.minSpread ?? 8;
  const tolerance = options.tolerance ?? 12;
  const coverage = options.coverage ?? 0.6;
  const bandCount = Math.max(2, Math.min(8, Math.round(options.bands)));

  if (region.w * region.h < minArea) return null;

  const fromLab = rgbToLab(options.from[0], options.from[1], options.from[2]);
  const toLab = rgbToLab(options.to[0], options.to[1], options.to[2]);
  const dl = toLab[0] - fromLab[0];
  const da = toLab[1] - fromLab[1];
  const db = toLab[2] - fromLab[2];
  const lenSq = dl * dl + da * da + db * db;
  if (lenSq < 1) return null;
  const len = Math.sqrt(lenSq);

  const localIndex: number[] = [];
  const tValues: number[] = [];
  let regionPixels = 0;

  for (let y = 0; y < region.h; y++) {
    for (let x = 0; x < region.w; x++) {
      const p = y * region.w + x;
      if (region.mask[p] === 0) continue;
      regionPixels += 1;
      const o = ((region.y0 + y) * imageWidth + region.x0 + x) * 4;
      const lab = rgbToLab(rgba[o], rgba[o + 1], rgba[o + 2]);
      const vl = lab[0] - fromLab[0];
      const va = lab[1] - fromLab[1];
      const vb = lab[2] - fromLab[2];
      const t = Math.max(0, Math.min(1, (vl * dl + va * da + vb * db) / lenSq));
      const pl = vl - t * dl;
      const pa = va - t * da;
      const pb = vb - t * db;
      if (pl * pl + pa * pa + pb * pb > tolerance * tolerance) continue;
      localIndex.push(p);
      tValues.push(t);
    }
  }

  const n = localIndex.length;
  if (n < 40 || n < regionPixels * coverage) return null;

  let minT = Infinity;
  let maxT = -Infinity;
  for (const t of tValues) {
    if (t < minT) minT = t;
    if (t > maxT) maxT = t;
  }
  const spread = (maxT - minT) * len;
  if (spread < minSpread) return null;

  const order = Array.from({ length: n }, (_, i) => i);
  order.sort((i, j) => tValues[i] - tValues[j]);

  const masks: Uint8Array[] = [];
  const colors: RGB[] = [];
  for (let band = 0; band < bandCount; band++) {
    const from = Math.floor((band * n) / bandCount);
    const to = Math.floor(((band + 1) * n) / bandCount);
    if (to - from < 8) continue;
    const mask = new Uint8Array(region.w * region.h);
    for (let i = from; i < to; i++) mask[localIndex[order[i]]] = 1;
    // Colour comes from the requested ramp, not from the source pixels: the
    // whole point of naming two colours is that those are the threads used.
    masks.push(mask);
    colors.push(mixLab(options.from, options.to, (band + 0.5) / bandCount));
  }

  if (masks.length < 2) return null;

  return {
    masks,
    colors,
    strength: Math.min(1, spread / 40),
  };
}

/**
 * Power iteration on a 3x3 symmetric matrix. Fast, and exact enough for finding
 * the dominant colour-ramp direction.
 */
function principalAxis(
  xx: number,
  yy: number,
  zz: number,
  xy: number,
  xz: number,
  yz: number,
): [number, number, number] {
  let vx = 1;
  let vy = 0.5;
  let vz = 0.25;
  for (let iter = 0; iter < 24; iter++) {
    const nx = xx * vx + xy * vy + xz * vz;
    const ny = xy * vx + yy * vy + yz * vz;
    const nz = xz * vx + yz * vy + zz * vz;
    const norm = Math.hypot(nx, ny, nz);
    if (norm < 1e-9) return [1, 0, 0];
    vx = nx / norm;
    vy = ny / norm;
    vz = nz / norm;
  }
  return [vx, vy, vz];
}
