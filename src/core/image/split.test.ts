import { describe, expect, it } from 'vitest';
import { encodePattern } from '../format';
import { CMD, type Pattern } from '../types';
import { planHoops, type Hoop } from './hoop';
import { registrationCross, splitByPanels } from './split';

const HOOP: Hoop = { id: 't', label: '100 × 100', widthMm: 100, heightMm: 100 };

/** Two 40 mm squares side by side, in one colour: 180 mm wide overall. */
function twoSquares(): Pattern {
  const stitches = [
    { x: -900, y: -200, command: CMD.STITCH },
    { x: -500, y: -200, command: CMD.STITCH },
    { x: -500, y: 200, command: CMD.STITCH },
    { x: 500, y: 200, command: CMD.STITCH },
    { x: 900, y: 200, command: CMD.STITCH },
    { x: 900, y: 200, command: CMD.END },
  ];
  return { name: 'two', stitches: stitches as Pattern['stitches'], threads: [{ index: 1, rgb: [200, 30, 40], name: 'Red' }] };
}

describe('splitByPanels', () => {
  it('cuts the stitch list at the seam', () => {
    const plan = planHoops(180, 40, HOOP, { overlapMm: 10 });
    const panels = splitByPanels(twoSquares(), plan);
    expect(panels).toHaveLength(2);
    expect(panels.map((p) => p.label)).toEqual(['p1', 'p2']);
    // The first stitch of a panel becomes the jump the needle travels on.
    expect(panels[0]!.pattern.stitches[0]).toEqual({ x: -900, y: -200, command: CMD.JUMP });
    // Left panel keeps the stitches left of the seam at −10 mm; right keeps the rest.
    expect(panels[0]!.pattern.stitches.filter((s) => s.command === CMD.STITCH).map((s) => s.x)).toEqual([-500, -500]);
    expect(panels[1]!.pattern.stitches[0]).toEqual({ x: 500, y: 200, command: CMD.JUMP });
    // Input ends with an END record at x=900, so only one real 900 stitch follows.
    expect(panels[1]!.pattern.stitches.filter((s) => s.command === CMD.STITCH).map((s) => s.x)).toEqual([900]);
  });

  it('starts each panel with a jump to its first stitch', () => {
    const plan = planHoops(180, 40, HOOP, { overlapMm: 10 });
    const [first] = splitByPanels(twoSquares(), plan);
    expect(first!.pattern.stitches[0]).toEqual({ x: -900, y: -200, command: CMD.JUMP });
    expect(first!.pattern.stitches.at(-1)?.command).toBe(CMD.END);
  });

  it('drops panels that would sew nothing', () => {
    // A tall hoop means one panel even though the design is wide, so the right
    // half is empty and must not be exported as a blank file.
    const plan = planHoops(180, 40, { id: 'big', label: '200 × 200', widthMm: 200, heightMm: 200 });
    const panels = splitByPanels(twoSquares(), plan);
    expect(panels).toHaveLength(1);
    expect(panels[0]!.panel.col).toBe(0);
  });

  it('keeps only the colours a panel actually sews', () => {
    const pattern = twoSquares();
    pattern.stitches = [
      { x: -900, y: 0, command: CMD.STITCH },
      { x: 0, y: 0, command: CMD.COLOR_CHANGE },
      { x: 500, y: 0, command: CMD.STITCH },
      { x: 900, y: 0, command: CMD.STITCH },
      { x: 900, y: 0, command: CMD.END },
    ];
    pattern.threads = [
      { index: 1, rgb: [200, 30, 40], name: 'Red' },
      { index: 2, rgb: [30, 60, 200], name: 'Blue' },
    ];
    const plan = planHoops(180, 40, HOOP, { overlapMm: 10 });
    const panels = splitByPanels(pattern, plan);
    expect(panels[0]!.pattern.threads.map((t) => t.name)).toEqual(['Red']);
    expect(panels[1]!.pattern.threads.map((t) => t.name)).toEqual(['Blue']);
  });

  it('adds a registration cross only when asked', () => {
    const plan = planHoops(180, 40, HOOP, { overlapMm: 10 });
    const plain = splitByPanels(twoSquares(), plan)[0]!;
    const marked = splitByPanels(twoSquares(), plan, { registrationMarks: true })[0]!;
    expect(marked.pattern.stitches.length).toBeGreaterThan(plain.pattern.stitches.length);
    expect(marked.pattern.stitches.at(-1)?.command).toBe(CMD.END);
    // The cross is centred on the panel: x = (−90 + 10)/2 = −40 mm → −400 EU,
    // and the panel is full height, so y = 0. First stroke starts 30 EU left.
    expect(marked.pattern.stitches.some((s) => s.x === -430 && s.y === 0)).toBe(true);
  });

  it('produces patterns every writer accepts', () => {
    const plan = planHoops(180, 40, HOOP, { overlapMm: 10 });
    for (const panel of splitByPanels(twoSquares(), plan, { registrationMarks: true })) {
      for (const format of ['pes', 'dst', 'xxx'] as const) {
        const bytes = encodePattern(panel.pattern, format);
        expect(bytes.length).toBeGreaterThan(100);
      }
    }
  });
});

describe('registrationCross', () => {
  it('draws two strokes through the point and ends the list', () => {
    const cross = registrationCross(100, 50, 20);
    expect(cross.map((s) => s.command)).toEqual([
      CMD.STITCH,
      CMD.STITCH,
      CMD.TRIM,
      CMD.JUMP,
      CMD.STITCH,
      CMD.STITCH,
      CMD.END,
    ]);
    expect(cross[0]).toMatchObject({ x: 80, y: 50 });
    expect(cross[1]).toMatchObject({ x: 120, y: 50 });
    expect(cross[5]).toMatchObject({ x: 100, y: 70 });
  });
});
