import { ByteWriter } from './bytes';
import { buildUniquePalette } from './threadMatch';
import { PEC_THREADS } from '../threads/pecThreads';
import { PEC_BLANK_GRAPHIC_B64 } from '../threads/pecBlankGraphic';
import { CMD, boundsOf, countColorChanges, type Pattern, type Stitch } from '../types';

/**
 * PEC (.pec) and the PEC body shared with PES.
 *
 * PEC is a Brother/Babylock container: a fixed 512-byte header, one length-
 * prefixed stitch block, then one 48x38 monochrome thumbnail per colour block.
 */

export const PEC_ICON_WIDTH = 48;
export const PEC_ICON_HEIGHT = 38;
export const PEC_ICON_STRIDE = 6;

const MASK_07_BIT = 0x7f;
const JUMP_CODE = 0b0001_0000;
const TRIM_CODE = 0b0010_0000;

/** Decode the shared 228-byte empty frame. */
function blankGraphic(): Uint8Array {
  const bin = atob(PEC_BLANK_GRAPHIC_B64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function markBit(graphic: Uint8Array, x: number, y: number, stride = PEC_ICON_STRIDE): void {
  const index = y * stride + Math.floor(x / 8);
  if (index < 0 || index >= graphic.length) return;
  graphic[index] |= 1 << (x & 7);
}

/** Render points into an icon, scaled and centred to fit inside `buffer`. */
function drawScaled(
  graphic: Uint8Array,
  points: readonly { x: number; y: number }[],
  bounds: Bounds,
  buffer: number,
): void {
  let { minX: left, minY: top, maxX: right, maxY: bottom } = bounds;
  let width = right - left;
  let height = bottom - top;
  if (width === 0) width = 1;
  if (height === 0) height = 1;

  const graphicWidth = PEC_ICON_STRIDE * 8; // 48
  const graphicHeight = graphic.length / PEC_ICON_STRIDE; // 38

  const scale = Math.min(
    (graphicWidth - buffer) / width,
    (graphicHeight - buffer) / height,
  );

  const tx = -((right + left) / 2) * scale + graphicWidth / 2;
  const ty = -((bottom + top) / 2) * scale + graphicHeight / 2;

  for (const p of points) {
    markBit(graphic, Math.floor(p.x * scale + tx), Math.floor(p.y * scale + ty));
  }
}

interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface ColorBlock {
  stitches: Stitch[];
  threadIndex: number;
}

/** Split into runs of consecutive STITCH commands; jumps/trims break the run. */
export function getAsStitchBlocks(pattern: Pattern): Stitch[][] {
  const blocks: Stitch[][] = [];
  let current: Stitch[] = [];
  for (const s of pattern.stitches) {
    if (s.command === CMD.STITCH) {
      current.push(s);
    } else if (current.length > 0) {
      blocks.push(current);
      current = [];
    }
  }
  if (current.length > 0) blocks.push(current);
  return blocks;
}

/** Split into colour blocks, each ending with its COLOR_CHANGE stitch. */
export function getAsColorBlocks(pattern: Pattern): ColorBlock[] {
  const blocks: ColorBlock[] = [];
  let threadIndex = 0;
  let start = 0;
  for (let i = 0; i < pattern.stitches.length; i++) {
    const s = pattern.stitches[i]!;
    if (s.command === CMD.COLOR_CHANGE || s.command === CMD.STOP) {
      blocks.push({ stitches: pattern.stitches.slice(start, i + 1), threadIndex });
      threadIndex++;
      start = i + 1;
    }
  }
  if (start < pattern.stitches.length) {
    blocks.push({ stitches: pattern.stitches.slice(start), threadIndex });
  }
  return blocks;
}

function writeValue(w: ByteWriter, value: number, long = false, flag = 0): void {
  if (!long && value > -64 && value < 63) {
    w.u8(value & MASK_07_BIT);
    return;
  }
  let v = value & 0x0fff;
  v |= 0x8000;
  v |= flag << 8;
  w.u8((v >> 8) & 0xff);
  w.u8(v & 0xff);
}

/** The PEC header is fixed at 512 bytes; returns one chart index per thread. */
function writePecHeader(w: ByteWriter, pattern: Pattern): number[] {
  const name = (pattern.name || 'Untitled').slice(0, 8).padEnd(16, ' ');
  w.text(`LA:${name}\r`);
  w.raw(new Uint8Array(12).fill(0x20));
  w.u8(0xff);
  w.u8(0x00);
  w.u8(PEC_ICON_WIDTH / 8); // icon byte stride
  w.u8(PEC_ICON_HEIGHT); // icon height

  const chart = PEC_THREADS.slice();
  const colorIndexList = buildUniquePalette(chart, pattern.threads);
  const count = colorIndexList.length;

  if (count === 0) {
    // Degenerate design (no thread list): mirror pyembroidery's fallback shape.
    w.raw(new Uint8Array(12).fill(0x20));
    w.raw([0x20, 0x20, 0x20, 0x20, 0x64, 0x20, 0x00, 0x20, 0x00, 0x20, 0x20, 0x20, 0xff]);
    for (let i = 0; i < 463; i++) w.u8(0x20);
    return colorIndexList;
  }

  w.raw(new Uint8Array(12).fill(0x20));
  const list = [count - 1, ...colorIndexList];
  if (list[0]! > 254) throw new Error(`PEC: ${count - 1} colour changes exceed the 255 limit`);
  w.raw(list);
  for (let i = count; i < 463; i++) w.u8(0x20);
  return colorIndexList;
}

function pecEncode(w: ByteWriter, pattern: Pattern): void {
  let colorTwo = true;
  let jumping = true;
  let init = true;
  let xx = 0;
  let yy = 0;

  for (const s of pattern.stitches) {
    const command = s.command;
    const dx = Math.round(s.x - xx);
    const dy = Math.round(s.y - yy);
    // PEC colour changes and stops carry no movement, so the cursor only
    // advances for stitches and jumps.
    if (command === CMD.STITCH || command === CMD.JUMP) {
      xx += dx;
      yy += dy;
    }

    if (command === CMD.STITCH) {
      if (jumping) {
        if (dx !== 0 && dy !== 0) {
          // A pure horizontal/vertical move into a stitch would be read back as
          // a jump on some machines, so insert a zero-length stitch first.
          writeValue(w, 0);
          writeValue(w, 0);
        }
        jumping = false;
      }
      writeValue(w, dx);
      writeValue(w, dy);
    } else if (command === CMD.JUMP) {
      jumping = true;
      if (init) {
        writeValue(w, dx, true, JUMP_CODE);
        writeValue(w, dy, true, JUMP_CODE);
      } else {
        writeValue(w, dx, true, TRIM_CODE);
        writeValue(w, dy, true, TRIM_CODE);
      }
    } else if (command === CMD.COLOR_CHANGE) {
      if (jumping) {
        writeValue(w, 0);
        writeValue(w, 0);
        jumping = false;
      }
      w.u8(0xfe);
      w.u8(0xb0);
      w.u8(colorTwo ? 0x02 : 0x01);
      colorTwo = !colorTwo;
    } else if (command === CMD.END) {
      w.u8(0xff);
      break;
    }
    // STOP and TRIM are implicit in the duplicate-colour / trim encoding above.
    init = false;
  }
}

function writePecBlock(w: ByteWriter, pattern: Pattern, b: Bounds): void {
  const start = w.length;
  w.u16le(0);
  w.u24le(0);
  w.u8(0x31);
  w.u8(0xff);
  w.u8(0xf0);
  w.u16le(Math.round(b.maxX - b.minX));
  w.u16le(Math.round(b.maxY - b.minY));
  w.u16le(0x1e0);
  w.u16le(0x1b0);
  pecEncode(w, pattern);
  w.patchU24le(start + 2, w.length - start);
}

function writePecGraphics(w: ByteWriter, pattern: Pattern, b: Bounds): void {
  const overview = blankGraphic();
  for (const block of getAsStitchBlocks(pattern)) {
    drawScaled(overview, block, b, 4);
  }
  w.raw(overview);

  for (const block of getAsColorBlocks(pattern)) {
    const stitches = block.stitches.filter((s) => s.command === CMD.STITCH);
    const icon = blankGraphic();
    drawScaled(icon, stitches, b, 5);
    w.raw(icon);
  }
}

/** Write the PEC header + stitch block + icons (no "#PEC0001" magic). */
export function writePecBody(w: ByteWriter, pattern: Pattern): number[] {
  const b = boundsOf(pattern.stitches);
  const colorInfo = writePecHeader(w, pattern);
  writePecBlock(w, pattern, b);
  writePecGraphics(w, pattern, b);
  return colorInfo;
}

export function writePec(pattern: Pattern): Uint8Array {
  const w = new ByteWriter(1024 + pattern.stitches.length * 2 + 228 * (countColorChanges(pattern.stitches) + 4));
  w.text('#PEC0001');
  writePecBody(w, pattern);
  return w.bytes();
}
