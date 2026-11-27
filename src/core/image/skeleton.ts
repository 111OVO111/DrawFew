/**
 * Skeleton underlay: Wilcom's DMSkeletonInterface.
 *
 * A long, bent band sewn with straight rows piles stitches on the inside of the
 * bend and leaves the middle unsupported. The fix is an underlay that runs along
 * the band's own centre line, so it reinforces where the fabric actually moves —
 * and the centre line of an arbitrary band is its medial axis, not one straight
 * segment from end to end.
 *
 * The medial axis here is produced by thinning the mask (Zhang–Suen), which keeps
 * the topology: a fork stays a fork, a ring stays a ring. The result is a one
 * pixel wide graph, walked into polylines.
 */

import type { Region } from './mask';
import { simplifyOpen } from './trace';
import type { Pt } from './trace';

/** Zhang–Suen thinning: one pixel wide skeleton that keeps the mask topology. */
export function skeletonize(mask: Uint8Array, w: number, h: number): Uint8Array {
  // Work on a padded grid: the mask is cropped to its bounding box, so its own
  // border pixels are shape, not background. Thinning a solid rectangle in place
  // would keep that border ring forever and weld the centre line to it.
  const pw = w + 2;
  const ph = h + 2;
  const grid = new Uint8Array(pw * ph);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) grid[(y + 1) * pw + (x + 1)] = mask[y * w + x] === 1 ? 1 : 0;
  }
  const at = (x: number, y: number): number => (x < 0 || y < 0 || x >= pw || y >= ph ? 0 : grid[y * pw + x]!);
  const doomed: number[] = [];

  for (let pass = 0; pass < 200; pass++) {
    let changed = false;
    for (const step of [0, 1]) {
      doomed.length = 0;
      for (let y = 1; y < ph - 1; y++) {
        for (let x = 1; x < pw - 1; x++) {
          if (at(x, y) !== 1) continue;
          const p2 = at(x, y - 1);
          const p3 = at(x + 1, y - 1);
          const p4 = at(x + 1, y);
          const p5 = at(x + 1, y + 1);
          const p6 = at(x, y + 1);
          const p7 = at(x - 1, y + 1);
          const p8 = at(x - 1, y);
          const p9 = at(x - 1, y - 1);
          const neighbours = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (neighbours < 2 || neighbours > 6) continue;
          // Count 0→1 transitions around the ring: exactly one means the pixel is
          // not holding the shape together and can go.
          const ring = [p2, p3, p4, p5, p6, p7, p8, p9, p2];
          let transitions = 0;
          for (let i = 0; i < 8; i++) if (ring[i] === 0 && ring[i + 1] === 1) transitions++;
          if (transitions !== 1) continue;
          if (step === 0) {
            if (p2 * p4 * p6 !== 0) continue;
            if (p4 * p6 * p8 !== 0) continue;
          } else {
            if (p2 * p4 * p8 !== 0) continue;
            if (p2 * p6 * p8 !== 0) continue;
          }
          doomed.push(y * pw + x);
        }
      }
      if (doomed.length > 0) {
        changed = true;
        for (const index of doomed) grid[index] = 0;
      }
    }
    if (!changed) break;
  }

  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) out[y * w + x] = grid[(y + 1) * pw + (x + 1)]!;
  }
  return out;
}

/** Walk the skeleton graph into polylines: from each end, along edges, around loops. */
export function traceSkeleton(skel: Uint8Array, w: number, h: number): Pt[][] {
  const at = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < w && y < h && skel[y * w + x] === 1;
  const degree = (x: number, y: number): number => {
    let n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && at(x + dx, y + dy)) n++;
    return n;
  };
  const used = new Uint8Array(skel.length);
  const paths: Pt[][] = [];
  const neighboursOf = (x: number, y: number): Pt[] => {
    const out: Pt[] = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (at(nx, ny)) out.push({ x: nx, y: ny });
      }
    }
    return out;
  };

  const walk = (start: Pt): Pt[] => {
    const path: Pt[] = [start];
    used[start.y * w + start.x] = 1;
    let current = start;
    for (;;) {
      const options = neighboursOf(current.x, current.y).filter((p) => used[p.y * w + p.x] !== 1);
      if (options.length === 0) break;
      // Prefer a neighbour that is not a junction: junctions connect different
      // paths and are picked up when their own walk starts.
      const next = options.find((p) => degree(p.x, p.y) <= 2) ?? options[0]!;
      path.push(next);
      used[next.y * w + next.x] = 1;
      current = next;
    }
    return path;
  };

  // Ends first, so a stroke fork comes out as two separate lines rather than one
  // line that turns a corner at the junction.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!at(x, y) || used[y * w + x]) continue;
      if (degree(x, y) === 1) paths.push(walk({ x, y }));
    }
  }
  // Then whatever is left: junctions and closed loops.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!at(x, y) || used[y * w + x]) continue;
      paths.push(walk({ x, y }));
    }
  }
  return paths.filter((path) => path.length >= 2);
}

/** Resample an open polyline at a fixed spacing, keeping both ends. */
function resampleOpen(points: readonly Pt[], spacing: number): Pt[] {
  if (points.length < 2) return [...points];
  const step = Math.max(0.5, spacing);
  const out: Pt[] = [points[0]!];
  let carry = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length < 1e-9) continue;
    let travelled = step - carry;
    while (travelled <= length) {
      const t = travelled / length;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      travelled += step;
    }
    carry = length - (travelled - step);
  }
  const last = points[points.length - 1]!;
  const tail = out[out.length - 1]!;
  if (Math.hypot(last.x - tail.x, last.y - tail.y) > step * 0.4) out.push(last);
  return out;
}

export interface SkeletonUnderlayParams {
  stitchLength: number;
  /** Fragments shorter than this are noise left by thinning. */
  minLength?: number;
}

/**
 * Underlay stitches along the medial axis of a region.
 *
 * Only worth using on shapes that are long relative to their thickness: on a
 * square the skeleton is an X in the middle, which reinforces nothing.
 */
export function generateSkeletonUnderlay(region: Region, params: SkeletonUnderlayParams): Pt[][] {
  const minLength = Math.max(2, params.minLength ?? params.stitchLength * 1.2);
  const skel = skeletonize(region.mask, region.w, region.h);
  const paths: Pt[][] = [];
  for (const raw of traceSkeleton(skel, region.w, region.h)) {
    const simplified = simplifyOpen(raw, 0.75);
    if (simplified.length < 2) continue;
    let length = 0;
    for (let i = 1; i < simplified.length; i++) {
      length += Math.hypot(simplified[i]!.x - simplified[i - 1]!.x, simplified[i]!.y - simplified[i - 1]!.y);
    }
    if (length < minLength) continue;
    const even = resampleOpen(simplified, params.stitchLength * 0.9);
    if (even.length >= 2) paths.push(even);
  }
  return paths;
}
