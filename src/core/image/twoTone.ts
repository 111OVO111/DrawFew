import { labDistanceSq, mixLab, rgbToLab } from './color';
import type { DesignBlock } from './design';
import type { Region } from './mask';
import { buildBlockFromRegion, type PipelineOptions } from './pipeline';
import type { Pt } from './trace';

export interface TwoToneOptions {
  /** How many flat bands to cut the joined area into (2..8). */
  bands: number;
  /**
   * Optional manual stitch angle. Leave it out and the fill runs
   * perpendicular to the A→B axis, which is how a gradient is normally sewn:
   * every band shares one direction instead of fanning.
   */
  angleDeg?: number;
  /**
   * 'parallel' keeps one angle across every band; 'fan' rotates the angle band
   * by band, which is how gradient fills are usually drawn so the ramp reads as
   * a smooth sweep instead of stripes.
   */
  style: 'parallel' | 'fan';
  /** Straight band edges, or a zigzag seam that interleaves the two colours. */
  edge?: 'straight' | 'zigzag';
  /**
   * 'ramp' sews blended colours (a photographic gradient).
   * 'mix' weaves the two original threads: outside the transition zone each
   * side keeps its own colour, inside the zone the strips alternate A/B like
   * jacquard yarn, instead of inventing in-between colours.
   */
  mode?: 'ramp' | 'mix';
  /** Share of the axis used as the mixing zone, 0.1..1 (default 0.5). */
  transition?: number;
  /** Thread mix inside the zone: A:B = 1:1, 1:2 or 1:3 (default 1:1). */
  ratio?: '1:1' | '1:2' | '1:3';
  /** Pipeline options supply density, compensation and stitch lengths. */
  pipeline: PipelineOptions;
}

export type TwoToneFailure = 'not-adjacent' | 'same-colour' | 'too-large' | 'empty';

export type TwoToneResult = { blocks: DesignBlock[] } | { failure: TwoToneFailure };

const PAD = 6;
const MAX_SIDE = 4000;

function rings(block: DesignBlock): Pt[][] {
  const cont = block.contour?.filter((ring) => ring.length >= 3) ?? [];
  if (cont.length > 0) return cont;
  return block.paths.filter((path) => path.length >= 3);
}

function boundsOf(blocks: DesignBlock[]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const block of blocks) {
    for (const ring of rings(block)) {
      for (const point of ring) {
        if (point.x < minX) minX = point.x;
        if (point.x > maxX) maxX = point.x;
        if (point.y < minY) minY = point.y;
        if (point.y > maxY) maxY = point.y;
      }
    }
  }
  return { minX, maxX, minY, maxY };
}

/**
 * Scanline rasteriser with even-odd parity, so a contour plus its holes fills
 * correctly. Machine +Y is up; the grid is stored image-style with +Y down,
 * which is what the pipeline's mapper expects.
 */
/**
 * Rasterise the *sewn* area of a block, not its contour. Contours are heavily
 * smoothed for preview (a rectangle comes back almost as a lozenge), so using
 * them here made every band a lens. The stitch paths are the true geometry.
 */
function rasterise(block: DesignBlock, width: number, height: number, minX: number, maxY: number, radius: number): Uint8Array {
  const mask = new Uint8Array(width * height);
  const source = block.fillPaths?.length ? block.fillPaths : block.paths;
  if (source.length > 0) {
    const rr = Math.max(1, Math.round(radius));
    const stamp = (cx: number, cy: number) => {
      const gx = cx - minX;
      const gy = maxY - cy;
      for (let dy = -rr; dy <= rr; dy++) {
        const y = Math.round(gy) + dy;
        if (y < 0 || y >= height) continue;
        for (let dx = -rr; dx <= rr; dx++) {
          if (dx * dx + dy * dy > rr * rr + 1) continue;
          const x = Math.round(gx) + dx;
          if (x < 0 || x >= width) continue;
          mask[y * width + x] = 1;
        }
      }
    };
    for (const path of source) {
      for (let i = 0; i < path.length; i++) {
        const a = path[i]!;
        if (i === 0) {
          stamp(a.x, a.y);
          continue;
        }
        const b = path[i - 1]!;
        const steps = Math.max(1, Math.ceil(Math.hypot(a.x - b.x, a.y - b.y)));
        for (let s = 0; s <= steps; s++) {
          stamp(b.x + ((a.x - b.x) * s) / steps, b.y + ((a.y - b.y) * s) / steps);
        }
      }
    }
    return mask;
  }
  const edges: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  for (const ring of rings(block)) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      if (a.y !== b.y) edges.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
    }
  }
  if (edges.length === 0) return mask;
  const xs: number[] = [];
  for (let gy = 0; gy < height; gy++) {
    const y = maxY - (gy + 0.5);
    xs.length = 0;
    for (const edge of edges) {
      const a = edge.y1;
      const b = edge.y2;
      if (a > y === b > y) continue;
      xs.push(edge.x1 + ((y - a) / (b - a)) * (edge.x2 - edge.x1));
    }
    xs.sort((p, q) => p - q);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const x1 = xs[i]!;
      const x2 = xs[i + 1]!;
      const start = Math.max(0, Math.ceil(x1 - minX - 0.5));
      const end = Math.min(width - 1, Math.floor(x2 - minX - 0.5));
      for (let gx = start; gx <= end; gx++) mask[gy * width + gx] = 1;
    }
  }
  return mask;
}

