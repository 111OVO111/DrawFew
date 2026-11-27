/**
 * Marching squares on the mask boundary, at sub-pixel positions.
 *
 * The rest of the code traces pixel corners (`trace.ts`), which puts every vertex
 * on a half-pixel grid: a 40 mm circle comes out with visible flats, and the only
 * cure was supersampling the whole picture 2–3× before tracing. Wilcom does it
 * the other way round (`WCV::MarchingSquares::ExtractContour`): keep the picture
 * at its size and put the boundary where the coverage crosses half a pixel.
 *
 * The field is the mask blurred with a 3×3 box, so the crossing point between two
 * pixels is interpolated instead of snapped — that is where the sub-pixel accuracy
 * comes from. The blur is tiny on purpose: a wider one would eat the tips of thin
 * strokes, which is the same trade-off supersampling avoided.
 */

import type { Pt } from './trace';

/** 3×3 box blur of the 0/1 mask, giving the coverage field marching squares need. */
export function coverageField(mask: Uint8Array, w: number, h: number): Float32Array {
  const field = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      let count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          sum += mask[ny * w + nx]!;
          count++;
        }
      }
      field[y * w + x] = count > 0 ? sum / count : 0;
    }
  }
  return field;
}

/**
 * Edge pairs for each of the 16 corner configurations.
 * Corners are weighted TL=8, TR=4, BR=2, BL=1; edges are top=0, right=1,
 * bottom=2, left=3. The two diagonal cases (5 and 10) are resolved separately
 * with the cell's centre value.
 */
const CASES: number[][][] = [
  [], //  0
  [[3, 2]], //  1 BL
  [[2, 1]], //  2 BR
  [[3, 1]], //  3 BL+BR
  [[1, 0]], //  4 TR
  [], //  5 TR+BL, ambiguous
  [[0, 2]], //  6 TR+BR
  [[0, 3]], //  7 TR+BR+BL
  [[0, 3]], //  8 TL
  [[0, 2]], //  9 TL+BL
  [], // 10 TL+BR, ambiguous
  [[0, 1]], // 11 TL+BR+BL
  [[3, 1]], // 12 TL+TR
  [[2, 1]], // 13 TL+TR+BL
  [[3, 2]], // 14 TL+TR+BR
  [], // 15
];

/**
 * Trace every boundary of the mask as a closed polyline with sub-pixel vertices.
 *
 * Vertices land on cell edges, so neighbouring cells produce exactly the same
 * point and the segments chain without gaps.
 */
