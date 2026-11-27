import { CMD, type Pattern, type Stitch, type ThreadColor } from '../types';
import { writeDst } from './dst';
import { writeDsb } from './dsb';
import { writeExp } from './exp';
import { writeJef } from './jef';
import { writePec } from './pec';
import { writePes } from './pes';
import { writeVp3 } from './vp3';
import { writeXxx } from './xxx';

export type FormatId = 'pes' | 'jef' | 'dst' | 'dsb' | 'pec' | 'exp' | 'vp3' | 'xxx';

export interface FormatInfo {
  id: FormatId;
  label: string;
  extension: string;
  /** Formats that keep thread colours. */
  colorAware: boolean;
  description: string;
}

export const FORMATS: readonly FormatInfo[] = [
  {
    id: 'pes',
    label: 'Brother PES',
    extension: 'pes',
    colorAware: true,
    description: 'Most widely accepted home-machine format, keeps colours.',
  },
  {
    id: 'jef',
    label: 'Janome JEF',
    extension: 'jef',
    colorAware: true,
    description: 'Janome machines; colours snap to the Janome thread chart.',
  },
  {
    id: 'dst',
    label: 'Tajima DST',
    extension: 'dst',
    colorAware: false,
    description: 'Industry standard; colour changes only, no colour data.',
  },
  {
    id: 'dsb',
    label: 'Barudan DSB',
    extension: 'dsb',
    colorAware: true,
    description: 'Barudan machines; compact records with needle selection.',
  },
  {
    id: 'pec',
    label: 'Brother PEC',
    extension: 'pec',
    colorAware: true,
    description: 'The stitch payload of a PES, sometimes used on its own.',
  },
  {
    id: 'exp',
    label: 'Melco EXP',
    extension: 'exp',
    colorAware: false,
    description: 'Compact Melco/Bernina format; stitches only, colours come from the design.',
  },
  {
    id: 'vp3',
    label: 'Husqvarna VP3',
    extension: 'vp3',
    colorAware: true,
    description: 'Viking/Pfaff machines; keeps colours, but travel is written as trim + move.',
  },
  {
    id: 'xxx',
    label: 'Singer XXX',
    extension: 'xxx',
    colorAware: true,
    description: 'Singer machines; keeps a small colour table and hoop size.',
  },
];

export const FORMAT_IDS: readonly FormatId[] = FORMATS.map((f) => f.id);

export function getFormatInfo(id: FormatId): FormatInfo {
  const info = FORMATS.find((f) => f.id === id);
  if (!info) throw new Error(`Unknown format: ${id}`);
  return info;
}

/**
 * Formats that cannot express a stop that is *not* a colour change.
 *
 * DSB has a real stop record. DST has none either, but its colour-change record
 * IS a stop as far as the machine is concerned, so a bare stop survives there
 * without the needle being re-threaded.
 *
 * JEF, PES and PEC only understand colour changes, so an appliqué pause has to
 * be written as a change to the *same* colour, and the thread list needs a
 * duplicate entry so every colour block still points at the right thread.
 * Without this the stop is silently dropped and the colour blocks shift by one:
 * `pec.ts` treats STOP as a block boundary while writing nothing for it, and
 * `pes.ts` skips STOP entirely.
 *
 * EXP only has the colour-change record, XXX folds stop and colour change into
 * the same 7F 08 record, and VP3 skips STOP altogether, so all three need the
 * same promotion. DSB keeps a real stop and DST's colour-change record already
 * stops the machine, which is why those two are not in this set.
 */
const NO_NATIVE_STOP = new Set<FormatId>(['jef', 'pes', 'pec', 'exp', 'vp3', 'xxx']);

export function promoteStops(pattern: Pattern): Pattern {
  const hasStop = pattern.stitches.some((s) => s.command === CMD.STOP);
  if (!hasStop || pattern.threads.length === 0) return pattern;

  const threads: ThreadColor[] = [];
  const stitches: Stitch[] = [];
  let source = 0;

  const claim = (thread: ThreadColor): ThreadColor => {
    const copy: ThreadColor = {
      index: threads.length + 1,
      rgb: thread.rgb,
      name: thread.name,
      catalog: thread.catalog,
      brand: thread.brand,
    };
    threads.push(copy);
    return copy;
  };

  claim(pattern.threads[0]!);

  for (const stitch of pattern.stitches) {
    if (stitch.command === CMD.STOP) {
      const current = threads[threads.length - 1]!;
      claim(current);
      stitches.push({ ...stitch, command: CMD.COLOR_CHANGE });
      continue;
    }

    if (stitch.command === CMD.COLOR_CHANGE) {
      source += 1;
      claim(pattern.threads[source] ?? threads[threads.length - 1]!);
    }
    stitches.push(stitch);
  }

  return { ...pattern, stitches, threads };
}

/** Serialise a pattern in machine space (+Y up, 0.1 mm). */
export function encodePattern(pattern: Pattern, format: FormatId): Uint8Array {
  const prepared = NO_NATIVE_STOP.has(format) ? promoteStops(pattern) : pattern;
  switch (format) {
    case 'pes':
      return writePes(prepared);
    case 'jef':
      return writeJef(prepared);
    case 'dst':
      return writeDst(prepared);
    case 'dsb':
      return writeDsb(prepared);
    case 'pec':
      return writePec(prepared);
    case 'exp':
      return writeExp(prepared);
    case 'vp3':
      return writeVp3(prepared);
    case 'xxx':
      return writeXxx(prepared);
    default: {
      const unreachable: never = format;
      throw new Error(`Unknown format: ${String(unreachable)}`);
    }
  }
}

export function suggestFileName(name: string, format: FormatId): string {
  const base = (name || 'design')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .trim()
    .slice(0, 40) || 'design';
  return `${base}.${getFormatInfo(format).extension}`;
}

export { writeDst, writeJef, writeDsb, writePec, writePes, writeExp, writeVp3, writeXxx };