function touches(a: Uint8Array, b: Uint8Array, width: number, height: number, radius: number): boolean {
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (a[y * width + x] === 0) continue;
      for (let dy = -radius; dy <= radius; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -radius; dx <= radius; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          if (b[yy * width + xx] !== 0) return true;
        }
      }
    }
  }
  return false;
}

function centroid(mask: Uint8Array, width: number, minX: number, maxY: number) {
  let sumX = 0;
  let sumY = 0;
  let n = 0;
  for (let y = 0; y < mask.length / width; y++) {
    for (let x = 0; x < width; x++) {
      if (mask[y * width + x] === 0) continue;
      sumX += minX + x + 0.5;
      sumY += maxY - y - 0.5;
      n++;
    }
  }
  return n === 0 ? { x: 0, y: 0 } : { x: sumX / n, y: sumY / n };
}

/** Manhattan/Chebyshev distance (8-neighbour BFS) from every pixel to a mask. */
function distanceField(mask: Uint8Array, width: number, height: number): Int32Array {
  const total = width * height;
  const dist = new Int32Array(total).fill(-1);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  for (let i = 0; i < total; i++) {
    if (mask[i]) {
      dist[i] = 0;
      queue[tail++] = i;
    }
  }
  while (head < tail) {
    const i = queue[head++]!;
    const x = i % width;
    const y = (i - x) / width;
    const next = dist[i]! + 1;
    for (let oy = -1; oy <= 1; oy++) {
      const ny = y + oy;
      if (ny < 0 || ny >= height) continue;
      for (let ox = -1; ox <= 1; ox++) {
        if (ox === 0 && oy === 0) continue;
        const nx = x + ox;
        if (nx < 0 || nx >= width) continue;
        const ni = ny * width + nx;
        if (dist[ni] !== -1) continue;
        dist[ni] = next;
        queue[tail++] = ni;
      }
    }
  }
  return dist;
}

function shiftPath(path: Pt[], dx: number, dy: number): Pt[] {  return path.map((point) => ({ x: Math.round(point.x + dx), y: Math.round(point.y + dy) }));
}

/**
 * Join two adjacent colour blocks and re-cut the union into a two-colour ramp.
 *
 * The blocks are rasterised into a design-space grid (1 px = 1 eu, 0.1 mm), the
 * pixels are projected onto the line between the two block centroids, and that
 * projection is cut into equal-count bands. Band colours come from `mixLab`
 * between the two source colours, so the result is the requested ramp rather
 * than whatever the source artwork happened to contain. Each band is re-sewn by
 * the normal pipeline builder, so density, compensation and underlay rules stay
 * the same as every other fill.
 */
