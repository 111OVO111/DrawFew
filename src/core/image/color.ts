/**
 * Colour maths for the image pipeline.
 *
 * Distances are computed in CIE Lab so that "how different do these look" is
 * answered the way the eye answers it. That matters twice: when reducing an
 * image to a small palette, and when deciding whether a region needs a
 * pseudo-gradient (a smooth ramp in Lab reads as a gradient; a ramp in RGB does
 * not).
 */

export type RGB = [number, number, number];
export type Lab = [number, number, number];

const REF_X = 0.95047;
const REF_Y = 1.0;
const REF_Z = 1.08883;

/** sRGB 0..255 -> CIE Lab (D65). */
export function rgbToLab(r: number, g: number, b: number): Lab {
  const lr = linearize(r / 255);
  const lg = linearize(g / 255);
  const lb = linearize(b / 255);

  const x = (0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / REF_X;
  const y = (0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb) / REF_Y;
  const z = (0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / REF_Z;

  const fx = pivot(x);
  const fy = pivot(y);
  const fz = pivot(z);

  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function linearize(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function pivot(t: number): number {
  return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
}

/** Squared Lab distance; Lab is roughly perceptually uniform, so plain L2 works. */
export function labDistanceSq(a: Lab, b: Lab): number {
  const dl = a[0] - b[0];
  const da = a[1] - b[1];
  const db = a[2] - b[2];
  // Weight L a little heavier: stitch coverage reads brightness more strongly
  // than hue, and a luminance error is what makes embroidery look "muddy".
  return dl * dl * 1.4 + da * da + db * db;
}

export function labDistance(a: Lab, b: Lab): number {
  return Math.sqrt(labDistanceSq(a, b));
}

export function rgbToHex(rgb: RGB): string {
  const hex = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${hex(rgb[0])}${hex(rgb[1])}${hex(rgb[2])}`;
}

export function hexToRgb(hex: string): RGB {
  const h = hex.replace('#', '').trim();
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const value = Number.parseInt(full, 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

/** `#rrggbb`-free form for canvas fillStyle / strokeStyle, which also take alpha. */
export function cssRgb(rgb: RGB, alpha = 1): string {
  const [r, g, b] = rgb;
  return alpha >= 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Relative luminance 0..1, used for pseudo-gradient ordering and contrast checks. */
export function luminance(rgb: RGB): number {
  return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
}

/** Deterministic PRNG so the same image always quantises the same way. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Mix two colours in Lab, which keeps midpoints from going muddy. */
export function mixLab(a: RGB, b: RGB, t: number): RGB {
  const la = rgbToLab(a[0], a[1], a[2]);
  const lb = rgbToLab(b[0], b[1], b[2]);
  const l = la[0] + (lb[0] - la[0]) * t;
  const aa = la[1] + (lb[1] - la[1]) * t;
  const bb = la[2] + (lb[2] - la[2]) * t;
  return labToRgb(l, aa, bb);
}

/** CIE Lab -> sRGB 0..255. */
export function labToRgb(l: number, a: number, b: number): RGB {
  const fy = (l + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;

  const x = inversePivot(fx) * REF_X;
  const y = inversePivot(fy) * REF_Y;
  const z = inversePivot(fz) * REF_Z;

  const lr = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  const lg = -0.969266 * x + 1.8760108 * y + 0.041556 * z;
  const lb = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;

  return [to255(lr), to255(lg), to255(lb)];
}

function inversePivot(t: number): number {
  const t3 = t * t * t;
  return t3 > 0.008856 ? t3 : (t - 16 / 116) / 7.787;
}

function to255(linear: number): number {
  const c = linear <= 0.0031308 ? 12.92 * linear : 1.055 * Math.pow(Math.max(linear, 0), 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(c * 255)));
}
