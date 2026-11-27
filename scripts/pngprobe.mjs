/**
 * Decode a PNG and print a coarse picture of it, so screenshots can be checked
 * without an image viewer. Supports 8-bit truecolour (type 2) and truecolour
 * with alpha (type 6), non-interlaced — what Chromium and screencap produce.
 *
 * usage: node scripts/pngprobe.mjs docs/desktop.png [cols] [rows]
 */
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

const file = process.argv[2] ?? 'docs/desktop.png';
const cols = Number(process.argv[3] ?? 64);
const rows = Number(process.argv[4] ?? 32);

const buf = readFileSync(file);
if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a png');

let pos = 8;
let width = 0;
let height = 0;
let bitDepth = 0;
let colorType = 0;
const idat = [];

while (pos < buf.length) {
  const length = buf.readUInt32BE(pos);
  const type = buf.toString('ascii', pos + 4, pos + 8);
  const data = buf.subarray(pos + 8, pos + 8 + length);
  pos += 12 + length;
  if (type === 'IHDR') {
    width = data.readUInt32BE(0);
    height = data.readUInt32BE(4);
    bitDepth = data[8];
    colorType = data[9];
    if (data[12] !== 0) throw new Error('interlaced png not supported');
  } else if (type === 'IDAT') {
    idat.push(data);
  } else if (type === 'IEND') {
    break;
  }
}

if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
  throw new Error(`unsupported png: depth ${bitDepth} colour type ${colorType}`);
}

const channels = colorType === 6 ? 4 : 3;
const raw = inflateSync(Buffer.concat(idat));
const stride = width * channels;
const out = Buffer.alloc(height * stride);

let offset = 0;
for (let y = 0; y < height; y++) {
  const filter = raw[offset];
  offset += 1;
  const line = raw.subarray(offset, offset + stride);
  offset += stride;
  const target = out.subarray(y * stride, (y + 1) * stride);
  const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null;

  for (let x = 0; x < stride; x++) {
    const a = x >= channels ? target[x - channels] : 0;
    const b = prev ? prev[x] : 0;
    const c = prev && x >= channels ? prev[x - channels] : 0;
    let value = line[x];
    switch (filter) {
      case 0:
        break;
      case 1:
        value += a;
        break;
      case 2:
        value += b;
        break;
      case 3:
        value += (a + b) >> 1;
        break;
      case 4: {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        break;
      }
      default:
        throw new Error(`bad filter ${filter}`);
    }
    target[x] = value & 0xff;
  }
}

function at(x, y) {
  const i = y * stride + x * channels;
  return [out[i], out[i + 1], out[i + 2]];
}

const luminance = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const ramp = ' .:-=+*#%@';
const lines = [];

for (let ry = 0; ry < rows; ry++) {
  let line = '';
  for (let rx = 0; rx < cols; rx++) {
    const x0 = Math.floor((rx * width) / cols);
    const x1 = Math.max(x0 + 1, Math.floor(((rx + 1) * width) / cols));
    const y0 = Math.floor((ry * height) / rows);
    const y1 = Math.max(y0 + 1, Math.floor(((ry + 1) * height) / rows));
    let sum = 0;
    let count = 0;
    for (let y = y0; y < y1; y += 2) {
      for (let x = x0; x < x1; x += 2) {
        const [r, g, b] = at(x, y);
        sum += luminance(r, g, b);
        count += 1;
      }
    }
    const value = count ? sum / count : 0;
    line += ramp[Math.min(ramp.length - 1, Math.max(0, Math.round((value / 255) * (ramp.length - 1))))];
  }
  lines.push(line.trimEnd());
}

const hist = new Map();
for (let y = 0; y < height; y += 5) {
  for (let x = 0; x < width; x += 5) {
    const [r, g, b] = at(x, y);
    const key = `${r >> 4},${g >> 4},${b >> 4}`;
    hist.set(key, (hist.get(key) ?? 0) + 1);
  }
}
const total = [...hist.values()].reduce((a, b) => a + b, 0);
const top = [...hist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);

console.log(`${file} ${width}x${height} type ${colorType}`);
console.log(lines.join('\n'));
console.log('top colours:');
for (const [key, count] of top) {
  const [r, g, b] = key.split(',').map(Number);
  console.log(`  rgb(${r * 16 + 8},${g * 16 + 8},${b * 16 + 8}) ${((count / total) * 100).toFixed(1)}%`);
}
