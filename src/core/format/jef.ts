import { ByteWriter } from './bytes';
import { JEF_THREADS } from '../threads/jefThreads';
import { findNearestColorIndex } from './threadMatch';
import {
  boundsOf,
  CMD,
  type Pattern,
  type Stitch,
  type ThreadColor,
} from '../types';

/**
 * Janome JEF (.jef).
 *
 * Little-endian header, then a very simple stitch stream: most stitches are two
 * signed bytes, and anything else is introduced by 0x80 followed by a control
 * byte. JEF carries a fixed Janome thread chart, so colours are indices into
 * that chart rather than RGB values.
 */

export const JEF_MAX_STEP = 127;
const DEFAULT_TRIM_AT = 3;

export const JEF_HOOP = {
  HOOP_110X110: 0,
  HOOP_50X50: 1,
  HOOP_140X200: 2,
  HOOP_126X110: 3,
  HOOP_200X200: 4,
} as const;

function hoopSizeFor(width: number, height: number): number {
  if (width < 500 && height < 500) return JEF_HOOP.HOOP_50X50;
  if (width < 1260 && height < 1100) return JEF_HOOP.HOOP_126X110;
  if (width < 1400 && height < 2000) return JEF_HOOP.HOOP_140X200;
  if (width < 2000 && height < 2000) return JEF_HOOP.HOOP_200X200;
  return JEF_HOOP.HOOP_110X110;
}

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
 * Resolve the design's threads to Janome chart indices, guaranteeing that two
 * distinct design colours never pick the same machine colour.
 */
function buildPalette(threads: readonly ThreadColor[]): number[] {
  const chart: (ThreadColor | null)[] = JEF_THREADS.slice();
  const palette: number[] = [];
  let lastIndex = -1;
  let lastThread: ThreadColor | undefined;
  for (const thread of threads) {
    let index = findNearestColorIndex(thread, chart);
    if (index === lastIndex && lastThread !== thread) {
      // Two different design threads mapped to one machine colour: reroute the
      // second one to its next-best match.
      const parked = chart[index]!;
      chart[index] = null;
      const alternative = findNearestColorIndex(thread, chart);
      chart[index] = parked;
      if (alternative >= 0) index = alternative;
    }
    palette.push(index);
    lastIndex = index;
    lastThread = thread;
  }
  return palette;
}

export interface JefOptions {
  /** Emit explicit trim commands (three 0x8002 0000 pulses). */
  trims?: boolean;
  date?: Date;
}

export function writeJef(pattern: Pattern, options: JefOptions = {}): Uint8Array {
  const stitches = limitSteps(pattern.stitches, JEF_MAX_STEP);
  const bounds = boundsOf(stitches);
  const palette = buildPalette(pattern.threads);
  const colorCount = pattern.threads.length;
  const w = new ByteWriter(4096 + stitches.length * 4);

  const date = options.date ?? new Date();
  const dateString =
    `${date.getFullYear()}`.padStart(4, '0') +
    `${date.getMonth() + 1}`.padStart(2, '0') +
    `${date.getDate()}`.padStart(2, '0') +
    `${date.getHours()}`.padStart(2, '0') +
    `${date.getMinutes()}`.padStart(2, '0') +
    `${date.getSeconds()}`.padStart(2, '0');

  let pointCount = 1; // the END command
  for (const s of stitches) {
    if (s.command === CMD.STITCH) pointCount += 1;
    else if (s.command === CMD.JUMP) pointCount += 2;
    else if (s.command === CMD.TRIM) {
      if (options.trims) pointCount += 2 * DEFAULT_TRIM_AT;
    } else if (s.command === CMD.COLOR_CHANGE || s.command === CMD.STOP) pointCount += 2;
    else if (s.command === CMD.END) break;
  }

  const designWidth = Math.round(bounds.maxX - bounds.minX);
  const designHeight = Math.round(bounds.maxY - bounds.minY);
  const halfWidth = Math.round(designWidth / 2);
  const halfHeight = Math.round(designHeight / 2);

  w.u32le(0x74 + colorCount * 8);
  w.u32le(0x14);
  w.text(dateString);
  w.u8(0).u8(0);
  w.u32le(colorCount);
  w.u32le(pointCount);
  w.u32le(hoopSizeFor(designWidth, designHeight));
  w.i32le(halfWidth).i32le(halfHeight).i32le(halfWidth).i32le(halfHeight);

  const hoopEdge = (xEdge: number, yEdge: number) => {
    if (Math.min(xEdge, yEdge) >= 0) {
      w.i32le(xEdge).i32le(yEdge).i32le(xEdge).i32le(yEdge);
    } else {
      w.i32le(-1).i32le(-1).i32le(-1).i32le(-1);
    }
  };
  hoopEdge(550 - halfWidth, 550 - halfHeight);
  hoopEdge(250 - halfWidth, 250 - halfHeight);
  hoopEdge(700 - halfWidth, 1000 - halfHeight);
  hoopEdge(700 - halfWidth, 1000 - halfHeight);

  for (const index of palette) w.u32le(index);
  for (let i = 0; i < colorCount; i++) w.u32le(0x0d);

  let px = 0;
  let py = 0;
  for (const s of stitches) {
    const dx = s.x - px;
    const dy = s.y - py;
    px = s.x;
    py = s.y;

    if (s.command === CMD.STITCH) {
      w.u8(dx).u8(-dy);
    } else if (s.command === CMD.COLOR_CHANGE || s.command === CMD.STOP) {
      w.u8(0x80).u8(0x01).u8(dx).u8(-dy);
    } else if (s.command === CMD.TRIM) {
      if (options.trims) {
        for (let i = 0; i < DEFAULT_TRIM_AT; i++) w.u8(0x80).u8(0x02).u8(0).u8(0);
      }
    } else if (s.command === CMD.JUMP) {
      w.u8(0x80).u8(0x02).u8(dx).u8(-dy);
    } else if (s.command === CMD.END) {
      break;
    }
  }
  w.u8(0x80).u8(0x10);
  return w.bytes();
}
