/**
 * Writes deterministic sample designs in every supported format so the writers
 * can be round-tripped through pyembroidery (scripts/verify_formats.py).
 *
 * `sample.*` keeps every move short so the read-back must match exactly.
 * `farjump.*` deliberately exceeds each format's per-record step limit so the
 * split logic and the final position can be checked independently.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CMD, type Pattern, type Stitch, type ThreadColor } from '../src/core/types';
import { encodePattern, type FormatId } from '../src/core/format';
import { planHoops, type Hoop } from '../src/core/image/hoop';
import { splitByPanels } from '../src/core/image/split';

const OUT = resolve('tmp/samples');
mkdirSync(OUT, { recursive: true });

const RED: ThreadColor = { index: 1, rgb: [200, 30, 40], name: 'Red' };
const GREEN: ThreadColor = { index: 2, rgb: [30, 160, 70], name: 'Green' };
const BLUE: ThreadColor = { index: 3, rgb: [40, 70, 190], name: 'Blue' };

/** Points along [from, to] inclusive, spaced at most `step` apart. */
function span(from: number, to: number, step: number): number[] {
  const distance = Math.abs(to - from);
  const count = Math.max(1, Math.ceil(distance / step));
  const out: number[] = [];
  for (let i = 0; i <= count; i++) out.push(Math.round(from + ((to - from) * i) / count));
  return out;
}

/** Snake-filled rectangle: every move is <= `step` so nothing needs splitting. */
function snakeRect(cx: number, cy: number, half: number, rowStep: number, step: number): Stitch[] {
  const out: Stitch[] = [];
  const rows = Math.round((2 * half) / rowStep);
  for (let row = 0; row <= rows; row++) {
    const y = cy - half + row * rowStep;
    const leftToRight = row % 2 === 0;
    const xs = leftToRight
      ? span(cx - half, cx + half, step)
      : span(cx + half, cx - half, step);
    for (const x of xs) out.push({ x, y, command: CMD.STITCH });
  }
  return out;
}

/** Snake-filled triangle, wider at the bottom. */
function snakeTriangle(cx: number, cy: number, half: number, rowStep: number, step: number): Stitch[] {
  const out: Stitch[] = [];
  const rows = Math.round((2 * half) / rowStep);
  for (let row = 0; row <= rows; row++) {
    const y = cy - half + row * rowStep;
    const halfWidth = Math.round(half * ((row + 1) / (rows + 1)));
    const leftToRight = row % 2 === 0;
    const xs = leftToRight
      ? span(cx - halfWidth, cx + halfWidth, step)
      : span(cx + halfWidth, cx - halfWidth, step);
    for (const x of xs) out.push({ x, y, command: CMD.STITCH });
  }
  return out;
}

function makeDesign(): Pattern {
  const stitches: Stitch[] = [];

  stitches.push({ x: -700, y: 100, command: CMD.JUMP });
  const square = snakeRect(-500, 300, 200, 20, 50);
  stitches.push(...square);

  const last = square[square.length - 1]!;
  stitches.push({ x: last.x, y: last.y, command: CMD.COLOR_CHANGE });
  stitches.push({ x: 0, y: 100, command: CMD.JUMP });
  const triangle = snakeTriangle(0, 300, 200, 25, 50);
  stitches.push(...triangle);

  const lastT = triangle[triangle.length - 1]!;
  stitches.push({ x: lastT.x, y: lastT.y, command: CMD.COLOR_CHANGE });
  const line: Stitch[] = [];
  for (let i = 0; i <= 20; i++) {
    line.push({ x: 500 - i * 15, y: -200 - i * 15, command: CMD.STITCH });
  }
  stitches.push({ x: line[0]!.x, y: line[0]!.y, command: CMD.JUMP });
  stitches.push(...line);

  stitches.push({
    x: line[line.length - 1]!.x,
    y: line[line.length - 1]!.y,
    command: CMD.END,
  });

  return { name: 'DrawTest', stitches, threads: [RED, GREEN, BLUE] };
}

