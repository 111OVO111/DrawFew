import { describe, expect, it } from 'vitest';
import { CMD, type Pattern, type Stitch } from '../types';
import { readDst } from './dstread';
import { canImport, importPattern, scalePattern } from './import';
import { writeDst } from './dst';

/** A small design with a jump, a colour change and a stop, to round-trip. */
function sample(): Pattern {
  const stitches: Stitch[] = [
    { x: 0, y: 0, command: CMD.STITCH },
    { x: 40, y: 0, command: CMD.STITCH },
    { x: 40, y: 30, command: CMD.STITCH },
    { x: 200, y: 30, command: CMD.JUMP },
    { x: 200, y: 30, command: CMD.COLOR_CHANGE },
    { x: 200, y: 30, command: CMD.STITCH },
    { x: 240, y: 30, command: CMD.STITCH },
    { x: 240, y: 30, command: CMD.END },
  ];
  return {
    name: 'sample',
    stitches,
    threads: [
      { index: 1, rgb: [200, 40, 40], name: 'Red' },
      { index: 2, rgb: [40, 60, 200], name: 'Blue' },
    ],
  };
}

describe('readDst', () => {
  it('reads back what the writer wrote', () => {
    const written = writeDst(sample());
    const { pattern } = readDst(written, 'sample');
    // Only sewing moves are compared: a 160 EU jump cannot be one DST record, so
    // the writer splits it and the reader legitimately returns two jumps.
    const sewn = pattern.stitches.filter((s) => s.command === CMD.STITCH).map((s) => [s.x, s.y]);
    expect(sewn).toEqual([
      [0, 0],
      [40, 0],
      [40, 30],
      [200, 30],
      [240, 30],
    ]);
    // The design carried one colour change, so two thread colours come back.
    expect(pattern.threads).toHaveLength(2);
    expect(pattern.stitches.filter((s) => s.command === CMD.COLOR_CHANGE)).toHaveLength(1);
    expect(pattern.stitches[pattern.stitches.length - 1]!.command).toBe(CMD.END);
  });

  it('keeps Y pointing up, not down', () => {
    const written = writeDst(sample());
    const { pattern } = readDst(written);
    const top = Math.max(...pattern.stitches.map((s) => s.y));
    expect(top).toBe(30);
  });

  it('uses the LA: header line for the design name', () => {
    const { pattern } = readDst(writeDst(sample()));
    expect(pattern.name).toBe('sample');
  });

  it('rejects files that are only a header', () => {
    expect(() => readDst(new Uint8Array(512))).toThrow();
  });

  it('flags a stream with no end record as truncated', () => {
    const whole = writeDst(sample());
    // Cut the last record (the end marker) but keep the stream non-empty.
    const cut = whole.slice(0, whole.length - 3);
    expect(readDst(cut).truncated).toBe(true);
  });
});

describe('importPattern', () => {
  it('dispatches on the extension', () => {
    expect(canImport('Design2.DST')).toBe(true);
    expect(canImport('photo.png')).toBe(false);
    const result = importPattern(writeDst(sample()), 'Design2.DST');
    expect(result.format).toBe('dst');
    expect(result.pattern.stitches.length).toBeGreaterThan(0);
  });

  it('says which formats it can read', () => {
    expect(() => importPattern(new Uint8Array(10), 'x.pes')).toThrow(/DST/);
  });
});

describe('scalePattern', () => {
  it('scales positions but keeps commands, threads and count', () => {
    const source = sample();
    const scaled = scalePattern(source, 0.25);
    expect(scaled.stitches).toHaveLength(source.stitches.length);
    expect(scaled.stitches[1]!.x).toBe(10);
    expect(scaled.stitches[2]!.y).toBe(8);
    expect(scaled.stitches[3]!.command).toBe(CMD.JUMP);
    expect(scaled.threads).toEqual(source.threads);
    expect(scaled.stitches[0]!.command).toBe(CMD.STITCH);
  });
});
