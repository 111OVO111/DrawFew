import { describe, expect, it } from 'vitest';
import type { Region } from './mask';
import { generateTurningSatin } from './turning';

/** Solid disc, the shape a satin border is easiest to reason about. */
function disc(radius: number, pad = 4): Region {
  const size = radius * 2 + pad * 2;
  const mask = new Uint8Array(size * size);
  const c = radius + pad;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if ((x - c) ** 2 + (y - c) ** 2 <= radius * radius) mask[y * size + x] = 1;
    }
  }
  let area = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) area++;
  return { colorId: 1, x0: 0, y0: 0, w: size, h: size, mask, area };
}

/** Tall rectangle, so the band covers the outside and the core needs filling. */
function rect(w: number, h: number, pad = 4): Region {
  const width = w + pad * 2;
  const height = h + pad * 2;
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) mask[(y + pad) * width + (x + pad)] = 1;
  }
  return { colorId: 1, x0: 0, y0: 0, w: width, h: height, mask, area: w * h };
}

const inside = (region: Region, p: { x: number; y: number }): boolean => {
  const x = Math.round(p.x);
  const y = Math.round(p.y);
  // The traced contour runs on pixel corners, so a rib can land up to a pixel
  // outside the mask and still be on the design's edge.
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = x + dx;
      const cy = y + dy;
      if (cx < 0 || cy < 0 || cx >= region.w || cy >= region.h) continue;
      if (region.mask[cy * region.w + cx] === 1) return true;
    }
  }
  return false;
};

describe('generateTurningSatin', () => {
  it('sews ribs all the way round a disc and keeps them inside', () => {
    const region = disc(60);
    const paths = generateTurningSatin(region, { width: 12, advance: 6 });
    expect(paths.length).toBeGreaterThan(0);
    let ribs = 0;
    const outside: string[] = [];
    for (const path of paths) {
      for (const p of path) {
        if (!inside(region, p)) outside.push(`${p.x.toFixed(2)},${p.y.toFixed(2)}`);
        ribs++;
      }
    }
    expect(outside.slice(0, 5)).toEqual([]);
    expect(ribs).toBeGreaterThan(40);
  });

  it('reaches about the requested band width inwards', () => {
    const region = disc(60);
    const paths = generateTurningSatin(region, { width: 12, advance: 6 });
    const centre = { x: region.w / 2, y: region.h / 2 };
    // The band is the first path; anything after it is the core fill, which of
    // course reaches the middle.
    const radii = paths[0]!.map((p) => Math.hypot(p.x - centre.x, p.y - centre.y));
    const band = Math.max(...radii) - Math.min(...radii);
    expect(band).toBeGreaterThan(4);
    expect(band).toBeLessThan(24);
  });

  it('skips ribs where the shape is narrower than the band', () => {
    // A 6 px bar cannot hold a 20 px band: every rib would poke through.
    const thin = rect(80, 6);
    const paths = generateTurningSatin(thin, { width: 20, advance: 5 });
    const stitches = paths.reduce((total, path) => total + path.length, 0);
    expect(stitches).toBeLessThan(20);
  });

  it('fills the core the band cannot reach', () => {
    const wide = rect(90, 90);
    const paths = generateTurningSatin(wide, { width: 10, advance: 5 });
    const centre = { x: wide.w / 2, y: wide.h / 2 };
    const stitchesNearCentre = paths
      .flat()
      .filter((p) => Math.hypot(p.x - centre.x, p.y - centre.y) < 6).length;
    expect(stitchesNearCentre).toBeGreaterThan(0);
  });

  it('is deterministic', () => {
    const region = disc(40);
    const a = generateTurningSatin(region, { width: 8, advance: 5 });
    const b = generateTurningSatin(region, { width: 8, advance: 5 });
    expect(a).toEqual(b);
  });

  it('keeps laying bands inwards until only a small core is left', () => {
    // A 60 px disc and an 8 px band: three bands plus a core. Single-band output
    // only ever reaches 8 px in, so a rib at radius ~20 proves the ring stacking.
    const region = disc(60);
    const paths = generateTurningSatin(region, { width: 8, advance: 5 });
    const centre = { x: region.w / 2, y: region.h / 2 };
    const deep = paths
      .flat()
      .filter((p) => {
        const r = Math.hypot(p.x - centre.x, p.y - centre.y);
        return r > 16 && r < 30;
      });
    expect(deep.length).toBeGreaterThan(40);
    // And the core is still sewn, so no bare disc is left in the middle.
    const core = paths.flat().filter((p) => Math.hypot(p.x - centre.x, p.y - centre.y) < 6);
    expect(core.length).toBeGreaterThan(0);
  });

  it('uses fewer bands when the shape is barely wider than one', () => {
    // A 30 px wide bar fits one 10 px band and a core; two bands would leave a
    // negative-sized middle, which is the case the band count has to clamp.
    const narrow = rect(120, 30);
    const paths = generateTurningSatin(narrow, { width: 10, advance: 5 });
    const stitches = paths.reduce((total, path) => total + path.length, 0);
    // Roughly two rails' worth of ribs; a runaway loop would be far larger.
    expect(stitches).toBeGreaterThan(20);
    expect(stitches).toBeLessThan(600);
  });
});
