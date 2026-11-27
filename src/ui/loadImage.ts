import type { ImageLike } from '../core/image/pipeline';

export interface LoadedImage {
  image: ImageLike;
  /** Object URL of a PNG copy, for the "source" preview pane. */
  previewUrl: string;
  name: string;
  width: number;
  height: number;
}

/**
 * Decode a user file into raw RGBA pixels. Large photos are downsampled first:
 * the pipeline works at a few hundred thousand pixels at most, and a 12 MP
 * source would only make quantisation slower without adding detail.
 */
export async function loadImageFile(file: File, maxSide = 1200): Promise<LoadedImage> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('无法创建画布上下文');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  const data = ctx.getImageData(0, 0, width, height).data;

  const previewUrl = await new Promise<string>((resolve) => {
    canvas.toBlob((blob) => {
      resolve(blob ? URL.createObjectURL(blob) : canvas.toDataURL('image/png'));
    }, 'image/png');
  });

  return {
    image: { data, width, height },
    previewUrl,
    name: file.name.replace(/\.[^.]+$/, ''),
    width,
    height,
  };
}
