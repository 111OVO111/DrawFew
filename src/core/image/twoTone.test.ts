import { describe, expect, it } from 'vitest';
import type { DesignBlock } from './design';
import { DEFAULT_OPTIONS } from './pipeline';
import { twoToneGradientBlocks } from './twoTone';
import type { Pt } from './trace';

function rect(x0: number, y0: number, x1: number, y1: number, id: string, color: [number, number, number]): DesignBlock {
  const contour: Pt[] = [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
  return { id, color, kind: 'fill', paths: [], area: (x1 - x0) * (y1 - y0), top: y0, left: x0, contour: [contour] };
}

const RED: [number, number, number] = [200, 40, 40];
const BLUE: [number, number, number] = [40, 70, 200];

function options(style: 'parallel' | 'fan' = 'parallel') {
  return {
    bands: 4,
    style,
    pipeline: { ...DEFAULT_OPTIONS, designWidthMm: 20 },
  };
}

describe('twoToneGradientBlocks', () => {
  it('joins two adjacent blocks and rebuilds four bands between their colours', () => {
    const result = twoToneGradientBlocks(rect(0, 0, 100, 60, 'a', RED), rect(100, 0, 200, 60, 'b', BLUE), options());
    expect('blocks' in result).toBe(true);
    if (!('blocks' in result)) return;
    expect(result.blocks).toHaveLength(4);
    expect(result.blocks.every((block) => block.kind === 'gradient')).toBe(true);
    expect(result.blocks.every((block) => block.paths.length > 0)).toBe(true);
    // The ramp runs from the red end (near x=0) to the blue end (near x=200).
    const sorted = [...result.blocks].sort((p, q) => p.left - q.left);
    const first = sorted[0]!.color;
    const last = sorted[sorted.length - 1]!.color;
    expect(first[0]).toBeGreaterThan(first[2]);
    expect(last[2]).toBeGreaterThan(last[0]);
    for (const block of result.blocks) {
      for (const path of block.paths) {
        for (const point of path) {
          expect(point.x).toBeGreaterThanOrEqual(-1);
          expect(point.x).toBeLessThanOrEqual(201);
        }
      }
    }
  });

  it('cuts straight bands from the stitch paths, not the smoothed contour', () => {
    const rows = (x0: number, y0: number, x1: number, y1: number): Pt[][] => {
      const out: Pt[][] = [];
      for (let y = y0 + 2; y < y1 - 1; y += 4) {
        out.push([
          { x: x0 + 1, y },
          { x: x1 - 1, y },
        ]);
      }
      return out;
    };
    const a = rect(0, 0, 100, 60, 'a', RED);
    const b = rect(100, 0, 200, 60, 'b', BLUE);
    a.paths = rows(0, 0, 100, 60);
    b.paths = rows(100, 0, 200, 60);
    const result = twoToneGradientBlocks(a, b, options());
    expect('blocks' in result).toBe(true);
    if (!('blocks' in result)) return;
    // Four vertical quarters: no band may bulge into its neighbour's half.
    const sorted = [...result.blocks].sort((p, q) => p.left - q.left);
    sorted.forEach((block, index) => {
      const xs = block.paths.flat().map((point) => point.x);
      expect(Math.min(...xs)).toBeGreaterThanOrEqual(index * 50 - 6);
      expect(Math.max(...xs)).toBeLessThanOrEqual((index + 1) * 50 + 6);
    });
  });

  it('zigzags the seam so the two colours interlock', () => {
    const straight = twoToneGradientBlocks(rect(0, 0, 100, 60, 'a', RED), rect(100, 0, 200, 60, 'b', BLUE), { ...options(), edge: 'straight' });
    const zigzag = twoToneGradientBlocks(rect(0, 0, 100, 60, 'a', RED), rect(100, 0, 200, 60, 'b', BLUE), { ...options(), edge: 'zigzag' });
    expect('blocks' in straight && 'blocks' in zigzag).toBe(true);
    if (!('blocks' in straight) || !('blocks' in zigzag)) return;
    expect(zigzag.blocks.length).toBe(straight.blocks.length);
    expect(JSON.stringify(zigzag.blocks.map((b) => b.paths))).not.toBe(JSON.stringify(straight.blocks.map((b) => b.paths)));
    for (const block of zigzag.blocks) expect(block.paths.length).toBeGreaterThan(0);
  });

  it('keeps one stitch direction, along the colour axis', () => {
    const a = rect(0, 0, 100, 60, 'a', RED);
    const b = rect(100, 0, 200, 60, 'b', BLUE);
    const rows = (x0: number, x1: number): Pt[][] => {
      const out: Pt[][] = [];
      for (let y = 2; y < 59; y += 4) out.push([{ x: x0 + 1, y }, { x: x1 - 1, y }]);
      return out;
    };
    a.paths = rows(0, 100);
    b.paths = rows(100, 200);
    const result = twoToneGradientBlocks(a, b, options());
    expect('blocks' in result).toBe(true);
    if (!('blocks' in result)) return;
    // Horizontal A→B ramp: the fills must run left/right, along the ramp.
    let dx = 0;
    let dy = 0;
    for (const block of result.blocks) {
      for (const path of block.paths) {
        for (let i = 1; i < path.length; i++) {
          dx += Math.abs(path[i]!.x - path[i - 1]!.x);
          dy += Math.abs(path[i]!.y - path[i - 1]!.y);
        }
      }
    }
    expect(dx).toBeGreaterThan(dy * 4);
  });

  it('mixes the two original threads instead of blending them', () => {
    const a = rect(0, 0, 100, 60, 'a', RED);
    const b = rect(100, 0, 200, 60, 'b', BLUE);
    a.paths = [
      [{ x: 2, y: 30 }, { x: 98, y: 30 }],
      [{ x: 2, y: 50 }, { x: 98, y: 50 }],
    ];
    b.paths = [
      [{ x: 102, y: 30 }, { x: 198, y: 30 }],
      [{ x: 102, y: 50 }, { x: 198, y: 50 }],
    ];
    const result = twoToneGradientBlocks(a, b, {
      ...options(),
      mode: 'mix',
      transition: 0.5,
      ratio: '1:1',
    });
    expect('blocks' in result).toBe(true);
    if (!('blocks' in result)) return;
    // Only the two source threads appear; no invented in-between colour.
    const colours = new Set(result.blocks.map((block) => block.color.join(',')));
    expect(colours).toEqual(new Set([RED.join(','), BLUE.join(',')]));
    // The strips alternate, so both threads are present in the seam.
    expect(result.blocks.length).toBeGreaterThan(4);
  });

  it('leaves solid end strips only when the transition is narrow', () => {
    const count = (transition: number) => {
      const result = twoToneGradientBlocks(rect(0, 0, 100, 60, 'a', RED), rect(100, 0, 200, 60, 'b', BLUE), {
        ...options(),
        mode: 'mix',
        transition,
        ratio: '1:1',
      });
      return 'blocks' in result ? result.blocks.length : 0;
    };
    // A full-width mix uses the alternating strips only; a narrow one adds a
    // solid A strip and a solid B strip at the two ends.
    expect(count(0.4)).toBeGreaterThan(count(1));
  });

  it('keeps a seam-only transition to a few wide strips', () => {
    const result = twoToneGradientBlocks(rect(0, 0, 500, 300, 'a', RED), rect(500, 0, 1000, 300, 'b', BLUE), {
      ...options(),
      mode: 'mix',
      transition: 0.05,
      ratio: '1:1',
    });
    expect('blocks' in result).toBe(true);
    if (!('blocks' in result)) return;
    const sorted = [...result.blocks].sort((p, q) => p.left - q.left);
    // The ends stay pure; only a narrow band in the middle alternates.
    expect(sorted.length).toBeGreaterThanOrEqual(3);
    expect(sorted.length).toBeLessThanOrEqual(6);
    expect(sorted[0]!.color).toEqual(RED);
    expect(sorted[sorted.length - 1]!.color).toEqual(BLUE);
  });

  it('follows a curved seam instead of straightening it', () => {
    const wavy = (y: number) => 50 + 18 * Math.sin(y / 18);
    const rows = (side: 'a' | 'b'): Pt[][] => {
      const out: Pt[][] = [];
      for (let y = 2; y < 120; y += 4) {
        const edge = wavy(y);
        out.push(side === 'a' ? [{ x: 1, y }, { x: edge, y }] : [{ x: edge, y }, { x: 159, y }]);
      }
      return out;
    };
    const a = rect(0, 0, 70, 120, 'a', RED);
    const b = rect(70, 0, 160, 120, 'b', BLUE);
    a.paths = rows('a');
    b.paths = rows('b');
    const result = twoToneGradientBlocks(a, b, { ...options(), mode: 'mix', transition: 0.5 });
    expect('blocks' in result).toBe(true);
    if (!('blocks' in result)) return;
    const middle = [...result.blocks].sort((p, q) => p.left - q.left)[Math.floor(result.blocks.length / 2)]!;
    const xs = middle.paths.flat().map((point) => point.x);
    // A projection onto the centroid axis would give one constant x per band;
    // seam-parallel strips must keep the wave (at least 2 mm peak-to-peak).
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(6);
  });

  it('refuses blocks that do not touch', () => {
    const result = twoToneGradientBlocks(rect(0, 0, 100, 60, 'a', RED), rect(130, 0, 230, 60, 'b', BLUE), options());
    expect('failure' in result && result.failure).toBe('not-adjacent');
  });

  it('refuses two blocks of the same colour', () => {
    const result = twoToneGradientBlocks(rect(0, 0, 100, 60, 'a', RED), rect(100, 0, 200, 60, 'b', RED), options());
    expect('failure' in result && result.failure).toBe('same-colour');
  });

  it('rotates band angles in fan style', () => {
    const parallel = twoToneGradientBlocks(rect(0, 0, 100, 60, 'a', RED), rect(100, 0, 200, 60, 'b', BLUE), options('parallel'));
    const fan = twoToneGradientBlocks(rect(0, 0, 100, 60, 'a', RED), rect(100, 0, 200, 60, 'b', BLUE), options('fan'));
    expect('blocks' in parallel && 'blocks' in fan).toBe(true);
    if (!('blocks' in parallel) || !('blocks' in fan)) return;
    // Same band count, but the fills run at different angles, so not identical.
    expect(parallel.blocks.length).toBe(fan.blocks.length);
    expect(JSON.stringify(parallel.blocks.map((b) => b.paths))).not.toBe(JSON.stringify(fan.blocks.map((b) => b.paths)));
  });
});
