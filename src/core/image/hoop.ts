/**
 * Hoop planning: a design wider or taller than the frame is sewn in panels,
 * each panel re-hooped, with an overlap so the seams can be lined up. Wilcom
 * calls this Auto Hoop; here it is a plan plus the seam lines the preview draws.
 */

export interface Hoop {
  id: string;
  label: string;
  widthMm: number;
  heightMm: number;
}

/** Common home-machine hoops, smallest first. */
export const HOOPS: Hoop[] = [
  { id: 's100', label: '100 × 100', widthMm: 100, heightMm: 100 },
  { id: 's130', label: '130 × 180', widthMm: 130, heightMm: 180 },
  { id: 's160', label: '160 × 260', widthMm: 160, heightMm: 260 },
  { id: 's200', label: '200 × 200', widthMm: 200, heightMm: 200 },
];

/** Hoop by id, falling back to the biggest one so a stale id still works. */
export function getHoop(id: string): Hoop {
  return HOOPS.find((hoop) => hoop.id === id) ?? HOOPS[HOOPS.length - 1]!;
}

export interface HoopPanel {
  /** 0-based column and row, so "panel 2 of row 1" is addressable. */
  col: number;
  row: number;
  /** Panel window in machine space (mm, +Y up, centred on the design). */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface HoopPlan {
  hoop: Hoop;
  columns: number;
  rows: number;
  panels: HoopPanel[];
  /** Seam lines in machine space (mm): x1/y1 → x2/y2. */
  seams: { x1: number; y1: number; x2: number; y2: number }[];
  /** True when the whole design fits in one hooping. */
  single: boolean;
}

export interface HoopOptions {
  /**
   * How much neighbouring panels share, in mm. Ten millimetres is about what a
   * seam needs to be re-hooped without gaps.
   */
  overlapMm?: number;
}

const EPSILON = 0.01;

/**
 * How many panels a design needs, and where the seams fall.
 *
 * Panels are laid out from the left/top of the design with a fixed advance of
 * (hoop − overlap); the last panel is pulled back so it ends exactly on the
 * design edge. That keeps every seam inside the design instead of one edge
 * having no overlap at all.
 */
export function planHoops(
  designWidthMm: number,
  designHeightMm: number,
  hoop: Hoop,
  options: HoopOptions = {},
): HoopPlan {
  const overlap = Math.max(0, Math.min(options.overlapMm ?? 10, hoop.widthMm * 0.4, hoop.heightMm * 0.4));
  const width = Math.max(0.1, designWidthMm);
  const height = Math.max(0.1, designHeightMm);
  const columns = Math.max(1, Math.ceil((width - overlap) / Math.max(1, hoop.widthMm - overlap) - EPSILON));
  const rows = Math.max(1, Math.ceil((height - overlap) / Math.max(1, hoop.heightMm - overlap) - EPSILON));

  const stepX = columns <= 1 ? 0 : (width - hoop.widthMm) / (columns - 1);
  const stepY = rows <= 1 ? 0 : (height - hoop.heightMm) / (rows - 1);
  // Centre the design on the origin: panel 0 starts at −width/2.
  const left = -width / 2;
  const bottom = -height / 2;

  const panels: HoopPanel[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const x0 = columns <= 1 ? left + (width - hoop.widthMm) / 2 : left + col * stepX;
      const y0 = rows <= 1 ? bottom + (height - hoop.heightMm) / 2 : bottom + row * stepY;
      panels.push({
        col,
        row,
        x0,
        y0,
        x1: x0 + hoop.widthMm,
        y1: y0 + hoop.heightMm,
      });
    }
  }

  const seams: HoopPlan['seams'] = [];
  for (let col = 1; col < columns; col++) {
    const x = left + col * stepX;
    seams.push({ x1: x, y1: bottom, x2: x, y2: bottom + height });
  }
  for (let row = 1; row < rows; row++) {
    const y = bottom + row * stepY;
    seams.push({ x1: left, y1: y, x2: left + width, y2: y });
  }

  return {
    hoop,
    columns,
    rows,
    panels,
    seams,
    single: columns === 1 && rows === 1,
  };
}

/** One line of text for the stats panel: "需 2 × 2 幅（重叠 10 mm）". */
export function describeHoop(plan: HoopPlan, overlapMm = 10): string {
  if (plan.single) return `单幅可绣（${plan.hoop.label} mm）`;
  return `需 ${plan.columns} × ${plan.rows} 幅（${plan.hoop.label} mm，重叠 ${overlapMm} mm）`;
}
