import { describe, expect, it } from 'vitest';
import { CMD, type Pattern, type Stitch } from '../core/types';
import { countByThread, sewingMinutes, sheetStats } from './sheet';

function pattern(): Pattern {
  const stitches: Stitch[] = [
    { x: 0, y: 0, command: CMD.STITCH },
    { x: 100, y: 0, command: CMD.STITCH }, // 10 mm
    { x: 100, y: 100, command: CMD.JUMP }, // 10 mm
    { x: 300, y: 100, command: CMD.JUMP }, // 20 mm
    { x: 300, y: 100, command: CMD.TRIM },
    { x: 300, y: 0, command: CMD.STITCH },
    { x: 0, y: 0, command: CMD.COLOR_CHANGE },
    { x: 0, y: 50, command: CMD.STITCH },
    { x: 50, y: 50, command: CMD.STITCH }, // 5 mm
    { x: 50, y: 50, command: CMD.STOP },
    { x: 50, y: 60, command: CMD.STITCH },
    { x: 0, y: 0, command: CMD.END },
  ];
  return {
    name: 'test',
    stitches,
    threads: [
      { index: 0, rgb: [200, 30, 40], name: 'Color 1' },
      { index: 1, rgb: [40, 90, 200], name: 'Color 2' },
    ],
  };
}

describe('sheetStats', () => {
  it('counts stitches per thread', () => {
    const stats = sheetStats(pattern(), { name: 'test', recipe: '智能默认' });
    expect(stats.stitches).toBe(6);
    expect(stats.threads.map((row) => row.stitches)).toEqual([3, 3]);
  });

  it('reports size, colour changes, trims, stops and jumps', () => {
    const stats = sheetStats(pattern(), { name: 'test', recipe: '智能默认' });
    expect(stats.widthMm).toBeCloseTo(30, 1);
    expect(stats.heightMm).toBeCloseTo(10, 1);
    expect(stats.colors).toBe(2);
    expect(stats.colorChanges).toBe(1);
    expect(stats.trims).toBe(1);
    expect(stats.stops).toBe(1);
    expect(stats.jumps).toBe(2);
  });

  it('charges travel only for hops, not stitch lengths', () => {
    // Two jumps: 10 mm up and 20 mm right. Stitch lengths (10 mm and 5 mm) are
    // sewn, not travelled, so they must not be added here.
    expect(sheetStats(pattern(), { name: 'test', recipe: 'x' }).travelMm).toBeCloseTo(30, 0);
  });

  it('says which thread is picked up how many times', () => {
    const stats = sheetStats(pattern(), { name: 'test', recipe: 'x' });
    expect(stats.threads.map((row) => row.changes)).toEqual([1, 1]);
  });

  it('estimates a time from stitches, changes and stops', () => {
    const slow = sheetStats(pattern(), { name: 'test', recipe: 'x', spm: 400 });
    const fast = sheetStats(pattern(), { name: 'test', recipe: 'x', spm: 1000 });
    expect(fast.estMinutes).toBeGreaterThan(0);
    expect(slow.estMinutes).toBeGreaterThan(fast.estMinutes);
  });

  it('prices a thread change and a trim at 15 s, a stop at 30 s', () => {
    // 850 stitches at 850 spm = 1 min; 2 changes + 1 trim = 45 s; 1 stop = 30 s.
    expect(sewingMinutes(850, 2, 1, 1)).toBeCloseTo(2.25, 5);
    expect(sewingMinutes(0, 0, 0, 0)).toBe(0);
  });
});

describe('countByThread', () => {
  it('counts stitches only', () => {
    expect(countByThread(pattern().stitches)).toEqual([3, 3]);
  });
});
