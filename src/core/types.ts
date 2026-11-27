/**
 * Core embroidery model for DrawFew.
 *
 * COORDINATE SYSTEM
 * ---------------
 * Pattern coordinates are stored the same way embroidery machines think: the
 * origin is the centre of the design, +X points right, +Y points *up*, and one
 * unit is 0.1 mm ("EU" = embroidery unit). All four supported formats work in
 * 0.1 mm too, so nothing is lost by rounding to integers.
 *
 * The image pipeline works in image space (+Y down). `flipY()` converts a
 * pattern between the two conventions; formats are always written from machine
 * space.
 */

export const CMD = {
  STITCH: 0,
  JUMP: 1,
  TRIM: 2,
  STOP: 3,
  END: 4,
  COLOR_CHANGE: 5,
} as const;

export type Cmd = (typeof CMD)[keyof typeof CMD];

/** One command in the stitch list. `x`/`y` are absolute, in EU (0.1 mm). */
export interface Stitch {
  x: number;
  y: number;
  command: Cmd;
}

/** A thread used by one colour block of the design. */
export interface ThreadColor {
  /** Position in the source chart (JEF/PEC charts are 1-based, 0 is reserved). */
  index: number;
  rgb: [number, number, number];
  name: string;
  catalog?: string;
  brand?: string;
}

export interface Pattern {
  /** Design name, max 8 chars for PEC, 16 for DST. */
  name: string;
  /** Stitch commands in machine space (+Y up, 0.1 mm). */
  stitches: Stitch[];
  /** One entry per colour block. */
  threads: ThreadColor[];
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function boundsOf(stitches: readonly Stitch[]): Bounds {
  if (stitches.length === 0) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of stitches) {
    if (s.x < minX) minX = s.x;
    if (s.x > maxX) maxX = s.x;
    if (s.y < minY) minY = s.y;
    if (s.y > maxY) maxY = s.y;
  }
  return { minX, minY, maxX, maxY };
}

/** Count stitches that actually put thread in the fabric. */
export function countStitches(stitches: readonly Stitch[]): number {
  let n = 0;
  for (const s of stitches) if (s.command === CMD.STITCH) n++;
  return n;
}

export function countColorChanges(stitches: readonly Stitch[]): number {
  let n = 0;
  for (const s of stitches) if (s.command === CMD.COLOR_CHANGE) n++;
  return n;
}

/**
 * Convert a pattern from image space (+Y down) to machine space (+Y up).
 * Returns a new pattern; the input is not mutated.
 */
export function flipY(pattern: Pattern): Pattern {
  return {
    ...pattern,
    stitches: pattern.stitches.map((s) => ({ ...s, y: -s.y })),
  };
}

/** Millimetres from EU. */
export function euToMm(eu: number): number {
  return eu / 10;
}

/** EU from millimetres. */
export function mmToEu(mm: number): number {
  return Math.round(mm * 10);
}
