import { describe, expect, it } from 'vitest';
import { CMD, type Pattern, type Stitch, type ThreadColor } from '../types';
import { encodePattern, promoteStops, suggestFileName } from './index';
import { writeDst, DST_HEADER_SIZE, DST_MAX_STEP } from './dst';
import { writeJef, JEF_HOOP } from './jef';
import { writeDsb, DSB_MAX_STEP } from './dsb';
import { writePec } from './pec';
import { writePes } from './pes';

const RED: ThreadColor = { index: 1, rgb: [200, 30, 40], name: 'Red' };
const GREEN: ThreadColor = { index: 2, rgb: [30, 160, 70], name: 'Green' };

function twoColorDesign(): Pattern {
  const stitches: Stitch[] = [];
  stitches.push({ x: -200, y: 200, command: CMD.JUMP });
  for (let i = 0; i <= 10; i++) {
    stitches.push({ x: -200 + i * 40, y: 200, command: CMD.STITCH });
    stitches.push({ x: -200 + i * 40, y: 160, command: CMD.STITCH });
  }
  stitches.push({ x: 0, y: 0, command: CMD.COLOR_CHANGE });
  stitches.push({ x: 100, y: -100, command: CMD.JUMP });
  for (let i = 0; i <= 10; i++) {
    stitches.push({ x: 100, y: -100 - i * 20, command: CMD.STITCH });
    stitches.push({ x: 200, y: -100 - i * 20, command: CMD.STITCH });
  }
  stitches.push({ x: 200, y: -300, command: CMD.END });
  return { name: 'Test', stitches, threads: [RED, GREEN] };
}

/** Minimal DST reader mirroring pyembroidery's sign conventions. */
function decodeDst(bytes: Uint8Array): { x: number; y: number; command: number }[] {
  const bit = (b: number, n: number) => (b >> n) & 1;
  const out: { x: number; y: number; command: number }[] = [];
  let x = 0;
  let y = 0;

  for (let i = DST_HEADER_SIZE; i + 2 < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = bytes[i + 1]!;
    const b2 = bytes[i + 2]!;

    let dx = 0;
    if (bit(b2, 2)) dx += 81;
    if (bit(b2, 3)) dx -= 81;
    if (bit(b1, 2)) dx += 27;
    if (bit(b1, 3)) dx -= 27;
    if (bit(b0, 2)) dx += 9;
    if (bit(b0, 3)) dx -= 9;
    if (bit(b1, 0)) dx += 3;
    if (bit(b1, 1)) dx -= 3;
    if (bit(b0, 0)) dx += 1;
    if (bit(b0, 1)) dx -= 1;

    let dy = 0;
    if (bit(b2, 5)) dy += 81;
    if (bit(b2, 4)) dy -= 81;
    if (bit(b1, 5)) dy += 27;
    if (bit(b1, 4)) dy -= 27;
    if (bit(b0, 5)) dy += 9;
    if (bit(b0, 4)) dy -= 9;
    if (bit(b1, 7)) dy += 3;
    if (bit(b1, 6)) dy -= 3;
    if (bit(b0, 7)) dy += 1;
    if (bit(b0, 6)) dy -= 1;

    x += dx;
    // DST keeps machine Y as-is: +Y is up in both directions.
    y += dy;

    if (b2 === 0xf3) {
      out.push({ x, y, command: CMD.END });
      break;
    }
    if ((b2 & 0xc3) === 0xc3) {
      out.push({ x, y, command: CMD.COLOR_CHANGE });
      continue;
    }
    out.push({ x, y, command: b2 & 0x80 ? CMD.JUMP : CMD.STITCH });
  }
  return out;
}

/** Walk a decoded stream and return the largest per-record step. */
function maxStep(stream: { x: number; y: number }[]): number {
  let largest = 0;
  let px = 0;
  let py = 0;
  for (const s of stream) {
    largest = Math.max(largest, Math.abs(s.x - px), Math.abs(s.y - py));
    px = s.x;
    py = s.y;
  }
  return largest;
}

