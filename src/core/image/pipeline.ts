/**
 * The image -> Pattern pipeline.
 *
 * Order matters:
 *   1. knock out the background so it is not sewn
 *   2. crop to content so the design uses the whole hoop
 *   3. reduce to a small palette (k-means in Lab)
 *   4. denoise the index map (removes quantisation confetti)
 *   5. cut regions, fill their holes
 *   6. optionally split high-variance regions into gradient bands
 *   7. order blocks to minimise colour changes, then sew each one
 *
 * Everything is expressed in millimetres at the API boundary and converted to
 * embroidery units (0.1 mm) exactly once, at the end.
 */

import { type Pattern, type Stitch } from '../types';
import { generateTack, outerContour, smoothContours, strokeCentreline } from './applique';
import { rgbToLab, type RGB } from './color';
import {
  composePattern,
  limitBlockColors,
  type BlockKind,
  type ComposeStats,
  type DesignBlock,
} from './design';
import {
  generateFill,
  generateMotif,
  generateOutline,
  generateRadial,
  generateSatin,
  generateSpiral,
  generateUnderlay,
  generateUnderlayParts,
  regionAxis,
  type FillParams,
} from './fill';
import { generateContourFill } from './contour';
import { generateMultiAngle } from './multiangle';
import { generatePhotoFill, luminanceField, type PhotoField } from './photo';
import { generateTurningSatin } from './turning';
import { splitRegionBetweenColours, splitRegionByGradient } from './gradient';
import { componentRegions, extractRegions, fillCoveredHoles, smoothIndices, type Region } from './mask';
import { preprocessImage } from './preprocess';
import { bridgeAroundHole, crossesBareFabric, holeLoops } from './route';
import { absorbSmallComponents } from './region';
import { planRegionDirections, regionDirection } from './direction';
import { TRANSPARENT, quantize } from './quantize';
import { polygonPerimeter, type Pt } from './trace';

/** Everything a block can be, for the statistics panel and the preview legend. */
export type { BlockKind } from './design';


export interface PipelineOptions {
  /** Palette size (2..24). More colours means more thread changes. */
  maxColors: number;
  /** Finished design width in millimetres. */
  designWidthMm: number;
  /** Length of one tatami stitch, in millimetres. */
  stitchLengthMm: number;
  /** Distance between fill rows; smaller is denser. */
  rowSpacingMm: number;
  /** Fill direction in degrees. 45 is the classic default. */
  angleDeg: number;
  /**
   * Tatami stitch phase from row to row, as a fraction of one stitch (0..0.99).
   *
   * Wilcom exposes this as the A/B/C offset: 0, 1/3 and 2/3. Zero lines the
   * needle drops up into columns and the fill reads as ribbed; a third lands
   * every stitch between the two below it.
   */
  stitchOffset: number;
  /** Row-to-row position wobble, as a fraction of row spacing (0..0.5). */
  rowJitter: number;
  /** Sew a running-stitch border along each region's smoothed contour. */
  outline: boolean;
  /** Sew a sparse underlay below the fill. */
  underlay: boolean;
  /** Split strong colour ramps into bands of neighbouring threads. */
  gradient: boolean;
  /** How many flat bands a gradient may use. */
  gradientBands: number;
  /**
   * Optional two-colour ramp. When both ends are set, gradient regions are
   * restricted to that ramp and their bands interpolate between the two
   * colours; otherwise the region's own principal axis is used.
   */
  gradientFrom: RGB | null;
  gradientTo: RGB | null;
  /**
   * Hand-picked swatches. When non-empty, quantisation snaps every pixel to the
   * nearest one of these instead of running k-means, so the operator decides the
   * palette and the picture cannot invent a colour of its own.
   */
  customPalette: RGB[];
  /** Majority-filter passes over the index map. */
  smoothPasses: number;
  /**
   * Run the bitmap clean-up (auto levels + edge-preserving smoothing) before
   * colour reduction. This is the "Auto Trace to Vectors" prep step that makes a
   * photograph behave like flat artwork: without it JPEG noise and paper texture
   * quantise into speckles, and every speckle becomes a stitched island.
   */
  preprocess: boolean;
  /**
   * Merge palette entries closer than this in Lab (CIEXYZ ΔE). 0 keeps every
   * cluster k-means found, however close two of them are.
   */
  minColourDelta: number;
  /** Background handling. */
  background: 'off' | 'auto' | 'white';
  /** Drop regions smaller than this fraction of the image. */
  minRegionRatio: number;
  /** Shapes narrower than this get satin instead of tatami. */
  satinMaxWidthMm: number;
  /** Contour simplification tolerance, in pixels. */
  simplifyTolerance: number;
  /** Insert a trim before jumps longer than this. */
  trimThresholdMm: number;
  /** Appliqué mode: large shapes become patches sewn in three passes. */
  applique: boolean;
  /** A shape must cover at least this fraction of the sewn area to be a patch. */
  appliqueMinRatio: number;
  /** Width of the zigzag that locks the cut edge down, in millimetres. */
  appliqueTackWidthMm: number;
  /** Pitch of the placement run, in millimetres. */
  appliquePlacementSpacingMm: number;
  /** Never treat a region that runs to the edge of the design as a patch. */
  appliqueSkipEdge: boolean;
  /**
   * Strokes narrower than this are sewn as a single running line down the
   * middle instead of being filled. 0 disables the test.
   */
  strokeMaxWidthMm: number;
  /**
   * Supersampling factor applied before segmentation: 1 keeps the picture at its
   * own size, 2–3× trace on a finer grid. A low-resolution webp has stair-stepped
   * edges, and tracing at 2× turns them into smooth curves instead of leaving a
   * jagged rubber band around every shape.
   */
  precision: number;
  /**
   * Raise the working resolution automatically when the source is too coarse for
   * the finished size. A 260 px picture pulled to 100 mm is 2.6 px/mm; one fill
   * row is 0.4 mm, i.e. a single pixel, so letters turn into hatching. Upscaling
   * cannot add detail, but it gives the tracer and the row sampler room to work.
   */
  autoResolution: boolean;
  /** Pixel density the auto-upscale aims for, in pixels per finished millimetre. */
  targetPxPerMm: number;
  /**
   * Anything whose smaller side is under this many millimetres is sewn as a
   * dense zigzag instead of tatami: at a 0.4 mm row spacing a 1.5 mm highlight
   * has room for two rows, and the row filter used to throw both away.
   */
  smallDetailMm: number;
  /**
   * Pull compensation in millimetres: how much wider than the drawn shape a
   * block is sewn, to pre-pay for the fabric drawing in.
   */
  pullCompensationMm: number;
  /** Run an edge line and a centre line under the sparse underlay fill. */
  underlayLines: boolean;
  /**
   * Follow the shape's medial axis (skeleton) instead of a straight centre line
   * on elongated shapes — Wilcom's DMSkeletonInterface.
   */
  underlaySkeleton: boolean;
  /**
   * Tie the thread off at the start and end of every block. A block that begins
   * and ends with bare needle drops works loose in the wash; three short
   * stitches back over themselves are what the machine manuals call a lock.
   */
  lockStitch: boolean;
  /**
   * Drop stitches shorter than this (mm). Below ~0.5 mm the two needle holes
   * overlap and the thread cuts the fabric instead of lying on it.
   */
  minStitchMm: number;
  /** Reorder colour passes so the needle ends each one near the next. */
  optimiseTravel: boolean;
  /**
   * Sew around a hole instead of jumping over it. A fill row stops at the hole
   * (a seed, the white of an eye) and ordinarily jumps to the far side; walking
   * the needle along the hole's edge keeps the run continuous, which is what
   * Wilcom calls a complex fill.
   */
  aroundHoles: boolean;
  /**
   * Sew a block that lives inside another block (a seed in the melon, a highlight
   * in an eye) after its container. The fill pads under the hole, so the island
   * ends up on top with a crisp edge.
   */
  islandsLast: boolean;
  /**
   * Let elongated blocks choose their own stitch direction from their long
   * axis, grouped into 15° buckets. Squarish blocks keep `angleDeg`.
   */
  autoAngle: boolean;
  /**
   * How a large area is covered. Tatami is the workhorse; the others are the
   * Wilcom fill objects that break up the corduroy look of a big flat region.
   */
  fillStyle: FillStyle;
}

