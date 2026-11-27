import { CMD, boundsOf, countStitches, euToMm, type Pattern, type Stitch } from '../core/types';
import type { RGB } from '../core/image/color';

/**
 * The production sheet: one A4 page a workshop can pin next to the machine.
 *
 * Digitizers hand these out with a design — it answers "how big, how many
 * stitches, which threads, where do I stop" without opening the machine's own
 * viewer. Wilcom calls the same page a 工艺单 / production worksheet.
 */

export interface SheetInfo {
  /** Design name as shown in the app. */
  name: string;
  /** How the file was produced, e.g. 智能默认 · 汗布. */
  recipe: string;
  /** Machine speed assumption for the time estimate, stitches per minute. */
  spm?: number;
  /**
   * Travel and trims as the stats panel reports them. Passed in so the sheet and
   * the app never disagree about the same design.
   */
  travelMm?: number;
  trims?: number;
  stops?: number;
}

export interface ThreadRow {
  rgb: RGB;
  hex: string;
  stitches: number;
  /** Colour changes spent on this thread (number of times it is picked up minus one). */
  changes: number;
}

export interface SheetStats {
  widthMm: number;
  heightMm: number;
  stitches: number;
  colors: number;
  colorChanges: number;
  trims: number;
  stops: number;
  travelMm: number;
  jumps: number;
  estMinutes: number;
  threads: ThreadRow[];
}

/** Machine speed assumption, stitches per minute, when nothing else is known. */
export const DEFAULT_SPM = 850;

/**
 * Rough run time in minutes: sewing time plus a quarter minute per thread
 * change and per trim, half a minute per stop. Shared so the stats panel and
 * the (now unexposed) process sheet never disagree.
 */
export function sewingMinutes(stitches: number, changes: number, trims: number, stops: number, spm = DEFAULT_SPM): number {
  return stitches / Math.max(100, spm) + (changes + trims) * 0.25 + stops * 0.5;
}

