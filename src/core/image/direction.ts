import type { Region } from './mask';

/**
 * How flat a region has to be before its own long axis is trusted.
 *
 * A circle has equal eigenvalues and no meaningful axis; letting PCA pick one
 * would make a round button sew in a direction decided by pixel noise. The
 * samples in `docs/stitch-direction-study.md` only rotate the stitch direction
 * for elongated shapes (wings, leaves, strokes), so squarish regions keep the
 * global angle.
 */
const MIN_ELONGATION = 1.35;

/** Regions smaller than this are speckle; their angle would be noise. */
const MIN_AREA = 60;

export interface RegionDirection {
  /** Major-axis angle in radians, measured in image space (y down). */
  angle: number;
  /** sqrt(λ1/λ2) of the mask covariance. 1 is a circle. */
  elongation: number;
  /** Mask area, used as the weight when averaging a bucket. */
  weight: number;
}

/** Principal axis of a filled mask, or null when the shape is too round. */
export function regionDirection(region: Region): RegionDirection | null {
  if (region.area < MIN_AREA) return null;
  const { mask, w, h } = region;
  let n = 0;
  let sx = 0;
  let sy = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if ((mask[y * w + x] ?? 0) === 0) continue;
      n++;
      sx += x;
      sy += y;
    }
  }
  if (n < MIN_AREA) return null;
  const mx = sx / n;
  const my = sy / n;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if ((mask[y * w + x] ?? 0) === 0) continue;
      const dx = x - mx;
      const dy = y - my;
      xx += dx * dx;
      yy += dy * dy;
      xy += dx * dy;
    }
  }
  xx /= n;
  yy /= n;
  xy /= n;
  const trace = xx + yy;
  const diff = Math.sqrt((xx - yy) ** 2 + 4 * xy * xy);
  const l1 = (trace + diff) / 2;
  const l2 = Math.max(1e-6, (trace - diff) / 2);
  const elongation = Math.sqrt(l1 / l2);
  if (elongation < MIN_ELONGATION) return null;
  // Eigenvector for the larger eigenvalue.
  const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
  return { angle, elongation, weight: n };
}

/**
 * One stitch direction per elongated region, merged while they stay close.
 *
 * Regions are visited largest first. A region joins the first existing cluster
 * whose direction is within half a bucket (7.5° by default); otherwise it starts
 * a new one. That is what makes adjacent colour bands agree (they differ by only
 * a few degrees) while a wing sector that turns 30° still gets its own
 * direction — a fixed grid would split two bands that straddle a bin edge.
 */
export function planRegionDirections(
  regions: readonly Region[],
  fallbackAngle: number,
  bucketDeg = 15,
): Map<Region, number> {
  const tolerance = (bucketDeg * Math.PI) / 360;
  type Cluster = { angle: number; cos: number; sin: number; weight: number };
  const clusters: Cluster[] = [];
  const assigned = new Map<Region, number>();

  const distance = (a: number, b: number) => {
    const d = Math.abs(a - b) % Math.PI;
    return d > Math.PI / 2 ? Math.PI - d : d;
  };

  for (const region of [...regions].sort((a, b) => b.area - a.area)) {
    const dir = regionDirection(region);
    if (!dir) continue;
    let index = -1;
    for (let i = 0; i < clusters.length; i++) {
      if (distance(clusters[i]!.angle, dir.angle) <= tolerance) {
        index = i;
        break;
      }
    }
    if (index < 0) {
      clusters.push({
        angle: dir.angle,
        cos: Math.cos(2 * dir.angle) * dir.weight,
        sin: Math.sin(2 * dir.angle) * dir.weight,
        weight: dir.weight,
      });
      index = clusters.length - 1;
    } else {
      const cluster = clusters[index]!;
      cluster.cos += Math.cos(2 * dir.angle) * dir.weight;
      cluster.sin += Math.sin(2 * dir.angle) * dir.weight;
      cluster.weight += dir.weight;
      cluster.angle = 0.5 * Math.atan2(cluster.sin, cluster.cos);
    }
    assigned.set(region, index);
  }

  const out = new Map<Region, number>();
  for (const region of regions) {
    const index = assigned.get(region);
    out.set(region, index === undefined ? fallbackAngle : clusters[index]!.angle);
  }
  return out;
}
