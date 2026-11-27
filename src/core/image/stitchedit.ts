/**
 * Hand edits on a stitched pattern.
 *
 * Everything here works on a copy of the stitch list, because the list is the
 * thing the machine actually executes: a trim lands between two stitches, a stop
 * lands before the colour change it interrupts, and moving one stitch means moving
 * one needle position. Redrawing from the image throws these away, which is why the
 * UI drops hand edits whenever a parameter changes.
 */
import { CMD, type Pattern, type Stitch } from '../types';

/** Longest a nudge is allowed to move a stitch, in 0.1 mm units (2 mm). */
export const MAX_NUDGE_EU = 20;

function clone(pattern: Pattern): Pattern {
  return { ...pattern, stitches: pattern.stitches.map((stitch) => ({ ...stitch })) };
}

function clamp(nudge: number): number {
  return Math.max(-MAX_NUDGE_EU, Math.min(MAX_NUDGE_EU, Math.round(nudge)));
}

/**
 * Delete one stitch. A delete that would remove the END record is refused: the
 * pattern has to stay terminated for every writer.
 */
export function deleteStitch(pattern: Pattern, index: number): Pattern {
  const stitch = pattern.stitches[index];
  if (!stitch || stitch.command === CMD.END) return pattern;
  const next = clone(pattern);
  next.stitches.splice(index, 1);
  return next;
}

/**
 * Insert a command before `index`.
 *
 * TRIM and STOP record where the needle already is, so they copy the previous
 * stitch position instead of taking one: the machine must not move to trim.
 */
export function insertCommand(pattern: Pattern, index: number, command: number): Pattern {
  if (command !== CMD.TRIM && command !== CMD.STOP) return pattern;
  const target = pattern.stitches[Math.max(0, Math.min(index, pattern.stitches.length - 1))];
  if (!target) return pattern;
  if (target.command === CMD.END) return pattern;
  const previous = pattern.stitches[Math.max(0, index - 1)] ?? target;
  const next = clone(pattern);
  next.stitches.splice(index, 0, { x: previous.x, y: previous.y, command });
  return next;
}

/** Move one stitch by a nudge, clamped so a slip cannot throw it across the hoop. */
export function moveStitch(pattern: Pattern, index: number, dx: number, dy: number): Pattern {
  const stitch = pattern.stitches[index];
  if (!stitch) return pattern;
  const next = clone(pattern);
  next.stitches[index] = {
    ...stitch,
    x: stitch.x + clamp(dx),
    y: stitch.y + clamp(dy),
  };
  return next;
}

/**
 * Move one stitch to an absolute position, keeping it within `maxEu` of where it
 * was. A drag needs more slack than a button nudge, but not unlimited: a stray
 * drag must not fling a stitch to the other side of the hoop.
 */
export function placeStitch(
  pattern: Pattern,
  index: number,
  x: number,
  y: number,
  maxEu = 60,
): Pattern {
  const stitch = pattern.stitches[index];
  if (!stitch) return pattern;
  const dx = Math.max(-maxEu, Math.min(maxEu, x - stitch.x));
  const dy = Math.max(-maxEu, Math.min(maxEu, y - stitch.y));
  const nx = stitch.x + Math.round(dx);
  const ny = stitch.y + Math.round(dy);
  if (nx === stitch.x && ny === stitch.y) return pattern;
  const next = clone(pattern);
  next.stitches[index] = { ...stitch, x: nx, y: ny };
  return next;
}

/**
 * Insert a plain stitch right after `index`, on the line to the next stitch.
 *
 * This is how you add a needle hole the auto-sewer did not put there: half way to
 * the next stitch keeps the row's spacing even instead of creating a long span.
 */
export function insertStitchAfter(pattern: Pattern, index: number): Pattern {
  const stitch = pattern.stitches[index];
  if (!stitch || stitch.command === CMD.END) return pattern;
  const next = pattern.stitches[index + 1];
  const target =
    next && next.command !== CMD.END
      ? { x: Math.round((stitch.x + next.x) / 2), y: Math.round((stitch.y + next.y) / 2) }
      : { x: stitch.x + 1, y: stitch.y };
  const copy = clone(pattern);
  copy.stitches.splice(index + 1, 0, { ...target, command: CMD.STITCH });
  return copy;
}

/**
 * Drop stitches shorter than `minEu`, except the first and last of a run — those
 * carry the corner of a shape, and removing them pulls the outline inward.
 * Colours, trims and stops are left alone.
 */
export function dropTinyStitches(pattern: Pattern, minEu: number): Pattern {
  if (minEu <= 0) return pattern;
  const next = clone(pattern);
  const kept: Stitch[] = [];
  for (let i = 0; i < next.stitches.length; i++) {
    const stitch = next.stitches[i]!;
    const previous = next.stitches[i - 1];
    if (stitch.command === CMD.STITCH && previous && previous.command === CMD.STITCH) {
      const span = Math.hypot(stitch.x - previous.x, stitch.y - previous.y);
      if (span < minEu) continue;
    }
    kept.push(stitch);
  }
  next.stitches = kept;
  return next;
}

/** Index of the stitch nearest a point, within `toleranceEu`. */
export function nearestStitch(
  pattern: Pattern,
  x: number,
  y: number,
  toleranceEu: number,
): number | null {
  let best = -1;
  let bestDistance = toleranceEu * toleranceEu;
  for (let i = 0; i < pattern.stitches.length; i++) {
    const stitch = pattern.stitches[i]!;
    if (stitch.command !== CMD.STITCH) continue;
    const dx = stitch.x - x;
    const dy = stitch.y - y;
    const distance = dx * dx + dy * dy;
    if (distance <= bestDistance) {
      bestDistance = distance;
      best = i;
    }
  }
  return best >= 0 ? best : null;
}
