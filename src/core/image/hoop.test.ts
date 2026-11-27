import { describe, expect, it } from 'vitest';
import { HOOPS, describeHoop, planHoops, type Hoop } from './hoop';

const HOOP: Hoop = { id: 't', label: '100 × 100', widthMm: 100, heightMm: 100 };

describe('planHoops', () => {
  it('needs one panel when the design fits', () => {
    const plan = planHoops(80, 60, HOOP);
    expect(plan.single).toBe(true);
    expect(plan.columns).toBe(1);
    expect(plan.rows).toBe(1);
    expect(plan.seams).toEqual([]);
    // A design smaller than the frame is centred in it.
    expect(plan.panels[0]).toMatchObject({ x0: -50, y0: -50, x1: 50, y1: 50 });
  });

  it('splits a wide design into overlapping columns', () => {
    // 180 wide with 10 mm overlap needs ceil((180-10)/90) = 2 columns.
    const plan = planHoops(180, 40, HOOP, { overlapMm: 10 });
    expect(plan.columns).toBe(2);
    expect(plan.rows).toBe(1);
    // The design is centred on the origin, so it spans −90..90.
    expect(plan.panels.map((p) => [p.x0, p.x1])).toEqual([
      [-90, 10],
      [-10, 90],
    ]);
    // Seam sits where the second panel starts.
    expect(plan.seams).toEqual([{ x1: -10, y1: -20, x2: -10, y2: 20 }]);
  });

  it('splits on both axes and orders panels row by row', () => {
    const plan = planHoops(180, 180, HOOP);
    expect(plan.columns).toBe(2);
    expect(plan.rows).toBe(2);
    expect(plan.panels.map((p) => `${p.row},${p.col}`)).toEqual(['0,0', '0,1', '1,0', '1,1']);
    expect(plan.seams).toHaveLength(2);
  });

  it('keeps every seam inside the design', () => {
    const plan = planHoops(250, 130, HOOP, { overlapMm: 10 });
    expect(plan.columns).toBe(3);
    expect(plan.rows).toBe(2);
    for (const seam of plan.seams) {
      if (seam.x1 === seam.x2) {
        expect(seam.x1).toBeGreaterThan(-125);
        expect(seam.x1).toBeLessThan(125);
      } else {
        expect(seam.y1).toBeGreaterThan(-65);
        expect(seam.y1).toBeLessThan(65);
      }
    }
  });

  it('clamps an absurd overlap instead of producing negative panels', () => {
    const plan = planHoops(180, 180, HOOP, { overlapMm: 500 });
    // Overlap is capped at 40% of the hoop (40 mm), so panels still advance by 60.
    expect(plan.columns).toBe(3);
    expect(plan.rows).toBe(3);
    for (const panel of plan.panels) {
      expect(panel.x1 - panel.x0).toBeCloseTo(100, 5);
      expect(panel.y1 - panel.y0).toBeCloseTo(100, 5);
    }
  });

  it('describes the plan for the stats panel', () => {
    expect(describeHoop(planHoops(80, 60, HOOP))).toBe('单幅可绣（100 × 100 mm）');
    expect(describeHoop(planHoops(180, 180, HOOP))).toBe('需 2 × 2 幅（100 × 100 mm，重叠 10 mm）');
  });

  it('ships hoops in ascending size order', () => {
    expect(HOOPS.map((hoop) => hoop.label)).toEqual(['100 × 100', '130 × 180', '160 × 260', '200 × 200']);
  });
});
