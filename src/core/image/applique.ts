/**
 * Appliqué helpers.
 *
 * A patch is sewn in three passes:
 *   1. a placement run — the outline, sewn on the base fabric so the operator
 *      knows exactly where to lay the patch;
 *   2. a machine stop — the operator lays the fabric and cuts it back to the line;
 *   3. a tack — a zigzag straddling the outline that locks the raw edge down.
 *
 * The interior fill is regular tatami, pulled in by half the tack width so it
 * cannot bury the tack. Nothing here knows about thread or command codes; the
 * pipeline owns ordering and the STOP, exactly like the other generators.
 */

import {
  chaikin,
  pointInPolygon,
  polygonArea,
  resampleClosed,
  simplifyClosed,
  traceMask,
  type Pt,
} from './trace';

export interface TackParams {
  /** Total width of the zigzag, in image pixels (half is outside the outline). */
  width: number;
  /** Advance along the outline per zigzag leg, in image pixels. */
  advance: number;
}

/**
 * Zigzag straddling a closed contour.
 *
 * The needle alternates between just inside and just outside the outline, so
 * the raw cut edge ends up underneath the thread. Legs are perpendicular to the
 * local tangent, taken from the neighbouring resampled points.
 */
export function generateTack(contours: readonly (readonly Pt[])[], params: TackParams): Pt[][] {
  const half = Math.max(0.5, params.width / 2);
  const advance = Math.max(0.8, params.advance);
  const paths: Pt[][] = [];

  for (const contour of contours) {
    if (contour.length < 3) continue;
    const ring = resampleClosed(contour, advance);
    if (ring.length < 4) continue;

    const n = ring.length;
    const path: Pt[] = [];
    let outside = true;

    for (let i = 0; i < n; i++) {
      const prev = ring[(i - 1 + n) % n];
      const next = ring[(i + 1) % n];
      let tx = next.x - prev.x;
      let ty = next.y - prev.y;
      const length = Math.hypot(tx, ty);
      if (length < 1e-6) continue;
      tx /= length;
      ty /= length;

      // Left-hand normal of the tangent; direction does not matter because the
      // legs alternate sides anyway.
      const offset = outside ? half : -half;
      path.push({ x: ring[i].x - ty * offset, y: ring[i].y + tx * offset });
      outside = !outside;
    }

    if (path.length >= 4) {
      // Close the last leg back onto the start so the tack does not leave a gap.
      path.push({ x: path[0].x, y: path[0].y });
      paths.push(path);
    }
  }

  return paths;
}

/**
 * The silhouette of a region: only its outer boundary, never the holes inside
 * it.
 *
 * A region is one connected blob, so exactly one of its traced contours is the
 * outer edge and the rest are holes where neighbouring colours sit. A patch is
 * one piece of fabric, and fabric has no holes punched by the artwork sitting
 * on top of it — tracing those would sew a placement ring straight through the
 * middle of a neighbouring colour, which is what a green backdrop around a
 * figure used to do.
 */
export function outerContour(contours: readonly Pt[][]): Pt[][] {
  let best: Pt[] | null = null;
  let bestArea = 0;
  for (const contour of contours) {
    const area = Math.abs(polygonArea(contour));
    if (area > bestArea) {
      best = contour as Pt[];
      bestArea = area;
    }
  }
  return best ? [best] : [];
}

/**
 * Centreline of a thin stroke, so line art is sewn as a line instead of being
 * filled.
 *
 * A drawn outline is a long, narrow band; tatami fill would turn it into a fat
 * blob and eat thousands of stitches. Walking the stroke's outer edge and
 * stepping inward by half its width lands on the middle of the stroke, which is
 * where a single running line belongs. The inward direction is tested against
 * the contour instead of assumed, because holes trace the other way round.
 */
export function strokeCentreline(
  contours: readonly (readonly Pt[])[],
  params: { width: number; advance: number },
): Pt[][] {
  const half = Math.max(0.35, params.width / 2);
  const advance = Math.max(0.8, params.advance);
  const paths: Pt[][] = [];

  for (const contour of contours) {
    if (contour.length < 3) continue;
    const ring = resampleClosed(contour, advance);
    if (ring.length < 4) continue;

    const offset = (sign: number): Pt[] => {
      const path: Pt[] = [];
      const n = ring.length;
      for (let i = 0; i < n; i++) {
        const prev = ring[(i - 1 + n) % n]!;
        const next = ring[(i + 1) % n]!;
        let tx = next.x - prev.x;
        let ty = next.y - prev.y;
        const length = Math.hypot(tx, ty);
        if (length < 1e-6) continue;
        tx /= length;
        ty /= length;
        path.push({ x: ring[i]!.x - ty * half * sign, y: ring[i]!.y + tx * half * sign });
      }
      return path;
    };

    // Which normal points into the stroke depends on the contour's winding, and
    // the two contours of one stroke wind opposite ways.
    const probe = offset(1)[0];
    const inward = probe && pointInPolygon(probe.x, probe.y, contour) ? 1 : -1;
    const path = offset(inward);
    if (path.length >= 4) {
      path.push({ x: path[0]!.x, y: path[0]!.y });
      paths.push(path);
    }
  }

  return paths;
}

/**
 * Smoothed contours of a mask, in region-local pixels. Shared by the outline
 * pass and by the placement line so both describe exactly the same shape.
 *
 * The vertices come from tracing pixel corners and are then Chaikin-smoothed. A
 * sub-pixel marching-squares trace was tried here (see `marching.ts`): it is
 * accurate on a standalone mask, but regions are cropped to their own bounding box
 * so the shape always touches the crop border, and the coverage field there dips
 * below half a pixel — the ring then got cut in half at those borders. The
 * supersampling knob (`precision`) covers the same ground without that failure.
 */
export function smoothContours(
  mask: Uint8Array,
  width: number,
  height: number,
  tolerance: number,
): Pt[][] {
  const out: Pt[][] = [];
  for (const contour of traceMask(mask, width, height)) {
    if (contour.length < 8) continue;
    const simplified = simplifyClosed(contour, tolerance);
    if (simplified.length < 4) continue;
    // A shape that runs to the image edge has a straight border for a reason —
    // it was cut off by the canvas, not drawn with a soft corner. Smoothing it
    // used to pull those corners in, so a full-bleed gradient came out rounded.
    const onEdge = simplified.some(
      (point) => point.x <= 1 || point.y <= 1 || point.x >= width - 2 || point.y >= height - 2,
    );
    out.push(onEdge ? simplified : chaikin(simplified, 2, true));
  }
  return out;
}
