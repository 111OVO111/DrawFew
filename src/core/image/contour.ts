import type { Region } from './mask';
import { generateFill } from './fill';
import {
  chaikin,
  polygonArea,
  resampleClosed,
  simplifyClosed,
  traceMask,
  type Pt,
} from './trace';

/**
 * Contour (echo) fill: instead of parallel rows, the area is filled with rings
 * that follow the outline inward.
 *
 * Wilcom calls this `Contour`; it is the right fill for rings, crescents and
 * long curved bands, where a straight tatami row would run into the edge at a
 * shallow angle and leave thin, uneven slivers of unused area.
 *
 * The rings are not traced from offset polygons (that self-intersects on concave
 * shapes); they come from the distance transform of the mask, which is exactly
 * "how deep inside the shape am I" — every level set is a valid inset ring, even
 * when the shape pinches.
 */
export interface ContourParams {
  /** Distance between rings, in pixels. */
  rowSpacing: number;
  /** Spacing between stitches along a ring, in pixels. */
  stitchLength: number;
  /** Extra gap between the outline and the first ring, in pixels. */
  inset?: number;
  /** Angle for the flat rows that fill whatever the rings cannot reach. */
  angle?: number;
}

/** Perimeter of a ring, used to drop loops too short to be worth a stitch run. */
function polygonLength(points: readonly Pt[]): number {
  let total = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return total;
}

/**
 * Distance from every inside pixel to the nearest outside pixel, in pixels.
 *
 * Exact Euclidean, via the Felzenszwalb–Huttenlocher squared distance transform:
 * a column pass, then a row pass, each solving a 1D lower envelope of parabolas
 * in linear time. A chamfer approximation (1 and √2 weights) is three times
 * cheaper but biases every level set towards the eight neighbour directions —
 * on a 40 mm circle that shows up as an octagon with kinks, which is exactly what
 * the rings are supposed to avoid.
 */
export function insideDistance(mask: Uint8Array, w: number, h: number): Float32Array {
  const INF = 1e20;
  // One pixel of padding on every side, filled with "outside". A region is
  // cropped to its own bounding box, so a piece that is a solid rectangle has no
  // outside pixel *inside* the region at all — without the padding its distance
  // would stay infinite and the ring loop would never end.
  const pw = w + 2;
  const ph = h + 2;
  const grid = new Float64Array(pw * ph);
  for (let y = 0; y < h; y++) {
    const row = (y + 1) * pw + 1;
    for (let x = 0; x < w; x++) if (mask[y * w + x]) grid[row + x] = INF;
  }

  const maxSide = Math.max(pw, ph);
  const f = new Float64Array(maxSide);
  const d = new Float64Array(maxSide);
  const v = new Int32Array(maxSide);
  const z = new Float64Array(maxSide + 1);

  // Columns: distance to the nearest outside pixel in the same column.
  for (let x = 0; x < pw; x++) {
    for (let y = 0; y < ph; y++) f[y] = grid[y * pw + x]!;
    edt1d(f, ph, d, v, z);
    for (let y = 0; y < ph; y++) grid[y * pw + x] = d[y]!;
  }

  // Rows: combine with the column result — the minimum over all columns of
  // (column distance)² + (horizontal offset)² is the true squared distance.
  for (let y = 0; y < ph; y++) {
    const row = y * pw;
    for (let x = 0; x < pw; x++) f[x] = grid[row + x]!;
    edt1d(f, pw, d, v, z);
    for (let x = 0; x < pw; x++) grid[row + x] = d[x]!;
  }

  const dist = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) dist[y * w + x] = Math.sqrt(grid[(y + 1) * pw + (x + 1)]!);
  }
  return dist;
}

/** Squared 1D distance transform of `f` (0 = source, INF = empty). */
function edt1d(
  f: Float64Array,
  n: number,
  d: Float64Array,
  v: Int32Array,
  z: Float64Array,
): void {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = (f[q]! + q * q - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
    while (s <= z[k]! && k > 0) {
      k--;
      s = (f[q]! + q * q - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
    }
    if (s <= z[k]!) {
      // The new parabola dominates everywhere: it becomes the only one.
      v[0] = q;
      z[0] = -Infinity;
      z[1] = Infinity;
      k = 0;
      continue;
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }

  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1]! < q) k++;
    const start = v[k]!;
    d[q] = (q - start) * (q - start) + f[start]!;
  }
}

/**
 * Rings from the outside in, each a closed path of evenly spaced stitches.
 *
 * Every ring is emitted as its own little loop: they are separate pieces of
 * thread, and pretending a spiral of disconnected rings is one continuous line
 * would be worse on the machine than a handful of trims.
 */