function hex(rgb: RGB): string {
  return `#${rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
}

/** Summarise a pattern the way the sheet and the stats panel both want it. */
export function sheetStats(pattern: Pattern, info: SheetInfo): SheetStats {
  const bounds = boundsOf(pattern.stitches);
  let thread = 0;
  let picked = 0;
  let trims = 0;
  let stops = 0;
  let jumps = 0;
  let travel = 0;
  let needle: { x: number; y: number } | null = null;
  /** Where the current jump started; travel is jump distance, not stitch length. */
  let jumpFrom: { x: number; y: number } | null = null;
  const counts = new Map<number, number>();

  for (const stitch of pattern.stitches) {
    if (stitch.command === CMD.COLOR_CHANGE) {
      thread++;
      picked++;
      needle = null;
      jumpFrom = null;
      continue;
    }
    if (stitch.command === CMD.TRIM) {
      trims++;
      needle = null;
      jumpFrom = null;
      continue;
    }
    if (stitch.command === CMD.STOP) {
      stops++;
      needle = null;
      jumpFrom = null;
      continue;
    }
    if (stitch.command === CMD.END) break;
    if (stitch.command === CMD.JUMP) {
      jumps++;
      if (needle) travel += Math.hypot(stitch.x - needle.x, stitch.y - needle.y);
      jumpFrom = { x: stitch.x, y: stitch.y };
      needle = { x: stitch.x, y: stitch.y };
      continue;
    }
    if (jumpFrom) {
      // The last hop of the jump run lands on the first stitch; count that too.
      travel += Math.hypot(stitch.x - jumpFrom.x, stitch.y - jumpFrom.y);
      jumpFrom = null;
    }
    counts.set(thread, (counts.get(thread) ?? 0) + 1);
    needle = { x: stitch.x, y: stitch.y };
  }

  // How many separate runs each thread is sewn in: the machine picks it up again
  // every time a block of that colour restarts.
  const runs = new Map<number, number>();
  let seen = -1;
  thread = 0;
  for (const stitch of pattern.stitches) {
    if (stitch.command === CMD.COLOR_CHANGE) {
      seen = -1;
      thread++;
      continue;
    }
    if (stitch.command === CMD.END) break;
    if (stitch.command !== CMD.STITCH) continue;
    if (seen !== thread) {
      runs.set(thread, (runs.get(thread) ?? 0) + 1);
      seen = thread;
    }
  }

  const threads: ThreadRow[] = pattern.threads.map((color, index) => ({
    rgb: color.rgb,
    hex: hex(color.rgb),
    stitches: counts.get(index) ?? 0,
    changes: runs.get(index) ?? 0,
  }));

  const stitches = countStitches(pattern.stitches);
  // Thread changes cost real time (the machine stops, the operator trims and
  // changes the cone), a stop costs more still.
  const estMinutes = sewingMinutes(stitches, picked, trims, stops, info.spm);

  return {
    widthMm: euToMm(bounds.maxX - bounds.minX),
    heightMm: euToMm(bounds.maxY - bounds.minY),
    stitches,
    colors: pattern.threads.length,
    colorChanges: Math.max(0, picked),
    trims: info.trims ?? trims,
    stops: info.stops ?? stops,
    travelMm: info.travelMm ?? euToMm(travel),
    jumps,
    estMinutes,
    threads,
  };
}

/** Stitch counts per thread, without the rest of the sheet stats. */
export function countByThread(stitches: readonly Stitch[]): number[] {
  const counts: number[] = [];
  let thread = 0;
  for (const stitch of stitches) {
    if (stitch.command === CMD.COLOR_CHANGE) {
      thread++;
      continue;
    }
    if (stitch.command !== CMD.STITCH) continue;
    counts[thread] = (counts[thread] ?? 0) + 1;
  }
  return counts;
}

const SHEET_WIDTH = 1240;
const SHEET_HEIGHT = 1754;

function fmt(value: number, digits = 1): string {
  return value.toFixed(digits);
}

/**
 * Render the sheet to a canvas. A4 at 150 dpi, so it prints without scaling.
 */
export function drawSheet(pattern: Pattern, info: SheetInfo): HTMLCanvasElement {
  const stats = sheetStats(pattern, info);
  const canvas = document.createElement('canvas');
  canvas.width = SHEET_WIDTH;
  canvas.height = SHEET_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('工艺单需要 canvas 2d');

  ctx.fillStyle = '#f7f5f0';
  ctx.fillRect(0, 0, SHEET_WIDTH, SHEET_HEIGHT);
  ctx.fillStyle = '#16181d';
  ctx.fillRect(0, 0, SHEET_WIDTH, 96);

  ctx.fillStyle = '#f7f5f0';
  ctx.font = 'bold 34px "Segoe UI", system-ui, sans-serif';
  ctx.fillText('DrawFew 工艺单', 48, 58);
  ctx.font = '20px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = '#b9b2a6';
  ctx.fillText(`${info.name || '未命名'}　·　${info.recipe}`, 48, 84);

  // Preview box.
  const boxX = 48;
  const boxY = 136;
  const boxW = 700;
  const boxH = 470;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(boxX, boxY, boxW, boxH);
  ctx.strokeStyle = '#d8d2c6';
  ctx.lineWidth = 2;
  ctx.strokeRect(boxX, boxY, boxW, boxH);

  const bounds = boundsOf(pattern.stitches);
  const w = Math.max(1, bounds.maxX - bounds.minX);
  const h = Math.max(1, bounds.maxY - bounds.minY);
  const pad = 26;
  const scale = Math.min((boxW - pad * 2) / w, (boxH - pad * 2) / h);
  const originX = boxX + (boxW - w * scale) / 2;
  const originY = boxY + (boxH - h * scale) / 2;
  const toX = (x: number): number => originX + (x - bounds.minX) * scale;
  // +Y is up in machine space, down on the canvas.
  const toY = (y: number): number => originY + (bounds.maxY - y) * scale;

  let thread = 0;
  let last: { x: number; y: number } | null = null;
  ctx.save();
  ctx.beginPath();
  ctx.rect(boxX + 1, boxY + 1, boxW - 2, boxH - 2);
  ctx.clip();
  ctx.lineWidth = Math.max(1.2, scale * 4.4);
  for (const stitch of pattern.stitches) {
    if (stitch.command === CMD.COLOR_CHANGE) {
      thread++;
      last = null;
      continue;
    }
    if (stitch.command === CMD.END) break;
    if (stitch.command !== CMD.STITCH) {
      last = { x: stitch.x, y: stitch.y };
      continue;
    }
    const color = pattern.threads[thread]?.rgb ?? [0, 0, 0];
    ctx.strokeStyle = `rgb(${color[0]}, ${color[1]}, ${color[2]})`;
    if (last) {
      ctx.beginPath();
      ctx.moveTo(toX(last.x), toY(last.y));
      ctx.lineTo(toX(stitch.x), toY(stitch.y));
      ctx.stroke();
    }
    last = { x: stitch.x, y: stitch.y };
  }

  ctx.restore();

  // Numbers column.
  const colX = 792;
  let y = 160;
  ctx.fillStyle = '#16181d';
  ctx.font = 'bold 24px "Segoe UI", system-ui, sans-serif';
  ctx.fillText('规格', colX, y);
  y += 18;
  ctx.strokeStyle = '#d8d2c6';
  ctx.beginPath();
  ctx.moveTo(colX, y);
  ctx.lineTo(SHEET_WIDTH - 48, y);
  ctx.stroke();

  const rows: Array<[string, string]> = [
    ['成品尺寸', `${fmt(stats.widthMm)} × ${fmt(stats.heightMm)} mm`],
    ['针数', `${stats.stitches.toLocaleString('en-US')}`],
    ['颜色数', `${stats.colors}`],
    ['换色次数', `${stats.colorChanges}`],
    ['剪线', `${stats.trims}`],
    ['停机', `${stats.stops}`],
    ['空走', `${fmt(stats.travelMm, 0)} mm（${stats.jumps} 次跳针）`],
    ['预计车缝', `${fmt(stats.estMinutes, 0)} 分钟`],
  ];
  y += 34;
  for (const [label, value] of rows) {
    ctx.font = '20px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = '#6d6459';
    ctx.fillText(label, colX, y);
    ctx.font = 'bold 22px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = '#16181d';
    ctx.textAlign = 'right';
    ctx.fillText(value, SHEET_WIDTH - 48, y);
    ctx.textAlign = 'left';
    y += 38;
  }

  // Thread schedule.
  y = 660;
  ctx.fillStyle = '#16181d';
  ctx.font = 'bold 24px "Segoe UI", system-ui, sans-serif';
  ctx.fillText('线序', 48, y);
  ctx.font = '16px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = '#6d6459';
  ctx.fillText('按机器车缝顺序排列；色卡块可直接拿去配线', 150, y);

  y += 34;
  const columns = [48, 108, 250, 430, 700, 900];
  const headers = ['#', '颜色', '色号', '针数', '用了几次'];
  ctx.font = 'bold 18px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = '#6d6459';
  headers.forEach((label, index) => ctx.fillText(label, columns[index]!, y));
  y += 10;
  ctx.strokeStyle = '#d8d2c6';
  ctx.beginPath();
  ctx.moveTo(48, y);
  ctx.lineTo(SHEET_WIDTH - 48, y);
  ctx.stroke();
  y += 26;

  stats.threads.forEach((row, index) => {
    ctx.fillStyle = '#16181d';
    ctx.font = '18px "Segoe UI", system-ui, sans-serif';
    ctx.fillText(String(index + 1), columns[0]!, y);
    ctx.fillStyle = row.hex;
    ctx.fillRect(columns[1]!, y - 16, 34, 22);
    ctx.strokeStyle = 'rgba(0,0,0,0.15)';
    ctx.strokeRect(columns[1]!, y - 16, 34, 22);
    ctx.fillStyle = '#16181d';
    ctx.fillText(row.hex.toUpperCase(), columns[2]!, y);
    ctx.fillText(row.stitches.toLocaleString('en-US'), columns[3]!, y);
    ctx.fillText(`${row.changes} 次`, columns[4]!, y);
    y += 30;
  });

  // Pre-sew checklist: the questions an operator actually asks at the machine.
  y += 24;
  ctx.fillStyle = '#16181d';
  ctx.font = 'bold 24px "Segoe UI", system-ui, sans-serif';
  ctx.fillText('缝前确认', 48, y);
  y += 34;
  ctx.font = '18px "Segoe UI", system-ui, sans-serif';
  const checks = [
    `布纹方向与花型方向一致；成品 ${fmt(stats.widthMm)} × ${fmt(stats.heightMm)} mm 已在框内`,
    `第 1 线色（${stats.threads[0]?.hex.toUpperCase() ?? '—'}）装机；底线取接近色，避免正面露白`,
    `按上表装 ${stats.colors} 个线色，共 ${stats.colorChanges} 次换色`,
    stats.trims > 0 ? `有 ${stats.trims} 处剪线：机器停机后手动剪断，再按开始` : '无剪线，整幅一次走完',
    stats.stops > 0 ? `有 ${stats.stops} 处停机：先按提示处理（贴布/换件）再继续` : '无中途停机',
    '起绣前把布绷平、压脚落到起始点，再用低速走前 50 针',
  ];
  for (const line of checks) {
    ctx.fillStyle = '#6d6459';
    ctx.fillText('□', 48, y);
    ctx.fillStyle = '#16181d';
    ctx.fillText(line, 80, y);
    y += 32;
  }

  // Footer.
  ctx.font = '15px "Segoe UI", system-ui, sans-serif';
  ctx.fillStyle = '#8b8377';
  const stamp = new Date().toLocaleString('zh-CN', { hour12: false });
  ctx.fillText(`DrawFew · ${stamp}`, 48, SHEET_HEIGHT - 40);
  ctx.textAlign = 'right';
  ctx.fillText(
    `按 ${Math.max(100, info.spm ?? 850)} 针/分钟估算；换色与剪线各按 15 秒、停机 30 秒计入`,
    SHEET_WIDTH - 48,
    SHEET_HEIGHT - 40,
  );
  ctx.textAlign = 'left';

  return canvas;
}

/** PNG bytes for the sheet, ready for `saveBytes`. */
export async function sheetPng(pattern: Pattern, info: SheetInfo): Promise<Uint8Array> {
  const canvas = drawSheet(pattern, info);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob((value) => resolve(value), 'image/png'));
  if (!blob) throw new Error('导出工艺单失败');
  return new Uint8Array(await blob.arrayBuffer());
}
