import { readDst } from './dstread';
import type { FormatId } from './index';
import type { Pattern } from '../types';

/**
 * Import an embroidery file for viewing.
 *
 * DST is the interchange format every machine reads, and it is also what Wilcom
 * hands out when a customer asks for "the file" — so it is the one worth reading
 * first. The other writers here (PES/JEF/EXP/VP3/XXX) have readers that are
 * considerably more involved; until then we say so plainly instead of failing
 * with a parser error.
 */
export type ImportId = 'dst';

export const IMPORTABLE: readonly { id: ImportId; label: string; extensions: readonly string[] }[] = [
  { id: 'dst', label: 'Tajima DST', extensions: ['.dst'] },
];

export function importExtensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot < 0 ? '' : fileName.slice(dot).toLowerCase();
}

export function canImport(fileName: string): boolean {
  const ext = importExtensionOf(fileName);
  return IMPORTABLE.some((entry) => entry.extensions.includes(ext));
}

export interface ImportResult {
  pattern: Pattern;
  format: ImportId;
  truncated: boolean;
}

export function importPattern(bytes: Uint8Array, fileName: string): ImportResult {
  const ext = importExtensionOf(fileName);
  if (ext === '.dst') {
    const result = readDst(bytes, fileName.replace(/\.dst$/i, ''));
    return { pattern: result.pattern, format: 'dst', truncated: result.truncated };
  }
  throw new Error(`暂时只能导入 DST（收到 ${ext || '无扩展名'}）`);
}

/** Scale an imported pattern in place-free fashion; commands and threads stay. */
export function scalePattern(pattern: Pattern, factor: number): Pattern {
  if (!Number.isFinite(factor) || Math.abs(factor - 1) < 1e-9) return pattern;
  return {
    ...pattern,
    stitches: pattern.stitches.map((stitch) => ({
      ...stitch,
      x: Math.round(stitch.x * factor),
      y: Math.round(stitch.y * factor),
    })),
  };
}

export type { FormatId };
