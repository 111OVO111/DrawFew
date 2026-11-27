import { describe, expect, it } from 'vitest';
import { blockFromMask, patchBounds, type ManualBlockOptions } from './manual';
import { composePattern, type DesignBlock } from './design';
import { CMD } from '../types';

/**
 * Manual selections have to be sewn inside their own shape. The bugs these tests
 * pin down were all visible in the app: a wand-selected pair of eyes was sewn as
 * one satin band straight across the gap between them, and every row that crossed
 * the white highlights was stitched through them.
 */

const OPTIONS: ManualBlockOptions = {
  designWidthMm: 40,
  stitchLengthMm: 3,
  rowSpacingMm: 0.4,
  angleDeg: 45,
  outline: true,
  underlay: true,
  simplifyTolerance: 0.9,
  trimThresholdMm: 8,
};

function blank(width: number, height: number) {
  return new Uint8Array(width * height);
}

function fillRect(mask: Uint8Array, width: number, x0: number, y0: number, w: number, h: number) {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) mask[y * width + x] = 1;
}

function build(mask: Uint8Array, width: number, height: number): DesignBlock {
  const patch = patchBounds(mask, width, height);
  const block = blockFromMask('test', patch, width, height, [30, 80, 20], 'fill', OPTIONS);
  expect(block).not.toBeNull();
  return block!;
}

/**
 * Every segment of the tatami pass must stay on the mask.
 *
 * The outline is checked separately: it runs exactly along the boundary by
 * design, so rounding its coordinates can land one pixel inside a hole without
 * anything being wrong.
 */
function countOffMaskSegments(block: DesignBlock, mask: Uint8Array, width: number, height: number) {
  const inside = (x: number, y: number) => {
    const px = Math.round(x);
    const py = Math.round(y);
    // ±3 px: the edge run and the row turns follow the contour, and rounding plus
    // the inset can put them a couple of pixels outside. A stroke across the hole
    // is 30 px of bare fabric — far outside this band.
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const nx = px + dx;
        const ny = py + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        if (mask[ny * width + nx] === 1) return true;
      }
    }
    return false;
  };
  const scale = (OPTIONS.designWidthMm * 10) / width;
  let offenders = 0;
  for (const path of block.fillPaths ?? []) {
    for (let i = 1; i < path.length; i += 1) {
      const a = path[i - 1]!;
      const b = path[i]!;
      const ax = a.x / scale + width / 2;
      const ay = -(a.y / scale) + height / 2;
      const bx = b.x / scale + width / 2;
      const by = -(b.y / scale) + height / 2;
      for (let step = 1; step < 5; step += 1) {
        const t = step / 5;
        if (!inside(ax + (bx - ax) * t, ay + (by - ay) * t)) {
          offenders += 1;
          break;
        }
      }
    }
  }
  return offenders;
}

describe('manual region sewing', () => {
  it('never stitches across a hole in the selection', () => {
    const width = 120;
    const height = 120;
    const mask = blank(width, height);
    fillRect(mask, width, 10, 10, 100, 100);
    // A punched-out middle, like the white highlight inside an eye.
    fillRect(mask, width, 45, 45, 30, 30);
    for (let y = 45; y < 75; y++) for (let x = 45; x < 75; x++) mask[y * width + x] = 0;
    const block = build(mask, width, height);
    expect(countOffMaskSegments(block, mask, width, height)).toBe(0);
  });

  it('sews two separate pieces separately instead of bridging the gap', () => {
    const width = 200;
    const height = 80;
    const mask = blank(width, height);
    fillRect(mask, width, 10, 20, 60, 40);
    fillRect(mask, width, 130, 20, 60, 40);
    const block = build(mask, width, height);
    expect(block.paths.length).toBeGreaterThan(2);
    expect(countOffMaskSegments(block, mask, width, height)).toBe(0);
    // Satin across the union's bounding box would put stitches in the gap.
    const pattern = composePattern([block], { trimThresholdMm: 8 }).pattern;
    const scale = (OPTIONS.designWidthMm * 10) / width;
    const xs = pattern.stitches
      .filter((s) => s.command === CMD.STITCH)
      .map((s) => s.x / scale + width / 2);
    const inGap = xs.filter((x) => x > 75 && x < 125).length;
    expect(inGap).toBe(0);
  });

  it('fills a curved band instead of trying to satin it', () => {
    const width = 140;
    const height = 140;
    const mask = blank(width, height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const d = Math.hypot(x - 70, y - 70);
        if (d > 30 && d < 55) mask[y * width + x] = 1;
      }
    }
    const block = build(mask, width, height);
    expect(block.kind).toBe('fill');
  });

  it('satins a straight narrow strip', () => {
    const width = 160;
    const height = 60;
    const mask = blank(width, height);
    fillRect(mask, width, 10, 25, 140, 10);
    const block = build(mask, width, height);
    expect(block.kind).toBe('satin');
  });
});

