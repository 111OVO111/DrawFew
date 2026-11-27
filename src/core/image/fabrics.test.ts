import { describe, expect, it } from 'vitest';
import { DEFAULT_OPTIONS } from './pipeline';
import { applyFabric, getFabric, isDefaultDensity, matchFabric, FABRICS, DENSITY_KEYS } from './fabrics';
import { matchPreset } from './presets';

/**
 * The fabric axis only owns density. If a preset ever starts changing colours or
 * the artwork size, both the preset row and the sliders would fight each other, so
 * these tests pin the boundary down.
 */
describe('fabric presets', () => {
  it('has unique ids and a hint for every chip', () => {
    const ids = FABRICS.map((fabric) => fabric.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const fabric of FABRICS) {
      expect(fabric.label.length).toBeGreaterThan(0);
      expect(fabric.hint.length).toBeGreaterThan(10);
    }
  });

  it('touches nothing outside the density fields', () => {
    for (const fabric of FABRICS) {
      for (const key of Object.keys(fabric.options) as Array<keyof typeof fabric.options>) {
        expect(DENSITY_KEYS).toContain(key);
      }
    }
  });

  it('leaves the artwork settings alone', () => {
    const knit = applyFabric(DEFAULT_OPTIONS, getFabric('jersey')!);
    expect(knit.maxColors).toBe(DEFAULT_OPTIONS.maxColors);
    expect(knit.designWidthMm).toBe(DEFAULT_OPTIONS.designWidthMm);
    expect(knit.fillStyle).toBe(DEFAULT_OPTIONS.fillStyle);
    expect(knit.rowSpacingMm).toBe(0.4);
  });

  it('opens the rows up as the cloth gets heavier', () => {
    const spacing = (id: string) => applyFabric(DEFAULT_OPTIONS, getFabric(id)!).rowSpacingMm;
    expect(spacing('terry')).toBeLessThan(spacing('jersey'));
    expect(spacing('jersey')).toBeLessThan(spacing('canvas'));
    expect(spacing('canvas')).toBeLessThan(spacing('leather'));
  });

  it('turns the underlay off for leather only', () => {
    const underlay = (id: string) => applyFabric(DEFAULT_OPTIONS, getFabric(id)!).underlay;
    expect(underlay('leather')).toBe(false);
    for (const id of ['jersey', 'sweatshirt', 'canvas', 'terry']) expect(underlay(id)).toBe(true);
    // Leather also refuses the shortest stitches: every extra perforation shows.
    const leather = applyFabric(DEFAULT_OPTIONS, getFabric('leather')!);
    expect(leather.minStitchMm).toBeGreaterThanOrEqual(0.8);
  });

  it('gives stretchy cloth the most pull compensation', () => {
    const pull = (id: string) => applyFabric(DEFAULT_OPTIONS, getFabric(id)!).pullCompensationMm;
    expect(pull('terry')).toBeGreaterThan(pull('jersey'));
    expect(pull('jersey')).toBeGreaterThan(pull('canvas'));
    // The UI slider stops at 0.6 mm; no preset may sit outside it.
    for (const fabric of FABRICS) {
      const value = applyFabric(DEFAULT_OPTIONS, fabric).pullCompensationMm;
      expect(value).toBeLessThanOrEqual(0.6);
    }
  });

  it('matches back to the chip that produced the options', () => {
    for (const fabric of FABRICS) {
      const applied = applyFabric(DEFAULT_OPTIONS, fabric);
      expect(matchFabric(applied)).toBe(fabric.id);
    }
  });

  it('falls back to 自定义 once a density slider moves', () => {
    const knit = applyFabric(DEFAULT_OPTIONS, getFabric('jersey')!);
    expect(matchFabric({ ...knit, rowSpacingMm: 0.42 })).toBeNull();
    expect(isDefaultDensity({ ...knit, rowSpacingMm: 0.42 })).toBe(false);
    expect(matchFabric(DEFAULT_OPTIONS)).toBe('default');
    expect(isDefaultDensity(DEFAULT_OPTIONS)).toBe(true);
  });

  it('leaves the artwork preset recognised when only the cloth changes', () => {
    // Both rows are visible at once; a fabric must not make the style row claim
    // the picture itself was hand-tuned.
    const leather = applyFabric(DEFAULT_OPTIONS, getFabric('leather')!);
    expect(matchPreset(leather)).toBe('auto');
  });
});
