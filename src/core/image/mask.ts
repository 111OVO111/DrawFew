/**
 * Turning a quantised index map into stitchable regions.
 *
 * Everything here is deliberately integer and allocation-light: this runs in a
 * Web Worker on phones, and the whole point is that a 12-colour 1000px image
 * becomes a few dozen clean polygons in a few hundred milliseconds.
 */

import { TRANSPARENT } from './quantize';

export interface Region {
  /** Palette index this region was cut from. */
  colorId: number;
  /** Bounding box in image pixels; `mask` is `w * h`, row-major. */
  x0: number;
  y0: number;
  w: number;
  h: number;
  mask: Uint8Array;
  area: number;
}

export interface ExtractOptions {
  /** Drop regions smaller than this many pixels. */
  minArea?: number;
}

/**
 * Fill the holes of a region that another thread already covers.
 *
 * A watermelon slice is a red triangle with white seeds on it. Quantising the
 * picture gives the seeds their own region, so the red fill is full of holes and
 * every tatami row breaks at each seed — the fill that results is a dozen short
 * runs joined by jumps, where Wilcom sews one long pass and lays the seeds on
 * top.
 *
 * A hole is only filled when every pixel in it belongs to some *other* colour
 * (the seed), never when it is the background: a transparent hole is a hole the
 * artwork really has, and sewing over it would colour outside the lines.
 */
export function fillCoveredHoles(
  region: Region,
  indices: Uint8Array,
  imageWidth: number,
): Region {
  const { x0, y0, w, h, mask } = region;
  if (x0 < 0 || y0 < 0) return region;
  const outside = new Uint8Array(w * h);
  const stack: number[] = [];
  const seed = (x: number, y: number): void => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const local = y * w + x;
    if (mask[local] === 1 || outside[local] === 1) return;
    outside[local] = 1;
    stack.push(local);
  };
  for (let x = 0; x < w; x += 1) {
    seed(x, 0);
    seed(x, h - 1);
  }
  for (let y = 0; y < h; y += 1) {
    seed(0, y);
    seed(w - 1, y);
  }
  while (stack.length > 0) {
    const local = stack.pop()!;
    const x = local % w;
    const y = (local - x) / w;
    seed(x - 1, y);
    seed(x + 1, y);
    seed(x, y - 1);
    seed(x, y + 1);
  }

  // Every enclosed background cell belongs to a hole; a hole is filled only when
  // the picture assigns all of it to a thread.
  const next = new Uint8Array(mask);
  let changed = false;
  const seen = new Uint8Array(w * h);
  for (let start = 0; start < w * h; start += 1) {
    if (mask[start] === 1 || outside[start] === 1 || seen[start] === 1) continue;
    const hole: number[] = [];
    stack.length = 0;
    stack.push(start);
    seen[start] = 1;
    let covered = true;
    while (stack.length > 0) {
      const local = stack.pop()!;
      hole.push(local);
      const x = local % w;
      const y = (local - x) / w;
      const globalIndex = indices[(y0 + y) * imageWidth + (x0 + x)] ?? TRANSPARENT;
      if (globalIndex === TRANSPARENT) covered = false;
      const neighbours = [
        x > 0 ? local - 1 : -1,
        x < w - 1 ? local + 1 : -1,
        y > 0 ? local - w : -1,
        y < h - 1 ? local + w : -1,
      ];
      for (const n of neighbours) {
        if (n < 0 || mask[n] === 1 || outside[n] === 1 || seen[n] === 1) continue;
        seen[n] = 1;
        stack.push(n);
      }
    }
    if (covered) {
      for (const local of hole) next[local] = 1;
      changed = true;
    }
  }
  return changed ? { ...region, mask: next } : region;
}

/**
 * Split a hand-made mask into its connected pieces.
 *
 * A wand selection with Shift, or a rectangle drawn across two shapes, can hold
 * several separate blobs. Sewing them as one region hatches across the empty
 * space between them: satin runs straight from one eye to the other, because the
 * fill only knows the union's bounding box. Each piece has to be classified and
 * sewn on its own.
 */
