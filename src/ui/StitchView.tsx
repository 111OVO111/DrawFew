import { useEffect, useRef, useState } from 'react';
import { CMD, type Pattern } from '../core/types';

interface Props {
  pattern: Pattern | null;
  /** How much of the design to draw, 0..1. */
  progress: number;
  showJumps: boolean;
  /**
   * Simulate the sew-out instead of drawing a stitch diagram.
   *
   * The flat view draws one thin line per stitch, which is honest about the
   * geometry but says nothing about how the design will look on fabric. In
   * realistic mode each run of stitches is drawn as a thread with a shadow and a
   * sheen along its length, on a woven backdrop — the same three ingredients
   * Wilcom's TrueView works with (thread, scene, stitch list).
   */
  realistic?: boolean;
  /**
   * Mark every stitch with a needle hole.
   *
   * Fills read as long diagonal streaks otherwise; one dot per stitch shows the
   * real pitch (and makes a satin column look like a column, not a line).
   */
  showPoints?: boolean;
  /**
   * Raise every stitched area off the fabric (Wilcom's `Trapunto`).
   *
   * Only meaningful together with `realistic`. Instead of a hard offset shadow
   * each run gets a wide, soft one, so the area reads as padded: the stitches sit
   * on a cushion rather than being printed on the cloth. Adjacent runs share the
   * same footprint, which is why a whole block lights up as one puffed shape
   * instead of a fan of separate threads.
   */
  trapunto?: boolean;
  /** Paths of the selected block, in machine space; drawn as an overlay. */
  highlight?: readonly (readonly { x: number; y: number }[])[] | null;
  /**
   * Closed rings of every selected block (single or multi-select). Drawn as a
   * translucent hatch so "which areas are selected" is legible on top of any
   * thread colour — an outline alone disappears inside a busy sew-out.
   */
  rings?: readonly (readonly { x: number; y: number }[])[] | null;
  /**
   * Hoop seams in millimetres (machine space, +Y up). Drawn dashed on top so a
   * multi-panel design shows where it has to be re-hooped.
   */
  seams?: readonly { x1: number; y1: number; x2: number; y2: number }[] | null;
  /** Called with the clicked point, in machine space (0.1 mm, +Y up). */
  onPick?: (point: { x: number; y: number }, additive: boolean) => void;
  /** Hand-edit mode: report the point clicked so the caller can grab a stitch. */
  onStitch?: (point: { x: number; y: number }, additive: boolean) => void;
  /** One needle hole to mark, in 0.1 mm design units. */
  mark?: { x: number; y: number } | null;
  /** Start dragging the marked stitch (pushed to the undo stack there). */
  onStitchGrab?: () => void;
  /** Live drag of the marked stitch: its new machine-space position. */
  onStitchDrag?: (point: { x: number; y: number }) => void;
  /**
   * Outline nodes of the block being reshaped, in machine space. When present
   * they are drawn as square handles and can be dragged.
   */
  nodes?: readonly { x: number; y: number; smooth?: boolean }[] | null;
  /** Sampled smooth outline shown while editing nodes. */
  nodePath?: readonly { x: number; y: number }[] | null;
  /** Live drag: the node index and its new machine-space position. */
  onNodeDrag?: (index: number, point: { x: number; y: number }) => void;
  /** End of a drag; the caller re-sews here. */
  onNodeDrop?: () => void;
  /** Double-click on the outline: insert a node after `index`. */
  onNodeAdd?: (index: number, point: { x: number; y: number }) => void;
  /** Node under the pointer (or null), so Delete can target it. */
  onNodeHover?: (index: number | null) => void;
  /** Double-click a handle: corner ↔ smooth. */
  onNodeToggle?: (index: number) => void;
  /** Same mapping, for the context menu: point plus where to put the menu. */
  onInspect?: (point: { x: number; y: number }, client: { x: number; y: number }) => void;
}

interface Cursor {
  index: number;
  thread: number;
  x: number;
  y: number;
}

const EMPTY: Cursor = { index: 0, thread: 0, x: 0, y: 0 };

function cssRgb(rgb: readonly [number, number, number] | undefined): string {
  if (!rgb) return '#c9364f';
  return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
}

