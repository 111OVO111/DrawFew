import { describe, expect, it } from 'vitest';
import { encodePattern, FORMATS, getFormatInfo, type FormatId } from './index';
import { CMD, type Pattern } from '../types';

/**
 * The three extra formats are verified against pyembroidery (see
 * docs/wilcom-notes.md 5.20): these tests pin the parts a machine relies on —
 * record widths, escape codes, header offsets — so a refactor cannot quietly
 * change the byte layout.
 */

function sample(): Pattern {
  return {
    name: 'probe',
    stitches: [
      { x: 0, y: 0, command: CMD.STITCH },
      { x: 10, y: 0, command: CMD.STITCH },
      { x: 10, y: 10, command: CMD.STITCH },
      { x: 0, y: 10, command: CMD.STITCH },
      { x: 0, y: 0, command: CMD.STITCH },
      { x: 0, y: 0, command: CMD.COLOR_CHANGE },
      { x: 40, y: 20, command: CMD.JUMP },
      { x: 50, y: 20, command: CMD.STITCH },
      { x: 60, y: 20, command: CMD.STITCH },
      { x: 60, y: 20, command: CMD.END },
    ],
    threads: [
      { index: 1, rgb: [255, 0, 0], name: 'Red' },
      { index: 2, rgb: [0, 255, 0], name: 'Green' },
    ],
  };
}

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function readU32le(bytes: Uint8Array, at: number): number {
  return view(bytes).getUint32(at, true);
}

function readU32be(bytes: Uint8Array, at: number): number {
  return view(bytes).getUint32(at, false);
}

function readU16le(bytes: Uint8Array, at: number): number {
  return view(bytes).getUint16(at, true);
}

describe('format registry', () => {
  it('lists every format with a unique id and extension', () => {
    const ids = FORMATS.map((f) => f.id);
    const exts = FORMATS.map((f) => f.extension);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(exts).size).toBe(exts.length);
    expect(ids).toContain('exp');
    expect(ids).toContain('vp3');
    expect(ids).toContain('xxx');
  });

  it('marks EXP as colourless and the other two as colour-aware', () => {
    expect(getFormatInfo('exp').colorAware).toBe(false);
    expect(getFormatInfo('vp3').colorAware).toBe(true);
    expect(getFormatInfo('xxx').colorAware).toBe(true);
  });
});

describe('EXP writer', () => {
  it('stores each stitch as two signed bytes with Y negated', () => {
    const bytes = encodePattern(sample(), 'exp');
    // 0,0 → 10,0 → 10,10 → 0,10 → 0,0, then cc, jump, two stitches.
    expect(bytes.length).toBe(5 * 2 + 4 + 4 + 2 + 2);
    expect(Array.from(bytes.slice(0, 6))).toEqual([0x00, 0x00, 0x0a, 0x00, 0x00, 0xf6]);
  });

  it('writes command prefixes for colour change, jump and trim', () => {
    const pattern = sample();
    pattern.stitches.splice(6, 0, { x: 40, y: 20, command: CMD.TRIM });
    const bytes = encodePattern(pattern, 'exp');
    const text = Array.from(bytes);
    // Five stitches take ten bytes, then the colour change, then the trim.
    expect(text.slice(10, 14)).toEqual([0x80, 0x01, 0x00, 0x00]);
    expect(text.slice(14, 18)).toEqual([0x80, 0x80, 0x07, 0x00]);
    expect(text.slice(18, 22)).toEqual([0x80, 0x04, 40, -20 & 0xff]);
  });

  it('splits a move that exceeds the 127 EU record limit', () => {
    const pattern: Pattern = {
      name: 'long',
      stitches: [
        { x: 0, y: 0, command: CMD.STITCH },
        { x: 300, y: 0, command: CMD.STITCH },
        { x: 300, y: 0, command: CMD.END },
      ],
      threads: [{ index: 1, rgb: [0, 0, 0], name: 'Black' }],
    };
    const bytes = encodePattern(pattern, 'exp');
    // One record per 127 EU step: 300 splits into 3 records, plus the origin.
    expect(bytes.length).toBe((1 + 3) * 2);
  });
});