describe('DST', () => {
  it('writes a 512-byte Tajima header with the right counts', () => {
    const bytes = writeDst(twoColorDesign());
    expect(bytes.length).toBeGreaterThan(DST_HEADER_SIZE);
    const header = new TextDecoder().decode(bytes.subarray(0, DST_HEADER_SIZE));
    expect(header.startsWith('LA:Test')).toBe(true);
    expect(header).toContain('CO:  1\r');
    expect(header).toContain('+X:');
    expect(header.includes('\r')).toBe(true);
    expect(bytes[DST_HEADER_SIZE - 1]).not.toBe(0);
  });

  it('round-trips every stitch position and colour change', () => {
    const design = twoColorDesign();
    const decoded = decodeDst(writeDst(design));

    expect(decoded.filter((s) => s.command === CMD.COLOR_CHANGE)).toHaveLength(1);
    expect(decoded[decoded.length - 1]!.command).toBe(CMD.END);

    const stitched = decoded.filter((s) => s.command === CMD.STITCH);
    const expected = design.stitches.filter((s) => s.command === CMD.STITCH);
    expect(stitched).toHaveLength(expected.length);
    for (let i = 0; i < expected.length; i++) {
      expect(stitched[i]!.x).toBe(expected[i]!.x);
      expect(stitched[i]!.y).toBe(expected[i]!.y);
    }
  });

  it('splits moves longer than 121 units', () => {
    const design: Pattern = {
      name: 'Hop',
      stitches: [
        { x: 0, y: 0, command: CMD.JUMP },
        { x: 600, y: -600, command: CMD.JUMP },
        { x: 620, y: -600, command: CMD.STITCH },
        { x: 620, y: -600, command: CMD.END },
      ],
      threads: [RED],
    };
    const decoded = decodeDst(writeDst(design));
    expect(maxStep(decoded)).toBeLessThanOrEqual(DST_MAX_STEP);
    expect(decoded[decoded.length - 1]!.x).toBe(620);
    expect(decoded[decoded.length - 1]!.y).toBe(-600);
  });
});

describe('JEF', () => {
  it('points the stitch offset past the header and palette', () => {
    const bytes = writeJef(twoColorDesign());
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const colorCount = view.getUint32(0x18, true);
    expect(colorCount).toBe(2);
    expect(view.getUint32(0, true)).toBe(0x74 + colorCount * 8);
    expect(view.getUint32(0x1c, true)).toBeGreaterThan(0); // point count

    const hoop = view.getUint32(0x20, true);
    expect(Object.values(JEF_HOOP)).toContain(hoop);

    // Palette indices must stay inside the 78-colour Janome chart.
    for (let i = 0; i < colorCount; i++) {
      const index = view.getUint32(0x74 + i * 4, true);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(78);
    }
  });

  it('records one palette entry per design colour', () => {
    const bytes = writeJef(twoColorDesign());
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint32(0x18, true)).toBe(2);
  });
});

describe('DSB', () => {
  it('reuses the Tajima header and keeps 3-byte records', () => {
    const bytes = writeDsb(twoColorDesign());
    expect((bytes.length - DST_HEADER_SIZE) % 3).toBe(0);
    const header = new TextDecoder().decode(bytes.subarray(0, DST_HEADER_SIZE));
    expect(header.startsWith('LA:Test')).toBe(true);
    expect(bytes[bytes.length - 3]).toBe(0xf8);
  });

  it('encodes a needle change for each colour change', () => {
    const bytes = writeDsb(twoColorDesign());
    let needleChanges = 0;
    for (let i = DST_HEADER_SIZE; i + 2 < bytes.length; i += 3) {
      const ctrl = bytes[i]!;
      if (ctrl >= 0xe9 && ctrl < 0xf8) needleChanges++;
    }
    expect(needleChanges).toBe(1);
  });

  it('never emits a step larger than 255', () => {
    const design: Pattern = {
      name: 'Hop',
      stitches: [
        { x: 0, y: 0, command: CMD.JUMP },
        { x: 900, y: 900, command: CMD.JUMP },
        { x: 900, y: 900, command: CMD.END },
      ],
      threads: [RED],
    };
    const bytes = writeDsb(design);
    let largest = 0;
    let landings = 0;
    for (let i = DST_HEADER_SIZE; i + 2 < bytes.length; i += 3) {
      const ctrl = bytes[i]!;
      if ((ctrl & 0x1f) > 1) continue;
      const my = bytes[i + 1]!;
      const mx = bytes[i + 2]!;
      // The two magnitude bytes are per-record steps, not absolute positions.
      const y = ctrl & 0x40 ? my : -my;
      const x = ctrl & 0x20 ? -mx : mx;
      largest = Math.max(largest, Math.abs(x), Math.abs(y));
      landings += 1;
    }
    expect(largest).toBeLessThanOrEqual(DSB_MAX_STEP);
    // 900 units at 255 max needs four records, plus the opening move and END.
    expect(landings).toBe(5);
  });
});

