import { describe, expect, it } from 'vitest';
import { CMD, type Pattern, type Stitch } from '../types';
import type { Lab } from './color';
import { composePattern, type DesignBlock } from './design';
import { generateFill, generateUnderlay, type FillParams } from './fill';
import type { Region } from './mask';
import { preprocessImage } from './preprocess';
import { quantize } from './quantize';
import { absorbSmallComponents } from './region';

/** Axis-aligned rectangle region, fill-ready. */
function rect(w: number, h: number): Region {
  return { colorId: 0, x0: 0, y0: 0, w, h, mask: new Uint8Array(w * h).fill(1), area: w * h };
}

function bitmap(width: number, height: number, paint: (x: number, y: number) => number[]): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 255] = paint(x, y);
      const o = (y * width + x) * 4;
      data[o] = r!;
      data[o + 1] = g!;
      data[o + 2] = b!;
      data[o + 3] = a;
    }
  }
  return data;
}

function stitchesOf(pattern: Pattern): Stitch[] {
  return pattern.stitches.filter((s) => s.command === CMD.STITCH);
}

describe('preprocessImage', () => {
  it('stretches a washed-out photograph to the full range', () => {
    // A photo that sits between 100 and 150 with sensor noise: it reads as fog.
    // The noise matters — auto levels is skipped for flat artwork, and this
    // histogram has to look like a photograph.
    let seed = 7;
    const rnd = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return (seed / 0x7fffffff) * 16 - 8;
    };
    const data = bitmap(60, 60, (x) => {
      const base = 100 + Math.round((x / 59) * 50);
      return [base + rnd(), base + rnd(), base + rnd()];
    });
    const out = preprocessImage({ data, width: 60, height: 60 });
    let min = 255;
    let max = 0;
    for (let i = 0; i < out.data.length; i += 4) {
      min = Math.min(min, out.data[i]!);
      max = Math.max(max, out.data[i]!);
    }
    expect(out.levels).not.toBeNull();
    expect(min).toBeLessThanOrEqual(6);
    // Not 255: the bilateral pass runs after the stretch and pulls the peak down
    // a little. The point is that the fog is gone.
    expect(max).toBeGreaterThanOrEqual(240);
  });

  it('leaves flat artwork on its colours', () => {
    // Three spot colours, as in a logo: no levels, or every swatch would move.
    const data = bitmap(60, 60, (x, y) => {
      if (x < 20) return [240, 220, 180];
      if (x < 40) return [40, 90, 200];
      return y < 30 ? [255, 255, 255] : [20, 20, 20];
    });
    const out = preprocessImage({ data, width: 60, height: 60 });
    expect(out.levels).toBeNull();
  });

  it('leaves a picture that already uses the range alone', () => {
    const data = bitmap(20, 20, (x) => (x < 10 ? [0, 0, 0] : [255, 255, 255]));
    const out = preprocessImage({ data, width: 20, height: 20, }, { smoothPasses: 0 });
    expect(out.levels).toBeNull();
  });

  it('smooths noise but keeps the edge between two colours', () => {
    // Paper texture on both sides of a hard black/white boundary.
    const data = bitmap(20, 20, (x, y) => {
      const base = x < 10 ? 60 : 200;
      const noise = (x + y) % 2 === 0 ? 24 : -24;
      const v = base + noise;
      return [v, v, v];
    });
    const out = preprocessImage({ data, width: 20, height: 20 }, { autoLevel: false, smoothRadius: 1, smoothPasses: 2, smoothRange: 40 });
    const at = (x: number, y: number): number => out.data[(y * 20 + x) * 4]!;
    // Middle of the dark side: the ±24 checker should be mostly averaged away.
    let worst = 0;
    for (let y = 3; y < 17; y++) {
      for (let x = 3; x < 7; x++) worst = Math.max(worst, Math.abs(at(x, y) - 60));
    }
    // Down from the original ±24 by a wide margin, but the filter is bilateral,
    // not a blur: a little of the texture is meant to survive.
    expect(worst).toBeLessThan(16);
    // The boundary itself must stay a boundary, not a ramp.
    expect(at(8, 10)).toBeLessThan(110);
    expect(at(12, 10)).toBeGreaterThan(150);
  });

  it('does not smear the edge of a transparent logo', () => {
    const data = bitmap(20, 20, (x) => (x < 10 ? [30, 30, 30, 0] : [220, 220, 220, 255]));
    const out = preprocessImage({ data, width: 20, height: 20 }, { autoLevel: false, smoothPasses: 2, smoothRange: 60 });
    expect(out.data[3]).toBe(0);
    expect(out.data[(10 * 20 + 10) * 4 + 3]).toBe(255);
  });
});

describe('quantize minColourDelta', () => {
  /** Two greys four ΔE apart plus a red: two threads, not three. */
  function threeBlobs(): Uint8ClampedArray {
    return bitmap(30, 10, (x) => {
      if (x < 10) return [120, 120, 120];
      if (x < 20) return [132, 132, 132];
      return [200, 40, 40];
    });
  }

  it('keeps two nearly identical greys apart when asked to', () => {
    const result = quantize(threeBlobs(), 30, 10, { count: 3, minColourDelta: 0 });
    expect(result.palette.length).toBe(3);
  });

  it('merges them into one thread when the delta allows it', () => {
    const result = quantize(threeBlobs(), 30, 10, { count: 3, minColourDelta: 8 });
    expect(result.palette.length).toBe(2);
  });
});

