import { ByteWriter } from './bytes';
import { writeTajimaHeader } from './dst';
import { CMD, type Pattern, type Stitch } from '../types';

/**
 * Barudan DSB (.dsb).
 *
 * A compact 3-byte-per-record descendant of the Tajima layout: a control byte
 * carries the sign bits and the command, followed by the Y and X magnitudes.
 * Unlike DST it can express needle selection, so the design keeps its colours.
 */

export const DSB_MAX_STEP = 255;

const CTRL_STITCH = 0x00;
const CTRL_MOVE = 0x01;
const CTRL_TRIM = 0xe7;
const CTRL_STOP = 0xe8;
const CTRL_END = 0xf8;
const CTRL_COLOR_BASE = 0xe8; // needle n => 0xE8 + n

function limitSteps(stitches: readonly Stitch[], max: number): Stitch[] {
  const out: Stitch[] = [];
  let px = 0;
  let py = 0;
  for (const s of stitches) {
    if (s.command === CMD.STITCH || s.command === CMD.JUMP) {
      const dx = s.x - px;
      const dy = s.y - py;
      const steps = Math.max(
        1,
        Math.ceil(Math.abs(dx) / max),
        Math.ceil(Math.abs(dy) / max),
      );
      for (let i = 1; i <= steps; i++) {
        out.push({
          x: Math.round(px + (dx * i) / steps),
          y: Math.round(py + (dy * i) / steps),
          command: s.command,
        });
      }
    } else {
      out.push(s);
    }
    if (s.command === CMD.STITCH || s.command === CMD.JUMP) {
      px = s.x;
      py = s.y;
    }
  }
  return out;
}

/**
 * Encode one movement. DSB stores magnitudes and puts the signs in the control
 * byte; the reader negates Y once and then applies the sign bit, so a positive
 * machine-space Y sets 0x40 and a negative X sets 0x20.
 */
function encodeMove(dx: number, dy: number, command: number): [number, number, number] {
  let ctrl = command;
  let ys = 0;
  if (dy > 0) {
    ctrl |= 0x40;
    ys = dy;
  } else {
    ys = -dy;
  }
  let xs: number;
  if (dx < 0) {
    ctrl |= 0x20;
    xs = -dx;
  } else {
    xs = dx;
  }
  return [ctrl, ys & 0xff, xs & 0xff];
}

export interface DsbOptions {
  /** Emit explicit trims. */
  trims?: boolean;
}

export function writeDsb(pattern: Pattern, options: DsbOptions = {}): Uint8Array {
  const trims = options.trims ?? true;
  const stitches = limitSteps(pattern.stitches, DSB_MAX_STEP);
  const w = new ByteWriter(1024 + stitches.length * 3);

  writeTajimaHeader(w, pattern.name, stitches);

  let px = 0;
  let py = 0;
  let needle = 1;
  for (const s of stitches) {
    const dx = s.x - px;
    const dy = s.y - py;
    // A needle change, stop or trim does not move the head; only keep the
    // cursor honest for the commands that do.
    if (s.command === CMD.STITCH || s.command === CMD.JUMP) {
      px = s.x;
      py = s.y;
    }

    if (s.command === CMD.STITCH) {
      w.raw(encodeMove(dx, dy, CTRL_STITCH));
    } else if (s.command === CMD.JUMP) {
      w.raw(encodeMove(dx, dy, CTRL_MOVE));
    } else if (s.command === CMD.COLOR_CHANGE) {
      needle = (needle % 15) + 1;
      w.raw([CTRL_COLOR_BASE + needle, 0, 0]);
    } else if (s.command === CMD.STOP) {
      w.raw([CTRL_STOP, 0, 0]);
    } else if (s.command === CMD.TRIM) {
      if (trims) w.raw([CTRL_TRIM, 0, 0]);
    } else if (s.command === CMD.END) {
      break;
    }
  }
  w.raw([CTRL_END, 0, 0]);
  return w.bytes();
}