/** Fill object used for ordinary large areas. */
export type FillStyle = 'tatami' | 'multi' | 'turning' | 'radial' | 'spiral' | 'contour' | 'motif' | 'photo';

export const DEFAULT_OPTIONS: PipelineOptions = {
  maxColors: 10,
  designWidthMm: 100,
  stitchLengthMm: 4,
  rowSpacingMm: 0.4,
  angleDeg: 45,
  stitchOffset: 1 / 3,
  rowJitter: 0.2,
  outline: true,
  underlay: true,
  gradient: true,
  gradientBands: 4,
  gradientFrom: null,
  gradientTo: null,
  customPalette: [],
  smoothPasses: 1,
  preprocess: true,
  minColourDelta: 5,
  background: 'auto',
  minRegionRatio: 0.0004,
  satinMaxWidthMm: 2.2,
  simplifyTolerance: 0.9,
  trimThresholdMm: 8,
  applique: false,
  appliqueMinRatio: 0.06,
  appliqueTackWidthMm: 1.6,
  appliquePlacementSpacingMm: 3,
  appliqueSkipEdge: false,
  strokeMaxWidthMm: 2.6,
  precision: 1,
  autoResolution: true,
  targetPxPerMm: 6,
  smallDetailMm: 3,
  pullCompensationMm: 0.15,
  underlayLines: true,
  underlaySkeleton: true,
  lockStitch: true,
  minStitchMm: 0.5,
  optimiseTravel: true,
  aroundHoles: true,
  islandsLast: true,
  autoAngle: false,
  fillStyle: 'tatami',
};

/**
 * Patches are sewn one after another with a physical stop between processes,
 * so a design with dozens of them is not actually makeable. Cap it.
 */
const MAX_PATCHES = 6;

export interface PipelineStats extends ComposeStats {
  ms: number;
  /** Narrowest detail found in the drawing, in millimetres. 0 when unknown. */
  minFeatureMm: number;
  /** Design width at which that detail still gets enough rows to be sewn. */
  suggestedWidthMm: number;
}

/** One sewn colour block, in machine space, ready for the writers. */
export interface StitchBlock {
  color: RGB;
  kind: BlockKind;
  stitches: Stitch[];
}

export interface PipelineResult {
  pattern: Pattern;
  /** Editable source of the pattern: recolour, hide or merge, then recompose. */
  blocks: DesignBlock[];
  stats: PipelineStats;
  /** Where the design sits relative to the source image, for previews. */
  source: {
    width: number;
    height: number;
    crop: { x: number; y: number; w: number; h: number };
    /** The colour that was knocked out, or null when the background was kept. */
    background: RGB | null;
    /** Detail of the source at the finished size, before any auto upscale. */
    pxPerMm: number;
    /** Upscale factor the pipeline settled on (1 = untouched). */
    resolutionFactor: number;
  };
}