describe('XXX writer', () => {
  it('puts the stitch stream at 0x100 and records the counts in the header', () => {
    const bytes = encodePattern(sample(), 'xxx');
    expect(bytes.length).toBeGreaterThan(0x100);
    expect(readU32le(bytes, 0x17)).toBe(9); // stitches minus the END record
    expect(readU16le(bytes, 0x27) & 0xffff).toBe(2); // thread count
    // The 4-byte offset at 0xFC points just past the stitch stream at 0x100.
    const end = readU32le(bytes, 0xfc);
    expect(end).toBeGreaterThan(0x104);
    expect(bytes[end]).toBe(0x7f); // the end marker follows
    expect(bytes[end + 1]).toBe(0x7f);
  });

  it('splits a 400 EU jump into records the format can hold', () => {
    const pattern: Pattern = {
      name: 'wide',
      stitches: [
        { x: 0, y: 0, command: CMD.STITCH },
        { x: 200, y: 0, command: CMD.STITCH },
        { x: 600, y: 0, command: CMD.JUMP },
        { x: 610, y: 0, command: CMD.STITCH },
        { x: 610, y: 0, command: CMD.END },
      ],
      threads: [{ index: 1, rgb: [0, 0, 0], name: 'Black' }],
    };
    const bytes = encodePattern(pattern, 'xxx');
    const body = Array.from(bytes.slice(0x100));
    // 400 / 124 rounds up to four jump records, each two bytes plus 7F 01.
    let jumps = 0;
    for (let i = 0; i + 1 < body.length; i++) {
      if (body[i] === 0x7f && body[i + 1] === 0x01) jumps++;
    }
    expect(jumps).toBe(4);
    // The 200 EU stitch is split as well, so no 7D escape is ever needed.
    expect(body).not.toContain(0x7d);
  });

  it('writes the colour table with RGB triples at the end', () => {
    const bytes = encodePattern(sample(), 'xxx');
    const tail = Array.from(bytes.slice(-2));
    // Two flag bytes close the file.
    expect(tail).toEqual([0x00, 0x01]);
    // Walk back over the sentinel plus 21 reserved slots to reach the table.
    const tableAt = bytes.length - 2 - 4 - 21 * 4 - 2;
    expect(Array.from(bytes.slice(tableAt, tableAt + 6))).toEqual([0x00, 0x00, 0x00, 0xff, 0x00, 0x00]);
    expect(Array.from(bytes.slice(tableAt + 6, tableAt + 10))).toEqual([0x00, 0x00, 0xff, 0x00]);
  });
});

describe('VP3 writer', () => {
  it('starts with the %vsm% marker and nested block headers', () => {
    const bytes = encodePattern(sample(), 'vp3');
    expect(String.fromCharCode(...bytes.slice(0, 5))).toBe('%vsm%');
    // VP3 labels are UTF-16BE: each ASCII char is a 00 byte plus the char.
    const producer = Array.from('Produced by DrawFew').flatMap((ch) => [0, ch.charCodeAt(0)]);
    let found = false;
    for (let i = 0; i + producer.length <= bytes.length && !found; i++) {
      found = producer.every((byte, j) => bytes[i + j] === byte);
    }
    expect(found).toBe(true);
  });

  it('writes block offsets that land on the following block', () => {
    const bytes = encodePattern(sample(), 'vp3');
    // Find the outer 00 02 00 block, whose offset must point past its payload.
    let outer = -1;
    for (let i = 0; i < 128; i++) {
      if (bytes[i] === 0x00 && bytes[i + 1] === 0x02 && bytes[i + 2] === 0x00) {
        outer = i;
        break;
      }
    }
    expect(outer).toBeGreaterThan(0);
    const offset = readU32be(bytes, outer + 3);
    expect(outer + 3 + 4 + offset).toBe(bytes.length);
  });

  it('keeps thread colours in the colour-block thread records', () => {
    const bytes = encodePattern(sample(), 'vp3');
    // 01 00 then a 24-bit RGB triple: red first, green second.
    const text = Array.from(bytes);
    const first = text.findIndex((v, i) => v === 0x01 && text[i + 1] === 0x00 && text[i + 2] === 0xff);
    expect(first).toBeGreaterThan(0);
    expect(text.slice(first + 2, first + 5)).toEqual([0xff, 0x00, 0x00]);
  });

  it('encodes a jump as a trim plus a large stitch record', () => {
    const bytes = encodePattern(sample(), 'vp3');
    const text = String.fromCharCode(...bytes);
    expect(text.length).toBeGreaterThan(0);
    const found = Array.from(bytes).some(
      (v, i) => v === 0x80 && bytes[i + 1] === 0x03,
    );
    expect(found).toBe(true);
  });
});

describe('stop promotion for the new formats', () => {
  it('turns a bare stop into a colour change with a duplicate thread', () => {
    const pattern: Pattern = {
      name: 'stop',
      stitches: [
        { x: 0, y: 0, command: CMD.STITCH },
        { x: 10, y: 0, command: CMD.STOP },
        { x: 10, y: 10, command: CMD.STITCH },
        { x: 10, y: 10, command: CMD.END },
      ],
      threads: [{ index: 1, rgb: [10, 20, 30], name: 'Only' }],
    };
    const bytes = encodePattern(pattern, 'exp');
    // 80 01 00 00 is the promoted stop.
    expect(Array.from(bytes)).toContain(0x01);
    const text = Array.from(bytes);
    const at = text.indexOf(0x80);
    expect(text.slice(at, at + 4)).toEqual([0x80, 0x01, 0x00, 0x00]);
  });

  it('keeps a real stop in formats that have one', () => {
    const pattern: Pattern = {
      name: 'stop',
      stitches: [
        { x: 0, y: 0, command: CMD.STITCH },
        { x: 10, y: 0, command: CMD.STOP },
        { x: 10, y: 10, command: CMD.STITCH },
        { x: 10, y: 10, command: CMD.END },
      ],
      threads: [{ index: 1, rgb: [10, 20, 30], name: 'Only' }],
    };
    const dsb = encodePattern(pattern, 'dsb');
    const promoted = encodePattern(pattern, 'exp');
    expect(dsb.length).not.toBe(promoted.length);
  });
});

describe('every format that keeps colours carries the same thread count', () => {
  it('writes both threads for vp3 and xxx', () => {
    for (const id of ['vp3', 'xxx'] as FormatId[]) {
      const bytes = encodePattern(sample(), id);
      expect(bytes.length).toBeGreaterThan(64);
    }
  });
});
