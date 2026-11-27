/**
 * Runs the pipeline on a real PNG and dumps the sewing runs, so the in-app
 * statistics can be compared with what a DST reader sees.
 *
 *   npx esbuild scripts/dump-runs.ts --bundle --platform=node --format=cjs --outfile=tmp/dump-runs.cjs
 *   node tmp/dump-runs.cjs tmp/watermelon.png > tmp/runs-design.json
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { imageToPattern, DEFAULT_OPTIONS } from '../src/core/image/pipeline';
import { CMD } from '../src/core/types';

const input = process.argv[2] ?? 'tmp/watermelon.png';
const colours = Number(process.argv[3] ?? 10);
const png = PNG.sync.read(readFileSync(input));
const result = imageToPattern(
  { width: png.width, height: png.height, data: new Uint8ClampedArray(png.data) },
  { ...DEFAULT_OPTIONS, maxColors: colours },
);

type Pt = { x: number; y: number };
const runs: { stitches: number; lengthMm: number; start: Pt; end: Pt }[] = [];
let current: Pt[] = [];
let jumps = 0;
let travel = 0;
let pendingJump: Pt | null = null;
let needle: Pt = { x: 0, y: 0 };

const flush = (): void => {
  if (current.length < 2) {
    current = [];
    return;
  }
  let length = 0;
  for (let i = 1; i < current.length; i += 1) {
    length += Math.hypot(current[i]!.x - current[i - 1]!.x, current[i]!.y - current[i - 1]!.y);
  }
  runs.push({
    stitches: current.length,
    lengthMm: Math.round(length) / 10,
    start: current[0]!,
    end: current[current.length - 1]!,
  });
  current = [];
};

for (const s of result.pattern.stitches) {
  if (s.command === CMD.COLOR_CHANGE) {
    flush();
    pendingJump = null;
  } else if (s.command === CMD.TRIM || s.command === CMD.STOP) {
    flush();
    pendingJump = null;
  } else if (s.command === CMD.JUMP) {
    jumps += 1;
    flush();
    if (pendingJump) travel += Math.hypot(s.x - pendingJump.x, s.y - pendingJump.y);
    pendingJump = { x: s.x, y: s.y };
    needle = { x: s.x, y: s.y };
  } else if (s.command === CMD.STITCH) {
    if (pendingJump) {
      travel += Math.hypot(s.x - pendingJump.x, s.y - pendingJump.y);
      pendingJump = null;
    }
    current.push({ x: s.x, y: s.y });
    needle = { x: s.x, y: s.y };
  }
}
flush();

const summary = {
  input,
  stitches: result.stats.stitchCount,
  designTravelMm: result.stats.travelMm,
  designJumps: result.stats.jumps,
  runs: runs.length,
  runJumps: jumps,
  runTravelMm: Math.round(travel) / 10,
  blocks: result.blocks.map((b) => ({
    kind: b.kind,
    rgb: b.color,
    paths: b.paths.length,
    points: b.paths.reduce((n, p) => n + p.length, 0),
    stitches: b.stitches,
  })),
  largest: [...runs].sort((a, b) => b.stitches - a.stitches).slice(0, 8),
};
writeFileSync('tmp/runs-design.json', JSON.stringify({ summary, runs }, null, 1));
console.log(JSON.stringify(summary, null, 1));
