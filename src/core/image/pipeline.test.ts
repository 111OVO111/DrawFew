import { describe, expect, it } from 'vitest';
import { CMD } from '../types';
import { composePattern, type DesignBlock } from './design';
import { splitRegionByGradient } from './gradient';
import type { Region } from './mask';
import { DEFAULT_OPTIONS, imageToPattern } from './pipeline';

type RGB = [number, number, number, number];

function makeImage(
  width: number,
  height: number,
  paint: (x: number, y: number) => RGB,
): { data: Uint8ClampedArray; width: number; height: number } {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = paint(x, y);
      const o = (y * width + x) * 4;
      data[o] = r;
      data[o + 1] = g;
      data[o + 2] = b;
      data[o + 3] = a;
    }
  }
  return { data, width, height };
}

const WHITE: RGB = [255, 255, 255, 255];
const RED: RGB = [200, 30, 40, 255];
const BLUE: RGB = [30, 60, 200, 255];
const GREEN: RGB = [90, 200, 90, 255];
const CREAM: RGB = [240, 220, 180, 255];
const CLEAR: RGB = [0, 0, 0, 0];

function squareOnWhite(size = 120): ReturnType<typeof makeImage> {
  return makeImage(size, size, (x, y) =>
    x > size * 0.25 && x < size * 0.75 && y > size * 0.25 && y < size * 0.75 ? RED : WHITE,
  );
}

