import { CMD, type Pattern, type Stitch, type ThreadColor } from '../types';
import { DST_HEADER_SIZE } from './dst';

/**
 * Reading a Tajima DST back in.
 *
 * A DST is a stream of 3-byte moves and nothing else: no colours, no thread
 * list, no trim records (a trim is a tiny out-and-back zigzag of jump records).
 * So an imported design knows its geometry exactly and its colours not at all —
 * we hand out a neutral palette and let the operator recolour.
 *
 * Every record turns three bit-sets into one signed delta; the Y axis on disk is
 * inverted against the machine's +Y-up convention, which the writer also undoes
 * in the other direction.
 */
const PALETTE: readonly [number, number, number][] = [
  [235, 195, 71],
  [40, 90, 200],
  [214, 45, 60],
  [229, 165, 85],
  [223, 137, 112],
  [217, 150, 130],
  [210, 73, 89],
  [200, 56, 169],
  [40, 170, 90],
  [120, 60, 200],
  [30, 160, 200],
  [160, 160, 160],
];

function nameFromHeader(header: string, fallback: string): string {
  const match = /LA:(.{1,16})/.exec(header);
  const name = match?.[1]?.trim();
  return name && name.length > 0 ? name : fallback;
}

export interface DstReadResult {
  pattern: Pattern;
  /** True when the stream ended without an end record (truncated file). */
  truncated: boolean;
}

export function readDst(bytes: Uint8Array, name = 'imported'): DstReadResult {
  if (bytes.length <= DST_HEADER_SIZE) throw new Error('dst: 文件只有头，没有针迹');

  let header = '';
  // Wilcom writes the LA: name in the Windows code page (GBK on a Chinese
  // machine), not ASCII. Decoding byte-per-char turned 渐变 into ½¥±ä.
  try {
    header = new TextDecoder('gbk').decode(bytes.subarray(0, DST_HEADER_SIZE));
  } catch {
    for (let i = 0; i < DST_HEADER_SIZE; i++) header += String.fromCharCode(bytes[i]!);
  }

  const stitches: Stitch[] = [];
  let x = 0;
  let y = 0;
  let thread = 0;
  let truncated = true;

  for (let i = DST_HEADER_SIZE; i + 2 < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = bytes[i + 1]!;
    const b2 = bytes[i + 2]!;

    if ((b2 & 0xf3) === 0xf3) {
      stitches.push({ x, y, command: CMD.END });
      truncated = false;
      break;
    }
    if ((b2 & 0xc3) === 0xc3) {
      thread++;
      stitches.push({ x, y, command: CMD.COLOR_CHANGE });
      continue;
    }

    let dx = 0;
    let dy = 0;
    if (b0 & 0x01) dx += 1;
    if (b0 & 0x02) dx -= 1;
    if (b0 & 0x04) dx += 9;
    if (b0 & 0x08) dx -= 9;
    if (b1 & 0x01) dx += 3;
    if (b1 & 0x02) dx -= 3;
    if (b1 & 0x04) dx += 27;
    if (b1 & 0x08) dx -= 27;
    if (b2 & 0x04) dx += 81;
    if (b2 & 0x08) dx -= 81;

    if (b0 & 0x80) dy += 1;
    if (b0 & 0x40) dy -= 1;
    if (b0 & 0x20) dy += 9;
    if (b0 & 0x10) dy -= 9;
    if (b1 & 0x80) dy += 3;
    if (b1 & 0x40) dy -= 3;
    if (b1 & 0x20) dy += 27;
    if (b1 & 0x10) dy -= 27;
    if (b2 & 0x20) dy += 81;
    if (b2 & 0x10) dy -= 81;

    x += dx;
    // DST stores Y the same way machine space does: +Y up. Negating here (the
    // usual "Tajima Y is inverted" folklore) put every imported design on its
    // head, so the letter box in a Wilcom file ended up underneath the design.
    y += dy;
    stitches.push({ x, y, command: (b2 & 0x80) !== 0 ? CMD.JUMP : CMD.STITCH });
  }

  if (stitches.length === 0) throw new Error('dst: 没有读到任何针迹');
  if (stitches[stitches.length - 1]!.command !== CMD.END) {
    stitches.push({ x, y, command: CMD.END });
  }

  const threads: ThreadColor[] = [];
  for (let i = 0; i <= thread; i++) {
    threads.push({ index: i + 1, rgb: PALETTE[i % PALETTE.length]!, name: `Colour ${i + 1}` });
  }

  return {
    pattern: { name: nameFromHeader(header, name), stitches, threads },
    truncated,
  };
}
