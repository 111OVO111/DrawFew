import type { ThreadColor } from '../types';

/**
 * Perceptual-ish RGB distance (the "redmean" approximation of CIE distance).
 * Cheap, and a much better match to the eye than plain Euclidean RGB.
 * Reference: https://www.compuphase.com/cmetric.htm
 */
export function redmeanDistance(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number,
): number {
  const redMean = (r1 + r2) >> 1;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return (
    ((((512 + redMean) * dr * dr) >> 8) +
      4 * dg * dg +
      (((767 - redMean) * db * db) >> 8))
  );
}

export function threadDistance(a: ThreadColor, b: ThreadColor): number {
  return redmeanDistance(a.rgb[0], a.rgb[1], a.rgb[2], b.rgb[0], b.rgb[1], b.rgb[2]);
}

/**
 * Index of the closest thread in `chart`, or -1 when the chart has no usable
 * entry. `null` entries mark slots that were already consumed by
 * {@link buildUniquePalette}; ties go to the later entry, matching the
 * reference implementation.
 */
export function findNearestColorIndex(
  thread: ThreadColor,
  chart: readonly (ThreadColor | null)[],
): number {
  let best = -1;
  let bestDist = Infinity;
  for (let i = 0; i < chart.length; i++) {
    const candidate = chart[i];
    if (!candidate) continue;
    const d = threadDistance(thread, candidate);
    if (d <= bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}

/**
 * Map each design thread onto a distinct slot of the machine's fixed chart.
 * Slots are consumed as they are handed out so two different design colours
 * never collapse onto the same machine colour (which would make a real machine
 * skip a colour change). Finally every design thread is resolved to a slot.
 */
export function buildUniquePalette(
  chartPalette: readonly ThreadColor[],
  threads: readonly ThreadColor[],
): number[] {
  // `remaining` shrinks as slots are handed out; `assigned` records who got it.
  const remaining: (ThreadColor | null)[] = chartPalette.slice();
  const assigned: (ThreadColor | null)[] = new Array(chartPalette.length).fill(null);
  const seen = new Set<ThreadColor>();

  for (const thread of threads) {
    if (seen.has(thread)) continue;
    seen.add(thread);
    const index = findNearestColorIndex(thread, remaining);
    if (index < 0) break; // chart exhausted
    remaining[index] = null;
    assigned[index] = thread;
  }

  // Resolve duplicates to the slot their twin was given.
  return threads.map((thread) => findNearestColorIndex(thread, assigned));
}

/** Nearest thread in a normal palette (used by the image pipeline). */
export function nearestThread(
  rgb: [number, number, number],
  palette: readonly ThreadColor[],
): ThreadColor {
  const probe: ThreadColor = { index: 0, rgb, name: '' };
  const index = findNearestColorIndex(probe, palette);
  return palette[index] ?? palette[0]!;
}
