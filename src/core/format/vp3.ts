import { ByteWriter } from './bytes';
import { boundsOf, CMD, type Pattern, type Stitch, type ThreadColor } from '../types';

/**
 * Husqvarna Viking (.vp3).
 *
 * A nested block format, all big-endian, coordinates in 1/100 mm and measured
 * from the design bounds:
 *
 *   "%vsm%"                    file marker
 *   block 0x02                 design bounds, stitch count, colour-block count
 *     0x03  design block       hoop size, notes, "xxPP" marker
 *       0x05  colour block     one per thread: start point, thread record
 *         0x01  stitches block colour-change-free stitch runs
 *
 * Every block starts with 00 <id> 00 followed by a 32-bit offset to the byte
 * after the block, which is patched once the block is complete.
 *
 * VP3 has no jump record: the only commands are 80 01 (large stitch), 80 02
 * (its terminator) and 80 03 (trim). Travel is therefore written as a trim
 * followed by a long stitch record, which is how commercial writers handle it.
 */

const PRODUCER = 'Produced by DrawFew';
const VP3_MAX_STITCH = 127;

function threadDescription(thread: ThreadColor | undefined): string {
  if (!thread) return '#000000';
  const hex = thread.rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
  return `#${hex}`.toUpperCase();
}

/** 16-bit-length-prefixed UTF-16BE string, as VP3 labels use. */
function label(w: ByteWriter, text: string): void {
  w.u16be(text.length * 2);
  w.utf16be(text);
}

/** ASCII string with a 16-bit length prefix (thread catalog fields). */
function shortText(w: ByteWriter, text: string): void {
  w.u16be(text.length);
  w.text(text);
}

function i8(w: ByteWriter, v: number): void {
  w.u8(v & 0xff);
}

interface ColourBlock {
  stitches: Stitch[];
  thread: ThreadColor | undefined;
}

function splitBlocks(pattern: Pattern): ColourBlock[] {
  const blocks: ColourBlock[] = [];
  let current: Stitch[] = [];
  let thread = 0;
  for (const stitch of pattern.stitches) {
    if (stitch.command === CMD.COLOR_CHANGE) {
      blocks.push({ stitches: current, thread: pattern.threads[thread] });
      current = [];
      thread += 1;
      continue;
    }
    current.push(stitch);
  }
  blocks.push({ stitches: current, thread: pattern.threads[thread] });
  return blocks;
}

function writeStitches(w: ByteWriter, stitches: readonly Stitch[], start: Pt): void {
  w.raw([0x00, 0x01, 0x00]);
  const at = w.length;
  w.u32be(0);
  w.raw([0x0a, 0xf6, 0x00]);

  let last = { ...start };
  let placed = false;
  for (const stitch of stitches) {
    if (!placed && (stitch.command === CMD.JUMP || stitch.command === CMD.STITCH)) {
      // The block start already put the needle here.
      placed = true;
      continue;
    }
    switch (stitch.command) {
      case CMD.END:
        w.raw([0x80, 0x03]);
        w.patchU32be(at, w.length - at - 4);
        return;
      case CMD.TRIM:
        w.raw([0x80, 0x03]);
        continue;
      case CMD.COLOR_CHANGE:
      case CMD.STOP:
      case CMD.JUMP:
        // A jump cannot be expressed, so it becomes a trim plus the movement
        // folded into the next stitch record below.
        if (stitch.command === CMD.JUMP) w.raw([0x80, 0x03]);
        continue;
      default:
        break;
    }
    const dx = stitch.x - last.x;
    const dy = stitch.y - last.y;
    last = { x: stitch.x, y: stitch.y };
    if (Math.abs(dx) <= VP3_MAX_STITCH && Math.abs(dy) <= VP3_MAX_STITCH) {
      i8(w, dx);
      i8(w, dy);
    } else {
      w.raw([0x80, 0x01]);
      w.u16be(dx & 0xffff);
      w.u16be(dy & 0xffff);
      w.raw([0x80, 0x02]);
    }
  }
  w.patchU32be(at, w.length - at - 4);
}

type Pt = { x: number; y: number };

