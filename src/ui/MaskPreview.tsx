import { useEffect, useMemo, useRef, useState } from 'react';
import { cssRgb, type RGB } from '../core/image/color';
import { composePattern, type DesignBlock } from '../core/image/design';
import { blockFromMask, type MaskPatch } from '../core/image/manual';
import type { ImageLike, PipelineOptions } from '../core/image/pipeline';
import { StitchView } from './StitchView';

interface Props {
  image: ImageLike;
  patch: MaskPatch | null;
  colour: RGB;
  options: PipelineOptions;
}

/**
 * Small always-on preview of what is currently selected: either the mask itself
 * (selected area in the stitch colour over a dimmed picture) or the stitches it
 * would produce. Without it the operator had to switch to the 针迹预览 tab and
 * hunt for the region they were drawing.
 */
export function MaskPreview({ image, patch, colour, options }: Props) {
  const [tab, setTab] = useState<'mask' | 'stitch'>('mask');

  const block = useMemo<DesignBlock | null>(() => {
    if (!patch || patch.count === 0) return null;
    return blockFromMask('preview', patch, image.width, image.height, colour, 'fill', {
      designWidthMm: options.designWidthMm,
      stitchLengthMm: Math.max(2, options.stitchLengthMm * 0.8),
      rowSpacingMm: Math.max(0.25, options.rowSpacingMm * 0.8),
      angleDeg: options.angleDeg,
      outline: options.outline,
      underlay: false,
      simplifyTolerance: options.simplifyTolerance,
      trimThresholdMm: options.trimThresholdMm,
    });
  }, [
    colour,
    image.height,
    image.width,
    options.angleDeg,
    options.designWidthMm,
    options.outline,
    options.rowSpacingMm,
    options.simplifyTolerance,
    options.stitchLengthMm,
    options.trimThresholdMm,
    patch,
  ]);

  const pattern = useMemo(
    () => (block ? composePattern([block], { trimThresholdMm: options.trimThresholdMm }).pattern : null),
    [block, options.trimThresholdMm],
  );

  return (
    <div className="mask-preview">
      <div className="mask-preview-head">
        <div className="tab-row small">
          <button
            type="button"
            className={`tab-chip${tab === 'mask' ? ' active' : ''}`}
            onClick={() => setTab('mask')}
          >
            选区图
          </button>
          <button
            type="button"
            className={`tab-chip${tab === 'stitch' ? ' active' : ''}`}
            onClick={() => setTab('stitch')}
          >
            针迹
          </button>
        </div>
        <span className="mask-preview-count">{patch?.count ?? 0} px</span>
      </div>
      <div className="mask-preview-body">
        {tab === 'mask' ? (
          <MaskThumb image={image} patch={patch} colour={colour} />
        ) : pattern ? (
          <StitchView pattern={pattern} progress={1} showJumps={false} />
        ) : (
          <p className="mask-preview-empty">还没有选区</p>
        )}
      </div>
      <p className="mask-preview-hint">
        {block
          ? `${Math.round(block.area)} px² · 约 ${pattern?.stitches.length ?? 0} 针`
          : '魔棒或框选一块区域'}
      </p>
    </div>
  );
}

/** The mask as a two-tone diagram: dimmed picture, selected area in colour. */
function MaskThumb({ image, patch, colour }: { image: ImageLike; patch: MaskPatch | null; colour: RGB }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const boxW = wrap.clientWidth;
    const boxH = wrap.clientHeight;
    if (boxW === 0 || boxH === 0) return;
    canvas.width = boxW;
    canvas.height = boxH;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    const scale = Math.min(canvas.width / image.width, canvas.height / image.height);
    const w = image.width * scale;
    const h = image.height * scale;
    const x = (canvas.width - w) / 2;
    const y = (canvas.height - h) / 2;

    const source = document.createElement('canvas');
    source.width = image.width;
    source.height = image.height;
    const sourceContext = source.getContext('2d');
    if (!sourceContext) return;
    sourceContext.putImageData(
      new ImageData(new Uint8ClampedArray(image.data), image.width, image.height),
      0,
      0,
    );
    context.globalAlpha = 0.25;
    context.drawImage(source, x, y, w, h);
    context.globalAlpha = 1;
    if (!patch || patch.count === 0) return;

    // One rectangle per selected pixel is fine at this size (a preview is a few
    // hundred pixels wide) and keeps the module dependency-free.
    context.fillStyle = cssRgb(colour);
    const step = Math.max(1, scale);
    for (let py = 0; py < image.height; py++) {
      const row = py * image.width;
      for (let px = 0; px < image.width; px++) {
        if (patch.mask[row + px] === 0) continue;
        context.fillRect(x + px * scale, y + py * scale, step, step);
      }
    }
  }, [colour, image, patch]);

  return (
    <div className="mask-thumb" ref={wrapRef}>
      <canvas ref={canvasRef} />
    </div>
  );
}