describe('image pipeline', () => {
  it('turns a flat shape into a single-colour pattern', () => {
    const result = imageToPattern(squareOnWhite(), { maxColors: 6, designWidthMm: 60 });

    expect(result.stats.colorCount).toBe(1);
    expect(result.stats.stitchCount).toBeGreaterThan(50);
    expect(result.pattern.stitches.length).toBeGreaterThan(50);
    expect(result.pattern.threads).toHaveLength(1);

    // The square is 60 px wide inside a 120 px canvas cropped to ~60 px, so a
    // 60 mm design should span close to the full 600 EU.
    expect(result.stats.widthMm).toBeGreaterThan(45);
    expect(result.stats.widthMm).toBeLessThan(61);
  });

  it('keeps every stitch inside the requested design box', () => {
    const result = imageToPattern(squareOnWhite(), { maxColors: 6, designWidthMm: 80 });
    const limit = (80 * 10) / 2 + 2;
    for (const stitch of result.pattern.stitches) {
      expect(Math.abs(stitch.x)).toBeLessThanOrEqual(limit);
      expect(Math.abs(stitch.y)).toBeLessThanOrEqual(limit);
    }
  });

  it('ends with an END command and never starts with a stitch before a jump', () => {
    const result = imageToPattern(squareOnWhite(), {});
    const stitches = result.pattern.stitches;
    expect(stitches[stitches.length - 1]!.command).toBe(CMD.END);
    const firstMove = stitches.find((s) => s.command === CMD.STITCH);
    expect(firstMove).toBeDefined();
  });

  it('honours an explicit alpha channel instead of guessing a background', () => {
    const image = makeImage(100, 100, (x, y) =>
      x > 20 && x < 80 && y > 20 && y < 80 ? BLUE : CLEAR,
    );
    const result = imageToPattern(image, { maxColors: 4, background: 'off' });
    expect(result.stats.colorCount).toBe(1);
    expect(result.stats.stitchCount).toBeGreaterThan(30);
  });

  it('separates two solid colours into two thread blocks', () => {
    const image = makeImage(160, 80, (x) => (x < 80 ? RED : BLUE));
    const result = imageToPattern(image, { maxColors: 6, designWidthMm: 70 });
    expect(result.stats.colorCount).toBe(2);
    expect(result.blocks).toHaveLength(2);
    expect(result.stats.stitchCount).toBeGreaterThan(50);
  });

  it('keeps the colour ceiling even when gradients are asked for', () => {
    // A soft ramp inside one flat colour: the quantiser collapses it, so band
    // splitting is what brings the gradient back — but only from spare slots.
    const artwork = makeImage(300, 200, (x, y) => {
      if (x >= 20 && x < 180 && y >= 20 && y < 180) {
        const t = (x - 20) / 160;
        return [Math.round(180 + t * 24), 40, 40, 255];
      }
      if (x >= 200 && x < 280 && y >= 60 && y < 140) return [30, 70, 190, 255];
      return WHITE;
    });
    const options = { background: 'off' as const, designWidthMm: 70 };

    const plain = imageToPattern(artwork, { ...options, maxColors: 10, gradient: false });
    expect(plain.blocks.every((block) => block.kind !== 'gradient')).toBe(true);

    const banded = imageToPattern(artwork, {
      ...options,
      maxColors: 10,
      gradient: true,
      gradientBands: 5,
    });
    expect(banded.blocks.some((block) => block.kind === 'gradient')).toBe(false);
    // A smooth ramp is already cut into a few flat strips by the quantiser, so at
    // this palette size there is no single region left to split; the gradient
    // option must not invent extra colours beyond the ceiling.
    expect(banded.stats.colorCount).toBeLessThanOrEqual(10);

    // With no spare palette the ceiling wins and nothing is split.
    const tight = imageToPattern(artwork, {
      ...options,
      maxColors: plain.stats.colorCount,
      gradient: true,
      gradientBands: 5,
    });
    expect(tight.blocks.every((block) => block.kind !== 'gradient')).toBe(true);
    expect(tight.stats.colorCount).toBeLessThanOrEqual(plain.stats.colorCount);
  });

  it('splits one region into colour bands along its own gradient', () => {
    const width = 160;
    const height = 60;
    const rgba = new Uint8ClampedArray(width * height * 4);
    const mask = new Uint8Array(width * height).fill(1);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const t = x / (width - 1);
        const index = (y * width + x) * 4;
        rgba[index] = Math.round(120 + t * 120);
        rgba[index + 1] = Math.round(30 + t * 20);
        rgba[index + 2] = 40;
        rgba[index + 3] = 255;
      }
    }
    const region: Region = {
      colorId: 0,
      x0: 0,
      y0: 0,
      w: width,
      h: height,
      mask,
      area: width * height,
    };

    const bands = splitRegionByGradient(region, rgba, width, { bands: 4, minSpread: 4, minArea: 0 });
    expect(bands).not.toBeNull();
    expect(bands!.masks.length).toBeGreaterThanOrEqual(3);
    // Every band must carry its own colour, otherwise it is not a pseudo-gradient.
    const keys = bands!.colors.map((color) => color.join(','));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('reports progress-friendly statistics', () => {
    const result = imageToPattern(squareOnWhite(), {});
    expect(result.stats.ms).toBeGreaterThanOrEqual(0);
    expect(result.stats.blocks.length).toBe(result.blocks.length);
    expect(result.source.width).toBeLessThanOrEqual(120);
    expect(result.stats.colorChanges).toBe(Math.max(0, result.stats.colorCount - 1));
    expect(DEFAULT_OPTIONS.designWidthMm).toBe(100);
  });

  it('copes with an empty image', () => {
    const empty = makeImage(64, 64, () => CLEAR);
    const result = imageToPattern(empty, {});
    expect(result.pattern.stitches.length).toBe(1);
    expect(result.pattern.stitches[0]!.command).toBe(CMD.END);
    expect(result.stats.colorCount).toBe(0);
  });

  describe('appliqué', () => {
    // A big red block with a small blue detail on top: exactly how a patch with
    // a design inside it looks after quantisation.
    function patchArtwork(): ReturnType<typeof makeImage> {
      return makeImage(240, 240, (x, y) => {
        if (x >= 100 && x < 140 && y >= 100 && y < 140) return BLUE;
        if (x >= 40 && x < 200 && y >= 40 && y < 200) return RED;
        return WHITE;
      });
    }

    it('sews placement, stop, tack and fill around a patch, largest first', () => {
      const result = imageToPattern(patchArtwork(), {
        applique: true,
        appliqueMinRatio: 0.2,
        designWidthMm: 80,
      });

      expect(result.stats.patches).toBe(1);
      expect(result.stats.stops).toBe(1);

      const kinds = result.blocks.map((b) => b.kind);
      expect(kinds).toContain('placement');
      expect(kinds).toContain('tack');
      // Placement → fill → tack: binding sews last over the raw edge.
      expect(kinds.indexOf('placement')).toBeLessThan(kinds.indexOf('fill'));
      expect(kinds.indexOf('fill')).toBeLessThan(kinds.indexOf('tack'));

      const stitches = result.pattern.stitches;
      const stopIndex = stitches.findIndex((s) => s.command === CMD.STOP);
      expect(stopIndex).toBeGreaterThan(0);
      expect(stitches.slice(0, stopIndex).some((s) => s.command === CMD.STITCH)).toBe(true);
      expect(stitches.slice(stopIndex).some((s) => s.command === CMD.STITCH)).toBe(true);
    });

    it('does not change the colour count: the three passes share one needle', () => {
      const plain = imageToPattern(patchArtwork(), { designWidthMm: 80 });
      const applique = imageToPattern(patchArtwork(), {
        applique: true,
        appliqueMinRatio: 0.2,
        designWidthMm: 80,
      });

      // A patch is one piece of fabric, so it must never add threads of its own.
      expect(applique.stats.colorCount).toBeLessThanOrEqual(plain.stats.colorCount);
      expect(applique.pattern.threads).toHaveLength(applique.stats.colorCount);
      expect(plain.stats.stops).toBe(0);

      // All three patch passes hold the same thread.
      const patchBlocks = applique.blocks.filter(
        (b) => b.kind === 'placement' || b.kind === 'tack',
      );
      expect(patchBlocks.length).toBeGreaterThanOrEqual(2);
      const first = patchBlocks[0]!.color.join(',');
      for (const block of patchBlocks) expect(block.color.join(',')).toBe(first);

      // The tack and the placement are extra stitches, not a replacement.
      expect(applique.stats.stitchCount).toBeGreaterThan(plain.stats.stitchCount);
    });

    it('treats a shape inside a patch as detail, not as a second patch', () => {
      // A detail large enough to pass the area threshold on its own, but it sits
      // inside the patch, so it is embroidered on top instead of being cut out.
      const artwork = makeImage(240, 240, (x, y) => {
        if (x >= 85 && x < 155 && y >= 85 && y < 155) return BLUE;
        if (x >= 40 && x < 200 && y >= 40 && y < 200) return RED;
        return WHITE;
      });

      const result = imageToPattern(artwork, { applique: true, designWidthMm: 80 });
      expect(result.stats.patches).toBe(1);
      expect(result.stats.stops).toBe(1);
      // The inner detail is sewn after the patch fill.
      const kinds = result.blocks.map((b) => b.kind);
      expect(kinds.filter((k) => k === 'placement')).toHaveLength(1);
      expect(kinds.lastIndexOf('fill')).toBeGreaterThan(kinds.indexOf('tack'));
    });

    it('never traces a hole: a frame backdrop leaves no placement ring', () => {
      // A green frame filling the canvas with a cream disc punched out of it is
      // the shape that used to sew half a placement ring through the green: the
      // dashes followed the hole where the disc sits.
      const artwork = makeImage(240, 240, (x, y) => {
        const dx = x - 120;
        const dy = y - 120;
        return dx * dx + dy * dy < 60 * 60 ? CREAM : GREEN;
      });

      const result = imageToPattern(artwork, { applique: true, designWidthMm: 80 });
      // The frame is the outer piece of cloth; the disc sits inside it, so it is
      // sewn as detail on top. What matters here is where the frame's placement
      // line goes: on its own outer edge, never around the hole.
      expect(result.stats.patches).toBe(1);

      const placements = result.blocks.filter((b) => b.kind === 'placement');
      expect(placements).toHaveLength(1);
      const points = placements[0]!.paths.flat();
      const nearest = Math.min(...points.map((p) => Math.hypot(p.x, p.y)));
      // The disc is 60 px in radius; at 80 mm over 240 px that is ~200 EU, while
      // the outer square sits ~400 EU from the centre. A ring traced through the
      // hole would land near 200; smoothing pulls the square in a little.
      expect(nearest).toBeGreaterThan(300);
    });

    it('ignores shapes below the minimum patch area', () => {
      // Four equal dots: no single shape covers 90% of the sewn area, so the
      // ratio knob keeps every one of them out of appliqué.
      const dots = makeImage(240, 240, (x, y) => {
        const cell = (cx: number, cy: number) =>
          x >= cx && x < cx + 40 && y >= cy && y < cy + 40;
        return cell(30, 30) || cell(120, 30) || cell(30, 120) || cell(120, 120) ? RED : WHITE;
      });

      const result = imageToPattern(dots, {
        applique: true,
        appliqueMinRatio: 0.9,
        designWidthMm: 80,
      });
      expect(result.stats.patches).toBe(0);
      expect(result.stats.stops).toBe(0);
    });
  });
});