export interface ImageLike {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** A block while the pipeline is still placing it; `group` is drop after. */
type WorkingBlock = DesignBlock & { group: number };

export function imageToPattern(image: ImageLike, options: Partial<PipelineOptions> = {}): PipelineResult {
  const started = performance.now();
  const opts: PipelineOptions = { ...DEFAULT_OPTIONS, ...options };
  // Photo stitch carries its shading in the stitch density, so it must not also
  // be split into colour bands: one thread, many densities. Forcing a single
  // palette entry is what makes the grey come from the fabric showing through.
  if (opts.fillStyle === 'photo') {
    opts.gradient = false;
    // Photo mode carries its shading in density, but it still needs a few shades
    // to hold the big tonal steps: one thread alone read as a wire mesh.
    opts.maxColors = Math.min(opts.maxColors, 5);
    // Auto background detection samples the border: on a photo the border is the
    // brightest part of the subject too, so it would eat the highlight (a sphere
    // came out as a crescent). Photo mode keeps the frame instead.
    if (opts.background === 'auto') opts.background = 'off';
    // No underlay: photo rows are already denser than any underlay, and each
    // shade band's edge run showed through the sparse rows as petal-shaped rims.
    opts.underlay = false;
    opts.underlayLines = false;
  }

  const prepared = prepareImage(image, opts);
  const { data, width, height, crop } = prepared;

  // Photo stitch reads brightness from the prepared pixels, before quantization:
  // the palette is what we want to ignore in that mode.
  let photoField: PhotoField | undefined;
  if (opts.fillStyle === 'photo') {
    const luma = luminanceField(data, width, height);
    // Bright paper is thread we do not want: a photo sits on a frame, and sewing
    // that frame turns the picture into a wire mesh. This is the same "no thread
    // here" decision as background knockout, but keyed on brightness instead of
    // the border colour, so a lit subject keeps its highlight.
    for (let i = 0; i < luma.length; i++) {
      // 0.9 rather than 1.0: paper in a photo is never pure white (a JPEG backdrop
      // sits around 0.91) but a lit subject still tops out below this.
      if ((luma[i] ?? 0) >= 0.9) data[i * 4 + 3] = 0;
    }
    photoField = { luma, width };
  }

  const quantization = quantize(data, width, height, {
    count: Math.max(1, Math.min(24, opts.maxColors)),
    palette: opts.customPalette && opts.customPalette.length > 0 ? opts.customPalette : undefined,
    minColourDelta: opts.minColourDelta,
  });

  let indices = quantization.indices;
  if (opts.smoothPasses > 0) {
    indices = smoothIndices(indices, width, height, opts.smoothPasses);
  }

  const minArea = Math.max(16, Math.round(width * height * opts.minRegionRatio));
  // Specks are merged into the neighbour they belong to before the region cutter
  // runs; dropping them instead left pinholes wherever the picture had one.
  if (minArea > 16) {
    absorbSmallComponents(indices, width, height, {
      minArea,
      paletteLab: quantization.paletteLab,
    });
  }
  const regions = extractRegions(indices, width, height, { minArea });

  const pxPerMm = width / opts.designWidthMm;
  const toPx = (mm: number) => mm * pxPerMm;

  const fillParams: FillParams = {
    rowSpacing: Math.max(1, toPx(opts.rowSpacingMm)),
    stitchLength: Math.max(1.5, toPx(opts.stitchLengthMm)),
    angle: (opts.angleDeg * Math.PI) / 180,
    inset: Math.max(0.5, toPx(opts.rowSpacingMm) * 0.5),
    stitchOffset: opts.stitchOffset,
    rowJitter: opts.rowJitter,
    pullCompensation: Math.max(0, toPx(opts.pullCompensationMm)),
  };

  const blocks: WorkingBlock[] = [];
  let groupCounter = 0;
  /** Narrowest region found so far, used for the recommended-size readout. */
  let minFeatureMm = Infinity;

  // Gradients cost threads. Give the biggest regions a shared budget of extra
  // shades so one photo-like ramp cannot turn a 10-colour design into 30
  // colour changes; flat artwork spends nothing because it is never split.
  const bandPlan = new Map<Region, number>();
  if (opts.gradient && opts.gradientBands >= 2) {
    // Gradient shades are extra threads, so they have to come out of the same
    // budget as the flat colours: with "keep 4 colours" the design must not end
    // up with 9 just because one region has a ramp in it.
    const baseColors = new Set(regions.map((region) => region.colorId)).size;
    let spare = Math.max(0, opts.maxColors - baseColors);
    const byArea = [...regions].sort((a, b) => b.area - a.area);
    for (const region of byArea) {
      if (spare < 1) break;
      if (region.area < width * height * 0.004) continue;
      const wanted = Math.min(opts.gradientBands, spare + 1);
      if (wanted < 2) continue;
      bandPlan.set(region, wanted);
      spare -= wanted - 1;
    }
  }

  // Appliqué: pick the patch layers before anything else, because a patch is
  // one piece of fabric ??it must not be split into gradient bands, and it is
  // sewn before the detail that sits on top of it.
  const patchSet = new Set<Region>();
  const patchRegions: Region[] = [];
  if (opts.applique) {
    const sewnArea = regions.reduce((sum, region) => sum + region.area, 0);
    const patchFloor = Math.max(minArea * 8, sewnArea * Math.max(0, opts.appliqueMinRatio));
    const candidates = [...regions]
      .filter((region) => region.area >= patchFloor)
      .sort((a, b) => b.area - a.area);
    for (const region of candidates) {
      if (patchRegions.length >= MAX_PATCHES) break;
      // A shape that sits inside an already selected patch is a detail sewn on
      // top of that patch, not a second piece of fabric: laying another patch
      // over the first would only hide it.
      const covered = patchRegions.some(
        (patch) =>
          region.x0 >= patch.x0 &&
          region.y0 >= patch.y0 &&
          region.x0 + region.w <= patch.x0 + patch.w &&
          region.y0 + region.h <= patch.y0 + patch.h,
      );
      if (covered) continue;
      // A backdrop that runs to every edge of the design would make the operator
      // lay a whole square of cloth under the artwork, with a stop to match. It
      // is a background, not an appliqué, so keep it out of the patch list.
      if (
        opts.appliqueSkipEdge &&
        region.w >= width * 0.95 &&
        region.h >= height * 0.95
      ) {
        continue;
      }
      patchSet.add(region);
      patchRegions.push(region);
    }
  }
  const patchBlocks: WorkingBlock[] = [];

  // Direction must be decided for the whole picture before any region is sewn:
  // two adjacent bands that differ by 5° have to land in the same bucket, and a
  // region cannot know that on its own.
  const regionDirections = opts.autoAngle ? planRegionDirections(regions, fillParams.angle) : null;

  for (const region of regions) {
    if (patchSet.has(region)) continue;
    const quantColor = quantization.palette[region.colorId] ?? ([128, 128, 128] as RGB);
    const group = groupCounter++;

    let bands: { mask: Uint8Array; color: RGB }[] | null = null;
    const wanted = bandPlan.get(region);
    if (wanted) {
      const pair = opts.gradientFrom && opts.gradientTo ? { from: opts.gradientFrom, to: opts.gradientTo } : null;
      const split = pair
        ? splitRegionBetweenColours(region, data, width, {
            bands: wanted,
            from: pair.from,
            to: pair.to,
            minSpread: 8,
            minArea: Math.max(400, minArea * 4),
          })
        : splitRegionByGradient(region, data, width, {
            bands: wanted,
            minSpread: 8,
            minArea: Math.max(400, minArea * 4),
          });
      if (split) {
        bands = split.masks.map((mask, i) => ({ mask, color: split.colors[i] ?? quantColor }));
      }
    }

    if (bands) {
      for (const band of bands) {
        const bandRegion: Region = { ...region, mask: band.mask };
        blocks.push(
          sewRegion(bandRegion, band.color, 'gradient', group, opts, fillParams, pxPerMm, undefined, photoField, regionDirections?.get(region)),
        );
      }
    } else {
      const contours = smoothContours(
        region.mask,
        region.w,
        region.h,
        opts.simplifyTolerance,
      );
      const measured = classifyKind(region, contours, opts, pxPerMm);
      // A sliver a millimetre long is antialiasing noise, not a shape.
      if (measured.skip) continue;
      // The narrowest detail in the drawing decides how small the design can be
      // sewn: a 1 mm dot needs about three rows of fill, so the row spacing has
      // to be under a third of it. Reported so the operator can see the limit
      // instead of discovering it on the machine.
      if (measured.meanWidthMm > 0 && Number.isFinite(measured.meanWidthMm)) {
        minFeatureMm = Math.min(
          minFeatureMm,
          Math.max(measured.meanWidthMm, Math.min(region.w, region.h) / pxPerMm),
        );
      }
      const fillRegion =
        measured.kind === 'fill' ? fillCoveredHoles(region, indices, width) : region;
      // A filled-under hole is not a boundary any more: tracing the old mask would
      // still put an underlay run and an outline around every seed, and each ring
      // costs a jump to reach. The seeds have their own blocks on top.
      const fillContours =
        fillRegion === region
          ? contours
          : smoothContours(fillRegion.mask, fillRegion.w, fillRegion.h, opts.simplifyTolerance);
      blocks.push(
        sewRegion(fillRegion, quantColor, measured.kind, group, opts, fillParams, pxPerMm, fillContours, photoField, regionDirections?.get(region)),
      );
    }
  }

  // Patches are laid down before anything sewn on top of them, largest first:
  // the backing piece goes first, details land on top later.
  for (const region of patchRegions) {
    const color = quantization.palette[region.colorId] ?? ([128, 128, 128] as RGB);
    patchBlocks.push(...sewPatch(region, color, opts, fillParams, pxPerMm));
  }

  // Group blocks so each thread is threaded once: order groups by where they
  // first appear top-to-bottom, and keep gradient bands touching.
  const groupOrder: { group: number; top: number; left: number; area: number }[] = [];
  const seenGroups = new Set<number>();
  for (const block of blocks) {
    if (seenGroups.has(block.group)) continue;
    seenGroups.add(block.group);
    const first = blocks.find((b) => b.group === block.group)!;
    groupOrder.push({ group: block.group, top: first.top, left: first.left, area: first.area });
  }
  groupOrder.sort((a, b) => (a.top === b.top ? a.left - b.left : a.top - b.top));

  const ordered: WorkingBlock[] = [...patchBlocks];
  for (const entry of groupOrder) {
    const members = blocks.filter((b) => b.group === entry.group);
    members.sort((a, b) => b.area - a.area);
    ordered.push(...members);
  }

  const scale = (opts.designWidthMm * 10) / width;
  const centreX = width / 2;
  const centreY = height / 2;
  const toMachine = (p: Pt): Pt => ({
    x: Math.round((p.x - centreX) * scale),
    y: Math.round(-(p.y - centreY) * scale),
  });

  // Hand the blocks to the composer in machine space. Everything after this
  // point ??recolouring, hiding, merging colours, thread ordering ??is pure
  // block manipulation, so the UI can re-sew without re-quantising the image.
  const seen = new Map<string, number>();
  const designBlocks: DesignBlock[] = ordered.map((block) => {
    const base = `${block.group}:${block.kind}`;
    const ordinal = seen.get(base) ?? 0;
    seen.set(base, ordinal + 1);
    return {
      id: `${base}:${ordinal}`,
      color: block.color,
      kind: block.kind,
      paths: block.paths.map((path) => path.map(toMachine)),
      area: block.area,
      top: block.top,
      left: block.left,
      sameColor: block.sameColor,
      stopBefore: block.stopBefore,
      patch: block.patch,
      fillPaths: block.fillPaths?.map((path) => path.map(toMachine)),
      contour: block.contour?.map((path) => path.map(toMachine)),
      widthEu: block.widthEu === undefined ? undefined : Math.round(block.widthEu),
    };
  });

  // The colour slider is a promise to the user: this many threads, no more.
  const capped = limitBlockColors(designBlocks, opts.maxColors);
  const composed = composePattern(capped, {
    trimThresholdMm: opts.trimThresholdMm,
    // Nothing longer than a pitch and a half: past that the thread bridges
    // between two needle holes instead of being held down by the fabric.
    maxStitchEu: Math.max(24, Math.round(opts.stitchLengthMm * 1.4 * 10)),
    // Anything shorter than half a millimetre is two needle holes on top of each
    // other: it tears the fabric rather than holding thread down.
    minStitchEu: Math.max(0, Math.round(opts.minStitchMm * 10)),
    optimiseTravel: opts.optimiseTravel,
    lockStitch: opts.lockStitch,
    islandsLast: opts.islandsLast,
  });

  const stats: PipelineStats = {
    ...composed.stats,
    ms: Math.round(performance.now() - started),
    minFeatureMm: Number.isFinite(minFeatureMm) ? Math.round(minFeatureMm * 10) / 10 : 0,
    suggestedWidthMm: Number.isFinite(minFeatureMm)
      ? Math.round((opts.designWidthMm * Math.max(1, Math.max(1.2, opts.rowSpacingMm * 3) / minFeatureMm)) / 5) * 5
      : opts.designWidthMm,
  };

  return {
    pattern: composed.pattern,
    blocks: capped,
    stats,
    source: {
      width: image.width,
      height: image.height,
      crop,
      background: prepared.background,
      pxPerMm: prepared.pxPerMm,
      resolutionFactor: prepared.factor,
    },
  };
}

/**
 * Cut a stitched path wherever it runs over a hole.
 *
 * Tatami rows and satin chords are straight lines between two points on the
 * shape. When the shape has a hole in between — the white highlight inside an eye
 * — that straight line is sewn straight across the hole, which is the big "X"
 * that made a hand-selected eye look broken. Cutting the path there turns it
 * into a jump, so the thread stops before the hole instead of bridging it.
 */
function splitPathOutsideMask(path: Pt[], region: Region, pxPerMm: number, samples = 4): Pt[][] {
  if (path.length < 2) return [path];
  void pxPerMm;
  const at = (x: number, y: number): boolean => {
    const cx = Math.round(x);
    const cy = Math.round(y);
    if (cx < 0 || cy < 0 || cx >= region.w || cy >= region.h) return false;
    return region.mask[cy * region.w + cx] === 1;
  };
  // A row-to-row turn runs *along* the shape's edge: its middle samples fall on
  // outside pixels, but there is always fabric within a pixel or two. A stroke
  // that really crosses a hole (a seed, the white of an eye) passes through bare
  // fabric with nothing around. Only the second kind may cut the path — cutting on
  // "outside" alone turned every turn into its own fragment and every fill into
  // hundreds of jumps.
  const bare = (x: number, y: number): boolean => {
    if (at(x, y)) return false;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        if (at(x + dx, y + dy)) return false;
      }
    }
    return true;
  };
  const out: Pt[][] = [];
  let current: Pt[] = [path[0]!];
  for (let i = 1; i < path.length; i += 1) {
    const a = path[i - 1]!;
    const b = path[i]!;
    let crosses = false;
    for (let s = 1; s < samples; s += 1) {
      const t = s / samples;
      if (bare(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)) {
        crosses = true;
        break;
      }
    }
    if (crosses) {
      if (current.length >= 2) out.push(current);
      current = [b];
    } else {
      current.push(b);
    }
  }
  if (current.length >= 2) out.push(current);
  return out;
}

