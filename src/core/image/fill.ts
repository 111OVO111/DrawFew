/**
 * Stitch path generation.
 *
 * Every generator returns polylines in *region-local* pixel coordinates. A new
 * polyline means a jump; points inside one polyline are sewn continuously. The
 * caller owns the jump/trim policy, so generators stay dumb and testable.
 */

import type { Region } from './mask';
import { generateSkeletonUnderlay } from './skeleton';
import type { Pt } from './trace';

export interface FillParams {
  /** Distance between stitch rows, in image pixels. */
  rowSpacing: number;
  /** Nominal length of one stitch along a row, in image pixels. */
  stitchLength: number;
  /** Fill direction in radians; 0 is horizontal, PI/4 is the classic 45°. */
  angle: number;
  /** Pull rows in from the region edge so the outline can cover the seam. */
  inset: number;
  /**
   * Row-to-row stitch phase, as a fraction of `stitchLength` (0..1).
   *
   * Wilcom calls this the Tatami stitch offset. With 0 every row drops its
   * needle at the same station along the row, so the thread columns line up and
   * the fill reads as faint vertical ribs. Shifting each row by a third of a
   * pitch (the "B" pattern) breaks that grid: the needle lands between the
   * previous row's stitches, and the surface looks even in every direction.
   * Values 0 / 1/3 / 2/3 reproduce the A / B / C settings.
   */
  stitchOffset?: number;
  /**
   * Random ±% of a row spacing added to each row's position (0..0.5).
   *
   * An exact row pitch is a grating: at 0.4 mm the rows beat against the pixel
   * grid of the source picture and against each other, and the fill shows light
   * and dark bands that are not stitches. Nudging every row by a fraction of the
   * spacing scatters that pattern into a texture, the way Wilcom's "gap" setting
   * does. The noise is seeded by row number, so two rebuilds of the same design
   * produce the same stitches.
   */
  rowJitter?: number;
  /**
   * Pull compensation, in image pixels.
   *
   * Embroidery pulls in as it is sewn: a shape sewn exactly to its drawn edge
   * comes out smaller, and every seam between two blocks opens a sliver of
   * fabric. Wilcom's "Pull Compensation" widens the object by a fixed amount to
   * pre-pay for that. On a tatami fill the cheapest honest version is to stop
   * pulling the rows inside the shape — this value eats into `inset` first, so
   * the rows reach the contour instead of stopping a row spacing short of it.
   */
  pullCompensation?: number;
}

export interface OutlineParams {
  /** Distance between points along the contour, in image pixels. */
  spacing: number;
}

const SAMPLE_STEP = 0.5;
const REFINE_STEPS = 3;

