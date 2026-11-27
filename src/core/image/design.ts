import { CMD, type Pattern, type Stitch, type ThreadColor } from '../types';
import { generateTack, strokeCentreline } from './applique';
import { labDistanceSq, rgbToLab, type RGB } from './color';
import { generateOutline } from './fill';
import { polygonArea, polygonPerimeter, pointInPolygon, type Pt } from './trace';

export type BlockKind = 'fill' | 'satin' | 'gradient' | 'run' | 'placement' | 'tack';

/**
 * One sewn colour area, kept in machine space (0.1 mm, +Y up) so the pattern can
 * be recomposed without re-running the image pipeline. The UI edits these
 * directly: recolour one block, hide a block, or merge colours, and the stitch
 * list is rebuilt from scratch.
 */
export interface DesignBlock {
  /** Stable within one pipeline run; edits are keyed by it. */
  id: string;
  color: RGB;
  kind: BlockKind;
  paths: Pt[][];
  area: number;
  top: number;
  left: number;
  /** Sewn with the same needle as the previous block: no colour change. */
  sameColor?: boolean;
  /** Emit a machine stop before this block (appliqué: cut the patch here). */
  stopBefore?: boolean;
  /** Produced by the appliqué planner, so it leads the sewing order. */
  patch?: boolean;
  /**
   * The tatami paths this block was built from, in machine space. Kept so a
   * block can be converted to satin, a stroke or a patch and back again without
   * re-running the image pipeline (the mask is long gone by then).
   */
  fillPaths?: Pt[][];
  /** Outer contour(s) in machine space, used by every conversion. */
  contour?: Pt[][];
  /** Mean stroke width in machine units (0.1 mm), from area over perimeter. */
  widthEu?: number;
}


export interface BlockStats {
  id: string;
  color: RGB;
  stitches: number;
  kind: BlockKind;
}

export interface ComposeStats {
  widthMm: number;
  heightMm: number;
  colorCount: number;
  stitchCount: number;
  colorChanges: number;
  stops: number;
  patches: number;
  /** Machine travel that does not sew: jumps and trims, in mm. */
  travelMm: number;
  /** How many times the thread had to be cut (or lifted) between passes. */
  trims: number;
  /** Jumps: the needle lifted and moved without sewing. One per broken run. */
  jumps: number;
  blocks: BlockStats[];
}

export interface ComposeResult {
  pattern: Pattern;
  stats: ComposeStats;
  /** Block id → 1-based thread index it sews with. Two same-colour needles
   *  (re-threading the same cone) stay distinguishable in the list. */
  blockThreads: Record<string, number>;
  /** Block id → [start, end) indexes into `pattern.stitches`, for playback state. */
  blockRanges: Record<string, { start: number; end: number }>;
}

export interface ComposeOptions {
  /**
   * Sew every block of one colour with a single needle: blocks are regrouped by
   * colour and adjacent same-colour blocks no longer trigger a colour change.
   */
  mergeSameColors?: boolean;
  /** Block ids to leave out, e.g. areas the appliqué fabric already covers. */
  hidden?: readonly string[];
  /** Longest travel before the thread is cut instead of dragged, in mm. */
  trimThresholdMm?: number;
  /**
   * Sew exactly in the given array order. The UI turns this on as soon as the
   * operator drags a block, and off again with "smart regenerate".
   */
  manualOrder?: boolean;
  /**
   * Sew blocks that sit inside another block (white seeds, highlights, pupils)
   * after their container. The container pads under the hole, so the island
   * lands on top with a crisp edge instead of being half buried.
   */
  islandsLast?: boolean;
  /**
   * Longest single stitch, in machine units (0.1 mm). A stitch is one needle
   * drop at each end, so a longer segment means thread lying loose on top of the
   * fabric. 0 disables the split (used by tests that count stitches exactly).
   */
  maxStitchEu?: number;
  /**
   * Tie the thread off at each end of a block. A pass that starts and stops with
   * a bare needle drop pulls loose in the wash; three short stitches back over
   * themselves are the lock the machine manuals ask for, and they cost 0.6 mm.
   */
  lockStitch?: boolean;
  /**
   * Stitches shorter than this are dropped, in machine units (0.1 mm). Patch
   * machines cannot place two needle holes closer than about half a millimetre
   * without tearing the fabric; Wilcom calls the same pass "Remove Small
   * Stitches". 0 disables it. Path endpoints are always kept so the shape does
   * not shrink.
   */
  minStitchEu?: number;
  /**
   * Reorder whole colour runs so the needle ends each pass near the next one.
   * The thread sequence is unchanged in colour count — only *which* colour comes
   * first — so this trades nothing for shorter travel.
   */
  optimiseTravel?: boolean;
}