/** How a region's own geometry says it should be sewn. */interface KindGuess {
  kind: BlockKind;
  meanWidthMm: number;
  /** Too small to be worth a needle pass at all. */
  skip: boolean;
}

function classifyKind(
  region: Region,
  contours: Pt[][],
  opts: PipelineOptions,
  pxPerMm: number,
): KindGuess {
  const area = region.area;
  const axis = regionAxis(region);
  // Only the outside edge counts. Summing the hole contours as well inflates the
  // perimeter, and the mean width is 2 x area / perimeter: three little white
  // holes inside an eye made a 3 mm eye look like a 1.3 mm hairline, and the
  // whole selection was then sewn as one running line straight through it.
  const outer = outerContour(contours);
  const perimeter = outer.reduce((sum, c) => sum + polygonPerimeter(c), 0);
  // A drawn outline is a long narrow band whose bounding box spans the whole
  // drawing, so the PCA extents cannot tell it apart from a big fill. Mean
  // width (twice the area over the perimeter) can: a stroke is only a few
  // tenths of a millimetre wide however long it runs.
  const meanWidthMm = perimeter > 0 ? (2 * area) / perimeter / pxPerMm : Infinity;
  // A running line is for line art only. Past 1.2 mm the shape is a band that
  // has to be covered with satin, or the needle leaves bare fabric either side
  // of its single thread — an eye is exactly that case.
  const strokeWidthMm = Math.min(opts.strokeMaxWidthMm, 1.2);
  const isStroke = opts.strokeMaxWidthMm > 0 && meanWidthMm <= strokeWidthMm;
  // A stroke's perimeter is about twice its length. Below a millimetre and a
  // half there is nothing to see: those are the slivers left along colour
  // boundaries by antialiasing, and sewing them just adds needle noise.
  const strokeLengthMm = perimeter / 2 / pxPerMm;
  const skip = isStroke && strokeLengthMm < 1.5;
  // Width alone is not enough: a cheek is a small compact blob, not a line,
  // and sewing it as a single running line leaves it nearly invisible. Only
  // a shape that is many times longer than it is wide is really a stroke.
  const isElongated = meanWidthMm > 0 && strokeLengthMm >= meanWidthMm * 6;
  const isStrokeLine = isStroke && isElongated;
  // Satin only suits a shape that actually runs straight. Across a bent band the
  // chords fan out and leave bare wedges on the inside of the curve, which is why
  // a crescent-shaped eye came out with a pinwheel instead of coverage. A bent
  // band has to be tatami-filled row by row.
  const straightness = axis.majorExtent > 0 ? axis.majorExtent / Math.max(1, strokeLengthMm * pxPerMm) : 0;
  // A short bent band is safe to satin: the chords are only a few millimetres long,
  // so the fan-out on the inside of the curve is a fraction of a millimetre. This
  // is what lets lettering (a hook on 口, the tail of 具) sew as satin instead of
  // dissolving into a diagonal hatch.
  const shortBand = strokeLengthMm <= 8;
  const minStraight = shortBand ? 0.45 : 0.72;
  const isThin =
    !isStrokeLine &&
    straightness >= minStraight &&
    axis.minorExtent <= opts.satinMaxWidthMm * pxPerMm &&
    axis.majorExtent > axis.minorExtent * 2.2 &&
    area > 60;
  // A ring or a curved band has bounding-box extents as big as the whole
  // drawing, so `isThin` never fires for it and the band got hatched like a
  // solid area — long chords across the shape. Mean width sees it: for an
  // annulus it comes out as the band's own width.
  const isBand =
    !isStrokeLine &&
    !isThin &&
    straightness >= minStraight &&
    meanWidthMm <= opts.satinMaxWidthMm * 1.5 &&
    strokeLengthMm >= meanWidthMm * 2.5 &&
    area > 60;
  return {
    kind: isStrokeLine ? 'run' : isThin || isBand ? 'satin' : 'fill',
    meanWidthMm,
    skip,
  };
}