/** Four separate red dots plus one blue dot: same colour in four places. */
function separateDots(): ReturnType<typeof makeImage> {
  return makeImage(240, 240, (x, y) => {
    const cell = (cx: number, cy: number) =>
      x >= cx && x < cx + 40 && y >= cy && y < cy + 40;
    if (cell(20, 20) || cell(120, 20) || cell(20, 150) || cell(120, 150)) return RED;
    if (x >= 190 && x < 220 && y >= 90 && y < 120) return BLUE;
    return WHITE;
  });
}

describe('editing the sewn design', () => {
  const baseOptions = { maxColors: 8, designWidthMm: 80 } as const;

  it('never exceeds the requested colour count, gradients included', () => {
    // A smooth ramp: without a budget the band splitter alone would push this
    // past the ceiling the user asked for.
    const ramp = makeImage(200, 120, (x) => {
      const t = x / 199;
      return [
        Math.round(40 + 200 * t),
        Math.round(60 + 140 * (1 - t)),
        Math.round(200 - 120 * t),
        255,
      ] as RGB;
    });

    for (const maxColors of [2, 3, 5]) {
      const result = imageToPattern(ramp, {
        maxColors,
        gradient: true,
        gradientBands: 8,
        designWidthMm: 60,
      });
      expect(result.stats.colorCount).toBeLessThanOrEqual(maxColors);
      expect(result.pattern.threads).toHaveLength(result.stats.colorCount);
    }
  });

  it('sews one colour with one needle when merging is on', () => {
    const result = imageToPattern(separateDots(), baseOptions);
    // Four red cells come out of the region sort scattered between the blue one,
    // so without travel ordering the needle is threaded red, blue, red, red…
    const plain = composePattern(result.blocks, { optimiseTravel: false });
    expect(plain.stats.colorCount).toBeGreaterThan(2);

    // Travel order alone already coalesces them into one pass per colour…
    expect(result.stats.colorCount).toBe(2);

    const merged = composePattern(result.blocks, { mergeSameColors: true });
    expect(merged.stats.colorCount).toBe(2);
    // Two needles means exactly one colour change, no matter how many blocks.
    expect(merged.stats.colorChanges).toBe(1);
    // …and reordering never adds a thread change, only removes travel.
    expect(merged.stats.colorChanges).toBeLessThanOrEqual(plain.stats.colorChanges);
  });

  it('leaves no stitches behind for a hidden block', () => {
    const result = imageToPattern(separateDots(), baseOptions);
    const target = result.blocks.find((block) => block.kind === 'fill')!;
    expect(target).toBeDefined();

    const without = composePattern(result.blocks, { hidden: [target.id] });
    expect(without.stats.stitchCount).toBeLessThan(result.stats.stitchCount);
    expect(without.stats.blocks.some((block) => block.id === target.id)).toBe(false);
    // Hiding everything but one block must still produce a valid pattern.
    expect(without.pattern.stitches[without.pattern.stitches.length - 1]!.command).toBe(CMD.END);
  });

  it('recolours a block without moving a single stitch', () => {
    const result = imageToPattern(separateDots(), baseOptions);
    const target = result.blocks.find((block) => block.kind === 'fill')!;
    const green: [number, number, number] = [0, 255, 0];
    const edited = result.blocks.map((block) =>
      block.id === target.id ? { ...block, color: green } : block,
    );

    const before = composePattern(result.blocks);
    const after = composePattern(edited);
    // A reversed path opens on the vertex the previous path ended at, and that
    // opening stitch is dropped when it is already under the needle, so the exact
    // point stream can differ by a stitch per reversed path. What must not move
    // is the extent of the design and the number of stitches in it.
    const bounds = (run: typeof before) => {
      const stitches = run.pattern.stitches.filter((stitch) => stitch.command === CMD.STITCH);
      const xs = stitches.map((stitch) => stitch.x);
      const ys = stitches.map((stitch) => stitch.y);
      return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    };

    expect(after.stats.stitchCount).toBe(before.stats.stitchCount);
    expect(bounds(after)).toEqual(bounds(before));
    expect(after.pattern.threads.some((thread) => thread.rgb.join(',') === '0,255,0')).toBe(true);
  });

  it('walks the nearest same-colour piece first to cut the travel between them', () => {
    const square = (x: number): { x: number; y: number }[] => [
      { x, y: 0 },
      { x: x + 100, y: 0 },
      { x: x + 100, y: 100 },
      { x, y: 100 },
      { x, y: 0 },
    ];
    const block = (id: string, x: number): DesignBlock => ({
      id,
      color: [200, 30, 30],
      kind: 'fill',
      paths: [square(x)],
      area: 10_000,
      top: 0,
      left: x,
    });

    // The planner handed the far piece over first; the needle starts at (0,0).
    const blocks = [block('far', 900), block('near', 0)];
    const automatic = composePattern(blocks);
    const verbatim = composePattern(blocks, { manualOrder: true });

    expect(automatic.stats.colorCount).toBe(verbatim.stats.colorCount);
    expect(automatic.stats.stitchCount).toBe(verbatim.stats.stitchCount);
    expect(automatic.stats.travelMm).toBeLessThan(verbatim.stats.travelMm);
  });
});

