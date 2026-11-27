import { ByteWriter } from './bytes';
import {
  boundsOf,
  CMD,
  type Cmd,
  type Pattern,
  type Stitch,
} from '../types';

/**
 * Tajima DST (.dst).
 *
 * The lowest common denominator of embroidery formats: stitches only, every
 * record is 3 bytes, colours are implied by stop codes and the design has no
 * thread information at all. Reading a DST on a machine shows a design but not
 * its colours, which is why it is the interchange format rather than an
 * authoring format.
 *
 * Header: 512 bytes of plain-text key/value lines padded with spaces.
 * Stitches: 3-byte records, each coordinate decomposed into 1+3+9+27+81 units
 *   so a single record can move at most 121 EU (12.1 mm) per axis.
 */

export const DST_HEADER_SIZE = 512;
/** Maximum |dx| and |dy| a single DST record can encode. */
export const DST_MAX_STEP = 121;
const DEFAULT_TRIM_AT = 3;

function encodeRecord(x: number, y: number, flags: Cmd): [number, number, number] {
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;

  if (flags === CMD.JUMP) {
    b2 += 1 << 7;
  }
  if (flags === CMD.STITCH || flags === CMD.JUMP) {
    b2 += 1 << 0;
    b2 += 1 << 1;

    if (x > 40) {
      b2 += 1 << 2;
      x -= 81;
    }
    if (x < -40) {
      b2 += 1 << 3;
      x += 81;
    }
    if (x > 13) {
      b1 += 1 << 2;
      x -= 27;
    }
    if (x < -13) {
      b1 += 1 << 3;
      x += 27;
    }
    if (x > 4) {
      b0 += 1 << 2;
      x -= 9;
    }
    if (x < -4) {
      b0 += 1 << 3;
      x += 9;
    }
    if (x > 1) {
      b1 += 1 << 0;
      x -= 3;
    }
    if (x < -1) {
      b1 += 1 << 1;
      x += 3;
    }
    if (x > 0) {
      b0 += 1 << 0;
      x -= 1;
    }
    if (x < 0) {
      b0 += 1 << 1;
      x += 1;
    }
    if (x !== 0) throw new Error(`dst: dx ${x} out of range`);

    if (y > 40) {
      b2 += 1 << 5;
      y -= 81;
    }
    if (y < -40) {
      b2 += 1 << 4;
      y += 81;
    }
    if (y > 13) {
      b1 += 1 << 5;
      y -= 27;
    }
    if (y < -13) {
      b1 += 1 << 4;
      y += 27;
    }
    if (y > 4) {
      b0 += 1 << 5;
      y -= 9;
    }
    if (y < -4) {
      b0 += 1 << 4;
      y += 9;
    }
    if (y > 1) {
      b1 += 1 << 7;
      y -= 3;
    }
    if (y < -1) {
      b1 += 1 << 6;
      y += 3;
    }
    if (y > 0) {
      b0 += 1 << 7;
      y -= 1;
    }
    if (y < 0) {
      b0 += 1 << 6;
      y += 1;
    }
    if (y !== 0) throw new Error(`dst: dy ${y} out of range`);
  } else if (flags === CMD.COLOR_CHANGE || flags === CMD.STOP) {
    b2 = 0b11000011;
  } else if (flags === CMD.END) {
    b2 = 0b11110011;
  }
  // DST stores Y inverted relative to machine space.
  return [b0, b1, b2];
}

function writeRecord(w: ByteWriter, dx: number, dy: number, flags: Cmd): void {
  // DST keeps Y in the machine's own +Y-up direction; no negation here (see
  // dstread.ts for the flipped-import bug a negation used to cause).
  const [b0, b1, b2] = encodeRecord(dx, dy, flags);
  w.u8(b0).u8(b1).u8(b2);
}

/**
 * Split moves that exceed what a single record can encode. Long jumps become a
 * chain of shorter jumps at the same heading, which every machine accepts.
 */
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

function headerLine(w: ByteWriter, label: string, value: string): void {
  w.text(label + value + '\r');
}

export interface DstOptions {
  /** Zigzag "trim" pulse length; 3 matches most commercial writers. */
  trimAt?: number;
}

/**
 * The 512-byte Tajima-style text header. DSB and several other formats reuse
 * it, so it lives here rather than in the DST writer.
 */
export function writeTajimaHeader(
  w: ByteWriter,
  name: string,
  stitches: readonly Stitch[],
): void {
  const b = boundsOf(stitches);
  const shortName = name.slice(0, 16).padEnd(16, ' ');
  headerLine(w, 'LA:', shortName);
  headerLine(w, 'ST:', String(stitches.length).padStart(7, ' '));
  headerLine(w, 'CO:', String(countOf(stitches, CMD.COLOR_CHANGE)).padStart(3, ' '));
  headerLine(w, '+X:', String(Math.abs(b.maxX)).padStart(5, ' '));
  headerLine(w, '-X:', String(Math.abs(b.minX)).padStart(5, ' '));
  headerLine(w, '+Y:', String(Math.abs(b.maxY)).padStart(5, ' '));
  headerLine(w, '-Y:', String(Math.abs(b.minY)).padStart(5, ' '));

  const last = stitches[stitches.length - 1];
  const ax = last ? last.x : 0;
  // The header records the final needle position in the same +Y-up axis as the
  // records themselves.
  const ay = last ? last.y : 0;
  headerLine(w, 'AX:', (ax >= 0 ? '+' : '-') + String(Math.abs(ax)).padStart(5, ' '));
  headerLine(w, 'AY:', (ay >= 0 ? '+' : '-') + String(Math.abs(ay)).padStart(5, ' '));
  headerLine(w, 'MX:', '+    0');
  headerLine(w, 'MY:', '+    0');
  headerLine(w, 'PD:', '******');
  w.u8(0x1a);
  w.padTo(0x20, DST_HEADER_SIZE);
}

export function writeDst(pattern: Pattern, options: DstOptions = {}): Uint8Array {
  const trimAt = options.trimAt ?? DEFAULT_TRIM_AT;
  const stitches = limitSteps(pattern.stitches, DST_MAX_STEP);
  const w = new ByteWriter(1024 + stitches.length * 3);

  writeTajimaHeader(w, pattern.name, stitches);

  let px = 0;
  let py = 0;
  for (const s of stitches) {
    const dx = s.x - px;
    const dy = s.y - py;
    // Only a stitch or a jump actually moves the needle. A colour change, stop
    // or trim is a bare command, so the attached coordinates must not shift the
    // cursor or every later delta would be measured from the wrong origin.
    if (s.command === CMD.STITCH || s.command === CMD.JUMP) {
      px = s.x;
      py = s.y;
    }

    if (s.command === CMD.TRIM) {
      // A trim is expressed as a tiny out-and-back zigzag of jump records,
      // which nets zero movement and is how DST signals "cut the thread".
      let delta = -4;
      writeRecord(w, -delta / 2, -delta / 2, CMD.JUMP);
      for (let p = 1; p < trimAt - 1; p++) {
        writeRecord(w, delta, delta, CMD.JUMP);
        delta = -delta;
      }
      writeRecord(w, delta / 2, delta / 2, CMD.JUMP);
      continue;
    }
    writeRecord(w, dx, dy, s.command);
  }
  return w.bytes();
}

function countOf(stitches: readonly Stitch[], cmd: Cmd): number {
  let n = 0;
  for (const s of stitches) if (s.command === cmd) n++;
  return n;
}