/**
 * One hand-made selection, sewn exactly like a recognised region.
 *
 * Manual mode used to build its own tatami pass, which meant a thin crescent (an
 * eye, a curl of hair) was hatched edge to edge instead of being filled across
 * its width, and the 0.35 mm inset ate the shape from both sides. Routing the
 * selection through the same classifier and the same `sewRegion` as the
 * automatic pipeline means a hand-drawn region behaves like a recognised one.
 */
export function buildBlockFromRegion(
  id: string,
  region: Region,
  color: RGB,
  opts: PipelineOptions,
  imageWidth: number,
  imageHeight: number,
): DesignBlock | null {
  const pieces = componentRegions(region.mask, region.w, region.h, 12).map((piece) => ({
    ...piece,
    // Back into picture coordinates, because that is the space the machine
    // mapping below is written in.
    x0: piece.x0 + region.x0,
    y0: piece.y0 + region.y0,
  }));
  if (pieces.length === 0) return null;

  const pxPerMm = imageWidth / Math.max(1, opts.designWidthMm);
  const fillParams: FillParams = {
    rowSpacing: Math.max(1, opts.rowSpacingMm * pxPerMm),
    stitchLength: Math.max(1.5, opts.stitchLengthMm * pxPerMm),
    angle: (opts.angleDeg * Math.PI) / 180,
    inset: Math.max(0.5, opts.rowSpacingMm * pxPerMm * 0.5),
    stitchOffset: opts.stitchOffset,
    rowJitter: opts.rowJitter,
    pullCompensation: Math.max(0, opts.pullCompensationMm * pxPerMm),
  };

  const scale = (opts.designWidthMm * 10) / imageWidth;
  const centreX = imageWidth / 2;
  const centreY = imageHeight / 2;
  const toMachine = (p: Pt): Pt => ({
    x: Math.round((p.x - centreX) * scale),
    y: Math.round(-(p.y - centreY) * scale),
  });

  const paths: Pt[][] = [];
  const fillPaths: Pt[][] = [];
  let outline: Pt[][] = [];
  let sewnKind: BlockKind = 'fill';
  let area = 0;
  let top = 0;
  let left = 0;
  let first = true;
  for (const piece of pieces) {
    const contours = smoothContours(piece.mask, piece.w, piece.h, opts.simplifyTolerance);
    if (contours.length === 0) continue;
    const measured = classifyKind(piece, contours, opts, pxPerMm);
    const sewn = sewRegion(
      piece,
      color,
      measured.kind,
      0,
      opts,
      fillParams,
      pxPerMm,
      contours,
      undefined,
      opts.autoAngle ? regionDirection(piece)?.angle : undefined,
    );
    area += sewn.area;
    if (first) {
      top = sewn.top;
      left = sewn.left;
      sewnKind = sewn.kind;
      first = false;
    }
    // Every piece is sewn before the needle moves to the next one, which is what
    // sewRegion already returns: its fill, then its outline.
    paths.push(...sewn.paths);
    fillPaths.push(...(sewn.fillPaths ?? []));
    const outer = outerContour(sewn.contour ?? []);
    if (outer.length > 0) outline.push(...outer);
  }
  if (paths.length === 0) return null;
  return {
    id,
    color: [...color] as RGB,
    kind: sewnKind,
    paths: paths.map((path) => path.map(toMachine)),
    area,
    top,
    left,
    fillPaths: fillPaths.length > 0 ? fillPaths.map((path) => path.map(toMachine)) : undefined,
    // Only the outside edges: a hole punched by a highlight is not the block's
    // boundary, and converting to satin or to a patch must follow the outside.
    contour: outline.length > 0 ? outline.map((path) => path.map(toMachine)) : undefined,
    widthEu: undefined,
  };
}

/** Cover a large area with the fill object the user picked. */
function fillByStyle(
  region: Region,
  params: FillParams,
  style: FillStyle,
  bandWidth: number,
  photo?: PhotoField,
): Pt[][] {
  if (style === 'turning') {
    // The band width is the object's satin width: a turning satin is a satin
    // border that follows the edge, and anything wider than one band is filled
    // with rows in the middle, the way a satin border on a fill looks.
    return generateTurningSatin(region, {
      width: Math.max(3, bandWidth),
      // A satin advances one row spacing per zigzag — not one stitch length, which
      // would stretch each rib into a sparse herringbone.
      advance: Math.max(1.2, params.rowSpacing),
      pullCompensation: params.pullCompensation ?? 0,
    });
  }
  if (style === 'radial') {
    return generateRadial(region, {
      spacing: params.rowSpacing,
      stitchLength: params.stitchLength,
      inset: params.inset,
    });
  }
  if (style === 'spiral') {
    return generateSpiral(region, {
      spacing: params.rowSpacing,
      stitchLength: params.stitchLength,
      inset: params.inset,
    });
  }
  if (style === 'multi') {
    return generateMultiAngle(region, params);
  }
  if (style === 'contour') {
    return generateContourFill(region, {
      rowSpacing: params.rowSpacing,
      stitchLength: params.stitchLength,
      inset: params.inset,
    });
  }
  if (style === 'motif') {
    // Four rows per motif: a cross stitched at one motif per 0.4 mm row would be
    // a solid block of thread, and at 20 rows it would read as a sparse grid.
    return generateMotif(region, {
      cell: Math.max(4, params.rowSpacing * 8),
      motif: 'cross',
      angle: params.angle,
    });
  }
  if (style === 'photo' && photo) {
    return generatePhotoFill(
      region,
      {
        rowSpacing: Math.max(1, params.rowSpacing),
        stitchLength: params.stitchLength,
        angle: params.angle,
        inset: params.inset,
      },
      photo,
    );
  }
  return generateFill(region, params);
}