export function traceSubPixel(mask: Uint8Array, w: number, h: number, threshold = 0.5): Pt[][] {
  // Regions arrive cropped to their own bounding box, so the shape always touches
  // the border. Marching over the bare grid would find no crossing there (every
  // border pixel is inside) and return nothing at all — pad with empty pixels the
  // way the vertical skeleton pass does, then shift the result back.
  const pw = w + 2;
  const ph = h + 2;
  const padded = new Uint8Array(pw * ph);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) padded[(y + 1) * pw + (x + 1)] = mask[y * w + x]!;
  }
  const field = coverageField(padded, pw, ph);
  const at = (x: number, y: number): number => (x < 0 || y < 0 || x >= pw || y >= ph ? 0 : field[y * pw + x]!);

  type Segment = [Pt, Pt];
  const segments: Segment[] = [];
  // `| 0` also folds -0 into 0: a vertex on the left/top border can otherwise key
  // as "-0" and never match its neighbour's "0".
  const key = (p: Pt): string => `${Math.round(p.x * 32) | 0},${Math.round(p.y * 32) | 0}`;

  const lerp = (a: number, b: number, va: number, vb: number): number => {
    const span = vb - va;
    if (Math.abs(span) < 1e-9) return (a + b) / 2;
    const t = (threshold - va) / span;
    return a + (b - a) * Math.max(0, Math.min(1, t));
  };

  // Walk the padded grid, then shift every vertex back into the caller's frame.
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const tl = at(x, y);
      const tr = at(x + 1, y);
      const br = at(x + 1, y + 1);
      const bl = at(x, y + 1);
      const index = (tl >= threshold ? 8 : 0) | (tr >= threshold ? 4 : 0) | (br >= threshold ? 2 : 0) | (bl >= threshold ? 1 : 0);
      if (index === 0 || index === 15) continue;

      // Points on the four cell edges (in padded coordinates).
      const edge = (which: number): Pt => {
        switch (which) {
          case 0: // top: TL → TR
            return { x: lerp(x, x + 1, tl, tr) - 1, y: y - 1 };
          case 1: // right: TR → BR
            return { x: x + 1 - 1, y: lerp(y, y + 1, tr, br) - 1 };
          case 2: // bottom: BL → BR
            return { x: lerp(x, x + 1, bl, br) - 1, y: y + 1 - 1 };
          default: // left: TL → BL
            return { x: x - 1, y: lerp(y, y + 1, tl, bl) - 1 };
        }
      };

      if (index === 5 || index === 10) {
        // Saddle: the cell centre decides whether the two inside corners are
        // connected (blob through the middle) or separated.
        const centre = (tl + tr + br + bl) / 4;
        const inside = centre >= threshold;
        const pairs: Array<[number, number]> =
          index === 5
            ? inside
              ? [[0, 3], [1, 2]]
              : [[0, 1], [2, 3]]
            : inside
              ? [[0, 1], [2, 3]]
              : [[0, 3], [1, 2]];
        for (const [a, b] of pairs) segments.push([edge(a), edge(b)]);
        continue;
      }

      const pair = CASES[index]![0];
      if (pair) segments.push([edge(pair[0]!), edge(pair[1]!)]);
    }
  }

  // Chain segments into polylines. Neighbouring cells produce the same vertex for
  // a shared edge, but not necessarily in the same direction, so each segment is
  // joined at whichever end matches.
  const byKey = new Map<string, number[]>();
  segments.forEach((segment, i) => {
    for (const p of segment) {
      const k = key(p);
      const list = byKey.get(k);
      if (list) list.push(i);
      else byKey.set(k, [i]);
    }
  });

  const used = new Uint8Array(segments.length);
  const other = (segment: Segment, point: Pt): Pt => (key(segment[0]) === key(point) ? segment[1] : segment[0]);
  /**
   * Best unused segment leaving `point`. Where four cells meet, several segments
   * share the corner vertex; picking the one that continues straightest keeps the
   * ring from turning in on itself at a corner, which used to cut a square in half.
   */
  const next = (point: Pt, from: Pt | null): number => {
    let best = -1;
    let bestDot = -Infinity;
    for (const i of byKey.get(key(point)) ?? []) {
      if (used[i] === 1) continue;
      if (!from) return i;
      const to = other(segments[i]!, point);
      const ax = point.x - from.x;
      const ay = point.y - from.y;
      const bx = to.x - point.x;
      const by = to.y - point.y;
      const la = Math.hypot(ax, ay) || 1;
      const lb = Math.hypot(bx, by) || 1;
      const dot = (ax * bx + ay * by) / (la * lb);
      if (dot > bestDot) {
        bestDot = dot;
        best = i;
      }
    }
    return best;
  };

  const paths: Pt[][] = [];
  for (let i = 0; i < segments.length; i++) {
    if (used[i] === 1) continue;
    used[i] = 1;
    const path: Pt[] = [segments[i]![0], segments[i]![1]];
    // Grow forward from the tail.
    for (;;) {
      const tail = path[path.length - 1]!;
      if (key(tail) === key(path[0]!)) break;
      const j = next(tail, path[path.length - 2]!);
      if (j < 0) break;
      used[j] = 1;
      path.push(other(segments[j]!, tail));
    }
    // Then backwards from the head, in case this segment sat mid-chain.
    for (;;) {
      const head = path[0]!;
      if (key(head) === key(path[path.length - 1]!)) break;
      const j = next(head, path[1]!);
      if (j < 0) break;
      used[j] = 1;
      path.unshift(other(segments[j]!, head));
    }
    if (key(path[0]!) === key(path[path.length - 1]!)) path.pop();
    if (path.length >= 4 && Math.abs(shoelace(path)) >= 1) paths.push(path);
  }
  return paths;
}

/** Signed area of a closed ring; used to drop the single-cell specks the blur
 *  leaves at sharp corners. */
function shoelace(points: readonly Pt[]): number {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2;
}
