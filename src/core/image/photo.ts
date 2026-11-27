/**
 * Photo stitch: paint with one thread by changing how much thread lands per area.
 *
 * A flat fill puts the same amount of thread everywhere, so the result is one flat
 * colour no matter what the picture looked like. Wilcom's photo fill
 * (`PhotoFillDynamic::EstimateStitchDensityGivenRes`) treats the artwork as a
 * brightness field instead: rows stay where they are, but the row pitch follows
 * the local brightness — dense over shadows, open over highlights — so the grey
 * comes from how much fabric shows through, not from a second thread colour.
 *
 * Rows are emitted as single continuous passes. Modulating the advance *along* a
 * row was tried first and read as noise: at a 0.4 mm row spacing the along-row
 * step is already several millimetres, so the tonal range there is tiny compared
 * to what vertical density does.
 */
import type { Region } from './mask';
import type { Pt } from './trace';

export interface PhotoField {
  /** Per-pixel brightness, 0 = black, 1 = white, row-major over the whole image. */
  luma: Float32Array;
  /** Width of the luma image, so region coordinates can be mapped in. */
  width: number;
}

export interface PhotoParams {
  rowSpacing: number;
  stitchLength: number;
  angle: number;
  inset: number;
  /** Below this brightness the fill is at its densest. */
  darkCut?: number;
  /** Above this brightness a row is skipped outright (paper white). */
  brightCut?: number;
  /** How much wider the pitch gets at the bright end, as a multiple of rowSpacing. */
  spread?: number;
}

/** Rec. 709 luma, scaled to 0..1. Alpha is ignored: the knockout already ran. */
export function luminanceField(
  data: Uint8ClampedArray | ArrayLike<number>,
  width: number,
  height: number,
): Float32Array {
  const out = new Float32Array(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    const r = data[p] ?? 0;
    const g = data[p + 1] ?? 0;
    const b = data[p + 2] ?? 0;
    out[i] = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }
  return out;
}

/** Bilinear sample of the field at a pixel coordinate; 1 (white) outside. */
export function sampleLuma(field: PhotoField, x: number, y: number): number {
  const w = field.width;
  const h = field.luma.length / Math.max(1, w);
  const cx = Math.min(Math.max(x, 0), w - 1);
  const cy = Math.min(Math.max(y, 0), h - 1);
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(x0 + 1, w - 1);
  const y1 = Math.min(y0 + 1, h - 1);
  const fx = cx - x0;
  const fy = cy - y0;
  const a = field.luma[y0 * w + x0] ?? 1;
  const b = field.luma[y0 * w + x1] ?? 1;
  const c = field.luma[y1 * w + x0] ?? 1;
  const d = field.luma[y1 * w + x1] ?? 1;
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}

/** Inside spans of one hatch line, in the line's own parameter. */
function rowSpans(
  region: Region,
  dir: Pt,
  normal: Pt,
  t: number,
  sMin: number,
  sMax: number,
): { s0: number; s1: number }[] {
  const spans: { s0: number; s1: number }[] = [];
  let start = NaN;
  let previous = 0;
  for (let s = sMin; s <= sMax; s += 0.5) {
    const px = s * dir.x + t * normal.x;
    const py = s * dir.y + t * normal.y;
    const ix = Math.floor(px);
    const iy = Math.floor(py);
    const inside =
      ix >= 0 && iy >= 0 && ix < region.w && iy < region.h && region.mask[iy * region.w + ix] === 1;
    if (inside) {
      if (Number.isNaN(start)) start = s;
      previous = s;
    } else if (!Number.isNaN(start)) {
      spans.push({ s0: start, s1: previous });
      start = NaN;
    }
  }
  if (!Number.isNaN(start)) spans.push({ s0: start, s1: previous });
  return spans.filter((span) => span.s1 - span.s0 > 1);
}

/**
 * Rows of stitches whose pitch follows the picture's brightness.
 * One path per row segment so the caller can connect them freely.
 */