function makeFarJump(): Pattern {
  const stitches: Stitch[] = [
    { x: 100, y: 0, command: CMD.JUMP },
    { x: 140, y: 0, command: CMD.STITCH },
    { x: 140, y: 40, command: CMD.STITCH },
    { x: 600, y: -600, command: CMD.JUMP },
    { x: 640, y: -600, command: CMD.STITCH },
    { x: 640, y: -560, command: CMD.STITCH },
    { x: 640, y: -560, command: CMD.END },
  ];
  return { name: 'FarJump', stitches, threads: [RED] };
}

function statsOf(pattern: Pattern) {
  const xs = pattern.stitches.map((s) => s.x);
  const ys = pattern.stitches.map((s) => s.y);
  return {
    stitchOnly: pattern.stitches.filter((s) => s.command === CMD.STITCH).length,
    colorChanges: pattern.stitches.filter((s) => s.command === CMD.COLOR_CHANGE).length,
    trims: pattern.stitches.filter((s) => s.command === CMD.TRIM).length,
    threads: pattern.threads.length,
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
    lastX: pattern.stitches[pattern.stitches.length - 1]!.x,
    lastY: pattern.stitches[pattern.stitches.length - 1]!.y,
  };
}

const formats: FormatId[] = ['dst', 'jef', 'dsb', 'pec', 'pes', 'exp', 'vp3', 'xxx'];
const designs: { name: string; pattern: Pattern }[] = [
  { name: 'sample', pattern: makeDesign() },
  { name: 'farjump', pattern: makeFarJump() },
];

const expected: Record<string, unknown> = {};

for (const design of designs) {
  expected[design.name] = statsOf(design.pattern);
  for (const format of formats) {
    const bytes = encodePattern(design.pattern, format);
    writeFileSync(resolve(OUT, `${design.name}.${format}`), bytes);
    console.log(`${design.name}.${format}: ${bytes.length} bytes`);
  }
}

writeFileSync(resolve(OUT, 'expected.json'), JSON.stringify(expected, null, 2));
console.log('expected.json written');

// Hoop-split samples: the same design cut into two 100 mm hoopings, each with a
// registration cross, so the reader can prove panels stay inside their window.
const HOOP: Hoop = { id: 'verify', label: '100 × 100', widthMm: 100, heightMm: 100 };
const raw = makeDesign();
const dxs = raw.stitches.map((s) => s.x);
const dys = raw.stitches.map((s) => s.y);
// planHoops assumes the design is centred on the origin, as the pipeline emits it.
const shiftX = (Math.max(...dxs) + Math.min(...dxs)) / 2;
const shiftY = (Math.max(...dys) + Math.min(...dys)) / 2;
const design: Pattern = {
  ...raw,
  stitches: raw.stitches.map((s) => ({ ...s, x: s.x - shiftX, y: s.y - shiftY })),
};
const designWidthMm = (Math.max(...dxs) - Math.min(...dxs)) / 10;
const designHeightMm = (Math.max(...dys) - Math.min(...dys)) / 10;
const plan = planHoops(designWidthMm, designHeightMm, HOOP, { overlapMm: 10 });
const panels = splitByPanels(design, plan, { registrationMarks: true });
const panelExpected = {
  columns: plan.columns,
  rows: plan.rows,
  totalThreads: design.threads.length,
  panels: [] as unknown[],
};
for (const panel of panels) {
  const file = `panel-${panel.label}.pes`;
  writeFileSync(resolve(OUT, file), encodePattern(panel.pattern, 'pes'));
  const xs = panel.pattern.stitches.map((s) => s.x);
  const ys = panel.pattern.stitches.map((s) => s.y);
  console.log(`${file}: ${panel.pattern.stitches.length} records`);
  panelExpected.panels.push({
    file,
    window: [panel.panel.x0, panel.panel.y0, panel.panel.x1, panel.panel.y1],
    threads: panel.pattern.threads.length,
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
  });
}
writeFileSync(resolve(OUT, 'panels.json'), JSON.stringify(panelExpected, null, 2));
console.log('panels.json written');
