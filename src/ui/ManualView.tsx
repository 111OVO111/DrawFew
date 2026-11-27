import { useCallback, useEffect, useRef, useState } from 'react';
import { cssRgb, type RGB } from '../core/image/color';
import type { ImageLike } from '../core/image/pipeline';
import {
  emptyPatch,
  magicWand,
  paintDisc,
  patchBounds,
  smoothMask,
  type MaskPatch,
} from '../core/image/manual';
import { growRegion } from '../core/image/region';

export type ManualTool = 'smart' | 'wand' | 'brush' | 'eraser' | 'box';

interface Props {
  image: ImageLike;
  tool: ManualTool;
  /** Wand tolerance, 0..100 in the UI. */
  tolerance: number;
  /** Edge sensitivity for the one-click fill, 0..100. */
  edge: number;
  /** Sew over enclosed holes instead of leaving them bare. */
  ignoreHoles: boolean;
  /** Majority-vote passes applied to a fresh selection; 0 keeps it raw. */
  smooth: number;
  /** Brush radius in picture pixels. */
  brush: number;
  colour: RGB;
  /** Bumped by the parent to start a fresh selection. */
  clearToken: number;
  onMask: (patch: MaskPatch) => void;
  /** Colour of the pixel the wand started on, so the operator can reuse it. */
  onSeedColour: (colour: RGB) => void;
}

/** Diagonal stripes, so the selection reads on any artwork colour. */
const STRIPE_A = { r: 24, g: 26, b: 32 };
const STRIPE_B = { r: 255, g: 226, b: 148 };
const OUTLINE = { r: 255, g: 138, b: 34 };

/**
 * The manual-selection canvas: the picture with the current selection painted
 * over it. Strokes edit a full-resolution mask, which the parent turns into a
 * design block when the operator says so.
 */