/** Build paths for one region, then place them into the block list. */
function sewRegion(
  region: Region,
  color: RGB,
  kind: BlockKind,
  group: number,
  opts: PipelineOptions,
  baseFillParams: FillParams,
  pxPerMm: number,
  contours?: Pt[][],
  photo?: PhotoField,
  angleOverride?: number,
): WorkingBlock {
  // Auto direction is per region: only the angle changes, everything else stays
  // shared. A copy keeps the caller's object (and the next region) untouched.
  const fillParams: FillParams =
    angleOverride === undefined ? baseFillParams : { ...baseFillParams, angle: angleOverride };
  const paths: Pt[][] = [];
  /** Edge/centre runs, kept apart so the hole-splitting pass never touches them. */
  let underlayCover: Pt[][] = [];
  const area = region.area;
  const minSideMm = Math.min(region.w, region.h) / pxPerMm;
  /** What actually got sewn, which is not always the classification. */
  let sewnKind: BlockKind = kind;

  // Tracing the contour is the expensive part of a block, and the underlay, the
  // outline and the saved geometry all want it. Trace once, lazily: a running
  // line has no outline and should not pay for a trace it never uses.
  let traced: Pt[][] | null = contours ?? null;
  const getContours = (): Pt[][] =>
    (traced ??= smoothContours(region.mask, region.w, region.h, opts.simplifyTolerance));

  if (kind === 'run') {
    // Line art is a narrow band: walk down its middle. A hairline stroke gets a
    // single running line; a thicker one gets a zigzag band of its own width, so
    // the stroke is covered without filling the whole drawing with tatami.
    const perimeter = getContours().reduce((sum, c) => sum + polygonPerimeter(c), 0);
    const meanWidth = perimeter > 0 ? (2 * area) / perimeter : 1;
    const centre = strokeCentreline(outerContour(getContours()), {
      width: Math.max(1, meanWidth),
      advance: Math.max(1.4, fillParams.stitchLength * 0.5),
    });
    // 0.55 mm, not 0.9: an outlined cartoon character is drawn with a 0.6–0.8 mm
    // line, and a single stitch line down its middle left visible gaps at every
    // corner. A zigzag of the stroke's own width covers it.
    const wide = meanWidth / pxPerMm > 0.55;
    paths.push(
      ...(wide
        ? generateTack(centre, {
            width: meanWidth,
            advance: Math.max(1.2, fillParams.stitchLength * 0.55),
          })
        : centre),
    );
  } else if (minSideMm > 0 && minSideMm <= opts.smallDetailMm) {
    // A highlight dot 1.5 mm across cannot be tatami-filled at a 0.4 mm row
    // spacing: the inset and the minimum-span filter eat almost all of it, so the
    // needle made two or three passes and left the dot half bare. Zigzag across
    // the short axis instead — every pass is a chord that spans the shape.
    paths.push(
      ...generateSatin(region, {
        advance: Math.max(1, Math.min(region.w, region.h) / 6),
        inset: 0,
        pullCompensation: fillParams.pullCompensation,
      }),
    );
    // It is a satin pass, so say so: the block panel should not call it 填充.
    sewnKind = 'satin';
  } else if (kind === 'satin') {
    const axis = regionAxis(region);
    // Satin sews one band at a time across the short axis; the advance along the
    // long axis is what sets its density.
    if (opts.underlay) {
      paths.push(
        ...generateFill(region, {
          ...fillParams,
          rowSpacing: fillParams.rowSpacing * 3,
          stitchLength: fillParams.stitchLength * 2,
          angle: Math.atan2(axis.major.y, axis.major.x),
        }),
      );
    }
    paths.push(
      ...generateSatin(region, {
        advance: Math.max(1, 0.4 * pxPerMm),
        inset: Math.max(0, fillParams.rowSpacing * 0.4),
        pullCompensation: fillParams.pullCompensation,
      }),
    );
  } else {
    // Underlay is laid first and deliberately hugs the edge, so it must not go
    // through the hole-splitting pass below: its edge-run segments sit *on* the
    // boundary and would be chopped into confetti, which then cost a jump each.
    const parts = opts.underlay
      ? generateUnderlayParts(region, fillParams, {
          contours: getContours(),
          edgeRun: opts.underlayLines,
          centreRun: opts.underlayLines,
          skeleton: opts.underlaySkeleton,
        })
      : { cover: [], fill: [] };
    underlayCover = parts.cover;
    paths.push(...parts.fill);
    paths.push(...fillByStyle(region, fillParams, opts.fillStyle, opts.satinMaxWidthMm * pxPerMm, photo));
  }

  // A tatami row or a satin chord is a straight stitch between two points on the
  // shape. Where the shape has a hole in between (the white highlight inside an
  // eye) that stitch runs across bare fabric. Cut it there and the composer emits
  // a jump instead, so the thread stops at the edge of the hole. Runs that follow
  // the contour (edge run, centre run) are laid in untouched: they hug the edge by
  // design and chopping them up cost a jump per fragment.
  if (kind !== 'run') {
    const split: Pt[][] = [];
    for (const path of paths) split.push(...splitPathOutsideMask(path, region, pxPerMm));
    paths.length = 0;
    // Where two pieces sit on opposite sides of the same hole, sew around the
    // hole's edge instead of jumping across it. That is what makes a complex fill
    // read as one continuous run, and it is how Wilcom ends up with a handful of
    // jumps where we used to have hundreds.
    const holes = opts.aroundHoles ? holeLoops(getContours()) : [];
    const sewn: Pt[][] = [];
    for (const piece of split) {
      const previous = sewn[sewn.length - 1];
      const last = previous?.[previous.length - 1];
      const first = piece[0];
      if (previous && last && first && holes.length > 0) {
        const detour = crossesBareFabric(last, first, region.mask, region.w, region.h)
          ? bridgeAroundHole(last, first, holes, {
              stitchLength: fillParams.stitchLength,
              holes,
            })
          : null;
        if (detour) {
          previous.push(...detour, ...piece);
          continue;
        }
      }
      sewn.push(piece);
    }
    paths.push(...underlayCover, ...sewn);
  }

  // Snapshot the sewing geometry before the outline goes on: converting the
  // block back to a fill later must not reuse the border, and the outline runs
  // along the edge by definition, so it must not be judged as a fill stitch.
  const fillOnly = ['fill', 'gradient', 'satin'].includes(kind)
    ? paths.filter((path) => path.length >= 2)
    : [];

  if (opts.outline && kind !== 'run') {
    // Contours are traced in region-local space, like the fill paths, so the
    // single shift below moves them into image space. Shifting here as well
    // would double the offset and fling the border far outside the design.
    paths.push(
      ...generateOutline(getContours(), { spacing: Math.max(1.5, 2.5 * pxPerMm) }),
    );
  }

  const fillPaths = fillOnly;

  // Every path is in region-local space; shift them all to image space once.
  const shifted = paths.map((path) => offsetPath(path, region.x0, region.y0));
  const { top, left } = extentOf(shifted);
  const smoothedContours = getContours();
  const perimeter = smoothedContours.reduce((sum, c) => sum + polygonPerimeter(c), 0);
  const meanWidth = perimeter > 0 ? (2 * area) / perimeter : 0;

  // The id is assigned once the final order is known; see imageToPattern.
  return {
    id: '',
    color,
    kind: sewnKind,
    paths: shifted,
    group,
    area,
    top,
    left,
    fillPaths: fillPaths.map((path) => offsetPath(path, region.x0, region.y0)),
    contour: smoothedContours.map((path) => offsetPath(path, region.x0, region.y0)),
    widthEu: meanWidth * (10 / pxPerMm),
  };
}

/**
 * One appliqué patch: placement run, stop, tack, then the interior fill.
 *
 * The three blocks share the needle's colour, so no colour change is wasted
 * between them; only the stop separates placement from tack.
 */