export function generateContourFill(region: Region, params: ContourParams): Pt[][] {
  const { w, h, mask } = region;
  const spacing = Math.max(1, params.rowSpacing);
  const inset = Math.max(0, params.inset ?? 0);
  const ring = Math.max(1, params.stitchLength);

  const dist = insideDistance(mask, w, h);

  // The first ring sits half a row inside the edge: closer would put the central
  // of the stitch on the boundary, where the needle would wrap around the outline.
  let radius = spacing * 0.5 + inset;
  let peak = 0;
  for (let i = 0; i < dist.length; i++) if (dist[i]! > peak) peak = dist[i]!;

  const rings: Pt[][] = [];
  const level = new Uint8Array(mask.length);
  /** Deepest ring actually sewn; the flat core fill starts past it. */
  let solid = 0;

  for (let guard = 0; radius <= peak && guard < 512; guard++, radius += spacing) {
    // Once the shape is only a few rows thick, the level set stops being a loop
    // around something and becomes a long flat band; tracing it wastes thread on
    // loops that run out and back. Stop and let the core fill handle it.
    if (radius > spacing * 0.5 + inset && peak - radius < spacing * 3) break;
    let filled = 0;
    for (let i = 0; i < dist.length; i++) {
      const on = dist[i]! >= radius ? 1 : 0;
      level[i] = on;
      if (on) filled++;
    }
    // Too small to be worth a ring: the middle of the shape is where the rings
    // close up, and a two-pixel blob would just be a knot.
    if (filled < 12) continue;

    for (const raw of traceMask(level, w, h)) {
      if (raw.length < 8) continue;
      // Level sets of a raster distance field wobble by half a pixel; smoothing
      // with a tolerance tied to the row spacing keeps the ring round instead of
      // copying that staircase into the thread.
      const smooth = chaikin(simplifyClosed(raw, Math.max(0.9, spacing * 0.45)), 2, true);
      if (smooth.length < 3) continue;
      const length = polygonLength(smooth);
      // A ring shorter than a couple of stitches is a knot in the middle, not a
      // ring; the fill is dense enough there without it.
      if (length < ring * 2.5) continue;
      // Deep inside a wide shape the level set stops being a loop and becomes a
      // flat sliver around the medial axis — tracing it produces a scribble that
      // goes out along one side and back along the other. Those rings are not
      // rings; the core is sewn with rows afterwards instead.
      const meanWidth = (2 * Math.abs(polygonArea(smooth))) / length;
      if (meanWidth < spacing * 1.2) continue;
      // A long stitch on a tight ring cuts a visible corner: the chord sags by
      // L²/8R, so the innermost rings would turn into polygons. Shorten the
      // stitch as the ring gets smaller — the centripetal error stays under a
      // third of a millimetre, which is what a satin edge tolerates.
      const chord = Math.min(ring, Math.max(1.5, Math.sqrt(8 * (meanWidth * 0.5) * 0.7)));
      const even = resampleClosed(smooth, chord);
      if (even.length < 3) continue;
      // Close the loop with a stitch back onto the start, so the ring reads as a
      // ring instead of a line that ends where it began.
      rings.push([...even, { x: even[0]!.x, y: even[0]!.y }]);
      solid = radius;
    }
  }

  // Whatever the rings could not reach — the middle of a wide rectangle, the
  // inside of a fat circle — is sewn flat, with the same row spacing. Leaving it
  // bare would be a hole in the design; tracing slivers through it would be a
  // scribble.
  if (solid > 0) {
    const coreRadius = solid + spacing;
    const core = new Uint8Array(mask.length);
    let x0 = w;
    let y0 = h;
    let x1 = -1;
    let y1 = -1;
    let area = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const at = y * w + x;
        if (dist[at]! < coreRadius) continue;
        core[at] = 1;
        area++;
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
      }
    }
    if (area >= 16 && x1 >= x0 && y1 >= y0) {
      const coreW = x1 - x0 + 1;
      const coreH = y1 - y0 + 1;
      const cropped = new Uint8Array(coreW * coreH);
      for (let y = 0; y < coreH; y++) {
        for (let x = 0; x < coreW; x++) {
          cropped[y * coreW + x] = core[(y + y0) * w + (x + x0)]!;
        }
      }
      rings.push(
        ...generateFill(
          { colorId: region.colorId, x0, y0, w: coreW, h: coreH, mask: cropped, area },
          { rowSpacing: spacing, stitchLength: ring, angle: params.angle ?? 0, inset: 0 },
        ).map((path) => path.map((p) => ({ x: p.x + x0, y: p.y + y0 }))),
      );
    }
  }

  return rings;
}
