/**
 * Reshape a block by moving its outline nodes.
 *
 * A block is stored in machine units (0.1 mm, +Y up) while sewing works on a
 * pixel region, so a node edit has to go back through the same projection the
 * pipeline used: mask → region → the shared classifier/sewer. Doing it any other
 * way would give an edited shape a different sewing style than the original.
 */
import type { Pt } from './trace';

/** Projection the pipeline used, so node edits can be mapped back to pixels. */
export interface Projection {
  width: number;
  height: number;
  /** Design width in mm; a machine unit is 0.1 mm. */
  designWidthMm: number;
}

/** Machine units → pixel coordinates. Inverse of the pipeline's `toMachine`. */
export function toPixels(points: readonly Pt[], projection: Projection): Pt[] {
  const scale = (projection.designWidthMm * 10) / projection.width;
  const cx = projection.width / 2;
  const cy = projection.height / 2;
  return points.map((p) => ({ x: p.x / scale + cx, y: -p.y / scale + cy }));
}

/** Pixels → machine units. Same projection as the pipeline, for dragging back. */
export function toMachine(point: Pt, projection: Projection): Pt {
  const scale = (projection.designWidthMm * 10) / projection.width;
  // `+ 0` folds -0 into 0: a centre node would otherwise compare unequal to {x:0}.
  return {
    x: Math.round((point.x - projection.width / 2) * scale) + 0,
    y: Math.round(-(point.y - projection.height / 2) * scale) + 0,
  };
}

/** Even-odd scanline fill of a closed polygon, into a full-size mask. */
export function maskFromPolygon(
  points: readonly Pt[],
  width: number,
  height: number,
): Uint8Array {
  const mask = new Uint8Array(width * height);
  if (points.length < 3) return mask;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    if (point.y < minY) minY = point.y;
    if (point.y > maxY) maxY = point.y;
  }
  const y0 = Math.max(0, Math.floor(minY));
  const y1 = Math.min(height - 1, Math.ceil(maxY));
  const crossings: number[] = [];
  for (let y = y0; y <= y1; y++) {
    const scanY = y + 0.5;
    crossings.length = 0;
    for (let i = 0; i < points.length; i++) {
      const a = points[i]!;
      const b = points[(i + 1) % points.length]!;
      if (a.y === b.y) continue;
      const lo = Math.min(a.y, b.y);
      const hi = Math.max(a.y, b.y);
      if (scanY < lo || scanY >= hi) continue;
      crossings.push(a.x + ((scanY - a.y) * (b.x - a.x)) / (b.y - a.y));
    }
    if (crossings.length < 2) continue;
    crossings.sort((lhs, rhs) => lhs - rhs);
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const from = Math.max(0, Math.ceil(crossings[i]! - 0.5));
      const to = Math.min(width - 1, Math.floor(crossings[i + 1]! - 0.5));
      for (let x = from; x <= to; x++) mask[y * width + x] = 1;
    }
  }
  return mask;
}

/** True when the edit kept enough points to still be a polygon. */
export function isUsablePolygon(points: readonly Pt[]): boolean {
  return points.length >= 3;
}

/** A draggable outline node; smooth nodes curve the segments on both sides. */
export interface HandleNode extends Pt {
  smooth?: boolean;
}

/**
 * Catmull-Rom style sampling of a closed node loop.
 *
 * A corner node pulls the segment toward a straight line, a smooth node uses
 * the tangent through its neighbours. Sampling here (instead of at draw time)
 * means the re-sew, the preview curve and the hit test all agree on one shape.
 */
export function sampleNodePath(nodes: readonly HandleNode[], perSegment = 10): Pt[] {
  if (nodes.length < 3) return nodes.map((node) => ({ x: node.x, y: node.y }));
  const n = nodes.length;
  const tangent = (index: number): Pt => {
    const prev = nodes[(index - 1 + n) % n]!;
    const next = nodes[(index + 1) % n]!;
    return { x: (next.x - prev.x) / 6, y: (next.y - prev.y) / 6 };
  };
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = nodes[i]!;
    const b = nodes[(i + 1) % n]!;
    const smoothA = a.smooth === true;
    const smoothB = b.smooth === true;
    if (!smoothA && !smoothB) {
      out.push({ x: a.x, y: a.y });
      continue;
    }
    const ta = tangent(i);
    const tb = tangent((i + 1) % n);
    const c1 = smoothA ? { x: a.x + ta.x, y: a.y + ta.y } : { x: a.x + (b.x - a.x) / 3, y: a.y + (b.y - a.y) / 3 };
    const c2 = smoothB ? { x: b.x - tb.x, y: b.y - tb.y } : { x: b.x - (b.x - a.x) / 3, y: b.y - (b.y - a.y) / 3 };
    for (let step = 0; step < perSegment; step++) {
      const t = step / perSegment;
      const u = 1 - t;
      out.push({
        x: u * u * u * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * b.x,
        y: u * u * u * a.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * b.y,
      });
    }
  }
  return out;
}

/**
 * Thin a contour down to a number of draggable handles.
 *
 * A traced outline has a point every couple of tenths of a millimetre: drawing a
 * handle for each one buries the shape in squares and makes it impossible to grab
 * the one you mean. Even sampling keeps the silhouette recognisable while giving
 * the mouse something to hit.
 */
export function handlePoints(points: readonly Pt[], maxHandles = 28): HandleNode[] {
  if (points.length <= maxHandles) return points.map((point) => ({ ...point }));
  const step = points.length / maxHandles;
  const out: Pt[] = [];
  for (let i = 0; i < maxHandles; i++) {
    const point = points[Math.floor(i * step)]!;
    out.push({ x: point.x, y: point.y });
  }
  return out;
}