function sewPatch(
  region: Region,
  color: RGB,
  opts: PipelineOptions,
  fillParams: FillParams,
  pxPerMm: number,
): WorkingBlock[] {
  // Only the silhouette: holes in the mask are the neighbouring colours sitting
  // on top, and a placement line traced through them would end up sewn in the
  // middle of somebody else's block.
  const contours = outerContour(
    smoothContours(region.mask, region.w, region.h, opts.simplifyTolerance),
  );
  if (contours.length === 0) return [];

  const tackWidth = Math.max(1.5, opts.appliqueTackWidthMm * pxPerMm);
  const local = (paths: Pt[][]): Pt[][] =>
    paths.map((path) => offsetPath(path, region.x0, region.y0));

  // Placement: a sparse run exactly on the outline. This is the line the
  // operator cuts back to, so it must not be inset.
  const placement = local(
    generateOutline(contours, {
      spacing: Math.max(2.5, opts.appliquePlacementSpacingMm * pxPerMm),
    }),
  );

  // Tack: zigzag straddling the same outline, one leg per row spacing.
  const tack = local(
    generateTack(contours, {
      width: tackWidth,
      advance: Math.max(1.2, fillParams.rowSpacing * 1.4),
    }),
  );

  // The fill keeps clear of the tack: the tack already covers the boundary, so
  // overlapping it would just build a ridge.
  const patchFill: FillParams = {
    ...fillParams,
    inset: fillParams.inset + tackWidth * 0.5 + fillParams.rowSpacing * 0.5,
  };
  const fill: Pt[][] = [];
  if (opts.underlay) {
    fill.push(
      ...generateUnderlay(region, patchFill, {
        contours,
        edgeRun: opts.underlayLines,
        centreRun: opts.underlayLines,
        skeleton: opts.underlaySkeleton,
      }),
    );
  }
  fill.push(...generateFill(region, patchFill));
  const fillLocal = local(fill);

  const base = { id: '', color, group: -1, area: region.area, patch: true } as const;
  const parts: WorkingBlock[] = [];
  const placementExtent = extentOf(placement);
  const tackExtent = extentOf(tack);
  const fillExtent = extentOf(fillLocal);

  if (placement.length > 0) {
    parts.push({
      ...base,
      kind: 'placement',
      paths: placement,
      top: placementExtent.top,
      left: placementExtent.left,
    });
  }
  if (fillLocal.length > 0) {
    // Fill before the tack: the tack is the binding that runs over the raw edge
    // last, so it covers the fill's edge instead of being buried by it. The stop
    // moves onto the fill because it has to happen right after placement, once
    // the operator has laid the patch down.
    parts.push({
      ...base,
      kind: 'fill',
      paths: fillLocal,
      top: fillExtent.top,
      left: fillExtent.left,
      sameColor: parts.length > 0,
      stopBefore: parts.length > 0,
    });
  }
  if (tack.length > 0) {
    // First block of the patch reuses the thread the needle already holds when
    // this is not the first patch; the emit loop turns that into a colour change
    // only when the colour actually differs.
    parts.push({
      ...base,
      kind: 'tack',
      paths: tack,
      top: tackExtent.top,
      left: tackExtent.left,
      sameColor: parts.length > 0,
      stopBefore: false,
    });
  }
  return parts;
}

/** Top-left corner of a path set, used only to order blocks. */
function extentOf(paths: readonly Pt[][]): { top: number; left: number } {
  let top = Infinity;
  let left = Infinity;
  for (const path of paths) {
    for (const p of path) {
      if (p.y < top) top = p.y;
      if (p.x < left) left = p.x;
    }
  }
  if (!Number.isFinite(top)) return { top: 0, left: 0 };
  return { top, left };
}

function offsetPath(path: readonly Pt[], dx: number, dy: number): Pt[] {
  return path.map((p) => ({ x: p.x + dx, y: p.y + dy }));
}

interface PreparedImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  crop: { x: number; y: number; w: number; h: number };
  background: RGB | null;
  /** Effective detail before any upscale, and how much was applied on top. */
  pxPerMm: number;
  factor: number;
}

/**
 * How much to upscale so that one millimetre of finished design has enough
 * pixels for the row spacing to land on whole pixels.
 *
 * Upscaling cannot invent detail, but it does let the tracer put vertices on a
 * finer grid: a 1.3 mm letter stroke on a 100 mm design from a 260 px image is
 * 3.4 px wide, which is too coarse for a 0.4 mm fill row. The cap keeps a phone
 * photo (already 10+ px/mm) from being blown up four times for nothing.
 */
export function autoResolutionFactor(
  pxPerMm: number,
  target: number,
  precision: number,
  maxFactor = 3,
  budgetPixels = 6_000_000,
  width = 0,
  height = 0,
): number {
  // Only double a picture that is below half the target density. A drawing that
  // is merely a bit under target gains nothing from an upscale, and the extra
  // pass shows up as a slightly different stitch count for no visible benefit.
  const auto = pxPerMm >= target / 2 ? 1 : pxPerMm >= target / 4 ? 2 : maxFactor;
  const manual = Math.max(1, Math.min(3, Math.round(precision)));
  let factor = Math.max(auto, manual);
  // A 3× upscale of a 1000×1000 photo is 9 M pixels of quiet work for no gain.
  while (factor > 1 && width > 0 && height > 0 && width * factor * height * factor > budgetPixels) factor--;
  return factor;
}

/**
 * Knock out the background and crop to the remaining content.
 *
 * Background detection samples the border, takes the dominant colour, and clears
 * everything close to it. That handles the overwhelmingly common case ??a logo
 * or a product photo on white ??without asking the user to paint a mask.
 */
function prepareImage(image: ImageLike, opts: PipelineOptions): PreparedImage {
  const { width, height } = image;
  let data: Uint8ClampedArray = new Uint8ClampedArray(image.data);

  // Bitmap clean-up first: auto levels and edge-preserving smoothing change the
  // colours the background is matched against, so they have to run before the
  // knock-out. Doing it the other way round would leave the smoothing pass free
  // to smear the background colour a few pixels into the design's edge.
  if (opts.preprocess) {
    data = preprocessImage({ data, width, height }, {
      autoLevel: true,
      smoothRadius: 1,
      smoothPasses: 2,
      smoothRange: 26,
    }).data;
  }

  let background: RGB | null = null;
  if (opts.background !== 'off') {
    // Only treat a colour as background when all four corners agree on it: a
    // design that runs edge to edge must not lose one of its halves.
    const key =
      opts.background === 'white'
        ? ([255, 255, 255] as RGB)
        : cornerColor(data, width, height);
    if (key) {
      const tolerance = opts.background === 'white' ? 10 : 6.5;
      knockOutBackground(data, width, height, key, tolerance);
      background = key;
    }
  }

  const crop = contentBounds(data, width, height) ?? { x: 0, y: 0, w: width, h: height };
  let outData: Uint8ClampedArray = data;
  let outWidth = width;
  let outHeight = height;
  if (!(crop.w === width && crop.h === height)) {
    const cropped = new Uint8ClampedArray(crop.w * crop.h * 4);
    for (let y = 0; y < crop.h; y++) {
      const src = ((crop.y + y) * width + crop.x) * 4;
      cropped.set(data.subarray(src, src + crop.w * 4), y * crop.w * 4);
    }
    outData = cropped;
    outWidth = crop.w;
    outHeight = crop.h;
  }

  // Supersampling happens after the crop, so the reported `crop` stays in the
  // original picture's pixels — the UI samples colours with it.
  const pxPerMm = outWidth / Math.max(1, opts.designWidthMm);
  const factor = opts.autoResolution
    ? autoResolutionFactor(pxPerMm, opts.targetPxPerMm, opts.precision, 3, 6_000_000, outWidth, outHeight)
    : Math.max(1, Math.min(3, Math.round(opts.precision)));
  if (factor > 1) {
    // Flat art (logos, lettering) must not be blurred: a bilinear pass invents
    // in-between colours along every edge, and quantisation then splits a single
    // red disc into "red" and "slightly less red" blocks. Photos are the opposite
    // case — they need the smoothing or the upscale just magnifies the noise.
    const scaled = flatArt(data, width, height)
      ? upsampleNearest(outData, outWidth, outHeight, factor)
      : upsample(outData, outWidth, outHeight, factor);
    outData = scaled.data;
    outWidth = scaled.width;
    outHeight = scaled.height;
  }
  return { data: outData, width: outWidth, height: outHeight, crop, background, pxPerMm, factor };
}

