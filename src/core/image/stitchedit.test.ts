import { describe, expect, it } from 'vitest';
import { CMD, type Cmd, type Pattern } from '../types';
import {
  MAX_NUDGE_EU,
  deleteStitch,
  dropTinyStitches,
  insertCommand,
  insertStitchAfter,
  moveStitch,
  nearestStitch,
  placeStitch,
} from './stitchedit';

function pattern(stitches: { x: number; y: number; command: Cmd }[]): Pattern {
  return { name: 'edit', stitches, threads: [{ index: 1, rgb: [200, 40, 40], name: 'Red' }] };
}

function sample(): Pattern {
  return pattern([
    { x: 0, y: 0, command: CMD.STITCH },
    { x: 10, y: 0, command: CMD.STITCH },
    { x: 20, y: 0, command: CMD.STITCH },
    { x: 30, y: 0, command: CMD.STITCH },
    { x: 30, y: 0, command: CMD.END },
  ]);
}

describe('deleteStitch', () => {
  it('removes the stitch and leaves the rest in order', () => {
    const next = deleteStitch(sample(), 1);
    expect(next.stitches.map((s) => s.x)).toEqual([0, 20, 30, 30]);
  });

  it('refuses to remove the END record', () => {
    const source = sample();
    expect(deleteStitch(source, 4)).toBe(source);
  });

  it('ignores an out of range index', () => {
    const source = sample();
    expect(deleteStitch(source, 99)).toBe(source);
  });
});

describe('insertCommand', () => {
  it('puts a trim where the needle already is', () => {
    const next = insertCommand(sample(), 2, CMD.TRIM);
    expect(next.stitches[2]).toEqual({ x: 10, y: 0, command: CMD.TRIM });
    expect(next.stitches).toHaveLength(6);
  });

  it('puts a stop before a colour change the same way', () => {
    const next = insertCommand(sample(), 0, CMD.STOP);
    expect(next.stitches[0]).toEqual({ x: 0, y: 0, command: CMD.STOP });
  });

  it('does not invent other commands', () => {
    const source = sample();
    expect(insertCommand(source, 1, CMD.STITCH)).toBe(source);
  });

  it('will not insert past the END record', () => {
    const source = sample();
    expect(insertCommand(source, 4, CMD.TRIM)).toBe(source);
  });
});

describe('moveStitch', () => {
  it('moves exactly one stitch', () => {
    const next = moveStitch(sample(), 2, 5, -5);
    expect(next.stitches[2]).toEqual({ x: 25, y: -5, command: CMD.STITCH });
    expect(next.stitches[1]).toEqual({ x: 10, y: 0, command: CMD.STITCH });
  });

  it('clamps a slip so the stitch cannot fly across the hoop', () => {
    const next = moveStitch(sample(), 2, 10_000, 0);
    expect(next.stitches[2]!.x).toBe(20 + MAX_NUDGE_EU);
  });
});

describe('dropTinyStitches', () => {
  it('drops stitches shorter than the threshold but keeps run ends', () => {
    const source = pattern([
      { x: 0, y: 0, command: CMD.STITCH },
      { x: 1, y: 0, command: CMD.STITCH }, // 1 EU, tiny
      { x: 2, y: 0, command: CMD.STITCH }, // 1 EU, tiny
      { x: 30, y: 0, command: CMD.STITCH },
      { x: 30, y: 0, command: CMD.END },
    ]);
    const next = dropTinyStitches(source, 3);
    expect(next.stitches.map((s) => s.x)).toEqual([0, 30, 30]);
  });

  it('leaves a run alone when nothing is tiny', () => {
    const source = sample();
    expect(dropTinyStitches(source, 3).stitches).toHaveLength(5);
  });
});

describe('nearestStitch', () => {
  it('finds the closest stitch inside the tolerance', () => {
    expect(nearestStitch(sample(), 21, 1, 5)).toBe(2);
  });

  it('returns null when everything is too far', () => {
    expect(nearestStitch(sample(), 200, 200, 5)).toBeNull();
  });
});

describe('placeStitch', () => {
  it('moves a stitch to an absolute position', () => {
    const next = placeStitch(sample(), 1, 14, 6);
    expect(next.stitches[1]).toMatchObject({ x: 14, y: 6 });
  });

  it('clamps the move to the allowed radius', () => {
    // The stitch sits at x=10, so a 30 EU cap lands it at 40 (and y at 30).
    const next = placeStitch(sample(), 1, 400, 400, 30);
    expect(next.stitches[1]).toMatchObject({ x: 40, y: 30 });
  });

  it('leaves the list alone when the target is the current position', () => {
    const source = sample();
    expect(placeStitch(source, 1, 10, 0)).toBe(source);
  });
});

describe('insertStitchAfter', () => {
  it('inserts a stitch half way to the next one', () => {
    const next = insertStitchAfter(sample(), 1);
    expect(next.stitches.map((s) => s.x)).toEqual([0, 10, 15, 20, 30, 30]);
    expect(next.stitches[2]!.command).toBe(CMD.STITCH);
  });

  it('nudges forward when the stitch is the last before END', () => {
    const next = insertStitchAfter(sample(), 3);
    expect(next.stitches[4]).toMatchObject({ x: 31, y: 0 });
  });

  it('refuses to insert after END', () => {
    const source = sample();
    expect(insertStitchAfter(source, 4)).toBe(source);
  });
});