export function colorKey(color: RGB): string {
  return `${color[0]},${color[1]},${color[2]}`;
}

/**
 * Appliqué patches lead, then the rest in output order. With `mergeSameColors`
 * the rest is grouped by colour so each needle is threaded once, which is the
 * whole point of merging: fewer colour changes, at the cost of longer travel.
 */
export function orderBlocks(
  blocks: readonly DesignBlock[],
  mergeSameColors: boolean,
): DesignBlock[] {
  const patches = blocks.filter((block) => block.patch === true);
  const rest = blocks.filter((block) => block.patch !== true);
  if (!mergeSameColors) return [...patches, ...rest];

  const order: string[] = [];
  const buckets = new Map<string, DesignBlock[]>();
  for (const block of rest) {
    const key = colorKey(block.color);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(block);
    else {
      buckets.set(key, [block]);
      order.push(key);
    }
  }
  const grouped: DesignBlock[] = [];
  for (const key of order) grouped.push(...buckets.get(key)!);
  return [...patches, ...grouped];
}

/**
 * Keeps the thread count under the requested ceiling by folding the closest
 * colour pair away. Patches are merged last: recolouring a piece of fabric onto
 * a nearby shade would change what the operator actually cuts.
 */
export function limitBlockColors(
  blocks: readonly DesignBlock[],
  maxColors: number,
): DesignBlock[] {
  const cap = Math.max(2, Math.round(maxColors));
  let current = blocks.map((block) => ({ ...block }));

  for (;;) {
    const counts = new Map<string, { color: RGB; count: number; patch: boolean }>();
    for (const block of current) {
      const key = colorKey(block.color);
      const entry = counts.get(key);
      if (entry) {
        entry.count += 1;
        entry.patch = entry.patch || block.patch === true;
      } else {
        counts.set(key, { color: block.color, count: 1, patch: block.patch === true });
      }
    }
    if (counts.size <= cap) return current;

    const entries = [...counts.values()];
    let best: { from: string; to: string; distance: number; penalty: number } | null = null;
    for (let i = 0; i < entries.length; i++) {
      for (let j = i + 1; j < entries.length; j++) {
        const a = entries[i]!;
        const b = entries[j]!;
        const distance = labDistanceSq(rgbToLab(...a.color), rgbToLab(...b.color));
        const penalty = a.patch || b.patch ? 1 : 0;
        // Prefer non-patch pairs, then the closest pair.
        if (
          best === null ||
          penalty < best.penalty ||
          (penalty === best.penalty && distance < best.distance)
        ) {
          const [from, to] = a.count <= b.count ? [a, b] : [b, a];
          best = {
            from: colorKey(from.color),
            to: colorKey(to.color),
            distance,
            penalty,
          };
        }
      }
    }
    if (best === null) return current;
    const target = best.to;
    const source = best.from;
    current = current.map((block) =>
      colorKey(block.color) === source ? { ...block, color: [...current.find((b) => colorKey(b.color) === target)!.color] as RGB } : block,
    );
  }
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * A small fill block painted straight onto the design, used to plug a gap the
 * segmentation left uncovered (a pinhole between two regions, a shadow line).
 * The geometry is a hatched disc in machine space, so it needs no mask.
 */
export function makeSpotBlock(
  id: string,
  x: number,
  y: number,
  color: RGB,
  radiusEu = 12,
  rowSpacingEu = 4,
): DesignBlock {
  const paths: Pt[][] = [];
  // Rows across the disc, alternating direction so the needle does not fly back
  // to the same side every time.
  for (let dy = -radiusEu + rowSpacingEu / 2; dy < radiusEu; dy += rowSpacingEu) {
    const half = Math.sqrt(Math.max(0, radiusEu * radiusEu - dy * dy));
    if (half < 0.5) continue;
    const row: Pt[] = [
      { x: x - half, y: y + dy },
      { x: x + half, y: y + dy },
    ];
    paths.push(paths.length % 2 === 0 ? row : [...row].reverse());
  }
  const contour: Pt[] = [];
  for (let i = 0; i < 16; i++) {
    const angle = (i / 16) * Math.PI * 2;
    contour.push({ x: x + Math.cos(angle) * radiusEu, y: y + Math.sin(angle) * radiusEu });
  }
  return {
    id,
    color,
    kind: 'fill',
    paths,
    area: Math.round(Math.PI * radiusEu * radiusEu),
    top: y + radiusEu,
    left: x - radiusEu,
    fillPaths: paths,
    contour: [contour],
    widthEu: radiusEu,
  };
}

function distanceSq(a: Pt, b: Pt): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

/**
 * Orders the paths inside one block so the needle always takes the shortest hop
 * to the next piece, and reverses a path when its far end is the cheaper entry.
 *
 * A colour region that wrapped around another one comes out of contour tracing as
 * a long path plus one or more separate pieces. Sewing them in trace order makes
 * the machine traverse the whole design between pieces; sewing the nearest piece
 * first, entering it from the end that is closest, removes most of that travel.
 */
function orderPaths(paths: readonly Pt[][], from: Pt): Pt[][] {
  const remaining = paths.filter((path) => path.length >= 2).map((path) => path.slice());
  const out: Pt[][] = [];
  const cursor: Pt = { x: from.x, y: from.y };
  while (remaining.length > 0) {
    let bestIndex = 0;
    let bestDistance = Infinity;
    let bestReverse = false;
    for (let i = 0; i < remaining.length; i++) {
      const path = remaining[i]!;
      const head = distanceSq(path[0]!, cursor);
      const tail = distanceSq(path[path.length - 1]!, cursor);
      if (head < bestDistance) {
        bestDistance = head;
        bestIndex = i;
        bestReverse = false;
      }
      if (tail < bestDistance) {
        bestDistance = tail;
        bestIndex = i;
        bestReverse = true;
      }
    }
    const picked = remaining.splice(bestIndex, 1)[0]!;
    if (bestReverse) picked.reverse();
    out.push(picked);
    const end = picked[picked.length - 1]!;
    cursor.x = end.x;
    cursor.y = end.y;
  }
  return out;
}

/** Shortest distance from a point to a block's nearest path end. */
function blockDistance(block: DesignBlock, from: Pt): number {
  let best = Infinity;
  for (const path of block.paths) {
    if (path.length === 0) continue;
    const head = distanceSq(path[0]!, from);
    const tail = distanceSq(path[path.length - 1]!, from);
    if (head < best) best = head;
    if (tail < best) best = tail;
  }
  return best;
}

/**
 * Reorders blocks *inside* each run of one colour, nearest first.
 *
 * Only blocks that already share a needle are shuffled, so the number of colour
 * changes cannot grow — the thread sequence stays exactly as the planner (or the
 * operator) ordered it, only the hops inside a single pass get shorter.
 */
function sewNearest(run: readonly DesignBlock[], cursor: Pt, out: DesignBlock[]): void {
  const remaining = run.slice();
  while (remaining.length > 0) {
    let bestIndex = 0;
    let bestDistance = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const distance = blockDistance(remaining[i]!, cursor);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = i;
      }
    }
    const picked = remaining.splice(bestIndex, 1)[0]!;
    out.push(picked);
    // Approximate the exit of this block by its nearest end to the next hop.
    const paths = picked.paths;
    const last = paths[paths.length - 1];
    if (last && last.length > 0) {
      const head = last[0]!;
      const tail = last[last.length - 1]!;
      const closest = distanceSq(head, cursor) <= distanceSq(tail, cursor) ? tail : head;
      cursor.x = closest.x;
      cursor.y = closest.y;
    }
  }
}

