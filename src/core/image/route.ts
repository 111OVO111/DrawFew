import type { Pt } from './trace';

/** Signed area of a closed loop, positive for the usual winding. */
function area(points: readonly Pt[]): number {
  let total = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    total += a.x * b.y - b.x * a.y;
  }
  return total / 2;
}

function inside(loop: readonly Pt[], point: Pt): boolean {
  let hit = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i]!;
    const b = loop[j]!;
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y || 1e-9) + a.x
    ) {
      hit = !hit;
    }
  }
  return hit;
}

/**
 * Pick out the holes from a shape's loops.
 *
 * `traceMask` returns every boundary it meets — the outside of the shape plus the
 * inside of each hole — without saying which is which. A hole is simply a loop
 * that sits inside another one.
 */
export function holeLoops(loops: readonly Pt[][]): Pt[][] {
  const sorted = [...loops].sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)));
  const outer = sorted[0];
  if (!outer) return [];
  return sorted.slice(1).filter((loop) => loop.length >= 3 && inside(outer, loop[0]!));
}

function nearestOnLoop(loop: readonly Pt[], point: Pt): { index: number; distance: number } {
  let best = { index: 0, distance: Number.POSITIVE_INFINITY };
  for (let i = 0; i < loop.length; i++) {
    const p = loop[i]!;
    const d = Math.hypot(p.x - point.x, p.y - point.y);
    if (d < best.distance) best = { index: i, distance: d };
  }
  return best;
}

function walk(loop: readonly Pt[], from: number, to: number, forward: boolean): Pt[] {
  const out: Pt[] = [];
  const n = loop.length;
  let i = from;
  for (let guard = 0; guard <= n; guard++) {
    i = forward ? (i + 1) % n : (i - 1 + n) % n;
    out.push(loop[i]!);
    if (i === to) break;
  }
  return out;
}

export interface BridgeOptions {
  stitchLength: number;
  /** How far a stitch end may sit from the hole edge and still be considered touching it. */
  maxGap?: number;
  /** Pre-computed holes from `holeLoops`, so a long fill does not re-sort them per stitch. */
  holes?: readonly Pt[][];
}

/**
 * Run the thread around a hole instead of jumping over it.
 *
 * A tatami row stops at a hole (a seed, the white of an eye) and the ordinary
 * behaviour is a jump to the far side, which is what Wilcom's complex fill avoids:
 * it walks the needle around the hole's edge and carries on with the next piece.
 * Returns the points to sew between `from` and `to`, or null when the two stitches
 * are not really on the same hole.
 */
export function bridgeAroundHole(
  from: Pt,
  to: Pt,
  loops: readonly Pt[][],
  options: BridgeOptions,
): Pt[] | null {
  const maxGap = options.maxGap ?? 12;
  let best: { points: Pt[]; cost: number } | null = null;
  for (const loop of holeLoops(loops)) {
    const a = nearestOnLoop(loop, from);
    const b = nearestOnLoop(loop, to);
    if (a.distance > maxGap || b.distance > maxGap) continue;
    if (a.index === b.index) continue;
    const forward = walk(loop, a.index, b.index, true);
    const backward = walk(loop, a.index, b.index, false);
    const pick = forward.length <= backward.length ? forward : backward;
    const cost = a.distance + b.distance + pick.length;
    if (!best || cost < best.cost) best = { points: pick, cost };
  }
  if (!best) return null;
  // Thin the detour to the sewing pitch: tracing gives a point every pixel, which
  // would be a stitch every 0.1 mm. The far end is always kept so the next
  // fragment starts from the far side of the hole.
  const pitch = Math.max(0.5, options.stitchLength);
  const out: Pt[] = [];
  let travelled = 0;
  let last = from;
  for (const point of best.points) {
    travelled += Math.hypot(point.x - last.x, point.y - last.y);
    last = point;
    if (travelled >= pitch) {
      out.push(point);
      travelled = 0;
    }
  }
  const tail = best.points[best.points.length - 1]!;
  if (out.length === 0 || out[out.length - 1] !== tail) out.push(tail);
  return out;
}

/** True when the segment passes through an area with no fabric within two pixels. */
export function crossesBareFabric(
  from: Pt,
  to: Pt,
  mask: Uint8Array,
  width: number,
  height: number,
  samples = 6,
): boolean {
  const at = (x: number, y: number): boolean => {
    const cx = Math.round(x);
    const cy = Math.round(y);
    if (cx < 0 || cy < 0 || cx >= width || cy >= height) return false;
    return mask[cy * width + cx] === 1;
  };
  const bare = (x: number, y: number): boolean => {
    // One pixel, not two: this helper is used to decide whether a *pair of
    // stitches* straddles a hole, and a hole only two pixels wide would never be
    // "bare" with a wider window.
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (at(x + dx, y + dy)) return false;
      }
    }
    return true;
  };
  for (let s = 1; s < samples; s++) {
    const t = s / samples;
    if (bare(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t)) return true;
  }
  return false;
}
