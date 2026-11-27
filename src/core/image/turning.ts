/**
 * Turning satin: Wilcom's `Turning Satin Object`.
 *
 * A satin column is two parallel rails joined by a zigzag. On a curve, the two
 * rails have different lengths — the inside of a bend is shorter — and the naive
 * version (step along the centre line, project to both edges by a fixed normal)
 * piles stitches on the inside and leaves gaps outside. Wilcom calls the fix
 * "even out stitch density along inside and outside edges": the zigzag steps
 * *along the edges*, so each edge gets its own spacing and the rails stay paired.
 *
 * Here the outer rail is the region contour, and the inner rail is found by
 * walking inwards with the distance field until the requested band width is
 * reached. That keeps each rib square to the edge even at corners, where a
 * geometric offset would fold over itself.
 *
 * Anything wider than the band is not left bare: the leftover core is filled with
 * tatami rows afterwards, which is what a satin border on a fill looks like.
 */

import { insideDistance } from './contour';
import { generateFill, type FillParams } from './fill';
import type { Region } from './mask';
import { chaikin, resampleClosed, simplifyClosed, traceMask } from './trace';
import type { Pt } from './trace';

export interface TurningParams {
  /** Band width: how far the zigzag reaches inwards, in pixels. */
  width: number;
  /** Distance between ribs along the edge, in pixels. */
  advance: number;
  /** Extra width pushed into the fabric, in pixels. */
  pullCompensation?: number;
}

/** Bilinear read of the distance field; outside the crop reads as 0. */
function sampleDistance(dist: Float32Array, w: number, h: number, x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) return 0;
  const fx = x - x0;
  const fy = y - y0;
  const a = dist[y0 * w + x0]!;
  const b = dist[y0 * w + x0 + 1]!;
  const c = dist[(y0 + 1) * w + x0]!;
  const d = dist[(y0 + 1) * w + x0 + 1]!;
  return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy;
}

export function generateTurningSatin(region: Region, params: TurningParams): Pt[][] {
  const width = Math.max(1, params.width);
  const advance = Math.max(1, params.advance);
  const compensation = Math.max(0, params.pullCompensation ?? 0);
  const { w, h, mask } = region;
  if (region.area <= 0) return [];

  const dist = insideDistance(mask, w, h);
  const paths: Pt[][] = [];

  // How deep the shape goes, which decides how many bands fit. `coreReserve` is
  // the middles we leave to tatami: a band narrower than a row spacing is not a
  // satin, it is a scratch.
  let peak = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 1 && dist[i]! > peak) peak = dist[i]!;
  }
  const coreReserve = Math.max(2, width * 0.9);
  const bands = peak <= width + coreReserve ? 1 : Math.max(1, Math.floor((peak - coreReserve) / width));

  for (let band = 0; band < bands; band++) {
    const outerLevel = band * width;
    const innerLevel = (band + 1) * width;

    // Each band starts on the level set `dist == outerLevel`, not on the original
    // contour: band 2 is the outline of what band 1 left uncovered.
    const island = new Uint8Array(mask.length);
    let islandArea = 0;
    for (let i = 0; i < mask.length; i++) {
      if (mask[i] === 1 && dist[i]! >= outerLevel - 1) {
        island[i] = 1;
        islandArea++;
      }
    }
    if (islandArea < Math.max(24, width * width * 0.5)) continue;

    const loops = traceMask(island, w, h)
      .filter((loop) => loop.length >= 8 && Math.abs(polygonAreaOf(loop)) > width * width * 0.5)
      .map((loop) => resampleClosed(chaikin(simplifyClosed(loop, 0.75), 2, true), advance))
      .filter((loop) => loop.length >= 6);

    for (const loop of loops) {
      let current: Pt[] = [];
      const flush = () => {
        if (current.length >= 4) paths.push(current);
        current = [];
      };

      for (const point of loop) {
        // Inward normal from the distance field: it always points at the medial
        // axis, even in a corner where the polygon normal would point into space.
        const gx = sampleDistance(dist, w, h, point.x + 1, point.y) - sampleDistance(dist, w, h, point.x - 1, point.y);
        const gy = sampleDistance(dist, w, h, point.x, point.y + 1) - sampleDistance(dist, w, h, point.x, point.y - 1);
        const length = Math.hypot(gx, gy);
        if (length < 1e-6) {
          flush();
          continue;
        }
        const nx = gx / length;
        const ny = gy / length;

        // March inwards until the band is wide enough, or leave the region.
        let inner: Pt | null = null;
        for (let t = 1; t <= width * 1.6; t += 1) {
          const x = point.x + nx * t;
          const y = point.y + ny * t;
          if (sampleDistance(dist, w, h, x, y) >= innerLevel) {
            inner = { x, y };
            break;
          }
        }
        if (!inner) {
          // Narrower than the band here: the rib cannot be sewn without poking out.
          flush();
          continue;
        }

        const outer = { x: point.x - nx * compensation, y: point.y - ny * compensation };
        const innerPoint = { x: inner.x + nx * compensation, y: inner.y + ny * compensation };
        const at = (p: Pt) => {
          const x = Math.round(p.x);
          const y = Math.round(p.y);
          return x < 0 || y < 0 || x >= w || y >= h ? 0 : mask[y * w + x]!;
        };
        if (at(outer) !== 1 && at(innerPoint) !== 1) {
          flush();
          continue;
        }
        current.push(outer, innerPoint);
      }
      flush();
    }
  }

  // Fill whatever the bands could not reach. The core starts a hair inside the
  // last band's inner rail, not a hair outside it: a gap there reads as a bare ring.
  const reached = bands * width;
  const core = new Uint8Array(mask.length);
  let coreArea = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 1 && dist[i]! >= reached) {
      core[i] = 1;
      coreArea++;
    }
  }
  if (coreArea > 24) {
    const fillParams: FillParams = { rowSpacing: Math.max(1.5, width * 0.35), stitchLength: advance * 2, angle: 0, inset: 0 };
    for (const path of generateFill({ ...region, mask: core, area: coreArea }, fillParams)) paths.push(path);
  }

  return paths;
}

function polygonAreaOf(points: readonly Pt[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}