/** Splits a block list into runs that share one needle. */
function splitRuns(blocks: readonly DesignBlock[]): DesignBlock[][] {
  const runs: DesignBlock[][] = [];
  let run: DesignBlock[] = [];
  let runKey: string | null = null;
  for (const block of blocks) {
    const key = colorKey(block.color);
    // `sameColor` blocks belong to the same needle even when the colour differs
    // (the appliqué passes), so they must not be split apart here.
    const continues = runKey !== null && (runKey === key || block.sameColor === true);
    if (!continues && run.length > 0) {
      runs.push(run);
      run = [];
    }
    run.push(block);
    runKey = block.sameColor === true ? runKey : key;
  }
  if (run.length > 0) runs.push(run);
  return runs;
}

/**
 * Reorders blocks *inside* each run of one colour, nearest first.
 *
 * Only blocks that already share a needle are shuffled, so the number of colour
 * changes cannot grow — the thread sequence stays exactly as the planner (or the
 * operator) ordered it, only the hops inside a single pass get shorter.
 */
function optimiseRuns(blocks: readonly DesignBlock[], from: Pt): DesignBlock[] {
  const out: DesignBlock[] = [];
  const cursor: Pt = { x: from.x, y: from.y };
  for (const run of splitRuns(blocks)) sewNearest(run, cursor, out);
  return out;
}