export function twoToneGradientBlocks(a: DesignBlock, b: DesignBlock, options: TwoToneOptions): TwoToneResult {
  if (labDistanceSq(rgbToLab(...a.color), rgbToLab(...b.color)) < 9) return { failure: 'same-colour' };

  const box = boundsOf([a, b]);
  if (!Number.isFinite(box.minX) || box.maxX <= box.minX || box.maxY <= box.minY) return { failure: 'empty' };

  const minX = box.minX - PAD;
  const maxY = box.maxY + PAD;
  const width = Math.ceil(box.maxX - box.minX) + PAD * 2;
  const height = Math.ceil(box.maxY - box.minY) + PAD * 2;
  if (width > MAX_SIDE || height > MAX_SIDE) return { failure: 'too-large' };

  // The grid is 1 px = 1 eu (0.1 mm), so a row spacing in mm becomes 10x px.
  // The stamp radius covers the gap between neighbouring tatami rows.
  const stampRadius = Math.max(1.5, (options.pipeline.rowSpacingMm * 10) / 2);
  const maskA = rasterise(a, width, height, minX, maxY, stampRadius);
  const maskB = rasterise(b, width, height, minX, maxY, stampRadius);
  let countA = 0;
  let countB = 0;
  let unionCount = 0;
  const union = new Uint8Array(width * height);
  for (let i = 0; i < union.length; i++) {
    if (maskA[i]) countA++;
    if (maskB[i]) countB++;
    if (maskA[i] || maskB[i]) {
      union[i] = 1;
      unionCount++;
    }
  }
  if (unionCount === 0) return { failure: 'empty' };
  if (countA === 0 || countB === 0) return { failure: 'empty' };

  const ca = centroid(maskA, width, minX, maxY);
  const cb = centroid(maskB, width, minX, maxY);
  const dx = cb.x - ca.x;
  const dy = cb.y - ca.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 4) return { failure: 'same-colour' };
  if (!touches(maskA, maskB, width, height, 4)) return { failure: 'not-adjacent' };

  const bandCount = Math.max(2, Math.min(8, Math.round(options.bands)));
  const rgbA = a.color;
  const rgbB = b.color;

  // Cut points along the normalised axis and the thread colour of each strip.
  // A ramp uses blended colours across equal bands; a jacquard mix keeps only
  // the two source threads and alternates them inside the transition zone.
  const edges: number[] = [0];
  const stripColours: [number, number, number][] = [];
  if (options.mode === 'mix') {
    const transition = Math.max(0.02, Math.min(1, options.transition ?? 0.5));
    const z0 = (1 - transition) / 2;
    const z1 = 1 - z0;
    const wideInside = Math.max(4, Math.min(16, bandCount * 2));
    // A very narrow zone (the "seam only" setting) cannot hold 16 strips: each
    // would be thinner than a stitch row. Shrink the count to keep ~2 mm strips.
    const stripPx = Math.max(18, options.pipeline.rowSpacingMm * 60);
    const inside =
      transition < 0.15
        ? Math.max(2, Math.min(wideInside, Math.round((transition * Math.hypot(dx, dy)) / stripPx)))
        : wideInside;
    const sequence: (0 | 1)[] =
      options.ratio === '1:2' ? [0, 1, 1] : options.ratio === '1:3' ? [0, 1, 1, 1] : [0, 1];
    let step = 0;
    if (z0 > 0.005) {
      edges.push(z0);
      stripColours.push(rgbA);
    }
    for (let i = 0; i < inside; i++) {
      edges.push(z0 + (transition * (i + 1)) / inside);
      stripColours.push(sequence[step % sequence.length] === 0 ? rgbA : rgbB);
      step++;
    }
    if (z1 < 0.995) {
      edges.push(1);
      stripColours.push(rgbB);
    } else {
      edges[edges.length - 1] = 1;
      stripColours[stripColours.length - 1] = rgbB;
    }
  } else {
    for (let band = 0; band < bandCount; band++) {
      edges.push((band + 1) / bandCount);
      stripColours.push(mixLab(rgbA, rgbB, (band + 0.5) / bandCount));
    }
  }
  const stripCount = edges.length - 1;
  const t = new Float32Array(width * height);
  const axisLen = Math.hypot(dx, dy);
  // t spans the whole design: 0 at the far edge of A, 0.5 on the seam, 1 at the
  // far edge of B. The transition width is applied later via z0/z1, so a 5%
  // seam-only setting really is 5% of the axis, not 5% of 5%.
  const seamSpan = Math.max(2, axisLen);
  if (options.mode === 'mix') {
    // Mixing follows the shared seam, not a straight projection line: a curved
    // highlight/dark boundary must stay curved after the transition is rebuilt.
    // distA/distB are pixel distances to each side; their difference is a signed
    // distance from the seam, so iso-value strips run parallel to it.
    const distA = distanceField(maskA, width, height);
    const distB = distanceField(maskB, width, height);
    for (let i = 0; i < width * height; i++) {
      if (!union[i]) continue;
      const da = distA[i]!;
      const db = distB[i]!;
      t[i] = da < 0 ? 1 : db < 0 ? 0 : Math.max(0, Math.min(1, 0.5 + (da - db) / seamSpan));
    }
  } else {
    let minT = Infinity;
    let maxT = -Infinity;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        if (!union[i]) continue;
        const px = minX + x + 0.5;
        const py = maxY - y - 0.5;
        const value = ((px - ca.x) * dx + (py - ca.y) * dy) / lenSq;
        t[i] = value;
        if (value < minT) minT = value;
        if (value > maxT) maxT = value;
      }
    }
    const span = maxT - minT;
    if (span < 0.05) return { failure: 'not-adjacent' };
    for (let i = 0; i < width * height; i++) {
      if (union[i]) t[i] = Math.max(0, Math.min(1, (t[i]! - minT) / span));
    }
  }

  const bandOf = new Int16Array(width * height).fill(-1);
  // A zigzag seam: the boundary wanders +/- one row spacing along the axis, so
  // the two colours interleave in a dense Z instead of meeting on a ruler line.
  const toothPx = Math.max(8, Math.round(options.pipeline.rowSpacingMm * 30));
  const zigzag = options.edge === 'zigzag';
  for (let y = 0; y < height; y++) {
    let wave = 0;
    if (zigzag) {
      const phase = (y % (toothPx * 2)) / toothPx;
      wave = (phase <= 1 ? phase : 2 - phase) - 0.5;
    }
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!union[i]) continue;
      const norm = t[i]!;
      // Fade the wave to zero at the two outer ends: the silhouette must stay
      // the original rectangle, only the seams inside may wander.
      const damp = Math.min(1, Math.min(norm, 1 - norm) * 6);
      const offsetT = (wave * 2 * toothPx * damp) / seamSpan;
      const at = Math.max(0, Math.min(0.999999, norm + offsetT));
      let band = stripCount - 1;
      for (let e = 1; e < edges.length; e++) {
        if (at < edges[e]!) {
          band = e - 1;
          break;
        }
      }
      bandOf[i] = band;
    }
  }

  // Bands share an edge. Each fill is inset by half a row spacing, so the masks
  // are grown by that many pixels into their neighbours; otherwise the ramp
  // shows thin bare-fabric seams between bands. This is a pixel distance, not a
  // band count: growing by "5" bands swallowed the whole union.
  const grow = Math.max(2, Math.round(options.pipeline.rowSpacingMm * 6));
  // Along the colour axis: for a left→right ramp the needle travels
  // left→right (a W/M column per band), so every band keeps one direction
  // instead of fanning. This is the Wilcom look the operator asked for.
  const autoAngle = (Math.atan2(dy, dx) * 180) / Math.PI;
  const baseAngle = options.angleDeg ?? autoAngle;
  const scale = 1; // 1 px = 1 eu because designWidthMm is width / 10
  const gridOpts: PipelineOptions = {
    ...options.pipeline,
    designWidthMm: width / 10,
    angleDeg: baseAngle,
    underlay: false,
    outline: false,
    islandsLast: false,
    // Bands overlap into each other by `grow` pixels; letting each one also inset
    // for pull compensation would open a bare-fabric seam between neighbours.
    pullCompensationMm: 0,
    satinMaxWidthMm: 0,
  };
  const dxShift = minX + width / 2;
  const dyShift = maxY - height / 2;
  const blocks: DesignBlock[] = [];

  for (let band = 0; band < stripCount; band++) {
    let bx0 = width;
    let bx1 = -1;
    let by0 = height;
    let by1 = -1;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (bandOf[y * width + x] !== band) continue;
        if (x < bx0) bx0 = x;
        if (x > bx1) bx1 = x;
        if (y < by0) by0 = y;
        if (y > by1) by1 = y;
      }
    }
    if (bx1 < bx0 || by1 < by0) continue;
    const w = bx1 - bx0 + 1;
    const h = by1 - by0 + 1;
    const mask = new Uint8Array(w * h);
    let area = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (bandOf[(by0 + y) * width + bx0 + x] !== band) continue;
        mask[y * w + x] = 1;
        area++;
      }
    }
    // Grow the mask by `grow` pixels, but never outside the union (that would
    // sew over bare fabric).
    const grown = new Uint8Array(mask);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!mask[y * w + x]) continue;
        for (let dy = -grow; dy <= grow; dy++) {
          for (let dx = -grow; dx <= grow; dx++) {
            const yy = y + dy;
            const xx = x + dx;
            if (yy < 0 || yy >= h || xx < 0 || xx >= w) continue;
            if (!union[(by0 + yy) * width + bx0 + xx]) continue;
            grown[yy * w + xx] = 1;
          }
        }
      }
    }
    if (area < 12) continue;
    const region: Region = { colorId: 0, x0: bx0, y0: by0, w, h, mask: grown, area: area };
    const fanAngle = baseAngle + (options.style === 'fan' ? (band - (stripCount - 1) / 2) * 12 : 0);
    const colour = stripColours[band] ?? rgbA;
    const built = buildBlockFromRegion(`tone:${Date.now().toString(36)}:${band}`, region, colour, { ...gridOpts, angleDeg: fanAngle }, width, height);
    if (!built) continue;
    blocks.push({
      ...built,
      kind: 'gradient',
      color: colour,
      paths: built.paths.map((path) => shiftPath(path, dxShift, dyShift)),
      fillPaths: built.fillPaths?.map((path) => shiftPath(path, dxShift, dyShift)),
      contour: built.contour?.map((path) => shiftPath(path, dxShift, dyShift)),
      top: Math.round(built.top + dyShift),
      left: Math.round(built.left + dxShift),
      area: Math.round(area * scale),
      sameColor: false,
      stopBefore: false,
      patch: false,
    });
  }

  return blocks.length >= 2 ? { blocks } : { failure: 'empty' };
}