export function componentRegions(
  mask: Uint8Array,
  width: number,
  height: number,
  minArea = 12,
): Region[] {
  const seen = new Uint8Array(mask.length);
  const stack: number[] = [];
  const blob: number[] = [];
  const regions: Region[] = [];
  for (let start = 0; start < mask.length; start += 1) {
    if (mask[start] === 0 || seen[start] === 1) continue;
    blob.length = 0;
    stack.length = 0;
    stack.push(start);
    seen[start] = 1;
    let x0 = width;
    let y0 = height;
    let x1 = -1;
    let y1 = -1;
    while (stack.length > 0) {
      const index = stack.pop()!;
      blob.push(index);
      const x = index % width;
      const y = (index - x) / width;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      const neighbours = [
        x > 0 ? index - 1 : -1,
        x < width - 1 ? index + 1 : -1,
        y > 0 ? index - width : -1,
        y < height - 1 ? index + width : -1,
      ];
      for (const next of neighbours) {
        if (next < 0 || mask[next] === 0 || seen[next] === 1) continue;
        seen[next] = 1;
        stack.push(next);
      }
    }
    if (blob.length < minArea) continue;
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    const crop = new Uint8Array(w * h);
    for (const index of blob) {
      const x = index % width;
      const y = (index - x) / width;
      crop[(y - y0) * w + (x - x0)] = 1;
    }
    regions.push({ colorId: 0, x0, y0, w, h, mask: crop, area: blob.length });
  }
  return regions;
}

/**
 * 3x3 majority filter over the colour index map. Quantisation of photographic
 * input always leaves single-pixel confetti; removing it before tracing is
 * cheaper and safer than filtering the vector output afterwards.
 */
export function smoothIndices(
  indices: Uint8Array,
  width: number,
  height: number,
  passes = 1,
): Uint8Array {
  let source = indices;
  for (let pass = 0; pass < passes; pass++) {
    const out = new Uint8Array(source.length);
    const counts = new Uint16Array(256);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = y * width + x;
        const self = source[p];
        counts.fill(0);
        let best = self;
        let bestCount = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            if (nx < 0 || nx >= width) continue;
            const v = source[ny * width + nx];
            const c = ++counts[v];
            // Majority wins; ties keep the pixel's own colour so edges do not
            // creep outward over repeated passes.
            if (c > bestCount || (c === bestCount && v === self)) {
              bestCount = c;
              best = v;
            }
          }
        }
        out[p] = best;
      }
    }
    source = out;
  }
  return source;
}

/**
 * Flood-fill every 4-connected same-colour area, drop the tiny ones, and return
 * each survivor as a cropped binary mask with interior holes filled.
 */
