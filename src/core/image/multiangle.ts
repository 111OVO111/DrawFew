/**
 * Multi-angle fill: Wilcom's `Add Stitch Angles` / `Complex Fill`.
 *
 * A single angle is the right answer for a straight band and the wrong answer for
 * anything that bends. Fill a crescent at one angle and the rows near the tips run
 * almost parallel to the edge: the stitches pile up on the outside and fan apart
 * on the inside. Wilcom's fix is to cut the object into pieces and give each piece
 * its own angle, so the rows stay square to the local direction of the shape.
 *
 * This does the same thing automatically. The region is sliced along its principal
 * axis; each slice measures its own axis and is filled at that angle. A straight
 * shape ends up with every slice at the same angle (so nothing is lost), a bent one
 * gets a fan.
 */

import { type FillParams, generateFill, regionAxis } from './fill';
import type { Region } from './mask';
import type { Pt } from './trace';

export interface MultiAngleOptions {
  /** How many slices to cut across the shape. Clamped to 2..12. */
  slices?: number;
}

/** Below this many pixels a slice's own axis is noise, so it inherits the parent's. */
const MIN_SLICE_AREA = 60;

export function generateMultiAngle(
  region: Region,
  params: FillParams,
  options: MultiAngleOptions = {},
): Pt[][] {
  const slices = Math.max(2, Math.min(12, Math.round(options.slices ?? 4)));
  const { major, majorExtent, minorExtent } = regionAxis(region);
  if (region.area <= 0) return [];

  // Cutting a round or square blob into slabs does not straighten anything: every
  // slab's axis is as arbitrary as the parent's, and the seams show. Wilcom's
  // stitch angles are for band-like objects, so check the aspect ratio between the
  // long axis and the average thickness (`area / majorExtent`).
  const meanWidth = region.area / Math.max(1, majorExtent);
  if (minorExtent <= 0 || majorExtent / Math.max(1, meanWidth) < 2.5) {
    return generateFill(region, params);
  }

  // Project every inside pixel onto the major axis: the slice boundaries are the
  // lines perpendicular to it, evenly spaced between the extremes.
  let minT = Infinity;
  let maxT = -Infinity;
  for (let y = 0; y < region.h; y++) {
    for (let x = 0; x < region.w; x++) {
      if (region.mask[y * region.w + x] !== 1) continue;
      const t = x * major.x + y * major.y;
      if (t < minT) minT = t;
      if (t > maxT) maxT = t;
    }
  }
  if (!Number.isFinite(minT) || maxT - minT < params.rowSpacing * 2) {
    // Too small to cut: one angle is as good as it gets.
    return generateFill(region, params);
  }

  const step = (maxT - minT) / slices;

  // If the local direction never actually turns, slicing only adds seams: a
  // straight bar would come out as a tatami fill cut into strips. Measure the
  // spread first and fall back when it is flat.
  const angles: number[] = [];
  for (let index = 0; index < slices; index++) {
    const t0 = minT + step * index;
    const t1 = index === slices - 1 ? maxT : minT + step * (index + 1);
    angles.push(localAngle(region, major, (t0 + t1) / 2, step, params.angle));
  }
  let minA = Infinity;
  let maxA = -Infinity;
  for (const a of angles) {
    if (a < minA) minA = a;
    if (a > maxA) maxA = a;
  }
  if (maxA - minA < 0.2) return generateFill(region, params);

  const paths: Pt[][] = [];

  for (let index = 0; index < slices; index++) {
    const t0 = minT + step * index;
    const t1 = index === slices - 1 ? maxT + 1e-6 : minT + step * (index + 1);
    // Slices overlap by a full row: two angles meeting on a hard line leave a
    // wedge of bare fabric, because the rows on both sides turn away from the cut.
    const lo = index === 0 ? t0 : t0 - params.rowSpacing;
    const hi = index === slices - 1 ? t1 : t1 + params.rowSpacing;

    let x0 = region.w;
    let y0 = region.h;
    let x1 = -1;
    let y1 = -1;
    let area = 0;
    for (let y = 0; y < region.h; y++) {
      for (let x = 0; x < region.w; x++) {
        if (region.mask[y * region.w + x] !== 1) continue;
        const t = x * major.x + y * major.y;
        if (t < lo || t > hi) continue;
        area++;
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
      }
    }
    if (area === 0 || x1 < x0 || y1 < y0) continue;

    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    const mask = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const source = (y + y0) * region.w + (x + x0);
        mask[y * w + x] = region.mask[source] === 1 ? 1 : 0;
      }
    }

    const piece: Region = { colorId: region.colorId, x0: x0 + region.x0, y0: y0 + region.y0, w, h, mask, area };
    const angle = angles[index]!;

    for (const path of generateFill(piece, { ...params, angle, inset: params.inset })) {
      paths.push(path.map((p) => ({ x: p.x + x0, y: p.y + y0 })));
    }
  }

  return paths;
}

/**
 * Direction to fill slice `centre` at.
 *
 * A slice on its own is nearly square (one row spacing wide across the shape,
 * a shape's thickness the other way), so its own covariance axis is noise — it
 * often points straight across the shape. Widen the window along the parent axis
 * instead: the window then spans a few slices, follows the bend, and keeps a clear
 * long side to measure.
 */
function localAngle(
  region: Region,
  major: Pt,
  centreT: number,
  step: number,
  fallback: number,
): number {
  const half = Math.max(step * 1.4, 2);
  let minX = region.w;
  let minY = region.h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < region.h; y++) {
    for (let x = 0; x < region.w; x++) {
      if (region.mask[y * region.w + x] !== 1) continue;
      const t = x * major.x + y * major.y;
      if (t < centreT - half || t > centreT + half) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < minX || maxY < minY) return fallback;

  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  const mask = new Uint8Array(w * h);
  let area = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (region.mask[(y + minY) * region.w + (x + minX)] !== 1) continue;
      mask[y * w + x] = 1;
      area++;
    }
  }
  if (area < MIN_SLICE_AREA) return fallback;
  const window: Region = { colorId: region.colorId, x0: minX, y0: minY, w, h, mask, area };
  const { major: axis } = regionAxis(window);
  // Rows run along `dir = (cos angle, sin angle)`.
  return Math.atan2(axis.y, axis.x);
}
