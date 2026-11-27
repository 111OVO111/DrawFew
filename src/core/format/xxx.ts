import { ByteWriter } from './bytes';
import { boundsOf, CMD, type Pattern, type Stitch, type ThreadColor } from '../types';

/**
 * Singer / Melco (.xxx).
 *
 * A fixed 0x100-byte header of mostly zeroes, then a stitch stream that looks
 * like DST's cousin: one byte per axis with a 0x7F escape for anything wider
 * than ±124 EU, and 0x7F <code> for commands. Colours live in a table at the
 * end of the file, so unlike DST an XXX does carry thread colours.
 *
 * Header fields that matter: stitch count at 0x17, thread count at 0x27, hoop
 * size and the final needle position after that. Everything else is padding a
 * real machine ignores, but it writes zeroes and we match it.
 */

export const XXX_MAX_STEP = 124;

type Cmd = Stitch['command'];

function header(w: ByteWriter, pattern: Pattern): void {
  const b = boundsOf(pattern.stitches);
  const last = pattern.stitches[pattern.stitches.length - 1] ?? { x: 0, y: 0, command: CMD.END };
  w.raw(new Uint8Array(0x17));
  // The END record is not counted as a stitch by the format.
  w.u32le(Math.max(0, pattern.stitches.length - 1));
  w.raw(new Uint8Array(0x0c));
  w.u32le(pattern.threads.length);
  w.u16le(0);
  w.u16le(Math.max(0, b.maxX - b.minX));
  w.u16le(Math.max(0, b.maxY - b.minY));
  w.u16le(last.x & 0xffff);
  w.u16le(-last.y & 0xffff);
  w.u16le(-b.minX & 0xffff);
  w.u16le(b.maxY & 0xffff);
  w.raw(new Uint8Array(0x42));
  w.u16le(0).u16le(0);
  // Trailing padding: the stitch stream begins at 0x100, and the four bytes of
  // that offset are the placeholder written by the caller.
  w.raw(new Uint8Array(0x73));
  w.u16le(0x20);
  w.raw(new Uint8Array(0x08));
}

function body(w: ByteWriter, stitches: readonly Stitch[]): void {
  let px = 0;
  let py = 0;
  for (const s of stitches) {
    const dx = s.x - px;
    const dy = s.y - py;
    if (s.command === CMD.STITCH || s.command === CMD.JUMP) {
      px = s.x;
      py = s.y;
    }
    switch (s.command) {
      case CMD.STITCH:
        // Readers disagree about 7D meaning "wide stitch" or "move", so long
        // stitches are split up front instead and never use the escape.
        w.u8(dx & 0xff).u8(-dy & 0xff);
        break;
      case CMD.JUMP:
        // Long moves are split up front, so a jump record always fits two bytes.
        w.u8(0x7f).u8(0x01).u8(dx & 0xff).u8(-dy & 0xff);
        break;
      case CMD.TRIM:
        w.u8(0x7f).u8(0x03).u8(dx & 0xff).u8(-dy & 0xff);
        break;
      case CMD.COLOR_CHANGE:
      case CMD.STOP:
        w.u8(0x7f).u8(0x08).u8(dx & 0xff).u8(-dy & 0xff);
        break;
      case CMD.END:
        break;
      default:
        break;
    }
  }
}

function colors(w: ByteWriter, threads: readonly ThreadColor[]): void {
  w.u8(0).u8(0);
  for (const thread of threads) {
    const [r, g, b] = thread.rgb;
    w.u8(0).u8(r).u8(g).u8(b);
  }
  // The table always reserves 21 slots; the rest is zero padding.
  for (let i = threads.length; i < 21; i++) w.raw(new Uint8Array(4));
  w.u32le(0xffffff00);
  w.u8(0).u8(1);
}

function limitStitches(stitches: readonly Stitch[]): Stitch[] {
  const out: Stitch[] = [];
  let px = 0;
  let py = 0;
  for (const s of stitches) {
    if (s.command === CMD.STITCH || s.command === CMD.JUMP) {
      const dx = s.x - px;
      const dy = s.y - py;
      const steps = Math.max(
        1,
        Math.ceil(Math.abs(dx) / XXX_MAX_STEP),
        Math.ceil(Math.abs(dy) / XXX_MAX_STEP),
      );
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

export function writeXxx(pattern: Pattern): Uint8Array {
  const stitches = limitStitches(pattern.stitches);
  const w = new ByteWriter(0x400 + stitches.length * 4);
  header(w, { ...pattern, stitches });
  const bodyAt = w.length;
  w.u32le(0);
  body(w, stitches);
  const end = w.length;
  w.patchU32le(bodyAt, end);
  w.u8(0x7f).u8(0x7f).u8(0x02).u8(0x14);
  colors(w, pattern.threads);
  return w.bytes();
}

export type { Cmd };