describe('absorbSmallComponents', () => {
  it('hands a speck to the colour around it instead of deleting it', () => {
    const width = 10;
    const height = 10;
    const indices = new Uint8Array(width * height);
    indices[4 * width + 4] = 1; // one white pixel in a black field
    const paletteLab: Lab[] = [
      [0, 0, 0],
      [90, 0, 0],
    ];
    const absorbed = absorbSmallComponents(indices, width, height, { minArea: 4, paletteLab });
    expect(absorbed).toBeGreaterThan(0);
    expect(indices[4 * width + 4]).toBe(0);
  });

  it('keeps a component that is big enough', () => {
    const width = 10;
    const height = 10;
    const indices = new Uint8Array(width * height);
    for (let y = 2; y < 8; y++) {
      for (let x = 2; x < 8; x++) indices[y * width + x] = 1;
    }
    const paletteLab: Lab[] = [
      [0, 0, 0],
      [90, 0, 0],
    ];
    absorbSmallComponents(indices, width, height, { minArea: 4, paletteLab });
    expect(indices[5 * width + 5]).toBe(1);
  });

  it('never absorbs transparency', () => {
    const width = 8;
    const height = 8;
    const indices = new Uint8Array(width * height); // all palette 0
    indices[3 * width + 3] = 255;
    const paletteLab: Lab[] = [[0, 0, 0]];
    absorbSmallComponents(indices, width, height, { minArea: 4, paletteLab });
    expect(indices[3 * width + 3]).toBe(255);
  });
});

const BASE: FillParams = { rowSpacing: 8, stitchLength: 20, angle: 0, inset: 6 };

describe('pull compensation', () => {
  it('starts the tatami outside the graphic edge instead of inside it', () => {
    const plain = generateFill(rect(200, 120), BASE);
    const pulled = generateFill(rect(200, 120), { ...BASE, pullCompensation: 4 });
    const reach = (paths: { x: number }[][]): number =>
      Math.max(...paths.flat().map((p) => p.x)) - Math.min(...paths.flat().map((p) => p.x));
    // Inset 6 minus 4 of compensation: the rows are 8 px wider overall.
    expect(reach(pulled)).toBeGreaterThan(reach(plain) + 5);
  });

  it('never turns the inset negative', () => {
    // Compensation larger than the inset must clamp, not mirror the fill.
    const paths = generateFill(rect(200, 120), { ...BASE, pullCompensation: 40 });
    for (const point of paths.flat()) {
      expect(point.x).toBeGreaterThanOrEqual(-0.01);
      expect(point.x).toBeLessThanOrEqual(200.01);
    }
  });
});

describe('underlay lines', () => {
  /** Long and narrow, like a stem: the only shape that earns a centre line. */
  const STEM = rect(260, 40);
  const STEM_CONTOURS = [[
    { x: 0, y: 0 },
    { x: 260, y: 0 },
    { x: 260, y: 40 },
    { x: 0, y: 40 },
  ]];

  it('runs an edge line and a centre line under the sparse fill', () => {
    const underlay = generateUnderlay(STEM, BASE, {
      contours: STEM_CONTOURS,
      edgeRun: true,
      centreRun: true,
    });
    expect(underlay.length).toBeGreaterThanOrEqual(3);
    // The edge run hugs the border (one inset in); the centre run stays near y = 20.
    const nearEdge = underlay.some((path) =>
      path.every((p) => Math.min(p.x, 260 - p.x, p.y, 40 - p.y) < 12),
    );
    const throughMiddle = underlay.some(
      (path) => path.length > 4 && path.every((p) => Math.abs(p.y - 20) < 6),
    );
    expect(nearEdge).toBe(true);
    expect(throughMiddle).toBe(true);
  });

  it('skips the lines when the operator turns them off', () => {
    const underlay = generateUnderlay(STEM, BASE, {
      contours: STEM_CONTOURS,
      edgeRun: false,
      centreRun: false,
    });
    // Only the sparse perpendicular fill is left.
    expect(underlay.length).toBeLessThan(6);
  });
});

describe('lock stitch', () => {
  function block(id: string, paths: { x: number; y: number }[][]): DesignBlock {
    return { id, color: [200, 40, 40], kind: 'fill', paths, area: 100, top: 0, left: 0 };
  }

  it('adds three stitches at each end of every block', () => {
    const blocks = [
      block('a', [[{ x: 0, y: 0 }, { x: 100, y: 0 }]]),
      block('b', [[{ x: 0, y: 200 }, { x: 100, y: 200 }]]),
    ];
    const plain = stitchesOf(composePattern(blocks, {}).pattern).length;
    const locked = stitchesOf(composePattern(blocks, { lockStitch: true }).pattern).length;
    // Six tacks per block: three opening, three closing.
    expect(locked - plain).toBe(12);
  });

  it('keeps the opening tacks on the block start and the closing tacks on its end', () => {
    const blocks = [block('a', [[{ x: 50, y: 50 }, { x: 100, y: 50 }]])];
    const stitches = stitchesOf(composePattern(blocks, { lockStitch: true }).pattern);
    const near = (stitch: { x: number; y: number }, x: number, y: number): number => Math.hypot(stitch.x - x, stitch.y - y);
    // Three tacks at the start, three at the end, all within a millimetre.
    for (const stitch of stitches.slice(0, 3)) expect(near(stitch, 50, 50)).toBeLessThanOrEqual(7);
    for (const stitch of stitches.slice(-3)) expect(near(stitch, 100, 50)).toBeLessThanOrEqual(7);
  });
});
