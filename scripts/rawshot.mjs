/**
 * Decode an Android `screencap` raw dump and print a coarse picture of it, so a
 * headless run can be checked without an image viewer.
 *
 * usage: node scripts/rawshot.mjs tmp/shot.raw [cols] [rows]
 */
import { readFileSync } from 'node:fs';

const file = process.argv[2] ?? 'tmp/shot.raw';
const cols = Number(process.argv[3] ?? 64);
const rows = Number(process.argv[4] ?? 32);

const buf = readFileSync(file);

// Android writes 12-byte (older) or 16-byte (with color space) headers of u32 LE.
let width = buf.readUInt32LE(0);
let height = buf.readUInt32LE(4);
let header = 12;
if (width * height * 4 + 12 !== buf.length) {
  header = 16;
  if (width * height * 4 + 16 !== buf.length) {
    // Header sizes differ by Android version; derive the offset instead.
    const guessed = buf.length - width * height * 4;
    header = guessed >= 8 && guessed <= 32 ? guessed : 12;
  }
}

const pixels = buf.subarray(header);
const stride = width * 4;

function at(x, y) {
  // Android raw is RGBA in memory order.
  const i = y * stride + x * 4;
  return [pixels[i], pixels[i + 1], pixels[i + 2]];
}

const luminance = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

const hist = new Map();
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
    for (let y = y0; y < y1; y += 3) {
      for (let x = x0; x < x1; x += 3) {
        const [r, g, b] = at(x, y);
        sum += luminance(r, g, b);
        count += 1;
      }
    }
    const value = count ? sum / count : 0;
    const level = Math.min(ramp.length - 1, Math.max(0, Math.round((value / 255) * (ramp.length - 1))));
    line += ramp[level];
  }
  lines.push(line.trimEnd());
}

// Coarse palette of the whole frame.
for (let y = 0; y < height; y += 7) {
  for (let x = 0; x < width; x += 7) {
    const [r, g, b] = at(x, y);
    const key = `${r >> 4},${g >> 4},${b >> 4}`;
    hist.set(key, (hist.get(key) ?? 0) + 1);
  }
}
const top = [...hist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
const total = [...hist.values()].reduce((a, b) => a + b, 0);

console.log(`size ${width}x${height} header ${header} bytes`);
console.log(lines.join('\n'));
console.log('top colours:');
for (const [key, count] of top) {
  const [r, g, b] = key.split(',').map(Number);
  console.log(`  rgb(${r * 16 + 8},${g * 16 + 8},${b * 16 + 8}) ${((count / total) * 100).toFixed(1)}%`);
}