/** Deterministic 0..1 noise per row, stable across rebuilds. */
function rowNoise(row: number): number {
  const x = Math.sin(row * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** Mask lookup in local crop coordinates; false outside the crop. */
/** Total length of a set of polylines, used to compare two underlay routes. */
function routesLength(paths: readonly Pt[][]): number {
  let total = 0;
  for (const path of paths) {
    for (let i = 1; i < path.length; i++) {
      total += Math.hypot(path[i]!.x - path[i - 1]!.x, path[i]!.y - path[i - 1]!.y);
    }
  }
  return total;
}

function maskAt(region: Region, x: number, y: number): boolean {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  if (ix < 0 || iy < 0 || ix >= region.w || iy >= region.h) return false;
  return region.mask[iy * region.w + ix] === 1;
}

/**
 * True when a straight line from `a` to `b` stays on the shape.
 *
 * Used to decide whether two row ends may be sewn together: a link that stays
 * inside is just a couple of extra stitches, while one that crosses bare fabric
 * would sew over the neighbouring colour.
 */
function onFabric(region: Region, a: Pt, b: Pt, samples = 8): boolean {
  for (let s = 0; s <= samples; s++) {
    const t = s / samples;
    const x = a.x + (b.x - a.x) * t;
    const y = a.y + (b.y - a.y) * t;
    if (maskAt(region, x, y)) continue;
    // Endpoints sit on the edge; allow a pixel of rounding slop around them.
    if (s === 0 || s === samples) continue;
    return false;
  }
  return true;
}

export interface Span {
  s0: number;
  s1: number;
}

/**
 * Intersect the region with a family of parallel lines and return the inside
 * spans of each line, in the line's own parameter.
 */
export function hatchSpans(
  region: Region,
  angle: number,
  spacing: number,
  inset: number,
  minSpan: number,
  jitter = 0,
): { dir: Pt; normal: Pt; rows: { t: number; spans: Span[] }[] } {
  const dir = { x: Math.cos(angle), y: Math.sin(angle) };
  const normal = { x: -dir.y, y: dir.x };

  // Project the crop rectangle onto both axes to bound the parameter space.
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

  const rows: { t: number; spans: Span[] }[] = [];
  // One extra slot when jittering, so a last row that wobbles towards the far
  // edge is not lost and does not leave a bare strip along that side.
  const rowCount = Math.max(1, Math.ceil((tMax - tMin) / spacing) + (jitter > 0 ? 1 : 0));
  const firstOffset = tMin + spacing / 2;
  // Anti-aliased edges leave one-pixel holes in the mask; a row that hits one
  // would otherwise be cut into two spans, and every cut is a jump and (past the
  // trim threshold) a thread cut on the machine. Gaps narrower than one row
  // spacing are treated as noise and sewn across.
  const bridge = Math.max(SAMPLE_STEP * 2, spacing * 0.9);

  for (let r = 0; r < rowCount; r++) {
    // The wobble is smaller than a spacing, so rows keep their order; each one
    // just lands where it likes inside its own slot.
    const wobble = jitter > 0 ? (rowNoise(r) - 0.5) * 2 * jitter * spacing : 0;
    const t = firstOffset + r * spacing + wobble;
    if (t > tMax) break;
    const spans: Span[] = [];

    let runStart = NaN;
    let previousS = 0;
    let gap = 0;
    for (let s = sMin; s <= sMax + SAMPLE_STEP; s += SAMPLE_STEP) {
      const inside = maskAt(region, s * dir.x + t * normal.x, s * dir.y + t * normal.y);
      if (inside) {
        if (Number.isNaN(runStart)) runStart = s;
        previousS = s;
        gap = 0;
      } else if (!Number.isNaN(runStart)) {
        gap += SAMPLE_STEP;
        if (gap > bridge) {
          spans.push(finishSpan(region, dir, normal, t, runStart, previousS, inset));
          runStart = NaN;
          gap = 0;
        }
      }
    }
    if (!Number.isNaN(runStart)) {
      spans.push(finishSpan(region, dir, normal, t, runStart, previousS, inset));
    }

    const kept = spans.filter((span) => span.s1 - span.s0 > minSpan);
    if (kept.length > 0) rows.push({ t, spans: kept });
  }

  return { dir, normal, rows };
}

/** Bisect the end of a span so edges land on the mask boundary, not a sample. */
function finishSpan(
  region: Region,
  dir: Pt,
  normal: Pt,
  t: number,
  s0: number,
  s1: number,
  inset: number,
): Span {
  const refineStart = refineEdge(region, dir, normal, t, s0 - SAMPLE_STEP, s0, true);
  const refineEnd = refineEdge(region, dir, normal, t, s1 + SAMPLE_STEP, s1, false);
  const length = refineEnd - refineStart;
  if (length <= 0) return { s0: refineStart, s1: refineStart };
  const shrink = Math.min(inset, length / 2 - 0.1);
  const pad = shrink > 0 ? shrink : 0;
  return { s0: refineStart + pad, s1: refineEnd - pad };
}

/** Binary search between an outside sample and an inside sample. */
function refineEdge(
  region: Region,
  dir: Pt,
  normal: Pt,
  t: number,
  outsideS: number,
  insideS: number,
  movingForward: boolean,
): number {
  let lo = outsideS;
  let hi = insideS;
  for (let i = 0; i < REFINE_STEPS; i++) {
    const mid = (lo + hi) / 2;
    const inside = maskAt(region, mid * dir.x + t * normal.x, mid * dir.y + t * normal.y);
    if (inside) {
      if (movingForward) hi = mid;
      else lo = mid;
    } else {
      if (movingForward) lo = mid;
      else hi = mid;
    }
  }
  return movingForward ? hi : lo;
}

function toPoint(dir: Pt, normal: Pt, s: number, t: number): Pt {
  return { x: s * dir.x + t * normal.x, y: s * dir.y + t * normal.y };
}

/**
 * Tatami fill: parallel rows of short stitches, alternating direction so the
 * thread does not build up a ridge along one edge.
 */
export function generateFill(region: Region, params: FillParams): Pt[][] {
  const minSpan = Math.max(0.5, params.stitchLength * 0.6);
  const { dir, normal, rows } = hatchSpans(
    region,
    params.angle,
    params.rowSpacing,
    // Pull compensation first eats the inset, then (never) turns negative: a row
    // that starts outside the shape would sew into its neighbour.
    Math.max(0, params.inset - (params.pullCompensation ?? 0)),
    minSpan,
    params.rowJitter ?? 0,
  );
  const paths: Pt[][] = [];
  // Rows are stitched together end-to-end, but only along the *same side* of the
  // shape. A ring or a crescent produces two spans per row (one on each side of
  // the middle); alternating between them sewed row 1 left, row 1 right, row 2
  // left … which is a jump at every row. Keeping one open chain per side means the
  // left band is sewn top to bottom as one run, then the right band — the way a
  // complex fill comes out of Wilcom.
  const maxLink = params.stitchLength * 2.5 + params.rowSpacing * 2;

  interface Chain {
    path: Pt[];
    s0: number;
    s1: number;
  }
  let chains: Chain[] = [];
  const finish = (chain: Chain): void => {
    if (chain.path.length >= 2) paths.push(chain.path);
  };

  for (let r = 0; r < rows.length; r++) {
    const used = new Set<number>();
    const next: Chain[] = [];
    for (const span of rows[r].spans) {
      // Both ends land on the shape's edge — that is what anchors a row. The
      // interior stitches, though, follow a fixed pitch shifted by this row's
      // phase instead of being spread evenly over the span. Even spread put a
      // needle drop at the same fraction of every row, so the stitch columns
      // lined up across the fill and the offset ("A/B/C") setting below could
      // not do anything.
      const pitch = Math.max(0.5, params.stitchLength);
      const stations: number[] = [span.s0];
      const phase = (((params.stitchOffset ?? 0) * r) % 1) * pitch;
      for (let s = span.s0 + phase; s < span.s1 - pitch * 0.35; s += pitch) {
        // A candidate too close to the anchored end would make a crumb stitch.
        if (s > span.s0 + pitch * 0.35) stations.push(s);
      }
      stations.push(span.s1);

      // Which open chain does this span continue? The one whose previous span
      // overlapped it most is the same band of the shape.
      let parent = -1;
      let bestOverlap = 0;
      for (let i = 0; i < chains.length; i++) {
        if (used.has(i)) continue;
        const chain = chains[i]!;
        const overlap = Math.min(chain.s1, span.s1) - Math.max(chain.s0, span.s0);
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          parent = i;
        }
      }
      const chain = parent >= 0 ? chains[parent]! : null;
      if (parent >= 0) used.add(parent);

      // Run towards the end nearest where the thread already is.
      const tail = chain?.path[chain.path.length - 1];
      let reverse = r % 2 === 1;
      if (tail) {
        const headFirst = toPoint(dir, normal, stations[0]!, rows[r].t);
        const headLast = toPoint(dir, normal, stations[stations.length - 1]!, rows[r].t);
        const dFirst = Math.hypot(headFirst.x - tail.x, headFirst.y - tail.y);
        const dLast = Math.hypot(headLast.x - tail.x, headLast.y - tail.y);
        reverse = dLast < dFirst;
      }

      const row: Pt[] = [];
      for (let i = 0; i < stations.length; i++) {
        const k = reverse ? stations.length - 1 - i : i;
        row.push(toPoint(dir, normal, stations[k]!, rows[r].t));
      }

      if (chain && tail) {
        const head = row[0]!;
        const gap = Math.hypot(head.x - tail.x, head.y - tail.y);
        // A long link is still worth sewing when the thread stays on fabric: near
        // the tip of a crescent the next row's end can be far away yet still
        // inside the shape, and breaking there costs a jump for a stitch or two.
        if (gap <= maxLink || (gap <= params.stitchLength * 8 && onFabric(region, tail, head))) {
          const steps = Math.max(1, Math.ceil(gap / params.stitchLength));
          for (let s = 1; s < steps; s++) {
            const k = s / steps;
            chain.path.push({ x: tail.x + (head.x - tail.x) * k, y: tail.y + (head.y - tail.y) * k });
          }
          chain.path.push(...row);
          chain.s0 = Math.min(chain.s0, span.s0);
          chain.s1 = Math.max(chain.s1, span.s1);
          next.push(chain);
          continue;
        }
        finish(chain);
      }
      next.push({ path: row, s0: span.s0, s1: span.s1 });
    }
    // Bands that ended (a shape narrowing away) are done.
    for (let i = 0; i < chains.length; i++) {
      if (!used.has(i)) finish(chains[i]!);
    }
    chains = next;
  }
  for (const chain of chains) finish(chain);
  return mergeChains(paths, region, params);
}

/**
 * Sew separate bands together when the thread can walk between them.
 *
 * A ring pulls apart into one chain per side; leaving them separate means a jump
 * from the end of one band to the start of the next even when they are a stitch
 * apart. Walking there instead costs a couple of stitches and removes the jump.
 */
function mergeChains(paths: Pt[][], region: Region, params: FillParams): Pt[][] {
  const limit = params.stitchLength * 8;
  const out: Pt[][] = [];
  const pending = [...paths];
  while (pending.length > 0) {
    const current = pending.shift()!;
    let joined = true;
    while (joined) {
      joined = false;
      const tail = current[current.length - 1]!;
      const options: { index: number; distance: number; entry: Pt; reverse: boolean }[] = [];
      for (let i = 0; i < pending.length; i++) {
        const candidate = pending[i]!;
        const head = candidate[0]!;
        const after = candidate[candidate.length - 1]!;
        const toHead = Math.hypot(head.x - tail.x, head.y - tail.y);
        const toAfter = Math.hypot(after.x - tail.x, after.y - tail.y);
        const reverse = toAfter < toHead;
        const distance = Math.min(toHead, toAfter);
        if (distance <= limit) options.push({ index: i, distance, entry: reverse ? after : head, reverse });
      }
      // Nearest first, but a link that clips the shape edge is not the end of the
      // story: the next-nearest band is often right beside it and fully on fabric.
      // Only give up when every candidate has been tried.
      options.sort((a, b) => a.distance - b.distance);
      for (const option of options) {
        if (!onFabric(region, tail, option.entry)) continue;
        const candidate = pending[option.index]!;
        const steps = Math.max(1, Math.ceil(option.distance / params.stitchLength));
        for (let s = 1; s < steps; s++) {
          const k = s / steps;
          current.push({
            x: tail.x + (option.entry.x - tail.x) * k,
            y: tail.y + (option.entry.y - tail.y) * k,
          });
        }
        current.push(...(option.reverse ? [...candidate].reverse() : candidate));
        pending.splice(option.index, 1);
        joined = true;
        break;
      }
    }
    out.push(current);
  }
  return out;
}

/**
 * Underlay: the same geometry at a wider row spacing and a coarser pitch, run
 * at right angles to the top fill. It anchors the top layer and stops gaps
 * showing at the edges on stretchy fabric.
 *
 * Wilcom builds an underlay out of layers rather than one pass, and the two that
 * do most of the work are the edge run and the centre run: the edge run holds
 * the boundary (which is the part that pulls), the centre run stops a wide shape
 * from puckering in the middle. Both are cheap lines, so they go under the
 * sparse perpendicular fill.
 */
export interface UnderlayParts {
  /** Edge run and centre run: they follow the contour and are meant to graze it. */
  cover: Pt[][];
  /** The sparse criss-cross layer, which does cross holes and can be split. */
  fill: Pt[][];
}

export function generateUnderlay(
  region: Region,
  params: FillParams,
  options: UnderlayOptions = {},
): Pt[][] {
  const parts = generateUnderlayParts(region, params, options);
  return [...parts.cover, ...parts.fill];
}

export function generateUnderlayParts(
  region: Region,
  params: FillParams,
  options: UnderlayOptions = {},
): UnderlayParts {
  const cover: Pt[][] = [];

  // Edge run: a running stitch just inside the contour. One row spacing in, so
  // it hides under the top fill instead of peeking past the outline.
  if (options.edgeRun !== false && options.contours && options.contours.length > 0) {
    cover.push(
      ...generateEdgeRun(region, options.contours, {
        inset: Math.max(1, params.inset * 1.3),
        spacing: Math.max(1.5, params.stitchLength * 0.9),
      }),
    );
  }

  // Centre run: down the middle of a long shape (a stem, a letter stroke, a
  // border band). A blob short and wide gets nothing — its middle is already
  // supported by the densest part of the fill.
  //
  // The skeleton (Wilcom's DMSkeletonInterface) is the same idea done properly:
  // it follows the band through its bends instead of cutting across the chord. On
  // shapes without a clear long axis the skeleton is a cross in the middle and
  // reinforces nothing, so the axis test decides which one to use.
  if (options.centreRun !== false) {
    const straight = generateCentreRun(region, params);
    // Pick the medial axis only when it actually goes somewhere else: if the
    // straight run already covers the band (a trapezoid, a bar), the skeleton is
    // the same line plus extra jumps. On an arc the skeleton is much longer than
    // the straight run, and that length is exactly the part the chord missed.
    const axis = regionAxis(region);
    const bandLike = axis.majorExtent * axis.majorExtent >= region.area * 2.5;
    let chosen = straight;
    if (options.skeleton !== false && bandLike) {
      const bendy = generateSkeletonUnderlay(region, { stitchLength: params.stitchLength * 0.9 });
      if (routesLength(bendy) > routesLength(straight) * 1.35) chosen = bendy;
    }
    cover.push(...chosen);
  }

  const fill = generateFill(region, {
    ...params,
    angle: params.angle + Math.PI / 2,
    rowSpacing: params.rowSpacing * 2.2,
    // Only slightly coarser than the top fill: an underlay is hidden by the fill
    // anyway, and long underlay stitches were the bright criss-cross lines that
    // showed through on thin regions.
    stitchLength: params.stitchLength * 1.35,
    inset: Math.max(params.inset, params.rowSpacing),
    // Half the wobble: the underlay is already coarse, and a wandering sparse
    // layer under a dense one can poke through the top fill.
    rowJitter: (params.rowJitter ?? 0) * 0.5,
    // Pull compensation applies to the top layer; the underlay stays put.
    pullCompensation: 0,
  });
  return { cover, fill };
}

export interface UnderlayOptions {
  /** Contours (region-local) for the edge run; omit to skip it. */
  contours?: readonly Pt[][];
  /** Sew a running stitch inside the boundary. Default on when contours exist. */
  edgeRun?: boolean;
  /** Sew a line down the middle of elongated shapes. Default on. */
  centreRun?: boolean;
  /**
   * Follow the shape's medial axis (skeleton) instead of a straight centre line
   * when the region is clearly elongated. Default on.
   */
  skeleton?: boolean;
}

export interface EdgeRunParams {
  /** How far inside the contour the line runs, in image pixels. */
  inset: number;
  /** Distance between stitches along the line, in image pixels. */
  spacing: number;
}

/**
 * Running stitch just inside the contour.
 *
 * The contour has no usable winding (the tracer can hand back either direction),
 * so the inward side is found by trying both normals and keeping the one that
 * lands on the mask. Where neither does — a one-pixel-wide spike — the point is
 * skipped and the line is cut, because sewing outside the shape would show.
 */
export function generateEdgeRun(
  region: Region,
  contours: readonly Pt[][],
  params: EdgeRunParams,
): Pt[][] {
  const paths: Pt[][] = [];
  const inset = Math.max(0.5, params.inset);
  for (const contour of contours) {
    if (contour.length < 4) continue;
    const points = resamplePolyline(contour, Math.max(1, params.spacing));
    if (points.length < 4) continue;
    let current: Pt[] = [];
    const flush = (): void => {
      if (current.length >= 2) paths.push(current);
      current = [];
    };
    for (let i = 0; i < points.length; i++) {
      const previous = points[(i - 1 + points.length) % points.length]!;
      const next = points[(i + 1) % points.length]!;
      const tx = next.x - previous.x;
      const ty = next.y - previous.y;
      const length = Math.hypot(tx, ty);
      if (length < 1e-6) continue;
      const nx = -ty / length;
      const ny = tx / length;
      const source = points[i]!;
      let placed: Pt | null = null;
      // Try both sides, then both sides at half the inset: a shape narrower than
      // two insets cannot hold a line at full depth but can hold it shallow.
      for (const depth of [inset, inset * 0.5]) {
        for (const sign of [1, -1]) {
          const candidate = { x: source.x + nx * depth * sign, y: source.y + ny * depth * sign };
          if (maskAt(region, candidate.x, candidate.y)) {
            placed = candidate;
            break;
          }
        }
        if (placed) break;
      }
      if (!placed) {
        flush();
        continue;
      }
      current.push(placed);
    }
    flush();
  }
  return paths;
}

/**
 * Line down the middle of an elongated shape.
 *
 * Uses the principal axis: for a stem or a stroke the axis runs along it, and the
 * midpoint of each cross-section is the skeleton. A shape that is nearly as wide
 * as it is long returns nothing — the axis there is arbitrary and a line across
 * the middle would just add bulk under the fill.
 */
export function generateCentreRun(region: Region, params: FillParams): Pt[][] {
  const { center, major, minorExtent, majorExtent } = regionAxis(region);
  if (minorExtent <= 0 || majorExtent <= 0) return [];
  if (majorExtent / minorExtent < 1.8) return [];
  // Shorter than a couple of pitches is a dot, not a line.
  if (majorExtent < params.stitchLength * 2) return [];

  const minor = { x: -major.y, y: major.x };
  const advance = Math.max(1, params.stitchLength * 0.9);
  const halfMinor = minorExtent / 2 + 1;
  const points: Pt[] = [];
  const flush = (): Pt[] => {
    const path = points.slice();
    points.length = 0;
    return path;
  };
  const paths: Pt[][] = [];

  for (let a = -majorExtent / 2; a <= majorExtent / 2; a += advance) {
    const cx = center.x + major.x * a;
    const cy = center.y + major.y * a;
    const run = scanRun(region, cx, cy, minor, halfMinor);
    if (!run) {
      const done = flush();
      if (done.length >= 2) paths.push(done);
      continue;
    }
    const mid = (run[0] + run[1]) / 2;
    points.push({ x: cx + minor.x * mid, y: cy + minor.y * mid });
  }
  const last = flush();
  if (last.length >= 2) paths.push(last);
  return paths;
}

/** Widest inside run through a station, in the `minor` parameter, or null. */
function scanRun(
  region: Region,
  cx: number,
  cy: number,
  minor: Pt,
  halfMinor: number,
): [number, number] | null {
  let bestStart = NaN;
  let bestEnd = NaN;
  let runStart = NaN;
  let runEnd = NaN;
  for (let b = -halfMinor; b <= halfMinor; b += 0.5) {
    const inside = maskAt(region, cx + minor.x * b, cy + minor.y * b);
    if (inside) {
      if (Number.isNaN(runStart)) runStart = b;
      runEnd = b;
    } else if (!Number.isNaN(runStart)) {
      if (Number.isNaN(bestStart) || runEnd - runStart > bestEnd - bestStart) {
        bestStart = runStart;
        bestEnd = runEnd;
      }
      runStart = NaN;
    }
  }
  if (!Number.isNaN(runStart) && (Number.isNaN(bestStart) || runEnd - runStart > bestEnd - bestStart)) {
    bestStart = runStart;
    bestEnd = runEnd;
  }
  if (Number.isNaN(bestStart)) return null;
  return [bestStart, bestEnd];
}

export interface SatinParams {
  /** Advance per stitch along the shape's long axis, in image pixels. */
  advance: number;
  /** Extra pull-back from each edge. */
  inset: number;
  /**
   * Extend every chord past the shape by this many pixels (pull compensation).
   *
   * A satin column is where pull compensation matters most: the two edges of a
   * column pull towards each other as the zigzag tightens, so a column sewn to
   * its drawn width ends up noticeably thinner and leaves a gap against the
   * neighbouring fill. Overhanging the ends by a fraction of a millimetre is what
   * the digitising manual means by "compensate the pull".
   */
  pullCompensation?: number;
}

/** Principal axis and extent of a mask, used to orient satin and running stitches. */
export function regionAxis(region: Region): {
  center: Pt;
  major: Pt;
  minorExtent: number;
  majorExtent: number;
} {
  let sumX = 0;
  let sumY = 0;
  let count = 0;
  for (let y = 0; y < region.h; y++) {
    for (let x = 0; x < region.w; x++) {
      if (region.mask[y * region.w + x] === 1) {
        sumX += x;
        sumY += y;
        count++;
      }
    }
  }
  if (count === 0) {
    return { center: { x: region.w / 2, y: region.h / 2 }, major: { x: 1, y: 0 }, minorExtent: 0, majorExtent: 0 };
  }
  const center = { x: sumX / count, y: sumY / count };

  // Covariance of the mask's pixel cloud.
  let cxx = 0;
  let cyy = 0;
  let cxy = 0;
  for (let y = 0; y < region.h; y++) {
    for (let x = 0; x < region.w; x++) {
      if (region.mask[y * region.w + x] !== 1) continue;
      const dx = x - center.x;
      const dy = y - center.y;
      cxx += dx * dx;
      cyy += dy * dy;
      cxy += dx * dy;
    }
  }
  const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  const major = { x: Math.cos(theta), y: Math.sin(theta) };

  // Extents measured along the axes.
  let majorMin = Infinity;
  let majorMax = -Infinity;
  let minorMin = Infinity;
  let minorMax = -Infinity;
  const minor = { x: -major.y, y: major.x };
  for (let y = 0; y < region.h; y++) {
    for (let x = 0; x < region.w; x++) {
      if (region.mask[y * region.w + x] !== 1) continue;
      const dx = x - center.x;
      const dy = y - center.y;
      const a = dx * major.x + dy * major.y;
      const b = dx * minor.x + dy * minor.y;
      if (a < majorMin) majorMin = a;
      if (a > majorMax) majorMax = a;
      if (b < minorMin) minorMin = b;
      if (b > minorMax) minorMax = b;
    }
  }

  return {
    center,
    major,
    minorExtent: minorMax - minorMin,
    majorExtent: majorMax - majorMin,
  };
}

/**
 * Satin: one stitch spans the shape's short axis at a time, marching along its
 * long axis. This is what makes thin shapes — outlines, text, stems — look like
 * thread rather than dust.
 */
export function generateSatin(region: Region, params: SatinParams): Pt[][] {
  const { center, major, minorExtent, majorExtent } = regionAxis(region);
  const minor = { x: -major.y, y: major.x };
  const paths: Pt[][] = [];

  let current: Pt[] = [];
  let flip = false;
  const halfMinor = minorExtent / 2 + 1;
  const steps = Math.max(1, Math.round(majorExtent / params.advance));

  for (let i = 0; i <= steps; i++) {
    const a = -majorExtent / 2 + (majorExtent * i) / steps;
    const cx = center.x + major.x * a;
    const cy = center.y + major.y * a;

    // Find the widest inside run across the shape at this station.
    let bestStart = NaN;
    let bestEnd = NaN;
    let runStart = NaN;
    let runEnd = NaN;
    for (let b = -halfMinor; b <= halfMinor; b += 0.5) {
      const inside = maskAt(region, cx + minor.x * b, cy + minor.y * b);
      if (inside) {
        if (Number.isNaN(runStart)) runStart = b;
        runEnd = b;
      } else if (!Number.isNaN(runStart)) {
        if (Number.isNaN(bestStart) || runEnd - runStart > bestEnd - bestStart) {
          bestStart = runStart;
          bestEnd = runEnd;
        }
        runStart = NaN;
      }
    }
    if (!Number.isNaN(runStart) && (Number.isNaN(bestStart) || runEnd - runStart > bestEnd - bestStart)) {
      bestStart = runStart;
      bestEnd = runEnd;
    }

    if (Number.isNaN(bestStart)) {
      // Shape ended: close the run and start a new one later.
      if (current.length > 1) paths.push(current);
      current = [];
      continue;
    }

    const width = bestEnd - bestStart;
    const pull = Math.min(params.inset, width / 2 - 0.05);
    const compensation = Math.max(0, params.pullCompensation ?? 0);
    const from = Math.max(bestStart + pull - compensation, -halfMinor);
    const to = Math.min(bestEnd - pull + compensation, halfMinor);
    const p1 = { x: cx + minor.x * from, y: cy + minor.y * from };
    const p2 = { x: cx + minor.x * to, y: cy + minor.y * to };
    current.push(flip ? p2 : p1, flip ? p1 : p2);
    flip = !flip;
  }

  if (current.length > 1) paths.push(current);
  return paths;
}

/** Running stitch along already-smoothed contours. */
export function generateOutline(contours: readonly Pt[][], params: OutlineParams): Pt[][] {
  const paths: Pt[][] = [];
  for (const contour of contours) {
    if (contour.length < 3) continue;
    const resampled = resamplePolyline(contour, params.spacing);
    if (resampled.length >= 3) paths.push(resampled);
  }
  return paths;
}

/** Resample a closed loop at fixed spacing (same rule as trace.resampleClosed). */
function resamplePolyline(points: readonly Pt[], spacing: number): Pt[] {
  const n = points.length;
  let total = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  if (total <= 0 || spacing <= 0) return points.slice();

  const count = Math.max(3, Math.round(total / spacing));
  const step = total / count;
  const out: Pt[] = [];
  let segment = 0;
  let segStart = 0;
  let segLength = Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y);

  for (let i = 0; i < count; i++) {
    const target = i * step;
    while (segment < n - 1 && segStart + segLength < target) {
      segStart += segLength;
      segment++;
      const a = points[segment];
      const b = points[(segment + 1) % n];
      segLength = Math.hypot(b.x - a.x, b.y - a.y);
    }
    const a = points[segment];
    const b = points[(segment + 1) % n];
    const t = segLength > 0 ? Math.min(1, Math.max(0, (target - segStart) / segLength)) : 0;
    out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  return out;
}

// --- Radial, spiral and motif fills -----------------------------------------
//
// Wilcom ships these as separate fill objects (Radial Fill, Spiral, Motif Fill /
// Cross Stitch). They share one idea: the shape is covered by a family of curves
// that is not a set of parallel rows, so a large area stops looking like corduroy
// and the stitches never line up into the same directional sheen.

export interface RadialParams {
  /** Distance between consecutive rings, in px. */
  spacing: number;
  /** Stitch length along a ring, in px. */
  stitchLength: number;
  /** How far inside the edge each ring is kept, in px. */
  inset?: number;
}

/** Area-weighted centre of the mask, in region-local pixels. */
export function regionCentroid(region: Region): Pt {
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (let y = 0; y < region.h; y++) {
    for (let x = 0; x < region.w; x++) {
      if (region.mask[y * region.w + x] !== 1) continue;
      sx += x + 0.5;
      sy += y + 0.5;
      n++;
    }
  }
  if (n === 0) return { x: region.w / 2, y: region.h / 2 };
  return { x: sx / n, y: sy / n };
}

/** Furthest mask pixel from `centre`, which bounds a radial fill. */
function reachRadius(region: Region, centre: Pt): number {
  let best = 0;
  for (let y = 0; y < region.h; y++) {
    for (let x = 0; x < region.w; x++) {
      if (region.mask[y * region.w + x] !== 1) continue;
      const d = Math.hypot(x + 0.5 - centre.x, y + 0.5 - centre.y);
      if (d > best) best = d;
    }
  }
  return best;
}

/** Inside test that also demands `inset` px of clearance from the edge. */
function insideWithInset(region: Region, p: Pt, inward: Pt, inset: number): boolean {
  if (!maskAt(region, p.x, p.y)) return false;
  if (inset <= 0) return true;
  return maskAt(region, p.x + inward.x * inset, p.y + inward.y * inset);
}

/**
 * Concentric rings. Each ring is cut where it leaves the shape, so holes stay
 * bare and the composer jumps across them instead of sewing over open fabric.
 */
export function generateRadial(region: Region, params: RadialParams): Pt[][] {
  const centre = regionCentroid(region);
  const inset = Math.max(0, params.inset ?? 0);
  const reach = reachRadius(region, centre);
  const paths: Pt[][] = [];
  const minArc = Math.max(2, params.stitchLength * 0.5);
  // An inset means the whole fill keeps that distance from the edge, not just
  // the stitches that happen to land on it: pull the outermost ring in too.
  const limit = Math.max(0, reach - inset);

  for (let radius = params.spacing * 0.5; radius <= limit; radius += params.spacing) {
    const step = Math.min(0.3, Math.max(0.05, params.stitchLength / Math.max(1, radius)));
    const count = Math.max(16, Math.ceil((Math.PI * 2) / step));
    let current: Pt[] = [];

    const flush = (): void => {
      if (current.length >= 2 && polylineLength(current) >= minArc) paths.push(current);
      current = [];
    };

    for (let i = 0; i <= count; i++) {
      const a = (Math.PI * 2 * i) / count;
      const outward = { x: Math.cos(a), y: Math.sin(a) };
      const p = { x: centre.x + outward.x * radius, y: centre.y + outward.y * radius };
      const inside = insideWithInset(region, p, { x: -outward.x, y: -outward.y }, inset);
      if (inside) current.push(p);
      else flush();
    }
    flush();
  }
  return paths;
}

export interface SpiralParams {
  /** Distance between turns, in px — the same meaning as a row spacing. */
  spacing: number;
  /** Stitch length along the spiral, in px. */
  stitchLength: number;
  inset?: number;
}

/**
 * One continuous Archimedean spiral, `r = spacing * theta / (2*pi)`. Sewing it as
 * a single thread path means a large area has almost no travel inside it; where
 * the spiral leaves the shape the path is cut and the composer jumps back in.
 */
export function generateSpiral(region: Region, params: SpiralParams): Pt[][] {
  const centre = regionCentroid(region);
  const inset = Math.max(0, params.inset ?? 0);
  const reach = reachRadius(region, centre);
  const k = params.spacing / (Math.PI * 2);
  const paths: Pt[][] = [];
  let current: Pt[] = [];

  const flush = (): void => {
    if (current.length >= 2) paths.push(current);
    current = [];
  };

  // Half a row in, so the spiral starts at the middle of the shape.
  const limit = Math.max(params.spacing, reach - inset);
  let theta = Math.PI;
  let guard = 0;
  while (k * theta <= limit && guard++ < 500_000) {
    const radius = k * theta;
    const outward = { x: Math.cos(theta), y: Math.sin(theta) };
    const p = { x: centre.x + outward.x * radius, y: centre.y + outward.y * radius };
    if (insideWithInset(region, p, { x: -outward.x, y: -outward.y }, inset)) current.push(p);
    else flush();
    theta += Math.max(0.02, Math.min(0.5, params.stitchLength / Math.max(1, radius)));
  }
  flush();
  return paths;
}

export type MotifCell = 'cross' | 'diamond' | 'grid';

export interface MotifParams {
  /** Motif pitch in px: the cell a single motif is drawn inside. */
  cell: number;
  motif: MotifCell;
  /** Grid rotation in radians. */
  angle?: number;
  /** Fraction of the cell a motif may use, 0..1. */
  coverage?: number;
}

/**
 * A rotated grid of small motifs (Wilcom's Motif Fill / Cross Stitch). Only whole
 * motifs whose points all land inside the shape are sewn, so the edge stays clean
 * instead of being cut in half by a zigzag.
 */
export function generateMotif(region: Region, params: MotifParams): Pt[][] {
  const angle = params.angle ?? 0;
  const dir = { x: Math.cos(angle), y: Math.sin(angle) };
  const normal = { x: -dir.y, y: dir.x };
  const cell = Math.max(2, params.cell);
  const half = (cell / 2) * Math.min(1, Math.max(0.2, params.coverage ?? 0.9));
  const paths: Pt[][] = [];

  // Bound the rotated grid by projecting the crop rectangle onto both axes.
  const corners: Pt[] = [
    { x: 0, y: 0 },
    { x: region.w, y: 0 },
    { x: 0, y: region.h },
    { x: region.w, y: region.h },
  ];
  let uMin = Infinity;
  let uMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;
  for (const c of corners) {
    const u = c.x * dir.x + c.y * dir.y;
    const v = c.x * normal.x + c.y * normal.y;
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
  }

  const local = (u: number, v: number): Pt => ({
    x: dir.x * u + normal.x * v,
    y: dir.y * u + normal.y * v,
  });
  const inside = (p: Pt): boolean => maskAt(region, p.x, p.y);

  for (let v = Math.ceil(vMin / cell) * cell; v <= vMax; v += cell) {
    for (let u = Math.ceil(uMin / cell) * cell; u <= uMax; u += cell) {
      const centre = local(u, v);
      if (!inside(centre)) continue;

      const points: Pt[][] = [];
      if (params.motif === 'grid') {
        points.push([local(u - half, v), local(u + half, v)]);
        points.push([local(u, v - half), local(u, v + half)]);
      } else if (params.motif === 'cross') {
        points.push([local(u - half, v - half), local(u + half, v + half)]);
        points.push([local(u + half, v - half), local(u - half, v + half)]);
      } else {
        const a = local(u, v - half);
        const b = local(u + half, v);
        const c = local(u, v + half);
        const d = local(u - half, v);
        points.push([a, b, c, d, a]);
      }

      for (const path of points) {
        if (path.every(inside)) paths.push(path);
      }
    }
  }
  return paths;
}

function polylineLength(points: readonly Pt[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  return total;
}