export function generatePhotoFill(region: Region, params: PhotoParams, field: PhotoField): Pt[][] {
  const { rowSpacing, stitchLength, angle } = params;
  const darkCut = params.darkCut ?? 0.25;
  // Near-white is skipped outright; anything less gets a wide pitch instead. A
  // lit sphere must not turn into a crescent with a hole punched out of it.
  const brightCut = params.brightCut ?? 0.95;
  const spread = Math.max(0, params.spread ?? 3.2);
  const inset = Math.max(0, params.inset);

  const dir = { x: Math.cos(angle), y: Math.sin(angle) };
  const normal = { x: -dir.y, y: dir.x };

  const corners: Pt[] = [
    { x: 0, y: 0 },
    { x: region.w, y: 0 },
    { x: 0, y: region.h },
    { x: region.w, y: region.h },
  ];
  let tMin = Infinity;
  let tMax = -Infinity;
  let sMin = Infinity;
  let sMax = -Infinity;
  for (const c of corners) {
    const t = c.x * normal.x + c.y * normal.y;
    const s = c.x * dir.x + c.y * dir.y;
    if (t < tMin) tMin = t;
    if (t > tMax) tMax = t;
    if (s < sMin) sMin = s;
    if (s > sMax) sMax = s;
  }

  const paths: Pt[][] = [];
  // Photo density is much finer than a flat fill: the tone comes from how tightly
  // the rows pack, so the dense end is well under the row spacing and the open end
  // is a little over it. Using the row spacing as the dense end made a 100 mm
  // picture 3,000 stitches of visible grid instead of a shaded form.
  const dense = Math.max(0.8, rowSpacing * 0.75);
  const open = dense + Math.max(0.2, rowSpacing * spread);
  const alongBase = Math.max(1.2, stitchLength * 0.3);
  let t = tMin + dense / 2;
  let row = 0;
  // The pitch changes per row, so this cannot be a fixed row count.
  while (t <= tMax && row < 4000) {
    row++;
    const spans = rowSpans(region, dir, normal, t, sMin, sMax);
    if (spans.length === 0) {
      t += dense;
      continue;
    }

    let sum = 0;
    let weight = 0;
    const spanTone: number[] = [];
    for (const span of spans) {
      const step = Math.max(2, stitchLength / 2);
      let spanSum = 0;
      let spanWeight = 0;
      for (let s = span.s0; s <= span.s1; s += step) {
        const px = region.x0 + s * dir.x + t * normal.x;
        const py = region.y0 + s * dir.y + t * normal.y;
        spanSum += sampleLuma(field, px, py);
        spanWeight++;
      }
      const spanLuma = spanWeight > 0 ? spanSum / spanWeight : 0;
      spanTone.push(
        Math.min(1, Math.max(0, (spanLuma - darkCut) / Math.max(0.001, brightCut - darkCut))),
      );
      sum += spanSum;
      weight += spanWeight;
    }
    const luma = weight > 0 ? sum / weight : 0;
    if (luma >= brightCut) {
      // Paper white: leave a wide gap instead of sewing a row into it.
      t += open;
      continue;
    }

    const tone = Math.min(
      1,
      Math.max(0, (luma - darkCut) / Math.max(0.001, brightCut - darkCut)),
    );
    for (let index = 0; index < spans.length; index++) {
      const span = spans[index]!;
      const from = span.s0 + inset;
      const to = span.s1 - inset;
      if (to - from < 1) continue;
      const forward = (row + index) % 2 === 0;
      const path: Pt[] = [];
      // Walk the span point by point: the pitch is decided where the needle is,
      // so a horizontal gradient reads as shading instead of one even line.
      let s = forward ? from : to;
      const limit = forward ? to : from;
      while (forward ? s <= limit : s >= limit) {
        const px = s * dir.x + t * normal.x;
        const py = s * dir.y + t * normal.y;
        path.push({ x: px, y: py });
        const here = sampleLuma(field, region.x0 + px, region.y0 + py);
        const tone = Math.min(
          1,
          Math.max(0, (here - darkCut) / Math.max(0.001, brightCut - darkCut)),
        );
        s += (forward ? 1 : -1) * alongBase * (0.8 + 0.6 * tone);
      }
      if (path.length >= 2) paths.push(path);
    }

    // Dark rows sit at the dense pitch; open ones spread towards `open`.
    t += dense + (open - dense) * tone;
  }

  return paths;
}