/** Thread colour pushed towards white, for the highlight along a stitch. */
function sheenRgb(rgb: readonly [number, number, number] | undefined): string {
  if (!rgb) return 'rgba(255, 210, 220, 0.55)';
  const mix = (v: number) => Math.round(v + (255 - v) * 0.62);
  return `rgba(${mix(rgb[0])}, ${mix(rgb[1])}, ${mix(rgb[2])}, 0.55)`;
}

/** Backdrop colour of the simulated fabric. */
const FABRIC_BASE = 'rgb(43, 48, 60)';

/**
 * Woven fabric, built once per canvas size.
 *
 * A flat grey rectangle made every thread look like a sticker. The weave gives
 * the eye a texture to sit behind the stitches, and the vignette keeps the
 * corners from competing with the design.
 */
function paintFabric(ctx: CanvasRenderingContext2D, w: number, h: number, dpr: number): void {
  ctx.fillStyle = FABRIC_BASE;
  ctx.fillRect(0, 0, w, h);

  const step = Math.max(2, Math.round(2.5 * dpr));
  ctx.lineWidth = Math.max(1, dpr * 0.75);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)';
  ctx.beginPath();
  for (let y = 0; y < h; y += step) {
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
  }
  ctx.stroke();
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.10)';
  ctx.beginPath();
  for (let x = 0; x < w; x += step) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
  }
  ctx.stroke();

  const vignette = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.15, w / 2, h / 2, Math.max(w, h) * 0.72);
  vignette.addColorStop(0, 'rgba(255, 255, 255, 0.06)');
  vignette.addColorStop(1, 'rgba(0, 0, 0, 0.34)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, w, h);
}

/**
 * Renders the design as it will be sewn: every stitch shown as a short line in
 * its thread colour, jumps optionally drawn as faint dashes. Drawing is
 * incremental so the animation stays smooth even on designs with 100k stitches.
 */
