import { CMD, type Pattern, type Stitch, type ThreadColor } from '../types';
import type { HoopPanel, HoopPlan } from './hoop';

/**
 * Split a finished pattern into per-hoop panels.
 *
 * This is the second half of Auto Hoop: the plan says where the seams go, this
 * cuts the stitch list. A stitch belongs to the panel whose window contains its
 * end point, so a stitch that crosses a seam lands in the panel that carries it
 * across. Holes are expected — the panels overlap by design, and the operator
 * lines the next hooping up on what is already sewn.
 */
export interface PanelPattern {
  panel: HoopPanel;
  /** 1-based label used in file names: "p1", "p2", … */
  label: string;
  pattern: Pattern;
}

export interface SplitOptions {
  /**
   * Sew a small cross at each panel's centre so the next hooping can be lined up
   * on it. Off by default: it adds stitches that are not part of the design.
   */
  registrationMarks?: boolean;
  /** Cross arm length, in 0.1 mm. Default 30 (3 mm). */
  markSizeEu?: number;
}

/** Colour changes that survive the cut, plus the colour list those refer to. */
interface Sliced {
  stitches: Stitch[];
  /** Original thread indices, in the order the panel sews them. */
  threads: number[];
}

/** Stitches of one panel, dropping everything outside its window. */
function slicePanel(stitches: readonly Stitch[], panel: HoopPanel): Sliced {
  const x0 = panel.x0 * 10;
  const x1 = panel.x1 * 10;
  const y0 = panel.y0 * 10;
  const y1 = panel.y1 * 10;
  const inside = (s: Stitch) => s.x >= x0 && s.x <= x1 && s.y >= y0 && s.y <= y1;

  const out: Stitch[] = [];
  const threads: number[] = [];
  let thread = 0;
  let sewnThread = -1;
  let hasNeedle = false;

  for (const stitch of stitches) {
    if (stitch.command === CMD.END) break;
    if (stitch.command === CMD.COLOR_CHANGE) {
      thread++;
      continue;
    }
    if (stitch.command === CMD.JUMP || stitch.command === CMD.TRIM || stitch.command === CMD.STOP) continue;
    if (!inside(stitch)) continue;

    if (thread !== sewnThread) {
      if (hasNeedle) out.push({ x: stitch.x, y: stitch.y, command: CMD.COLOR_CHANGE });
      threads.push(thread);
      sewnThread = thread;
    }
    out.push({ x: stitch.x, y: stitch.y, command: hasNeedle ? CMD.STITCH : CMD.JUMP });
    hasNeedle = true;
  }

  const last = out[out.length - 1];
  out.push({ x: last?.x ?? 0, y: last?.y ?? 0, command: CMD.END });
  return { stitches: out, threads };
}

/** Cross of two strokes, in machine units (0.1 mm), centred on a point. */
export function registrationCross(x: number, y: number, sizeEu = 30): Stitch[] {
  const d = Math.max(2, Math.round(sizeEu));
  return [
    { x: x - d, y, command: CMD.STITCH },
    { x: x + d, y, command: CMD.STITCH },
    { x: x + d, y, command: CMD.TRIM },
    { x, y, command: CMD.JUMP },
    { x, y: y - d, command: CMD.STITCH },
    { x, y: y + d, command: CMD.STITCH },
    { x, y: y + d, command: CMD.END },
  ];
}

/** One pattern per non-empty panel, in panel order (row by row, then column). */
export function splitByPanels(
  pattern: Pattern,
  plan: HoopPlan,
  options: SplitOptions = {},
): PanelPattern[] {
  const source: ThreadColor[] =
    pattern.threads.length > 0 ? pattern.threads : [{ index: 1, rgb: [0, 0, 0], name: 'Colour 1' }];

  const results: PanelPattern[] = [];
  let index = 0;
  for (const panel of plan.panels) {
    index++;
    const sliced = slicePanel(pattern.stitches, panel);
    if (sliced.stitches.length <= 1) continue;

    const threads: ThreadColor[] = sliced.threads.map((original, i) => {
      const found = source[original];
      return {
        index: i + 1,
        rgb: found?.rgb ?? [0, 0, 0],
        name: found?.name ?? `Colour ${i + 1}`,
      };
    });

    let stitches = sliced.stitches;
    if (options.registrationMarks) {
      const cx = ((panel.x0 + panel.x1) / 2) * 10;
      const cy = ((panel.y0 + panel.y1) / 2) * 10;
      const marks = registrationCross(cx, cy, options.markSizeEu ?? 30);
      // Replace the trailing END with the cross, then close the list again.
      stitches = [...stitches.slice(0, -1), ...marks];
    }

    results.push({
      panel,
      label: `p${index}`,
      pattern: { name: `${pattern.name}-p${index}`, stitches, threads },
    });
  }
  return results;
}
