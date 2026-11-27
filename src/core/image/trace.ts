/**
 * Contour extraction and smoothing.
 *
 * The mask is exact but pixel-staircased. Filling straight from it gives ragged
 * edges, so outlines are traced as polygons, simplified, then smoothed. That
 * also answers the "vectorised line art has uneven stroke width" problem: the
 * unevenness comes from following every pixel step, and a simplifier plus a
 * Chaikin pass removes exactly that.
 */

export interface Pt {
  x: number;
  y: number;
}

/**
 * Trace the boundary of every set-pixel area as closed polylines in pixel-corner
 * coordinates. Contours wind clockwise in image space (y down).
 */
export function traceMask(mask: Uint8Array, w: number, h: number): Pt[][] {
  // Directed unit edges keyed by their start corner.
  const edges = new Map<number, number[]>();
  const key = (x: number, y: number) => y * (w + 2) + x;

  const addEdge = (x0: number, y0: number, x1: number, y1: number) => {
    const k = key(x0, y0);
    const list = edges.get(k);
    if (list) list.push(x1, y1);
    else edges.set(k, [x1, y1]);
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x] === 0) continue;
      // Outside above -> top edge left to right.
      if (y === 0 || mask[(y - 1) * w + x] === 0) addEdge(x, y, x + 1, y);
      // Outside right -> right edge downward.
      if (x === w - 1 || mask[y * w + x + 1] === 0) addEdge(x + 1, y, x + 1, y + 1);
      // Outside below -> bottom edge right to left.
      if (y === h - 1 || mask[(y + 1) * w + x] === 0) addEdge(x + 1, y + 1, x, y + 1);
      // Outside left -> left edge upward.
      if (x === 0 || mask[y * w + x - 1] === 0) addEdge(x, y + 1, x, y);
    }
  }

  const contours: Pt[][] = [];
  const stride = w + 2;
  for (const [startKey, startList] of edges) {
    const sx = startKey % stride;
    const sy = (startKey - sx) / stride;
    while (startList.length >= 2) {
      // Walk until the path returns to where it began.
      const path: Pt[] = [{ x: sx, y: sy }];
      let cx = sx;
      let cy = sy;

      for (;;) {
        const list = edges.get(key(cx, cy));
        if (!list || list.length < 2) break;
        const nx = list.shift()!;
        const ny = list.shift()!;
        cx = nx;
        cy = ny;
        if (cx === sx && cy === sy) break;
        path.push({ x: cx, y: cy });
      }

      if (path.length >= 4) contours.push(path);
    }
  }
  return contours;
}

/** Perpendicular distance from point to segment. */
function pointSegmentDistance(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Douglas-Peucker on an open polyline, iteratively (no recursion depth risk). */
export function simplifyOpen(points: readonly Pt[], tolerance: number): Pt[] {
  if (points.length <= 2) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];

  while (stack.length > 0) {
    const [first, last] = stack.pop()!;
    let maxDist = 0;
    let index = -1;
    for (let i = first + 1; i < last; i++) {
      const d = pointSegmentDistance(points[i], points[first], points[last]);
      if (d > maxDist) {
        maxDist = d;
        index = i;
      }
    }
    if (index !== -1 && maxDist > tolerance) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }

  const out: Pt[] = [];
  for (let i = 0; i < points.length; i++) if (keep[i]) out.push(points[i]);
  return out;
}

/**
 * Douglas-Peucker for a closed loop. A loop has no natural endpoints, so split
 * it at the vertex farthest from the first point and simplify both halves.
 */
export function simplifyClosed(points: readonly Pt[], tolerance: number): Pt[] {
  if (points.length <= 4) return points.slice();
  let far = 0;
  let farDist = -1;
  for (let i = 1; i < points.length; i++) {
    const d = Math.hypot(points[i].x - points[0].x, points[i].y - points[0].y);
    if (d > farDist) {
      farDist = d;
      far = i;
    }
  }
  const firstHalf = simplifyOpen(points.slice(0, far + 1), tolerance);
  const secondHalf = simplifyOpen(points.slice(far), tolerance);
  // Drop the duplicated split point.
  return firstHalf.concat(secondHalf.slice(1, -1));
}

/**
 * Chaikin corner cutting. One or two passes turn a polygon into a smooth curve
 * without overshoot (unlike Catmull-Rom on integer pixel corners, which bulges
 * on concave corners).
 */
export function chaikin(points: readonly Pt[], iterations = 2, closed = true): Pt[] {
  let current = points.slice();
  for (let pass = 0; pass < iterations; pass++) {
    const out: Pt[] = [];
    const n = current.length;
    if (n < 3) return current;
    if (closed) {
      for (let i = 0; i < n; i++) {
        const a = current[i];
        const b = current[(i + 1) % n];
        out.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
        out.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
      }
    } else {
      out.push(current[0]);
      for (let i = 0; i < n - 1; i++) {
        const a = current[i];
        const b = current[i + 1];
        out.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
        out.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
      }
      out.push(current[n - 1]);
    }
    current = out;
  }
  return current;
}

/** Walk a closed loop and emit points at a fixed arc-length spacing. */
export function resampleClosed(points: readonly Pt[], spacing: number): Pt[] {
  const n = points.length;
  if (n < 3 || spacing <= 0) return points.slice();

  const total = polygonPerimeter(points);
  if (total <= 0) return points.slice();

  const count = Math.max(3, Math.round(total / spacing));
  const step = total / count;
  const out: Pt[] = [];

  let segment = 0;
  let segStart = 0;
  let segLength = Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y);

  for (let i = 0; i < count; i++) {
    const target = i * step;
    while (segment < n - 1 && segStart + segLength < target) {
      segStart += segLength;
      segment++;
      const a = points[segment];
      const b = points[(segment + 1) % n];
      segLength = Math.hypot(b.x - a.x, b.y - a.y);
    }
    const a = points[segment];
    const b = points[(segment + 1) % n];
    const t = segLength > 0 ? Math.min(1, Math.max(0, (target - segStart) / segLength)) : 0;
    out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  return out;
}

export function polygonArea(points: readonly Pt[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

export function polygonPerimeter(points: readonly Pt[]): number {
  let total = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return total;
}

/** Even-odd point-in-polygon test. */
export function pointInPolygon(x: number, y: number, polygon: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
