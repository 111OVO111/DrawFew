/**
 * Minimal growable little-endian byte writer.
 *
 * Embroidery files are binary, mostly little-endian, with a few 24-bit and
 * big-endian fields. A Uint8Array with a moving cursor is enough and keeps the
 * format writers dependency-free (they must also run inside a Web Worker).
 */
export class ByteWriter {
  private buf: Uint8Array;
  private view: DataView;
  private len = 0;

  constructor(capacity = 4096) {
    this.buf = new Uint8Array(capacity);
    this.view = new DataView(this.buf.buffer);
  }

  get length(): number {
    return this.len;
  }

  private ensure(extra: number): void {
    if (this.len + extra <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.len + extra) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
    this.view = new DataView(this.buf.buffer);
  }

  u8(v: number): this {
    this.ensure(1);
    this.buf[this.len++] = v & 0xff;
    return this;
  }

  u16le(v: number): this {
    this.ensure(2);
    this.view.setUint16(this.len, v & 0xffff, true);
    this.len += 2;
    return this;
  }

  i16le(v: number): this {
    this.ensure(2);
    this.view.setInt16(this.len, v | 0, true);
    this.len += 2;
    return this;
  }

  u16be(v: number): this {
    this.ensure(2);
    this.view.setUint16(this.len, v & 0xffff, false);
    this.len += 2;
    return this;
  }

  u24be(v: number): this {
    this.ensure(3);
    this.buf[this.len++] = (v >> 16) & 0xff;
    this.buf[this.len++] = (v >> 8) & 0xff;
    this.buf[this.len++] = v & 0xff;
    return this;
  }

  u32be(v: number): this {
    this.ensure(4);
    this.view.setInt32(this.len, v | 0, false);
    this.len += 4;
    return this;
  }

  /** Big-endian UTF-16 text (VP3 stores its labels that way). */
  utf16be(s: string): this {
    this.ensure(s.length * 2);
    for (const ch of s) {
      const code = ch.codePointAt(0) ?? 0;
      this.buf[this.len++] = (code >> 8) & 0xff;
      this.buf[this.len++] = code & 0xff;
    }
    return this;
  }

  u24le(v: number): this {
    this.ensure(3);
    this.buf[this.len++] = v & 0xff;
    this.buf[this.len++] = (v >> 8) & 0xff;
    this.buf[this.len++] = (v >> 16) & 0xff;
    return this;
  }

  i32le(v: number): this {
    this.ensure(4);
    this.view.setInt32(this.len, v | 0, true);
    this.len += 4;
    return this;
  }

  u32le(v: number): this {
    this.ensure(4);
    this.view.setUint32(this.len, v >>> 0, true);
    this.len += 4;
    return this;
  }

  f32le(v: number): this {
    this.ensure(4);
    this.view.setFloat32(this.len, v, true);
    this.len += 4;
    return this;
  }

  raw(bytes: Uint8Array | readonly number[]): this {
    this.ensure(bytes.length);
    if (bytes instanceof Uint8Array) {
      this.buf.set(bytes, this.len);
    } else {
      for (let i = 0; i < bytes.length; i++) this.buf[this.len + i] = bytes[i]! & 0xff;
    }
    this.len += bytes.length;
    return this;
  }

  /** ASCII/UTF-8 text. Embroidery headers are latin-ish; UTF-8 is safe for names. */
  text(s: string): this {
    const encoded = new TextEncoder().encode(s);
    return this.raw(encoded);
  }

  pad(byte: number, count: number): this {
    this.ensure(count);
    this.buf.fill(byte & 0xff, this.len, this.len + count);
    this.len += count;
    return this;
  }

  padTo(byte: number, total: number): this {
    if (this.len < total) this.pad(byte, total - this.len);
    return this;
  }

  /** Overwrite previously written bytes (used for length/offset placeholders). */
  patch(offset: number, fn: (w: ByteWriter) => void): void {
    const saved = this.len;
    this.len = offset;
    fn(this);
    this.len = saved;
  }

  patchU16le(offset: number, v: number): void {
    this.view.setUint16(offset, v & 0xffff, true);
  }

  patchU32le(offset: number, v: number): void {
    this.view.setUint32(offset, v >>> 0, true);
  }

  patchU32be(offset: number, v: number): void {
    this.view.setInt32(offset, v | 0, false);
  }

  patchU24le(offset: number, v: number): void {
    this.buf[offset] = v & 0xff;
    this.buf[offset + 1] = (v >> 8) & 0xff;
    this.buf[offset + 2] = (v >> 16) & 0xff;
  }

  bytes(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}