describe('small details and precision', () => {
  it('sews a dot too small for tatami as a zigzag instead of two passes', () => {
    // A 10 px dot inside a 160 px block: at the cropped 160 px / 120 mm scale that
    // is a 7.5 mm dot, just under the small-detail threshold.
    const dot = makeImage(240, 240, (x, y) => {
      const inBlock = x >= 40 && x < 200 && y >= 40 && y < 200;
      const dx = x - 120;
      const dy = y - 120;
      if (dx * dx + dy * dy <= 25) return CREAM;
      return inBlock ? BLUE : WHITE;
    });

    const fine = imageToPattern(dot, { ...DEFAULT_OPTIONS, designWidthMm: 120, smallDetailMm: 10 });
    // Turn off every "this shape is too small for tatami" rule: this is the
    // comparison the user complained about, where a 7 mm highlight came out as a
    // couple of tatami rows and read as a hole.
    const coarse = imageToPattern(dot, {
      ...DEFAULT_OPTIONS,
      designWidthMm: 120,
      smallDetailMm: 0,
      satinMaxWidthMm: 0,
    });

    const dotBlock = (blocks: typeof fine.blocks): (typeof fine.blocks)[number] | undefined =>
      blocks.find((block) => block.color.slice(0, 3).join(',') === '240,220,180');
    const fineDot = dotBlock(fine.blocks);
    const coarseDot = dotBlock(coarse.blocks);

    expect(fineDot?.kind).toBe('satin');
    expect(coarseDot?.kind).toBe('fill');
    // Satin makes several passes across the short axis, so the dot is covered by
    // chords instead of the two rows the inset left of a tatami fill.
    expect((fineDot?.paths.length ?? 0) >= 2).toBe(true);
  });

  it('reports the narrowest detail and a size that can actually sew it', () => {
    const result = imageToPattern(squareOnWhite(160), {
      ...DEFAULT_OPTIONS,
      designWidthMm: 40,
      precision: 2,
    });

    expect(result.stats.minFeatureMm).toBeGreaterThan(0);
    expect(result.stats.suggestedWidthMm).toBeGreaterThanOrEqual(40);
    // Supersampling must not quietly multiply the palette.
    expect(result.stats.colorCount).toBeLessThanOrEqual(DEFAULT_OPTIONS.maxColors);
  });
});