export function StitchView({ pattern, progress, showJumps, realistic, trapunto, showPoints, highlight, rings, seams, mark, nodes, nodePath, onPick, onStitch, onStitchGrab, onStitchDrag, onNodeDrag, onNodeDrop, onNodeAdd, onNodeToggle, onNodeHover, onInspect }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cursor = useRef<Cursor>({ ...EMPTY });
  const lastPattern = useRef<Pattern | null>(null);
  const lastHighlight = useRef<Props['highlight']>(null);
  const lastRings = useRef<Props['rings']>(null);
  const lastPoints = useRef<boolean | undefined>(undefined);
  /** Jump dashes are drawn while advancing, so toggling them needs a rebuild. */
  const lastJumps = useRef<boolean | undefined>(undefined);
  /** Handles are painted after the fill; a moving handle must clear the old one. */
  const lastNodes = useRef<Props['nodes']>(null);
  const lastNodePath = useRef<Props['nodePath']>(null);
  /** Both view switches redraw from a blank canvas, so they share one slot. */
  const lastLook = useRef<string | undefined>(undefined);
  const lastSize = useRef({ w: 0, h: 0, dpr: 0 });
  /** Inverse of the projection, so a click can be turned back into machine units. */
  const inverse = useRef<((px: number, py: number) => { x: number; y: number }) | null>(null);
  /** Forward projection, so a drag can hit-test the drawn handles. */
  const project = useRef<((x: number, y: number) => { x: number; y: number }) | null>(null);
  const dragNode = useRef<number | null>(null);
  // Timestamp of the last handle grab; a click that trails a drag must not also
  // re-pick the block underneath (that drops the outline mid-edit).
  const grabbedAt = useRef(0);
  /** True while the marked needle hole is being dragged. */
  const stitchDrag = useRef(false);
  /** Bumped on every resize of the wrap, so the drawing follows the window. */
  const [sizeTick, setSizeTick] = useState(0);

  // The canvas has to be resized even when nothing else changes: a progress
  // animation only drives redraws while it runs, so resizing the window on a
  // settled design would otherwise stretch the old bitmap. Both signals are
  // needed — ResizeObserver catches layout-driven changes (the sidebar getting
  // dragged), the resize event always fires for the window itself.
  useEffect(() => {
    const bump = () => setSizeTick((n) => n + 1);
    window.addEventListener('resize', bump);
    const wrap = canvasRef.current?.parentElement;
    const observer =
      wrap && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(bump) : null;
    if (wrap && observer) observer.observe(wrap);
    return () => {
      window.removeEventListener('resize', bump);
      observer?.disconnect();
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const parent = canvas.parentElement;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssWidth = parent ? parent.clientWidth : 640;
    const cssHeight = parent ? parent.clientHeight : 480;
    const resized =
      lastSize.current.w !== cssWidth ||
      lastSize.current.h !== cssHeight ||
      lastSize.current.dpr !== dpr;

    if (resized) {
      canvas.width = Math.max(1, Math.round(cssWidth * dpr));
      canvas.height = Math.max(1, Math.round(cssHeight * dpr));
      canvas.style.width = `${cssWidth}px`;
      canvas.style.height = `${cssHeight}px`;
      lastSize.current = { w: cssWidth, h: cssHeight, dpr };
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;

    if (!pattern || pattern.stitches.length === 0) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      cursor.current = { ...EMPTY };
      lastPattern.current = pattern;
      return;
    }

    // A new highlight is an overlay on top of the stitches, so the canvas has to
    // be rebuilt from scratch — otherwise the previous selection stays painted.
    // A 900 mm Wilcom import can carry a million sub-millimetre stitches. At
    // fit-zoom those overlap into a black slab if every one gets a shadow and a
    // highlight, so dense lists fall back to flat colour.
    const look = realistic && pattern.stitches.length <= 150_000 ? (trapunto ? 'realistic-trapunto' : 'realistic') : 'flat';
    const restart =
      pattern !== lastPattern.current ||
      resized ||
      highlight !== lastHighlight.current ||
      rings !== lastRings.current ||
      showPoints !== lastPoints.current ||
      showJumps !== lastJumps.current ||
      nodes !== lastNodes.current ||
      nodePath !== lastNodePath.current ||
      look !== lastLook.current;
    if (restart) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      cursor.current = { ...EMPTY };
      lastPattern.current = pattern;
      lastHighlight.current = highlight;
      lastRings.current = rings;
      lastPoints.current = showPoints;
      lastJumps.current = showJumps;
      lastNodes.current = nodes;
      lastNodePath.current = nodePath;
      lastLook.current = look;
    }

    // Fixed projection from machine space (0.1 mm, +Y up) to canvas pixels.
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const s of pattern.stitches) {
      if (s.x < minX) minX = s.x;
      if (s.x > maxX) maxX = s.x;
      if (s.y < minY) minY = s.y;
      if (s.y > maxY) maxY = s.y;
    }
    const pad = 12 * dpr;
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const scale = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanY);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const toX = (x: number) => w / 2 + (x - cx) * scale;
    const toY = (y: number) => h / 2 - (y - cy) * scale;
    inverse.current = (px, py) => ({
      x: cx + (px - w / 2) / scale,
      y: cy - (py - h / 2) / scale,
    });
    project.current = (x, y) => ({ x: toX(x), y: toY(y) });

    const total = pattern.stitches.length;
    const target = Math.max(0, Math.min(total, Math.round(total * Math.max(0, Math.min(1, progress)))));

    // Scrubbing backwards or replaying starts the picture over.
    const reset = target < cursor.current.index;
    if (reset) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      cursor.current = { ...EMPTY };
    }
    if (look !== 'flat' && (restart || reset)) paintFabric(ctx, w, h, dpr);

    const cur = cursor.current;
    // Thread width, not a hairline: a 40wt thread covers about 0.45 mm, and the
    // fill's row spacing is 0.4 mm, so drawing thinner lines than that invents
    // seams between rows that are not there on the fabric. At 3.2 the preview
    // showed faint stripes between dense ones and read as empty stitches.
    const lineWidth = Math.max(1 * dpr, scale * 4.5);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = lineWidth;

    if (look !== 'flat') {
      // One run = consecutive stitches of one colour, i.e. a whole block: a
      // 100k-stitch design costs a few hundred strokes here, not a few hundred
      // thousand. Each run is painted three times — dropped shadow, thread body,
      // dashed sheen offset towards the light — which is what turns a line into
      // something with a round surface.
      let path = new Path2D();
      let body: string | null = null;
      let sheen = '';
      const flush = (): void => {
        if (body) {
          if (trapunto) {
            // Trapunto: a wide, blurred shadow under a slightly fatter thread.
            // The cushion is the point — the shadow has to spread past the thread
            // so neighbouring runs pile up into one raised pad instead of a fan
            // of separate lines.
            ctx.save();
            ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
            ctx.shadowBlur = lineWidth * 2.4;
            ctx.shadowOffsetX = lineWidth * 0.4;
            ctx.shadowOffsetY = lineWidth * 1.1;
            ctx.strokeStyle = body;
            ctx.lineWidth = lineWidth * 1.35;
            ctx.stroke(path);
            ctx.restore();
          } else {
            ctx.save();
            ctx.translate(lineWidth * 0.5, lineWidth * 0.62);
            ctx.strokeStyle = 'rgba(0, 0, 0, 0.42)';
            ctx.lineWidth = lineWidth * 1.06;
            ctx.stroke(path);
            ctx.restore();
            ctx.strokeStyle = body;
            ctx.lineWidth = lineWidth;
            ctx.stroke(path);
          }
          ctx.save();
          ctx.translate(-lineWidth * 0.16, -lineWidth * 0.2);
          ctx.setLineDash([lineWidth * 0.7, lineWidth * 0.6]);
          ctx.strokeStyle = sheen;
          ctx.lineWidth = lineWidth * (trapunto ? 0.34 : 0.4);
          ctx.stroke(path);
          ctx.restore();
        }
        path = new Path2D();
        body = null;
      };

      for (let i = cur.index; i < target; i++) {
        const s = pattern.stitches[i]!;
        if (s.command === CMD.STITCH) {
          const rgb = pattern.threads[cur.thread]?.rgb;
          const css = cssRgb(rgb);
          if (css !== body) {
            flush();
            body = css;
            sheen = sheenRgb(rgb);
            // A fresh run starts where the needle last was, so a run split across
            // two animation frames still sews as one continuous thread.
            path.moveTo(toX(cur.x), toY(cur.y));
          }
          path.lineTo(toX(s.x), toY(s.y));
          cur.x = s.x;
          cur.y = s.y;
        } else if (s.command === CMD.JUMP) {
          // A jump carries no thread: end the run and move the needle in the dark.
          flush();
          if (showJumps) {
            // The realistic run is drawn later from the path buffer, so the dashes
            // have to be painted here or the switch silently does nothing.
            ctx.save();
            ctx.strokeStyle = 'rgba(150, 176, 220, 0.55)';
            ctx.lineWidth = Math.max(1, lineWidth * 0.4);
            ctx.setLineDash([4 * dpr, 4 * dpr]);
            ctx.beginPath();
            ctx.moveTo(toX(cur.x), toY(cur.y));
            ctx.lineTo(toX(s.x), toY(s.y));
            ctx.stroke();
            ctx.restore();
          }
          cur.x = s.x;
          cur.y = s.y;
        } else if (s.command === CMD.COLOR_CHANGE) {
          flush();
          cur.thread += 1;
          cur.x = s.x;
          cur.y = s.y;
        } else if (s.command === CMD.STOP) {
          flush();
          const size = Math.max(2.5 * dpr, lineWidth * 1.1);
          ctx.save();
          ctx.fillStyle = '#ffb86b';
          ctx.fillRect(toX(s.x) - size / 2, toY(s.y) - size / 2, size, size);
          ctx.restore();
        }
      }
      flush();
    } else {
      for (let i = cur.index; i < target; i++) {
        const s = pattern.stitches[i]!;
        if (s.command === CMD.COLOR_CHANGE) {
          cur.thread += 1;
          cur.x = s.x;
          cur.y = s.y;
          continue;
        }
        if (s.command === CMD.STITCH) {
          ctx.strokeStyle = cssRgb(pattern.threads[cur.thread]?.rgb);
          ctx.beginPath();
          ctx.moveTo(toX(cur.x), toY(cur.y));
          ctx.lineTo(toX(s.x), toY(s.y));
          ctx.stroke();
          cur.x = s.x;
          cur.y = s.y;
        } else if (s.command === CMD.JUMP) {
          if (showJumps) {
            ctx.save();
            ctx.strokeStyle = 'rgba(150, 176, 220, 0.55)';
            ctx.lineWidth = Math.max(1, lineWidth * 0.4);
            ctx.setLineDash([4 * dpr, 4 * dpr]);
            ctx.beginPath();
            ctx.moveTo(toX(cur.x), toY(cur.y));
            ctx.lineTo(toX(s.x), toY(s.y));
            ctx.stroke();
            ctx.restore();
          }
          cur.x = s.x;
          cur.y = s.y;
        } else if (s.command === CMD.STOP) {
          // Appliqué stop: the machine waits here while the patch is laid and cut.
          const size = Math.max(2.5 * dpr, lineWidth * 1.1);
          ctx.save();
          ctx.fillStyle = '#ffb86b';
          ctx.fillRect(toX(s.x) - size / 2, toY(s.y) - size / 2, size, size);
          ctx.restore();
        }
      }
    }
    cur.index = target;

    if (target >= total) {
      ctx.fillStyle = '#8ef0c0';
      ctx.beginPath();
      ctx.arc(toX(cur.x), toY(cur.y), Math.max(2 * dpr, lineWidth), 0, Math.PI * 2);
      ctx.fill();
    }

    // Needle holes: one dot per stitch makes the pitch readable at a glance — a
    // flat fill otherwise reads as one long diagonal streak, exactly the complaint
    // Wilcom's stitch view never has. At a million stitches the dots overlap and
    // paint the whole design near-black, so dense imports skip them.
    if (showPoints && pattern.stitches.length <= 150_000) {
      const dot = Math.max(0.8 * dpr, lineWidth * 0.2);
      ctx.save();
      ctx.fillStyle = 'rgba(10, 12, 18, 0.55)';
      const last = Math.min(target, total);
      for (let i = 0; i < last; i++) {
        const s = pattern.stitches[i]!;
        if (s.command !== CMD.STITCH) continue;
        ctx.beginPath();
        ctx.arc(toX(s.x), toY(s.y), dot, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Selection hatch: fill every selected ring with a translucent tint plus
    // diagonal lines. On a green cat the orange outline alone vanished inside the
    // tatami, so the operator could not tell which blocks were selected.
    if (rings && rings.length > 0) {
      ctx.save();
      ctx.beginPath();
      let any = false;
      for (const ring of rings) {
        if (ring.length < 3) continue;
        ctx.moveTo(toX(ring[0]!.x), toY(ring[0]!.y));
        for (let i = 1; i < ring.length; i++) ctx.lineTo(toX(ring[i]!.x), toY(ring[i]!.y));
        ctx.closePath();
        any = true;
      }
      if (any) {
        ctx.clip('evenodd');
        ctx.fillStyle = 'rgba(255, 184, 107, 0.18)';
        ctx.fillRect(0, 0, w, h);
        const step = 9 * dpr;
        ctx.strokeStyle = 'rgba(255, 210, 160, 0.55)';
        ctx.lineWidth = 1 * dpr;
        ctx.setLineDash([]);
        ctx.beginPath();
        for (let x = -h; x < w; x += step) {
          ctx.moveTo(x, h);
          ctx.lineTo(x + h, 0);
        }
        ctx.stroke();
      }
      ctx.restore();
      // Outline the same rings on top, dashed, so the hatch reads as selection.
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 184, 107, 0.95)';
      ctx.lineWidth = 2 * dpr;
      ctx.setLineDash([7 * dpr, 5 * dpr]);
      ctx.beginPath();
      for (const ring of rings) {
        if (ring.length < 3) continue;
        ctx.moveTo(toX(ring[0]!.x), toY(ring[0]!.y));
        for (let i = 1; i < ring.length; i++) ctx.lineTo(toX(ring[i]!.x), toY(ring[i]!.y));
        ctx.closePath();
      }
      ctx.stroke();
      ctx.restore();
    }

    // The selected block, outlined over the sew-out. This is an outline rather
    // than a tint so it stays readable on top of any thread colour. Fixed width:
    // a design zoomed to fill the stage would otherwise get a rope around it.
    if (highlight && highlight.length > 0) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 184, 107, 0.95)';
      ctx.lineWidth = 2 * dpr;
      ctx.setLineDash([7 * dpr, 5 * dpr]);
      ctx.beginPath();
      for (const path of highlight) {
        if (path.length === 0) continue;
        ctx.moveTo(toX(path[0]!.x), toY(path[0]!.y));
        for (let i = 1; i < path.length; i++) ctx.lineTo(toX(path[i]!.x), toY(path[i]!.y));
        ctx.closePath();
      }
      ctx.stroke();
      ctx.restore();
    }
    // Hoop seams: where the design has to be re-hooped. Drawn last so they read
    // on top of the thread; without them a two-panel design just looks like a
    // design that happens to be sewn in one go.
    if (seams && seams.length > 0) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 138, 34, 0.85)';
      ctx.lineWidth = 1.5 * dpr;
      ctx.setLineDash([9 * dpr, 6 * dpr]);
      ctx.beginPath();
      for (const seam of seams) {
        ctx.moveTo(toX(seam.x1 * 10), toY(seam.y1 * 10));
        ctx.lineTo(toX(seam.x2 * 10), toY(seam.y2 * 10));
      }
      ctx.stroke();
      ctx.restore();
    }
    // Hand-edit cursor: the needle hole the user is about to move or delete.
    // A ring plus crosshair reads as "this stitch" on any thread colour.
    if (mark) {
      const mx = toX(mark.x);
      const my = toY(mark.y);
      const radius = Math.max(6 * dpr, lineWidth * 3);
      ctx.save();
      ctx.strokeStyle = 'rgba(120, 220, 255, 0.95)';
      ctx.lineWidth = 1.6 * dpr;
      ctx.beginPath();
      ctx.arc(mx, my, radius, 0, Math.PI * 2);
      ctx.moveTo(mx - radius * 1.6, my);
      ctx.lineTo(mx + radius * 1.6, my);
      ctx.moveTo(mx, my - radius * 1.6);
      ctx.lineTo(mx, my + radius * 1.6);
      ctx.stroke();
      ctx.restore();
    }

    // Sampled outline: the curve the handles describe, before re-sewing.
    if (nodePath && nodePath.length > 2) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 226, 120, 0.9)';
      ctx.lineWidth = Math.max(1, 1.2 * dpr);
      ctx.setLineDash([5 * dpr, 4 * dpr]);
      ctx.beginPath();
      nodePath.forEach((point, index) => {
        const px = toX(point.x);
        const py = toY(point.y);
        if (index === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
    }

    // Reshape handles. Squares are corners, circles are smooth nodes.
    if (nodes && nodes.length > 0) {
      const size = Math.max(3 * dpr, lineWidth * 1.4);
      ctx.save();
      ctx.fillStyle = 'rgba(255, 236, 140, 0.95)';
      ctx.strokeStyle = 'rgba(20, 22, 28, 0.9)';
      ctx.lineWidth = 1 * dpr;
      for (const node of nodes) {
        const nx = toX(node.x);
        const ny = toY(node.y);
        ctx.beginPath();
        if (node.smooth) ctx.arc(nx, ny, size * 1.2, 0, Math.PI * 2);
        else ctx.rect(nx - size, ny - size, size * 2, size * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }
  }, [pattern, progress, showJumps, realistic, trapunto, showPoints, highlight, rings, seams, mark, nodes, nodePath, sizeTick]);

  /** Node index under the pointer, in canvas pixels of the drawn handles. */
  const nodeAt = (event: React.PointerEvent<HTMLCanvasElement> | React.MouseEvent<HTMLCanvasElement>): number | null => {
    if (!nodes || nodes.length === 0) return null;
    const map = project.current;
    if (!map) return null;
    const rect = event.currentTarget.getBoundingClientRect();
    const dpr = lastSize.current.dpr || 1;
    const px = (event.clientX - rect.left) * dpr;
    const py = (event.clientY - rect.top) * dpr;
    const reach = 14 * dpr;
    let best: number | null = null;
    let bestDistance = reach * reach;
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]!;
      const point = map(node.x, node.y);
      const dx = point.x - px;
      const dy = point.y - py;
      const distance = dx * dx + dy * dy;
      if (distance <= bestDistance) {
        bestDistance = distance;
        best = i;
      }
    }
    return best;
  };

  const pointerPoint = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const map = inverse.current;
    if (!map) return null;
    const rect = event.currentTarget.getBoundingClientRect();
    const dpr = lastSize.current.dpr || 1;
    return map((event.clientX - rect.left) * dpr, (event.clientY - rect.top) * dpr);
  };

  const screenPoint = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const map = inverse.current;
    if (!map) return null;
    const rect = event.currentTarget.getBoundingClientRect();
    const dpr = lastSize.current.dpr || 1;
    return map((event.clientX - rect.left) * dpr, (event.clientY - rect.top) * dpr);
  };

  return (
    <canvas
      ref={canvasRef}
      className="stitch-canvas"
      onClick={(event) => {
        const point = screenPoint(event);
        // Hand-edit mode wants the needle hole under the cursor, not the block:
        // picking a stitch is a different question from picking a colour block.
        if (onStitch && point) {
          onStitch(point, event.shiftKey);
          return;
        }
        if (nodes && nodes.length > 0 && Date.now() - grabbedAt.current < 400) return;
        if (!onPick) return;
        // Ctrl-clicking the canvas is the same gesture as ctrl-clicking a row:
        // it adds this block to the multi-selection instead of replacing it.
        if (point) onPick(point, event.ctrlKey || event.metaKey);
      }}
      onPointerDown={(event) => {
        // Grabbing the marked needle hole drags that single stitch.
        if (mark && onStitchDrag) {
          const map = project.current;
          if (!map) return;
          const rect = event.currentTarget.getBoundingClientRect();
          const dpr = lastSize.current.dpr || 1;
          const at = map(mark.x, mark.y);
          const dx = (event.clientX - rect.left) * dpr - at.x;
          const dy = (event.clientY - rect.top) * dpr - at.y;
          if (Math.hypot(dx, dy) <= 12 * dpr) {
            stitchDrag.current = true;
            onStitchGrab?.();
            event.currentTarget.setPointerCapture?.(event.pointerId);
            return;
          }
        }
        if (!onNodeDrag) return;
        const index = nodeAt(event);
        if (index === null) return;
        grabbedAt.current = Date.now();
        dragNode.current = index;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (stitchDrag.current && onStitchDrag) {
          const point = pointerPoint(event);
          if (point) onStitchDrag(point);
          return;
        }
        if (onNodeHover && nodes && nodes.length > 0) onNodeHover(nodeAt(event));
        if (!onNodeDrag || dragNode.current === null) return;
        const point = pointerPoint(event);
        if (point) onNodeDrag(dragNode.current, point);
      }}
      onDoubleClick={(event) => {
        const hit = nodeAt(event);
        if (hit !== null) {
          if (onNodeToggle) onNodeToggle(hit);
          return;
        }
        if (!nodes || nodes.length < 2 || !onNodeAdd) return;
        const point = screenPoint(event);
        if (!point) return;
        // Insert on the segment closest to the click, at the clicked spot.
        let best = 0;
        let bestDistance = Number.POSITIVE_INFINITY;
        for (let i = 0; i < nodes.length; i++) {
          const a = nodes[i]!;
          const b = nodes[(i + 1) % nodes.length]!;
          const vx = b.x - a.x;
          const vy = b.y - a.y;
          const lengthSq = vx * vx + vy * vy || 1;
          const t = Math.max(0, Math.min(1, ((point.x - a.x) * vx + (point.y - a.y) * vy) / lengthSq));
          const dx = point.x - (a.x + vx * t);
          const dy = point.y - (a.y + vy * t);
          const distance = dx * dx + dy * dy;
          if (distance < bestDistance) {
            bestDistance = distance;
            best = i;
          }
        }
        onNodeAdd(best, point);
      }}
      onPointerUp={(event) => {
        if (stitchDrag.current) {
          stitchDrag.current = false;
          event.currentTarget.releasePointerCapture?.(event.pointerId);
          return;
        }
        if (dragNode.current === null) return;
        grabbedAt.current = Date.now();
        dragNode.current = null;
        event.currentTarget.releasePointerCapture?.(event.pointerId);
        onNodeDrop?.();
      }}
      onContextMenu={(event) => {
        if (!onInspect) return;
        event.preventDefault();
        const point = screenPoint(event);
        if (point) onInspect(point, { x: event.clientX, y: event.clientY });
      }}
    />
  );
}