/**
 * Same idea, one level up: the *runs* are reordered too.
 *
 * A design quantised to six colours has six passes, and their order comes out of
 * the segmentation, not from geometry — so pass two can end up on the far side of
 * the hoop from pass three. Picking the nearest unsewn run each time removes that
 * hop without adding a single colour change: the set of needles and the number of
 * changes stay the same, only the sequence they are threaded in changes.
 *
 * Patches keep their place at the front: the operator lays fabric in that order
 * and there is a stop in the middle of each of them.
 */
function optimiseSequence(blocks: readonly DesignBlock[], from: Pt): DesignBlock[] {
  const out: DesignBlock[] = [];
  const cursor: Pt = { x: from.x, y: from.y };
  const rest = blocks.slice();

  while (rest.length > 0 && rest[0]!.patch === true) {
    sewNearest([rest.shift()!], cursor, out);
  }

  const runs = splitRuns(rest);
  while (runs.length > 0) {
    let bestIndex = 0;
    let bestDistance = Infinity;
    for (let i = 0; i < runs.length; i++) {
      for (const block of runs[i]!) {
        const distance = blockDistance(block, cursor);
        if (distance < bestDistance) {
          bestDistance = distance;
          bestIndex = i;
        }
      }
    }
    const picked = runs.splice(bestIndex, 1)[0]!;
    sewNearest(picked, cursor, out);
  }
  return out;
}

/**
 * Bounding box of a block's outer contour, in machine space.
 */
function contourBounds(block: DesignBlock): { minX: number; maxX: number; minY: number; maxY: number } | null {
  const outer = block.contour?.[0];
  if (!outer || outer.length < 3) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const point of outer) {
    if (point.x < minX) minX = point.x;
    if (point.x > maxX) maxX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.y > maxY) maxY = point.y;
  }
  return { minX, maxX, minY, maxY };
}

/**
 * True when `inner` sews on top of `outer`: it is visibly smaller, its centre is
 * inside the outer contour, and most of its bounding box overlaps the outer one.
 * That covers islands (seeds, holes) as well as edge details such as an eye
 * highlight that hangs slightly over the face. A block that only clips an edge is
 * a neighbour, not a detail.
 */