describe('PEC and PES', () => {
  it('starts PEC with its signature and a 512-byte header', () => {
    const bytes = writePec(twoColorDesign());
    expect(new TextDecoder().decode(bytes.subarray(0, 8))).toBe('#PEC0001');
    const header = new TextDecoder().decode(bytes.subarray(8, 8 + 512));
    expect(header.startsWith('LA:Test')).toBe(true);
  });

  it('starts PES with its signature and points at the PEC header', () => {
    const bytes = writePes(twoColorDesign());
    expect(new TextDecoder().decode(bytes.subarray(0, 8))).toBe('#PES0001');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const pecOffset = view.getUint32(8, true);
    const pecHeader = new TextDecoder().decode(bytes.subarray(pecOffset, pecOffset + 4));
    expect(pecHeader.startsWith('LA:')).toBe(true);
    expect(pecOffset).toBeGreaterThan(0x20);
  });
});

describe('format dispatch', () => {
  it('encodes every supported format', () => {
    const design = twoColorDesign();
    for (const format of ['dst', 'jef', 'dsb', 'pec', 'pes'] as const) {
      const bytes = encodePattern(design, format);
      expect(bytes.length).toBeGreaterThan(0);
    }
  });

  it('suggests a filename with the right extension', () => {
    expect(suggestFileName('My Logo', 'pes')).toBe('My-Logo.pes');
    expect(suggestFileName('', 'dst')).toBe('design.dst');
  });
});

describe('appliqué stops', () => {
  /** The two-colour design with a physical stop inserted before the colour change. */
  function stopDesign(): Pattern {
    const design = twoColorDesign();
    const stitches = [...design.stitches];
    const at = stitches.findIndex((s) => s.command === CMD.COLOR_CHANGE);
    const before = stitches[at - 1]!;
    stitches.splice(at, 0, { x: before.x, y: before.y, command: CMD.STOP });
    return { ...design, stitches };
  }

  it('promotes a stop into a colour change onto a duplicate thread', () => {
    const promoted = promoteStops(stopDesign());
    expect(promoted.stitches.some((s) => s.command === CMD.STOP)).toBe(false);
    expect(promoted.threads).toHaveLength(3);
    // The duplicate holds the same thread, so nothing has to be re-threaded.
    expect(promoted.threads[1]!.rgb).toEqual(promoted.threads[0]!.rgb);
    expect(promoted.threads[0]!.rgb).toEqual(RED.rgb);
    expect(promoted.threads[2]!.rgb).toEqual(GREEN.rgb);
  });

  it('leaves a design without stops untouched', () => {
    const design = twoColorDesign();
    const promoted = promoteStops(design);
    expect(promoted).toBe(design);
  });

  it('writes the extra colour block into the PEC palette', () => {
    const plain = writePec(twoColorDesign());
    const stopped = writePec(promoteStops(stopDesign()));
    // Byte 8+48 of the PEC header holds colourCount - 1.
    expect(plain[8 + 48]).toBe(1);
    expect(stopped[8 + 48]).toBe(2);
  });

  it('keeps a native stop record in DSB', () => {
    const bytes = writeDsb(stopDesign());
    let stops = 0;
    for (let i = DST_HEADER_SIZE; i + 2 < bytes.length; i += 3) {
      if (bytes[i] === 0xe8) stops++;
    }
    // One stop for the appliqué pause plus the terminator of the design.
    expect(stops).toBeGreaterThanOrEqual(1);
  });

  it('never lets a stop swallow a colour change in JEF, PES or PEC', () => {
    const design = stopDesign();
    for (const format of ['jef', 'pes', 'pec'] as const) {
      const withStop = encodePattern(design, format);
      const withoutStop = encodePattern(twoColorDesign(), format);
      // The promoted stop becomes a real colour change, so the payload grows.
      expect(withStop.length).toBeGreaterThan(withoutStop.length);
    }
  });
});