export function writeVp3(pattern: Pattern): Uint8Array {
  const w = new ByteWriter(1024 + pattern.stitches.length * 4);
  w.text('%vsm%');
  w.u8(0);
  label(w, PRODUCER);

  const b = boundsOf(pattern.stitches);
  const left = b.minX;
  const right = b.maxX;
  const top = b.maxY;
  const bottom = b.minY;
  const width = right - left;
  const height = top - bottom;
  const centreX = left + width / 2;
  const centreY = bottom + height / 2;

  const blocks = splitBlocks(pattern);
  const ends = pattern.stitches.filter((s) => s.command === CMD.END).length;

  // Outer block.
  w.raw([0x00, 0x02, 0x00]);
  const fileAt = w.length;
  w.u32be(0);

  label(w, ''); // global notes

  w.u32be(Math.round(right * 100));
  w.u32be(Math.round(-top * 100));
  w.u32be(Math.round(left * 100));
  w.u32be(Math.round(-bottom * 100));
  w.u32be(pattern.stitches.length - ends);
  w.u8(0);
  w.u8(blocks.length);
  w.u8(12);
  w.u8(0);
  w.u8(1); // one design in the file

  // Design block.
  w.raw([0x00, 0x03, 0x00]);
  const designAt = w.length;
  w.u32be(0);

  const halfWidth = width / 2;
  const halfHeight = height / 2;
  w.u32be(Math.round(centreX * 100));
  w.u32be(Math.round(-centreY * 100));
  w.u8(0).u8(0).u8(0);
  w.u32be(Math.round(-halfWidth * 100));
  w.u32be(Math.round(halfWidth * 100));
  w.u32be(Math.round(-halfHeight * 100));
  w.u32be(Math.round(halfHeight * 100));
  w.u32be(Math.round(width * 100));
  w.u32be(Math.round(height * 100));
  label(w, ''); // design notes
  w.raw([0x64, 0x64]);
  w.u32be(4096);
  w.u32be(0);
  w.u32be(0);
  w.u32be(4096);
  w.raw([0x78, 0x78, 0x50, 0x50, 0x01, 0x00]);
  label(w, PRODUCER);
  w.u16be(blocks.length);

  for (const block of blocks) {
    w.raw([0x00, 0x05, 0x00]);
    const colourAt = w.length;
    w.u32be(0);

    const start = block.stitches[0] ?? { x: 0, y: 0, command: CMD.STITCH };
    const end = block.stitches[block.stitches.length - 1] ?? start;
    // The block records where the needle starts *relative to the design centre*
    // and the stitch stream is relative to that start point. Anchor both on the
    // block's first positional record, and skip that record so the machine does
    // not sew a duplicate stitch at the anchor.
    let anchorX = Math.round((start.x - centreX) * 100);
    let anchorY = Math.round(-(start.y - centreY) * 100);
    // Readers only honour the start position when both axes are non-zero, so a
    // block that begins exactly on the centre line gets nudged by 0.01 mm.
    if (anchorX / 100 + centreX === 0) anchorX += 1;
    if (-anchorY / 100 + centreY === 0) anchorY += 1;

    w.u32be(anchorX);
    w.u32be(anchorY);

    w.raw([0x01, 0x00]);
    const [r, g, bl] = block.thread?.rgb ?? [0, 0, 0];
    w.u24be((r << 16) | (g << 8) | bl);
    w.raw([0x00, 0x00, 0x00, 0x05, 0x28]);
    shortText(w, block.thread?.catalog ?? '');
    shortText(w, threadDescription(block.thread));
    shortText(w, block.thread?.brand ?? '');

    w.u32be(Math.round((end.x - start.x) * 100));
    w.u32be(Math.round(-(end.y - start.y) * 100));

    writeStitches(w, block.stitches, { x: start.x, y: start.y });

    w.u8(0);
    w.patchU32be(colourAt, w.length - colourAt - 4);
  }

  w.patchU32be(designAt, w.length - designAt - 4);
  w.patchU32be(fileAt, w.length - fileAt - 4);
  return w.bytes();
}