/**
 * Nearest-neighbour upscale, for pictures that were already crisp.
 *
 * Identical colours stay identical, so the quantiser sees the same palette it
 * would have seen at the original size; only the coordinate grid gets finer.
 */
function upsampleNearest(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  factor: number,
): { data: Uint8ClampedArray; width: number; height: number } {
  const w = width * factor;
  const h = height * factor;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(height - 1, Math.floor(y / factor));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(width - 1, Math.floor(x / factor));
      const from = (sy * width + sx) * 4;
      const to = (y * w + x) * 4;
      out[to] = data[from]!;
      out[to + 1] = data[from + 1]!;
      out[to + 2] = data[from + 2]!;
      out[to + 3] = data[from + 3]!;
    }
  }
  return { data: out, width: w, height: h };
}

/**
 * True when the picture is flat artwork rather than a photograph.
 *
 * Counts distinct colours in a 6-bit-per-channel grid; an illustration lands in
 * the low hundreds (one bucket per fill and per anti-aliased fringe), a photo in
 * the thousands.
 */
function flatArt(data: Uint8ClampedArray, width: number, height: number): boolean {
  const shades = new Set<number>();
  const step = Math.max(1, Math.floor((width * height) / 40000));
  for (let i = 0; i < width * height; i += step) {
    const o = i * 4;
    if (data[o + 3]! < 8) continue;
    shades.add(((data[o]! >> 2) << 12) | ((data[o + 1]! >> 2) << 6) | (data[o + 2]! >> 2));
    if (shades.size >= 300) return false;
  }
  return shades.size < 300;
}

/**
 * Bilinear upscale. Deliberately not nearest-neighbour: the point of tracing on
 * a finer grid is to give the contour tracer a smooth edge to follow, and nearest
 * would just give it the same staircase with bigger steps.
 */
function upsample(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  factor: number,
): { data: Uint8ClampedArray; width: number; height: number } {
  const w = width * factor;
  const h = height * factor;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(height - 1, Math.max(0, (y + 0.5) / factor - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(height - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < w; x++) {
      const sx = Math.min(width - 1, Math.max(0, (x + 0.5) / factor - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(width - 1, x0 + 1);
      const fx = sx - x0;
      const i00 = (y0 * width + x0) * 4;
      const i10 = (y0 * width + x1) * 4;
      const i01 = (y1 * width + x0) * 4;
      const i11 = (y1 * width + x1) * 4;
      const o = (y * w + x) * 4;
      for (let c = 0; c < 4; c++) {
        const top = data[i00 + c]! * (1 - fx) + data[i10 + c]! * fx;
        const bottom = data[i01 + c]! * (1 - fx) + data[i11 + c]! * fx;
        out[o + c] = top * (1 - fy) + bottom * fy;
      }
    }
  }
  return { data: out, width: w, height: h };
}

function distanceSq(a: readonly number[], b: readonly number[]): number {
  const d0 = a[0] - b[0];
  const d1 = a[1] - b[1];
  const d2 = a[2] - b[2];
  return d0 * d0 + d1 * d1 + d2 * d2;
}

/**
 * The background colour, if the four corners agree on one. Returns null when the
 * image bleeds to different colours at different corners, which means there is
 * no safe colour to remove.
 */
function cornerColor(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): RGB | null {
  const insetX = Math.max(0, Math.min(width - 1, Math.floor(width * 0.02)));
  const insetY = Math.max(0, Math.min(height - 1, Math.floor(height * 0.02)));
  const corners: number[][] = [
    [insetX, insetY],
    [width - 1 - insetX, insetY],
    [insetX, height - 1 - insetY],
    [width - 1 - insetX, height - 1 - insetY],
  ];

  const samples: RGB[] = [];
  for (const [x, y] of corners) {
    const o = (y! * width + x!) * 4;
    if (data[o + 3]! < 8) return null;
    samples.push([data[o]!, data[o + 1]!, data[o + 2]!]);
  }

  const average: RGB = [0, 0, 0];
  for (const sample of samples) {
    average[0] += sample[0] / 4;
    average[1] += sample[1] / 4;
    average[2] += sample[2] / 4;
  }
  const averageLab = rgbToLab(average[0], average[1], average[2]);

  for (const sample of samples) {
    const lab = rgbToLab(sample[0], sample[1], sample[2]);
    if (distanceSq(lab, averageLab) > 16) return null;
  }
  return [Math.round(average[0]), Math.round(average[1]), Math.round(average[2])];
}

/**
 * Clear everything reachable from the border that matches the background colour.
 * Flood filling rather than testing every pixel keeps same-coloured details
 * inside the design ??an eye on a white plate stays embroidered.
 */
function knockOutBackground(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  key: RGB,
  tolerance: number,
): void {
  const keyLab = rgbToLab(key[0], key[1], key[2]);
  const limit = tolerance * tolerance;
  const total = width * height;
  const visited = new Uint8Array(total);
  const stack: number[] = [];

  const matches = (p: number): boolean => {
    const o = p * 4;
    if (data[o + 3]! < 8) return false;
    const lab = rgbToLab(data[o]!, data[o + 1]!, data[o + 2]!);
    return distanceSq(lab, keyLab) < limit;
  };

  for (let x = 0; x < width; x++) {
    stack.push(x, (height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    stack.push(y * width, y * width + width - 1);
  }

  while (stack.length > 0) {
    const p = stack.pop()!;
    if (visited[p]) continue;
    visited[p] = 1;
    if (!matches(p)) continue;

    data[p * 4 + 3] = 0;

    const x = p % width;
    const y = (p - x) / width;
    if (x > 0) stack.push(p - 1);
    if (x < width - 1) stack.push(p + 1);
    if (y > 0) stack.push(p - width);
    if (y < height - 1) stack.push(p + width);
  }
}

/** Bounding box of non-transparent pixels, or null if everything is clear. */
function contentBounds(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): { x: number; y: number; w: number; h: number } | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] < 8) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  if (maxX < 0 || maxY < 0) return null;
  const pad = 1;
  const x = Math.max(0, minX - pad);
  const y = Math.max(0, minY - pad);
  return {
    x,
    y,
    w: Math.min(width, maxX + 1 + pad) - x,
    h: Math.min(height, maxY + 1 + pad) - y,
  };
}

export { TRANSPARENT };
