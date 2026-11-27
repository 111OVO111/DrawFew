/**
 * Renders a synthetic test image, runs it through the pipeline and writes both
 * the source and the resulting stitch plan as PNGs. Used to eyeball the output
 * without a browser.
 *
 *   npx esbuild scripts/preview.ts --bundle --platform=node --format=cjs --outfile=tmp/preview.cjs
 *   node tmp/preview.cjs
 */
import { deflateSync } from 'node:zlib';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { PNG } from 'pngjs';
import { imageToPattern, DEFAULT_OPTIONS, type ImageLike } from '../src/core/image/pipeline';
import { CMD } from '../src/core/types';

type RGB = [number, number, number];

// ---------------------------------------------------------------- PNG output

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([head, body, crc]);
}

function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', new Uint8Array()),
  ]);
}

// -------------------------------------------------------------- test artwork

const W = 480;
const H = 360;

function makeSource(): ImageLike {
  const data = new Uint8ClampedArray(W * H * 4).fill(255);
  const put = (x: number, y: number, c: RGB, a = 255) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const o = (y * W + x) * 4;
    data[o] = c[0];
    data[o + 1] = c[1];
    data[o + 2] = c[2];
    data[o + 3] = a;
  };

  // flat red disc
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if ((x - 110) ** 2 + (y - 120) ** 2 < 78 ** 2) put(x, y, [214, 45, 60]);
    }
  }

  // blue triangle
  for (let y = 30; y < 200; y++) {
    const t = (y - 30) / 170;
    const half = 20 + t * 70;
    for (let x = Math.round(310 - half); x <= Math.round(310 + half); x++) put(x, y, [40, 90, 200]);
  }

  // green rounded block, thin enough to look like a satin bar
  for (let y = 250; y < 330; y++) {
    for (let x = 40; x < 210; x++) {
      const r = 22;
      if (x < 40 + r && y < 250 + r && (x - 40 - r) ** 2 + (y - 250 - r) ** 2 > r * r) continue;
      put(x, y, [40, 170, 90]);
    }
  }

  // vertical pseudo-gradient ramp (yellow -> magenta)
  for (let y = 30; y < 200; y++) {
    const t = (y - 30) / 170;
    for (let x = 240; x < 290; x++) {
      put(x, y, [
        Math.round(240 - 40 * t),
        Math.round(210 - 170 * t),
        Math.round(60 + 120 * t),
      ]);
    }
  }

  // thin diagonal stroke
  for (let s = 0; s < 320; s++) {
    const x = 250 + s * 0.55;
    const y = 300 - s * 0.12;
    for (let d = -5; d <= 5; d++) put(Math.round(x), Math.round(y + d), [120, 60, 180]);
  }

  return { data, width: W, height: H };
}

// ----------------------------------------------------------- stitch renderer

function renderPattern(pattern: ReturnType<typeof imageToPattern>['pattern'], scale: number): { width: number; height: number; rgba: Uint8Array } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const s of pattern.stitches) {
    minX = Math.min(minX, s.x);
    maxX = Math.max(maxX, s.x);
    minY = Math.min(minY, s.y);
    maxY = Math.max(maxY, s.y);
  }
  const pad = 20;
  const width = Math.round((maxX - minX) * scale) + pad * 2;
  const height = Math.round((maxY - minY) * scale) + pad * 2;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = 250;
    rgba[i * 4 + 1] = 250;
    rgba[i * 4 + 2] = 252;
    rgba[i * 4 + 3] = 255;
  }

  const tx = (x: number) => pad + (x - minX) * scale;
  const ty = (y: number) => height - pad - (y - minY) * scale;

  const dab = (x: number, y: number, c: RGB, radius: number) => {
    const r = Math.ceil(radius);
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > radius * radius) continue;
        const px = Math.round(x) + dx;
        const py = Math.round(y) + dy;
        if (px < 0 || py < 0 || px >= width || py >= height) continue;
        const o = (py * width + px) * 4;
        rgba[o] = c[0];
        rgba[o + 1] = c[1];
        rgba[o + 2] = c[2];
        rgba[o + 3] = 255;
      }
    }
  };

  let thread = 0;
  let x = 0;
  let y = 0;
  const radius = Math.max(0.7, scale * 2.2);
  for (const s of pattern.stitches) {
    if (s.command === CMD.COLOR_CHANGE) {
      thread += 1;
      x = s.x;
      y = s.y;
      continue;
    }
    if (s.command !== CMD.STITCH) {
      x = s.x;
      y = s.y;
      continue;
    }
    const color = (pattern.threads[thread]?.rgb ?? [200, 30, 30]) as RGB;
    const steps = Math.max(1, Math.ceil(Math.hypot(s.x - x, s.y - y) * scale));
    for (let i = 0; i <= steps; i++) {
      dab(tx(x + ((s.x - x) * i) / steps), ty(y + ((s.y - y) * i) / steps), color, radius);
    }
    x = s.x;
    y = s.y;
  }
  return { width, height, rgba };
}

