/**
 * Minimal ZIP writer. Compress-Archive on Windows PowerShell writes entries with
 * backslash separators, which some extractors refuse; this writes the standard
 * forward-slash form and stores sizes/timestamps explicitly.
 *
 * usage: node scripts/zip.mjs <source-dir> <output.zip>
 */
import { createWriteStream } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { deflateRawSync } from 'node:zlib';

const CRLF = 0;
const VERSION = 20;
const FLAG_UTF8 = 0x800;

let crcTable = null;

function crc32(buffer) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[i] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) crc = crcTable[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosTime(date) {
  const time =
    (Math.floor(date.getHours() / 2) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    (Math.floor(date.getSeconds() / 2) & 0x1f);
  const day =
    (((date.getFullYear() - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f);
  return { time, day };
}

const [source, output] = process.argv.slice(2);
if (!source || !output) {
  console.error('usage: node scripts/zip.mjs <source-dir> <output.zip>');
  process.exit(1);
}

async function collect(dir, base, list) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      await collect(full, base, list);
    } else if (entry.isFile()) {
      list.push({ full, name: relative(base, full).split(sep).join('/') });
    }
  }
}

const files = [];
await collect(source, source, files);
files.sort((a, b) => (a.name < b.name ? -1 : 1));

const out = createWriteStream(output);
const write = (buffer) =>
  new Promise((resolve, reject) => {
    if (out.write(buffer)) resolve();
    else out.once('drain', resolve);
    out.once('error', reject);
  });

const central = [];
let offset = 0;
let rawTotal = 0;
let packedTotal = 0;

for (const file of files) {
  const data = await readFile(file.full);
  const info = await stat(file.full);
  const packed = deflateRawSync(data, { level: 9 });
  const name = Buffer.from(file.name, 'utf8');
  const checksum = crc32(data);
  const { time, day } = dosTime(info.mtime);

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(VERSION, 4);
  local.writeUInt16LE(FLAG_UTF8, 6);
  local.writeUInt16LE(8, 8); // deflate
  local.writeUInt16LE(time, 10);
  local.writeUInt16LE(day, 12);
  local.writeUInt32LE(checksum, 14);
  local.writeUInt32LE(packed.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  local.writeUInt16LE(0, 28);

  await write(local);
  await write(name);
  await write(packed);

  central.push({
    name,
    checksum,
    packedLength: packed.length,
    size: data.length,
    time,
    day,
    offset,
  });

  offset += local.length + name.length + packed.length;
  rawTotal += data.length;
  packedTotal += packed.length;
}

const centralStart = offset;
let centralSize = 0;

for (const entry of central) {
  const header = Buffer.alloc(46);
  header.writeUInt32LE(0x02014b50, 0);
  header.writeUInt16LE(VERSION, 4);
  header.writeUInt16LE(VERSION, 6);
  header.writeUInt16LE(FLAG_UTF8, 8);
  header.writeUInt16LE(8, 10);
  header.writeUInt16LE(entry.time, 12);
  header.writeUInt16LE(entry.day, 14);
  header.writeUInt32LE(entry.checksum, 16);
  header.writeUInt32LE(entry.packedLength, 20);
  header.writeUInt32LE(entry.size, 24);
  header.writeUInt16LE(entry.name.length, 28);
  header.writeUInt32LE(entry.offset, 42);

  await write(header);
  await write(entry.name);
  centralSize += header.length + entry.name.length;
}

const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(central.length, 8);
end.writeUInt16LE(central.length, 10);
end.writeUInt32LE(centralSize, 12);
end.writeUInt32LE(centralStart, 16);

await write(end);
await new Promise((resolve) => out.end(resolve));

console.log(
  `${files.length} files, ${(rawTotal / 1e6).toFixed(1)} MB → ${((centralStart + centralSize + 22) / 1e6).toFixed(1)} MB ` +
    `(${((packedTotal / rawTotal) * 100).toFixed(1)}% packed) → ${output}`,
);
