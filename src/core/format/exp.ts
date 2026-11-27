import { ByteWriter } from './bytes';
import { CMD, type Pattern, type Stitch } from '../types';

/**
 * Melco Expanded (.exp).
 *
 * A minimal, headerless format: every record is two bytes of signed delta, one
 * per axis, with Y negated. Two-byte deltas cap a record at ±127 EU (12.7 mm),
 * so long moves are split into a chain. Commands are a two-byte prefix followed
 * by a delta that is almost always zero:
 *
 *   80 01  Colour change (the machine also stops there)
 *   80 04  Jump
 *   80 80  Trim (the second pair is the "cut" code)
 *
 * There are no colours and no thread list: a Melco machine reads the colour
 * order from the design on screen, exactly like DST.
 */

export const EXP_MAX_STEP = 127;

/** Signed 8-bit two's complement, which is how EXP stores a delta. */
function s8(v: number): number {
  if (v < -128 || v > 127) throw new Error(`exp: delta ${v} out of range`);
  return v & 0xff;
}

/** Split a move into records the format can express, like DST does. */
function limitSteps(stitches: readonly Stitch[], max: number): Stitch[] {
  const out: Stitch[] = [];
  let px = 0;
  let py = 0;
  for (const s of stitches) {
    if (s.command === CMD.STITCH || s.command === CMD.JUMP) {
      const dx = s.x - px;
      const dy = s.y - py;
      const steps = Math.max(1, Math.ceil(Math.abs(dx) / max), Math.ceil(Math.abs(dy) / max));
      for (let i = 1; i <= steps; i++) {
        out.push({
          x: Math.round(px + (dx * i) / steps),
          y: Math.round(py + (dy * i) / steps),
          command: s.command,
        });
      }
      px = s.x;
      py = s.y;
    } else {
      out.push(s);
    }
  }
  return out;
}

export function writeExp(pattern: Pattern): Uint8Array {
  const stitches = limitSteps(pattern.stitches, EXP_MAX_STEP);
  const w = new ByteWriter(64 + stitches.length * 4);
  let px = 0;
  let py = 0;

  for (const s of stitches) {
    const dx = s.x - px;
    const dy = s.y - py;
    switch (s.command) {
      case CMD.STITCH:
        w.u8(s8(dx)).u8(s8(-dy));
        px = s.x;
        py = s.y;
        break;
      case CMD.JUMP:
        w.u8(0x80).u8(0x04).u8(s8(dx)).u8(s8(-dy));
        px = s.x;
        py = s.y;
        break;
      case CMD.COLOR_CHANGE:
        w.u8(0x80).u8(0x01).u8(0).u8(0);
        break;
      case CMD.TRIM:
        w.u8(0x80).u8(0x80).u8(0x07).u8(0);
        break;
      case CMD.STOP:
        // A bare stop has no EXP record; it is promoted to a colour change by
        // the encoder, so reaching here means the caller skipped that step.
        w.u8(0x80).u8(0x01).u8(0).u8(0);
        break;
      case CMD.END:
        break;
      default:
        break;
    }
  }
  return w.bytes();
}
