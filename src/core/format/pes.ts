import { ByteWriter } from './bytes';
import { writePecBody } from './pec';
import { findNearestColorIndex } from './threadMatch';
import { PEC_THREADS } from '../threads/pecThreads';
import {
  CMD,
  boundsOf,
  countColorChanges,
  type Pattern,
  type Stitch,
  type ThreadColor,
} from '../types';

/**
 * Brother PES, version 1.
 *
 * `#PES0001` + a byte offset to the embedded PEC body. Between the two sits a
 * CEmbOne/CSewSeg pair that describes the design as vector segments; most
 * readers prefer it to the PEC block because it keeps colour boundaries.
 */

const PES_V1_SIGNATURE = '#PES0001';
const EMB_ONE = 'CEmbOne';
const EMB_SEG = 'CSewSeg';

const HOOP_WIDTH = 1300;
const HOOP_HEIGHT = 1800;

const FALLBACK_THREAD: ThreadColor = {
  index: 0,
  rgb: [128, 128, 128],
  name: 'Grey',
};

interface SegmentBlock {
  points: [number, number][];
  colorCode: number;
  flag: number;
}

function threadOrFiller(pattern: Pattern, index: number): ThreadColor {
  return pattern.threads[index] ?? pattern.threads[pattern.threads.length - 1] ?? FALLBACK_THREAD;
}

function colorCodeFor(thread: ThreadColor): number {
  const index = findNearestColorIndex(thread, PEC_THREADS);
  return index < 0 ? 0 : index;
}

function writeString16(w: ByteWriter, text: string): void {
  w.u16le(text.length);
  w.text(text);
}

/** Group stitches into runs sharing one command (pyembroidery's command blocks). */
function commandBlocks(stitches: readonly Stitch[]): Stitch[][] {
  const blocks: Stitch[][] = [];
  let start = 0;
  let last = -1;
  for (let i = 0; i < stitches.length; i++) {
    const command = stitches[i]!.command;
    if (command === last || last === -1) {
      last = command;
      continue;
    }
    last = command;
    blocks.push(stitches.slice(start, i));
    start = i;
  }
  blocks.push(stitches.slice(start));
  return blocks;
}

function* segmentBlocks(
  pattern: Pattern,
  adjustX: number,
  adjustY: number,
): Generator<SegmentBlock> {
  let colorIndex = 0;
  let colorCode = colorCodeFor(threadOrFiller(pattern, colorIndex));
  colorIndex++;
  let stitchedX = 0;
  let stitchedY = 0;

  for (const block of commandBlocks(pattern.stitches)) {
    if (block.length === 0) continue;
    const command = block[0]!.command;
    let points: [number, number][];
    let flag: number;

    if (command === CMD.JUMP) {
      // A jump section is recorded as entry point -> exit point only.
      const last = block[block.length - 1]!;
      points = [
        [stitchedX - adjustX, stitchedY - adjustY],
        [last.x - adjustX, last.y - adjustY],
      ];
      flag = 1;
    } else if (command === CMD.COLOR_CHANGE) {
      colorCode = colorCodeFor(threadOrFiller(pattern, colorIndex));
      colorIndex++;
      continue;
    } else if (command === CMD.STITCH) {
      points = block.map((s) => {
        stitchedX = s.x;
        stitchedY = s.y;
        return [s.x - adjustX, s.y - adjustY] as [number, number];
      });
      flag = 0;
    } else {
      continue;
    }
    yield { points, colorCode, flag };
  }
}

function writeSewSegHeader(
  w: ByteWriter,
  width: number,
  height: number,
): number {
  for (let i = 0; i < 8; i++) w.u16le(0);
  const transX = 350 + HOOP_WIDTH / 2 - width / 2;
  const transY = 100 + height + HOOP_HEIGHT / 2 - height / 2;
  w.f32le(1);
  w.f32le(0);
  w.f32le(0);
  w.f32le(1);
  w.f32le(transX);
  w.f32le(transY);

  w.u16le(1);
  w.u16le(0);
  w.u16le(0);
  w.u16le(Math.trunc(width));
  w.u16le(Math.trunc(height));
  w.raw(new Uint8Array(8));
  const placeholder = w.length;
  w.u16le(0); // section count, patched once the segments are written
  return placeholder;
}

function writeSegments(
  w: ByteWriter,
  pattern: Pattern,
  adjustX: number,
  adjustY: number,
): { sections: number; colorLog: [number, number][] } {
  let section = 0;
  const colorLog: [number, number][] = [];
  let previousColorCode = -1;
  let previousFlag = -1;

  for (const seg of segmentBlocks(pattern, adjustX, adjustY)) {
    if (previousFlag !== -1) w.u16le(0x8003); // section end marker
    if (previousColorCode !== seg.colorCode) {
      colorLog.push([section, seg.colorCode]);
      previousColorCode = seg.colorCode;
    }
    previousFlag = seg.flag;

    w.u16le(seg.flag);
    w.u16le(seg.colorCode);
    w.u16le(seg.points.length);
    for (const [x, y] of seg.points) {
      w.u16le(Math.trunc(x));
      w.u16le(Math.trunc(y));
    }
    section++;
  }

  w.u16le(colorLog.length);
  for (const [index, code] of colorLog) {
    w.u16le(index);
    w.u16le(code);
  }
  return { sections: section, colorLog };
}

/** CEmbOne / CSewSeg / CEmbOne trailer, with the PEC offset left unpatched. */
function writeDesignBlocks(w: ByteWriter, pattern: Pattern, b: ReturnType<typeof boundsOf>): void {
  if (pattern.stitches.length === 0) return;

  const width = b.maxX - b.minX;
  const height = b.maxY - b.minY;

  writeString16(w, EMB_ONE);
  const placeholder = writeSewSegHeader(w, width, height);
  w.u16le(0xffff);
  w.u16le(0x0000);

  writeString16(w, EMB_SEG);
  // pyembroidery shifts X by the bounding box minimum and Y by its maximum, so
  // the segment space runs [0,width] x [-height,0].
  const { sections } = writeSegments(w, pattern, b.minX, b.maxY);

  w.patchU16le(placeholder, sections);

  w.u16le(0x0000);
  w.u16le(0x0000);
}

export function writePes(pattern: Pattern): Uint8Array {
  const estimated =
    64 + pattern.stitches.length * 8 + 228 * (countColorChanges(pattern.stitches) + 4);
  const w = new ByteWriter(estimated);
  const b = boundsOf(pattern.stitches);

  w.text(PES_V1_SIGNATURE);
  const pecOffsetPlaceholder = w.length;
  w.u32le(0);
  w.u16le(1); // scale to fit
  w.u16le(1); // hoop definition
  w.u16le(pattern.stitches.length === 0 ? 0 : 1); // distinct block objects

  if (pattern.stitches.length === 0) {
    w.u16le(0x0000);
    w.u16le(0x0000);
  } else {
    w.u16le(0xffff);
    w.u16le(0x0000);
    writeDesignBlocks(w, pattern, b);
  }

  w.patchU32le(pecOffsetPlaceholder, w.length);
  writePecBody(w, pattern);
  return w.bytes();
}