function isDetailOn(outer: DesignBlock, inner: DesignBlock): boolean {
  if (inner.area >= outer.area * 0.35) return false;
  const a = contourBounds(outer);
  const b = contourBounds(inner);
  const ring = outer.contour?.[0];
  if (!a || !b || !ring) return false;
  const overlapW = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const overlapH = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
  if (overlapW <= 0 || overlapH <= 0) return false;
  const own = (b.maxX - b.minX) * (b.maxY - b.minY);
  if (own <= 0 || (overlapW * overlapH) / own < 0.6) return false;
  return pointInPolygon((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, ring);
}

/**
 * Sew islands (holes, seeds, highlights) after the block that surrounds them.
 * The surrounding fill pads under the island, so the island's edge is crisply
 * on top and nothing it sits on can cover it. Blocks already after their
 * container keep their place; the pass only moves the ones that would be buried.
 */
export function orderIslandsLast(blocks: readonly DesignBlock[]): DesignBlock[] {
  const result = blocks.slice();
  for (let pass = 0; pass < 4; pass += 1) {
    let moved = false;
    for (const inner of [...result]) {
      let container: DesignBlock | null = null;
      for (const outer of result) {
        if (outer === inner) continue;
        if (isDetailOn(outer, inner) && (!container || outer.area < container.area)) container = outer;
      }
      if (!container) continue;
      const innerIndex = result.indexOf(inner);
      const outerIndex = result.indexOf(container);
      if (innerIndex < 0 || outerIndex < 0 || innerIndex > outerIndex) continue;
      result.splice(innerIndex, 1);
      const anchor = result.indexOf(container);
      result.splice(anchor + 1, 0, inner);
      moved = true;
    }
    if (!moved) break;
  }
  return result;
}

/**
 * Turns the planned blocks into the machine's stitch stream.
 */
export function composePattern(
  blocks: readonly DesignBlock[],
  options: ComposeOptions = {},
): ComposeResult {
  const mergeSameColors = options.mergeSameColors === true;
  const hidden = new Set(options.hidden ?? []);
  const trimThreshold = Math.max(1, (options.trimThresholdMm ?? 0.5) * 10);
  const maxStitch = Math.max(0, options.maxStitchEu ?? 0);
  const minStitch = Math.max(0, options.minStitchEu ?? 0);

  const visible = blocks.filter((block) => !hidden.has(block.id) && block.paths.length > 0);
  const manual = options.manualOrder === true;
  const planned = manual ? visible : orderBlocks(visible, mergeSameColors);
  // Hand order is the operator's decision and is sewn verbatim; automatic order
  // is only a colour grouping, so the hops inside each colour pass — and between
  // passes — may be shortened without changing a single thread change.
  let ordered: DesignBlock[];
  if (manual) ordered = planned;
  else if (options.optimiseTravel === false) ordered = optimiseRuns(planned, { x: 0, y: 0 });
  else ordered = optimiseSequence(planned, { x: 0, y: 0 });
  if (!manual && options.islandsLast !== false) ordered = orderIslandsLast(ordered);

  const stitches: Stitch[] = [];
  const blockStats: BlockStats[] = [];
  const threads: ThreadColor[] = [];
  const blockThreads: Record<string, number> = {};
  const blockRanges: Record<string, { start: number; end: number }> = {};

  const needle = { x: 0, y: 0 };
  let isFirst = true;
  let currentKey: string | null = null;
  let travel = 0;
  let trims = 0;
  const lockStitch = options.lockStitch === true;
  /** Length of each tack of a lock, in 0.1 mm units: 0.6 mm is the usual tack. */
  const lockLength = 6;

  /**
   * Three short stitches that end where they started, used to pin the thread
   * under the next stitches. `dir` is the block's travel direction; the middle
   * tack crosses the start point so the lock also covers the first needle hole.
   */
  const pushLock = (from: Pt, dir: { x: number; y: number }, sign: 1 | -1): number => {
    const steps = [1, -1, 0.5];
    for (const step of steps) {
      const t = step * sign * lockLength;
      stitches.push({
        x: Math.round(from.x + dir.x * t),
        y: Math.round(from.y + dir.y * t),
        command: CMD.STITCH,
      });
    }
    const last = stitches[stitches.length - 1]!;
    needle.x = last.x;
    needle.y = last.y;
    return steps.length;
  };

  for (const block of ordered) {
    const key = colorKey(block.color);
    // Consecutive blocks of the same colour must share a needle: without this a
    // design that quantised to six colours still exports fourteen thread
    // changes, because every block opened its own. `sameColor` forces the same
    // needle even across a colour difference (the appliqué passes), and
    // `mergeSameColors` only affects the order, not this.
    const keepsThread = currentKey !== null && (block.sameColor === true || currentKey === key);

    if (!keepsThread) {
      if (!isFirst) {
        stitches.push({ x: needle.x, y: needle.y, command: CMD.COLOR_CHANGE });
      }
      isFirst = false;
      threads.push({
        index: threads.length + 1,
        rgb: [...block.color] as RGB,
        name: `Colour ${threads.length + 1}`,
      });
      currentKey = key;
    }
    blockThreads[block.id] = threads.length;
    const rangeStart = stitches.length;

    // Appliqué stop: the machine halts with the needle still down so the operator
    // can lay the patch fabric and cut it back to the placement line.
    if (block.stopBefore) {
      stitches.push({ x: needle.x, y: needle.y, command: CMD.STOP });
    }

    let stitched = 0;
    let lastEnd: Pt | null = null;
    let locked = false;
    /** Unit direction of the last real stitch, for the closing lock. */
    let lastDir: { x: number; y: number } | null = null;

    for (const path of orderPaths(block.paths, needle)) {
      if (path.length < 2) continue;
      const start = path[0]!;

      // Long travel across the design: cut the thread rather than drag it.
      if (lastEnd) {
        const hop = Math.hypot(start.x - lastEnd.x, start.y - lastEnd.y);
        if (hop > trimThreshold) {
          stitches.push({ x: needle.x, y: needle.y, command: CMD.TRIM });
          trims += 1;
        }
      }
      if (start.x !== needle.x || start.y !== needle.y) {
        travel += Math.hypot(start.x - needle.x, start.y - needle.y);
        stitches.push({ x: start.x, y: start.y, command: CMD.JUMP });
        needle.x = start.x;
        needle.y = start.y;
      }

      if (lockStitch && !locked) {
        const first = path[1]!;
        const len = Math.hypot(first.x - start.x, first.y - start.y);
        if (len >= 1) {
          const dir = { x: (first.x - start.x) / len, y: (first.y - start.y) / len };
          stitched += pushLock(start, dir, 1);
          // The tack leaves the needle half a millimetre off the start point;
          // travel back so the body of the block sews exactly where it should.
          if (needle.x !== start.x || needle.y !== start.y) {
            stitches.push({ x: start.x, y: start.y, command: CMD.JUMP });
            needle.x = start.x;
            needle.y = start.y;
          }
        }
        locked = true;
      }

      for (let i = 1; i < path.length; i++) {
        const point = path[i]!;
        if (point.x === needle.x && point.y === needle.y) continue;
        // A stitch is a needle drop at each end: whatever length the generator
        // produced, anything longer than the pitch is split so the machine sews
        // short satin-length steps instead of dragging one long thread on top.
        const span = Math.hypot(point.x - needle.x, point.y - needle.y);
        // Two needle holes closer than this tear the fabric instead of forming a
        // stitch, and every satin turn produces a few of them. Drop the point
        // unless it is the end of the path, which carries the shape.
        if (minStitch > 0 && span < minStitch && i < path.length - 1) continue;
        if (maxStitch > 0 && span > maxStitch) {
          const parts = Math.ceil(span / maxStitch);
          for (let k = 1; k < parts; k++) {
            const t = k / parts;
            stitches.push({
              x: Math.round(needle.x + (point.x - needle.x) * t),
              y: Math.round(needle.y + (point.y - needle.y) * t),
              command: CMD.STITCH,
            });
            stitched += 1;
          }
        }
        if (span > 0) lastDir = { x: (point.x - needle.x) / span, y: (point.y - needle.y) / span };
        stitches.push({ x: point.x, y: point.y, command: CMD.STITCH });
        needle.x = point.x;
        needle.y = point.y;
        stitched += 1;
      }
      lastEnd = path[path.length - 1]!;
    }

    if (lockStitch && stitched > 0 && lastDir) {
      stitched += pushLock({ x: needle.x, y: needle.y }, lastDir, -1);
    }
    blockRanges[block.id] = { start: rangeStart, end: stitches.length };

    if (stitched > 0) {
      blockStats.push({
        id: block.id,
        color: [...block.color] as RGB,
        stitches: stitched,
        kind: block.kind,
      });
    }
  }

  stitches.push({ x: needle.x, y: needle.y, command: CMD.END });

  const xs = stitches.map((s) => s.x);
  const ys = stitches.map((s) => s.y);
  const widthMm = xs.length > 0 ? (Math.max(...xs) - Math.min(...xs)) / 10 : 0;
  const heightMm = ys.length > 0 ? (Math.max(...ys) - Math.min(...ys)) / 10 : 0;

  return {
    pattern: { name: 'DrawFew', stitches, threads },
    blockThreads,
    blockRanges,
    stats: {
      widthMm: round1(widthMm),
      heightMm: round1(heightMm),
      colorCount: threads.length,
      stitchCount: stitches.filter((s) => s.command === CMD.STITCH).length,
      colorChanges: Math.max(0, threads.length - 1),
      stops: stitches.filter((s) => s.command === CMD.STOP).length,
      patches: visible.filter((block) => block.kind === 'placement').length,
      travelMm: round1(travel / 10),
      trims,
      jumps: stitches.filter((s) => s.command === CMD.JUMP).length,
      blocks: blockStats,
    },
  };
}

/** What a block can be turned into from the block list or the right-click menu. */
export type ConvertTarget = 'fill' | 'satin' | 'run' | 'placement' | 'tack' | 'patch';

/**
 * The two slider values a conversion needs, in machine units (0.1 mm). Passing
 * them keeps a hand-converted block at the same density as the rest.
 */
export interface ConvertPitch {
  stitchLengthEu: number;
  rowSpacingEu: number;
  /** Visible tack border width. Defaults to 1.6 mm; capped so a fat block cannot
   *  turn into a ten-millimetre-wide border that eats the design. */
  tackWidthEu?: number;
  /** Spacing of the dashed placement outline, in machine units. */
  placementSpacingEu?: number;
}

/**
 * Fallback spacings, in machine units (0.1 mm), used only when the caller does
 * not pass the current slider values (tests, library use). The ratios are the
 * old fixed values: satin advance = row spacing, tack 1.75× that, placement line
 * pitch = 0.75 × stitch length, running line 0.45×.
 */
const SATIN_ADVANCE = 4;
const TACK_WIDTH = 16;
const PLACEMENT_PITCH = 30;

function zigzag(contours: readonly Pt[][], width: number, advance: number): Pt[][] {
  return generateTack(contours, { width, advance });
}

/**
 * Re-sews one block in another style, from the geometry it was built from.
 *
 * The image pipeline is long gone by the time the operator clicks "turn this
 * into a satin band", so every block carries its own contour and tatami paths in
 * machine space; conversions only rearrange those. A patch becomes three blocks
 * (placement, tack after a stop, then the interior fill), which is why this
 * returns an array.
 */
/**
 * The needle a shape's geometry actually asks for.
 *
 * Mean width (twice the area over the perimeter) is the one measurement that
 * works for both a straight band and a closed ring: for an annulus it comes out
 * as the band's width, which is exactly what decides between a running line, a
 * satin edge and a filled area. Bounding-box extents cannot do that, because a
 * ring's box spans the whole drawing.
 */
export function suggestKind(block: DesignBlock): BlockKind {
  // A patch is three parts by construction; re-suggesting would break it apart.
  if (block.patch === true) return block.kind;
  const contour = block.contour?.[0];
  if (!contour || contour.length < 3) return block.kind;
  const area = Math.abs(polygonArea(contour));
  const perimeter = polygonPerimeter(contour);
  if (area <= 0 || perimeter <= 0) return block.kind;
  const widthEu = (2 * area) / perimeter;
  const lengthEu = perimeter / 2;
  if (widthEu <= 12) return 'run';
  if (widthEu <= 34 && lengthEu >= widthEu * 2.5) return 'satin';
  if (block.kind === 'gradient') return 'gradient';
  return 'fill';
}

/**
 * Whether a block can safely be sewn as a satin border.
 *
 * Satin conversion walks the outer ring with a narrow zigzag. On a fat blob or a
 * shape with holes that zigzag either chords across the whole area or runs over
 * the holes, which is the "乱线" the operator sees. Keep the conversion to the
 * shapes a satin edge actually fits: one ring, visibly narrower than it is long.
 */
export function canSewSatin(block: DesignBlock): boolean {
  if (block.patch === true) return false;
  const contour = block.contour?.[0];
  if (!contour || contour.length < 3 || (block.contour?.length ?? 0) > 1) return false;
  const area = Math.abs(polygonArea(contour));
  const perimeter = polygonPerimeter(contour);
  if (area <= 0 || perimeter <= 0) return false;
  const widthEu = (2 * area) / perimeter;
  return widthEu <= 34 && perimeter / 2 >= widthEu * 2.5;
}

export function convertBlock(
  block: DesignBlock,
  target: ConvertTarget,
  pitch?: ConvertPitch,
): DesignBlock[] {
  const contour = block.contour && block.contour.length > 0 ? block.contour : [];
  const fill = block.fillPaths && block.fillPaths.length > 0 ? block.fillPaths : block.paths;
  // A tack is a border, not the block's own width. `widthEu` (2A/P) can be tens
  // of millimetres on a solid blob, and using it produced a border that swallowed
  // the picture. Keep it a fixed, adjustable border instead.
  const width = Math.min(60, Math.max(6, Math.round(pitch?.tackWidthEu ?? TACK_WIDTH)));

  // Conversions used to run on fixed spacings (0.4 mm satin advance, 3 mm
  // placement pitch), so a block turned into satin ignored the 针距 slider and
  // came out at a different density than the rest of the design. Derive them
  // from the same two numbers the sliders own instead.
  const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
  const rowEu = clamp(Math.round(pitch?.rowSpacingEu ?? SATIN_ADVANCE), 2, 40);
  const lengthEu = clamp(Math.round(pitch?.stitchLengthEu ?? PLACEMENT_PITCH), 6, 120);
  const satinAdvance = rowEu;
  const tackAdvance = Math.max(4, Math.round(rowEu * 1.75));
  const placementPitch = clamp(
    Math.round(pitch?.placementSpacingEu ?? Math.max(12, Math.round(lengthEu * 0.75))),
    8,
    120,
  );
  const runPitch = Math.max(8, Math.round(lengthEu * 0.45));

  switch (target) {
    case 'fill':
      return [{ ...block, kind: 'fill', patch: false, stopBefore: false, paths: fill }];
    case 'satin':
      // A fat or holed shape cannot be sewn by a single ring zigzag: the legs
      // chord across the area or run over holes. Fall back to the interior fill
      // rather than drawing that mess.
      if (!canSewSatin(block)) {
        return [{ ...block, kind: 'fill', patch: false, stopBefore: false, paths: fill }];
      }
      return [
        {
          ...block,
          kind: 'satin',
          patch: false,
          stopBefore: false,
          paths: contour.length > 0 ? zigzag(contour, width, satinAdvance) : fill,
        },
      ];
    case 'run':
      return [
        {
          ...block,
          kind: 'run',
          patch: false,
          stopBefore: false,
          paths:
            contour.length > 0
              ? strokeCentreline(contour, { width, advance: runPitch })
              : fill,
        },
      ];
    case 'placement':
      return [
        {
          ...block,
          kind: 'placement',
          patch: true,
          stopBefore: false,
          sameColor: false,
          paths: generateOutline(contour, { spacing: placementPitch }),
        },
      ];
    case 'tack':
      return [
        {
          ...block,
          kind: 'tack',
          patch: false,
          stopBefore: false,
          paths: contour.length > 0 ? zigzag(contour, Math.max(width, TACK_WIDTH), tackAdvance) : fill,
        },
      ];
    default: {
      // A whole patch: placement goes down on the base fabric, the machine stops
      // for the operator to lay and cut the piece, the interior is filled, and
      // the tack runs last as binding over the raw edge.
      const patchBase = { ...block, color: block.color, widthEu: width };
      return [
        {
          ...patchBase,
          id: `${block.id}~p0`,
          kind: 'placement',
          patch: true,
          stopBefore: false,
          sameColor: false,
          paths: generateOutline(contour, { spacing: placementPitch }),
        },
        {
          ...patchBase,
          id: `${block.id}~p1`,
          kind: 'fill',
          patch: true,
          stopBefore: true,
          sameColor: true,
          paths: fill,
        },
        {
          ...patchBase,
          id: `${block.id}~p2`,
          kind: 'tack',
          patch: true,
          stopBefore: false,
          sameColor: true,
          paths: zigzag(contour, Math.max(width, TACK_WIDTH), tackAdvance),
        },
      ];
    }
  }
}

/** Axis-aligned extent of a block in machine units, taken from its paths. */
export function blockBounds(block: DesignBlock): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const scan = (paths: readonly Pt[][] | undefined): void => {
    for (const path of paths ?? []) {
      for (const p of path) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }
  };
  scan(block.contour);
  scan(block.paths);
  if (!Number.isFinite(minX)) return { minX: 0, maxX: 0, minY: 0, maxY: 0 };
  return { minX, maxX, minY, maxY };
}