export function extractRegions(
  indices: Uint8Array,
  width: number,
  height: number,
  options: ExtractOptions = {},
): Region[] {
  const minArea = options.minArea ?? 24;
  const labels = new Int32Array(width * height).fill(-1);
  const areas: number[] = [];
  const colors: number[] = [];
  const boxes: number[] = [];
  const stack: number[] = [];

  for (let start = 0; start < labels.length; start++) {
    if (labels[start] !== -1) continue;
    const color = indices[start];
    if (color === TRANSPARENT) {
      labels[start] = -2;
      continue;
    }
    const label = areas.length;
    let area = 0;
    let x0 = width;
    let y0 = height;
    let x1 = 0;
    let y1 = 0;

    stack.push(start);
    labels[start] = label;
    while (stack.length > 0) {
      const p = stack.pop()!;
      const x = p % width;
      const y = (p - x) / width;
      area++;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x + 1 > x1) x1 = x + 1;
      if (y + 1 > y1) y1 = y + 1;

      if (x > 0) pushIfSame(p - 1);
      if (x + 1 < width) pushIfSame(p + 1);
      if (y > 0) pushIfSame(p - width);
      if (y + 1 < height) pushIfSame(p + width);
    }

    function pushIfSame(q: number): void {
      if (labels[q] === -1 && indices[q] === color) {
        labels[q] = label;
        stack.push(q);
      }
    }

    areas.push(area);
    colors.push(color);
    boxes.push(x0, y0, x1 - x0, y1 - y0);
  }

  const regions: Region[] = [];
  for (let label = 0; label < areas.length; label++) {
    if (areas[label] < minArea) continue;
    const w = boxes[label * 4 + 2];
    const h = boxes[label * 4 + 3];
    if (w <= 0 || h <= 0) continue;
    const x0 = boxes[label * 4];
    const y0 = boxes[label * 4 + 1];
    const mask = new Uint8Array(w * h);
    // Another region that survives minArea will be sewn on its own, so the hole
    // it leaves here must stay open instead of being filled with this colour.
    // Transparent pixels (the knocked-out background) stay open for the same
    // reason: filling them would hatch this colour straight across the empty
    // space the user deliberately left bare.
    const blocked = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = (y0 + y) * width + x0;
      const outRow = y * w;
      for (let x = 0; x < w; x++) {
        const other = labels[row + x];
        if (other === label) mask[outRow + x] = 1;
        else if (other >= 0 && areas[other] >= minArea) blocked[outRow + x] = 1;
        else if (indices[row + x] === TRANSPARENT) blocked[outRow + x] = 1;
      }
    }
    const filled = fillHoles(mask, w, h, blocked);
    regions.push({
      colorId: colors[label],
      x0,
      y0,
      w,
      h,
      mask: filled,
      area: areas[label],
    });
  }

  return regions;
}

/**
 * Fill enclosed holes: flood the background inward from the crop border, then
 * treat every untouched "off" pixel as a hole. A stitched ring should sew solid
 * rather than leave a bare circle in the middle.
 *
 * `blocked` marks pixels owned by another region that is itself going to be
 * sewn. Those holes are left open: filling them would make this region's fill
 * run straight across a neighbouring colour — thread spent under something that
 * will be covered anyway, and a long jump at each crossing.
 */
export function fillHoles(
  mask: Uint8Array,
  w: number,
  h: number,
  blocked?: Uint8Array,
): Uint8Array {
  const outside = new Uint8Array(w * h);
  const stack: number[] = [];

  const push = (p: number) => {
    if (mask[p] === 0 && outside[p] === 0) {
      outside[p] = 1;
      stack.push(p);
    }
  };

  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }

  while (stack.length > 0) {
    const p = stack.pop()!;
    const x = p % w;
    if (x > 0) push(p - 1);
    if (x + 1 < w) push(p + 1);
    if (p - w >= 0) push(p - w);
    if (p + w < w * h) push(p + w);
  }

  for (let p = 0; p < mask.length; p++) {
    if (mask[p] === 0 && outside[p] === 0 && !(blocked && blocked[p] === 1)) mask[p] = 1;
  }
  return mask;
}

/** Area in pixels, useful for ordering blocks and deciding on gradients. */
export function maskArea(mask: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < mask.length; i++) n += mask[i];
  return n;
}

export interface Run {
  y: number;
  x0: number;
  x1: number;
}

/** Horizontal runs of set pixels, one list per scanline. */
export function scanlineRuns(mask: Uint8Array, w: number, h: number): Run[][] {
  const rows: Run[][] = [];
  for (let y = 0; y < h; y++) {
    const runs: Run[] = [];
    let x = 0;
    const row = y * w;
    while (x < w) {
      if (mask[row + x] === 0) {
        x++;
        continue;
      }
      const start = x;
      while (x < w && mask[row + x] === 1) x++;
      runs.push({ y, x0: start, x1: x });
    }
    rows.push(runs);
  }
  return rows;
}