export function ManualView({
  image,
  tool,
  tolerance,
  edge,
  ignoreHoles,
  smooth,
  brush,
  colour,
  clearToken,
  onMask,
  onSeedColour,
}: Props) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imageCanvas = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvas = useRef<HTMLCanvasElement | null>(null);
  const maskRef = useRef<Uint8Array>(new Uint8Array(image.width * image.height));
  const drawing = useRef(false);
  const last = useRef<{ x: number; y: number } | null>(null);
  const boxStart = useRef<{ x: number; y: number } | null>(null);
  const boxBase = useRef<Uint8Array | null>(null);
  const [tick, setTick] = useState(0);

  // Picture and selection are drawn on two offscreen canvases at native
  // resolution, then scaled into the visible one; that keeps the brush crisp
  // whatever the window size.
  useEffect(() => {
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    if (!context) return;
    const pixels = new ImageData(new Uint8ClampedArray(image.data), image.width, image.height);
    context.putImageData(pixels, 0, 0);
    imageCanvas.current = canvas;

    const overlay = document.createElement('canvas');
    overlay.width = image.width;
    overlay.height = image.height;
    overlayCanvas.current = overlay;
    maskRef.current = new Uint8Array(image.width * image.height);
    setTick((value) => value + 1);
  }, [image]);

  useEffect(() => {
    if (clearToken === 0) return;
    maskRef.current = new Uint8Array(image.width * image.height);
    const overlay = overlayCanvas.current;
    overlay?.getContext('2d')?.clearRect(0, 0, overlay.width, overlay.height);
    onMask(emptyPatch(image.width, image.height));
    setTick((value) => value + 1);
  }, [clearToken, image, onMask]);

  /**
   * Paint the mask into the overlay: diagonal stripes plus an orange rim, so
   * a selection is visible on both a pale face and a dark outline. The whole
   * overlay is cleared first — painting only the new bounding box used to
   * leave the previous selection's pixels behind.
   */
  const refreshOverlay = useCallback(() => {
    const overlay = overlayCanvas.current;
    const context = overlay?.getContext('2d');
    if (!overlay || !context) return;
    const mask = maskRef.current;
    const width = image.width;
    const height = image.height;
    context.clearRect(0, 0, width, height);
    const patch = patchBounds(mask, width, height);
    if (patch.count === 0) return;

    const data = context.createImageData(patch.w, patch.h);
    for (let y = 0; y < patch.h; y++) {
      const srcRow = (patch.y0 + y) * width + patch.x0;
      for (let x = 0; x < patch.w; x++) {
        const index = srcRow + x;
        if (mask[index] === 0) continue;
        const px = patch.x0 + x;
        const py = patch.y0 + y;
        const edge =
          px === 0 ||
          py === 0 ||
          px === width - 1 ||
          py === height - 1 ||
          mask[index - 1] === 0 ||
          mask[index + 1] === 0 ||
          mask[index - width] === 0 ||
          mask[index + width] === 0;
        const stripe = ((px + py) >> 2) & 1 ? STRIPE_A : STRIPE_B;
        const tone = edge ? OUTLINE : stripe;
        const o = (y * patch.w + x) * 4;
        data.data[o] = tone.r;
        data.data[o + 1] = tone.g;
        data.data[o + 2] = tone.b;
        data.data[o + 3] = edge ? 235 : 170;
      }
    }
    context.putImageData(data, patch.x0, patch.y0);
  }, [image.height, image.width]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    const base = imageCanvas.current;
    if (!canvas || !wrap || !base) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const boxW = wrap.clientWidth;
    const boxH = wrap.clientHeight;
    if (boxW === 0 || boxH === 0) return;
    if (canvas.width !== Math.round(boxW * dpr) || canvas.height !== Math.round(boxH * dpr)) {
      canvas.width = Math.round(boxW * dpr);
      canvas.height = Math.round(boxH * dpr);
    }
    const context = canvas.getContext('2d');
    if (!context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    const scale = Math.min(boxW / image.width, boxH / image.height);
    const w = image.width * scale;
    const h = image.height * scale;
    const x = (boxW - w) / 2;
    const y = (boxH - h) / 2;
    context.imageSmoothingEnabled = true;
    context.drawImage(base, x * dpr, y * dpr, w * dpr, h * dpr);
    const overlay = overlayCanvas.current;
    if (overlay) context.drawImage(overlay, x * dpr, y * dpr, w * dpr, h * dpr);
  }, [image.height, image.width]);

  useEffect(() => {
    draw();
  }, [draw, tick]);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const observer = new ResizeObserver(() => draw());
    observer.observe(wrap);
    window.addEventListener('resize', draw);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', draw);
    };
  }, [draw]);

  /** Screen point → picture pixel, through the same contain transform. */
  const toImage = (event: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } | null => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return null;
    const rect = canvas.getBoundingClientRect();
    const boxW = rect.width;
    const boxH = rect.height;
    const scale = Math.min(boxW / image.width, boxH / image.height);
    const x = (boxW - image.width * scale) / 2;
    const y = (boxH - image.height * scale) / 2;
    const px = (event.clientX - rect.left - x) / scale;
    const py = (event.clientY - rect.top - y) / scale;
    if (px < 0 || py < 0 || px >= image.width || py >= image.height) return null;
    return { x: px, y: py };
  };

  const commit = useCallback(() => {
    refreshOverlay();
    onMask(patchBounds(maskRef.current, image.width, image.height));
    draw();
  }, [draw, image.height, image.width, onMask, refreshOverlay]);

  const stroke = (point: { x: number; y: number }, previous: { x: number; y: number } | null) => {
    const value = tool === 'eraser' ? 0 : 1;
    const radius = Math.max(1, brush);
    if (previous) {
      // Interpolate so a fast drag still leaves an unbroken line.
      const steps = Math.max(1, Math.ceil(Math.hypot(point.x - previous.x, point.y - previous.y) / Math.max(1, radius / 2)));
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        paintDisc(
          maskRef.current,
          image.width,
          image.height,
          previous.x + (point.x - previous.x) * t,
          previous.y + (point.y - previous.y) * t,
          radius,
          value,
        );
      }
    } else {
      paintDisc(maskRef.current, image.width, image.height, point.x, point.y, radius, value);
    }
    commit();
  };

  /** Union a rectangle into the mask that was live when the drag started. */
  const paintBox = (start: { x: number; y: number }, end: { x: number; y: number }, additive: boolean) => {
    const base = boxBase.current;
    const mask = maskRef.current;
    if (base) mask.set(base);
    else if (!additive) mask.fill(0);
    const x0 = Math.max(0, Math.floor(Math.min(start.x, end.x)));
    const x1 = Math.min(image.width, Math.ceil(Math.max(start.x, end.x)));
    const y0 = Math.max(0, Math.floor(Math.min(start.y, end.y)));
    const y1 = Math.min(image.height, Math.ceil(Math.max(start.y, end.y)));
    for (let y = y0; y < y1; y++) {
      const row = y * image.width;
      for (let x = x0; x < x1; x++) mask[row + x] = 1;
    }
    commit();
  };

  return (
    <div className="manual-wrap" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        className={`manual-canvas is-${tool}`}
        onPointerDown={(event) => {
          const point = toImage(event);
          if (!point) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          if (tool === 'smart') {
            // One click, whole shape: growth follows the painted surface (seed
            // colour *and* pixel-to-pixel step), so a shaded or gradient area
            // comes back in one piece instead of stopping where the wand does.
            const grown = growRegion(image.data, image.width, image.height, point.x, point.y, {
              tolerance,
              edge,
              ignoreHoles,
              rim: 1,
            });
            if (grown.count === 0) return;
            if (event.shiftKey) {
              const mask = maskRef.current;
              for (let i = 0; i < mask.length; i++) if (grown.mask[i] === 1) mask[i] = 1;
            } else {
              maskRef.current = grown.mask;
            }
            onSeedColour(grown.colour);
            commit();
            return;
          }
          if (tool === 'wand') {
            const patch = magicWand(image.data, image.width, image.height, Math.floor(point.x), Math.floor(point.y), tolerance);
            // Ragged anti-aliased borders are noise, not shape: majority passes
            // remove the specks and plug the pinholes, and the small-component
            // pass gets rid of the crumbs that cling to a gradient edge.
            smoothMask(patch.mask, image.width, image.height, Math.max(0, Math.round(smooth)));
            if (event.shiftKey) {
              // Shift adds this colour to what is already selected, so several
              // shades of one object can be gathered into a single block.
              const mask = maskRef.current;
              for (let i = 0; i < mask.length; i++) if (patch.mask[i] === 1) mask[i] = 1;
            } else {
              maskRef.current = patch.mask;
            }
            const o = (Math.floor(point.y) * image.width + Math.floor(point.x)) * 4;
            onSeedColour([image.data[o]!, image.data[o + 1]!, image.data[o + 2]!]);
            commit();
            return;
          }
          if (tool === 'box') {
            boxStart.current = point;
            boxBase.current = event.shiftKey ? maskRef.current.slice() : null;
            if (!event.shiftKey) {
              maskRef.current.fill(0);
              commit();
            }
            drawing.current = true;
            return;
          }
          drawing.current = true;
          last.current = point;
          stroke(point, null);
        }}
        onPointerMove={(event) => {
          if (!drawing.current) return;
          const point = toImage(event);
          if (!point) return;
          if (tool === 'box') {
            if (boxStart.current) paintBox(boxStart.current, point, boxBase.current !== null);
            return;
          }
          if (tool === 'wand' || tool === 'smart') return;
          stroke(point, last.current);
          last.current = point;
        }}
        onPointerUp={() => {
          drawing.current = false;
          last.current = null;
          boxStart.current = null;
          boxBase.current = null;
        }}
        onPointerLeave={() => {
          drawing.current = false;
          last.current = null;
          boxStart.current = null;
          boxBase.current = null;
        }}
        style={{ ['--pick-colour' as string]: cssRgb(colour) }}
      />
      <p className="manual-hint">
        点填：在图上点一下就选中整块（含渐变）；魔棒选同色区域；按住 Shift 叠加；框选拉矩形；画笔/橡皮补边。
      </p>
    </div>
  );
}