export interface CloneOptions {
  id: string;
  /** Shift after mirroring, in machine units. */
  dx?: number;
  dy?: number;
  /** Mirror inside the block's own box before shifting. */
  mirrorX?: boolean;
  mirrorY?: boolean;
}

/**
 * Copy a block, optionally mirrored inside its own bounding box and then shifted.
 *
 * Mirroring is done about the block's own centre rather than the design centre:
 * the operator picked this one block, so it should flip where it stands. Path
 * point order is reversed as well, so the path that used to run left→right runs
 * right→left and the satin lean (which depends on direction) stays consistent
 * with the rest of the design.
 */
export function cloneBlock(block: DesignBlock, options: CloneOptions): DesignBlock {
  const bounds = blockBounds(block);
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  const dx = options.dx ?? 0;
  const dy = options.dy ?? 0;
  const flipX = options.mirrorX === true;
  const flipY = options.mirrorY === true;

  const move = (paths: readonly Pt[][] | undefined): Pt[][] | undefined => {
    if (!paths) return undefined;
    return paths.map((path) => {
      const points = path.map((p) => ({
        x: (flipX ? 2 * cx - p.x : p.x) + dx,
        y: (flipY ? 2 * cy - p.y : p.y) + dy,
      }));
      return flipX || flipY ? points.reverse() : points;
    });
  };

  const paths = move(block.paths) ?? [];
  // Mirroring about the box centre leaves the box where it was; only the shift moves it.
  return {
    ...block,
    id: options.id,
    paths,
    fillPaths: move(block.fillPaths),
    contour: move(block.contour),
    top: block.top + dy,
    left: block.left + dx,
  };
}


