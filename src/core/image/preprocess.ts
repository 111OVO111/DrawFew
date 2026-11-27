/**
 * Bitmap clean-up before colour reduction, i.e. the part of an import that
 * Wilcom hides behind "Auto Trace to Vectors".
 *
 * Two passes, both cheap enough to run on a phone:
 *
 *   1. auto levels — stretch the histogram so a photo shot in a dim room does
 *      not quantise into four shades of mud;
 *   2. edge-preserving smoothing — a small bilateral filter. A plain blur would
 *      soften the drawing, and a drawing that has been softened turns into a
 *      gradient, which then turns into bands of thread. A bilateral filter
 *      averages *within* a region and refuses to average *across* an edge, so
 *      the outline stays a line while JPEG noise and paper texture inside a
 *      shape are averaged away.
 *
 * Both are optional; no-op when the picture is already clean.
 */

export interface Bitmap {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface PreprocessOptions {
  /** Stretch the histogram to the full range. */
  autoLevel?: boolean;
  /** Fraction of pixels clipped at each end of the histogram (default 0.4%). */
  levelClip?: number;
  /** Bilateral radius in pixels; 0 disables smoothing. */
  smoothRadius?: number;
  /** How many bilateral passes; 2 is enough to flatten JPEG noise. */
  smoothPasses?: number;
  /** Colour tolerance of the filter (0..441 per-channel distance). */
  smoothRange?: number;
}

export interface PreprocessResult {
  data: Uint8ClampedArray;
  /** Luminance window that was stretched, or null when levels were left alone. */
  levels: { lo: number; hi: number } | null;
  /** True when the data array is the original input (nothing was changed). */
  untouched: boolean;
}

/** Alpha below this is treated as "not part of the picture" everywhere. */
const ALPHA_FLOOR = 8;

export function preprocessImage(image: Bitmap, options: PreprocessOptions = {}): PreprocessResult {
  const { width, height } = image;
  let data: Uint8ClampedArray | null = null;
  let levels: { lo: number; hi: number } | null = null;

  if (options.autoLevel !== false) {
    levels = autoLevels(image.data, width, height, options.levelClip ?? 0.004);
    if (levels) {
      data = new Uint8ClampedArray(image.data);
      applyLevels(data, levels.lo, levels.hi);
    }
  }

  const radius = Math.max(0, Math.round(options.smoothRadius ?? 1));
  const passes = Math.max(0, Math.round(options.smoothPasses ?? 2));
  if (radius > 0 && passes > 0) {
    let current = data ?? new Uint8ClampedArray(image.data);
    for (let i = 0; i < passes; i++) {
      current = bilateral(current, width, height, radius, options.smoothRange ?? 26);
    }
    data = current;
  }

  return { data: data ?? image.data, levels, untouched: data === null };
}

/**
 * Luminance percentiles, ignoring transparent pixels. Returns null when the
 * picture already uses most of the range (nothing to stretch) or has no pixels.
 */
export function autoLevels(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  clip: number,
): { lo: number; hi: number } | null {
  const histogram = new Uint32Array(256);
  const shades = new Set<number>();
  let total = 0;
  const pixels = width * height;
  for (let p = 0; p < pixels; p++) {
    const o = p * 4;
    if (rgba[o + 3]! < ALPHA_FLOOR) continue;
    const r = rgba[o]!;
    const g = rgba[o + 1]!;
    const b = rgba[o + 2]!;
    histogram[(r * 77 + g * 150 + b * 29) >> 8]! += 1;
    // 6 bits per channel is enough to tell "a photograph" from "a drawing": a
    // picture with texture fills thousands of these buckets, flat artwork with
    // smooth edges a few dozen.
    shades.add(((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2));
    total++;
  }
  if (total < 64) return null;

  const cut = Math.max(1, Math.round(total * Math.min(0.05, clip)));
  let lo = 0;
  let acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += histogram[v]!;
    if (acc > cut) {
      lo = v;
      break;
    }
  }
  let hi = 255;
  acc = 0;
  for (let v = 255; v >= 0; v--) {
    acc += histogram[v]!;
    if (acc > cut) {
      hi = v;
      break;
    }
  }

  // A picture that already spans 92% of the range has nothing to gain, and a
  // near-flat one (two similar greys) would be stretched into false contrast.
  if (hi - lo < 20 || (lo <= 2 && hi >= 253)) return null;

  // Flat artwork is not a washed-out photo. A logo drawn in five spot colours,
  // or a poster in four gradient bands, occupies a few dozen 6-bit buckets;
  // stretching it rewrites every one of those colours and the operator's swatches
  // stop matching the picture. Photographs and textured scans fill thousands of
  // buckets, and those are the case auto levels exists for.
  if (shades.size < 300) return null;

  return { lo, hi };
}

function applyLevels(rgba: Uint8ClampedArray, lo: number, hi: number): void {
  const span = Math.max(1, hi - lo);
  const scale = 255 / span;
  // Precomputed per-channel table: 256 entries instead of a multiply per pixel.
  const table = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) table[v] = Math.round((v - lo) * scale);
  const pixels = rgba.length >> 2;
  for (let p = 0; p < pixels; p++) {
    const o = p * 4;
    rgba[o] = table[rgba[o]!]!;
    rgba[o + 1] = table[rgba[o + 1]!]!;
    rgba[o + 2] = table[rgba[o + 2]!]!;
  }
}

/**
 * One bilateral pass.
 *
 * The colour weight is looked up in a table indexed by squared RGB distance,
 * which is what keeps 9 taps per pixel affordable: 1 MP costs about 9 M lookups
 * instead of 9 M `Math.exp` calls.
 */
function bilateral(
  source: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
  range: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(source);
  const sigmaColor = Math.max(1, range);
  const colorTable = new Float32Array(3 * 255 * 255 + 1);
  const denom = 2 * sigmaColor * sigmaColor;
  for (let d = 0; d < colorTable.length; d++) colorTable[d] = Math.exp(-d / denom);

  const sigmaSpace = Math.max(0.8, radius + 0.5);
  const spaceTable: number[] = [];
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      spaceTable.push(Math.exp(-(dx * dx + dy * dy) / (2 * sigmaSpace * sigmaSpace)));
    }
  }
  const taps: { dx: number; dy: number; w: number }[] = [];
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      taps.push({ dx, dy, w: spaceTable[taps.length]! });
    }
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      const o = index * 4;
      if (source[o + 3]! < ALPHA_FLOOR) continue;
      const r0 = source[o]!;
      const g0 = source[o + 1]!;
      const b0 = source[o + 2]!;
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumW = 0;
      for (const tap of taps) {
        const nx = x + tap.dx;
        const ny = y + tap.dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const no = (ny * width + nx) * 4;
        if (source[no + 3]! < ALPHA_FLOOR) continue;
        const dr = source[no]! - r0;
        const dg = source[no + 1]! - g0;
        const db = source[no + 2]! - b0;
        const space = tap.w;
        const d2 = dr * dr + dg * dg + db * db;
        const weight = space * colorTable[d2]!;
        sumR += source[no]! * weight;
        sumG += source[no + 1]! * weight;
        sumB += source[no + 2]! * weight;
        sumW += weight;
      }
      if (sumW <= 0) continue;
      out[o] = Math.round(sumR / sumW);
      out[o + 1] = Math.round(sumG / sumW);
      out[o + 2] = Math.round(sumB / sumW);
    }
  }
  return out;
}