// ---------------------------------------------------------------------- main

mkdirSync('tmp', { recursive: true });

// Optional argument: run a real PNG instead of the synthetic artwork, so a
// picture the user is unhappy with can be rendered and looked at directly.
const input = process.argv[2];
const source: ImageLike = input
  ? (() => {
      const png = PNG.sync.read(readFileSync(input));
      return { width: png.width, height: png.height, data: new Uint8ClampedArray(png.data) };
    })()
  : makeSource();
if (!input) writeFileSync('tmp/preview-source.png', encodePng(W, H, source.data as unknown as Uint8Array));

const started = Date.now();
const colours = Number(process.argv[3] ?? 10);
const result = imageToPattern(source, {
  ...DEFAULT_OPTIONS,
  maxColors: colours,
  designWidthMm: input ? 80 : 120,
  gradientBands: 5,
});
console.log(`pipeline ${Date.now() - started}ms`);
const s = result.stats;
console.log(`size ${s.widthMm}x${s.heightMm}mm  colors ${s.colorCount}  stitches ${s.stitchCount}  changes ${s.colorChanges}`);
for (const block of s.blocks) {
  console.log(`  ${block.kind.padEnd(8)} rgb(${block.color.join(',')})  ${block.stitches} stitches`);
}

const rendered = renderPattern(result.pattern, input ? 1.6 : 2.2);
const outFile = input ? 'tmp/cat-stitch.png' : 'tmp/preview-stitch.png';
writeFileSync(outFile, encodePng(rendered.width, rendered.height, rendered.rgba));
console.log(`wrote ${outFile} ${rendered.width}x${rendered.height}`);

// ------------------------------------------------------------------ ascii map

/** Coarse text map of the stitch plan, so the layout can be checked without a viewer. */
function printAscii(p: typeof result.pattern, cols = 78): void {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const s of p.stitches) {
    minX = Math.min(minX, s.x);
    maxX = Math.max(maxX, s.x);
    minY = Math.min(minY, s.y);
    maxY = Math.max(maxY, s.y);
  }
  const rows = Math.max(4, Math.round((cols * (maxY - minY)) / Math.max(1, maxX - minX) / 2));
  const grid: string[][] = Array.from({ length: rows }, () => new Array<string>(cols).fill(' '));

  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const threadLetters = p.threads.map((_, i) => letters[i % letters.length]!);
  const used = new Set<string>();

  const cellX = (x: number) => Math.min(cols - 1, Math.max(0, Math.round(((x - minX) / Math.max(1, maxX - minX)) * (cols - 1))));
  const cellY = (y: number) => Math.min(rows - 1, Math.max(0, Math.round(((maxY - y) / Math.max(1, maxY - minY)) * (rows - 1))));

  let thread = 0;
  let x = 0;
  let y = 0;
  for (const s of p.stitches) {
    if (s.command === CMD.COLOR_CHANGE) {
      thread += 1;
      x = s.x;
      y = s.y;
      continue;
    }
    if (s.command !== CMD.STITCH) {
      x = s.x;
      y = s.y;
      continue;
    }
    const ch = threadLetters[thread] ?? '?';
    used.add(ch);
    const steps = Math.max(1, Math.ceil(Math.hypot(s.x - x, s.y - y) / 20));
    for (let i = 0; i <= steps; i++) {
      const px = x + ((s.x - x) * i) / steps;
      const py = y + ((s.y - y) * i) / steps;
      grid[cellY(py)]![cellX(px)] = ch;
    }
    x = s.x;
    y = s.y;
  }

  console.log('');
  for (const row of grid) console.log(`|${row.join('')}|`);
  console.log('');
  p.threads.forEach((t, i) => {
    const ch = threadLetters[i] ?? '?';
    if (!used.has(ch)) return;
    console.log(`  ${ch} = rgb(${t.rgb.join(',')})  ${t.name ?? ''} ${t.catalog ?? ''}`);
  });
}

printAscii(result.pattern);
