import { describe, expect, it } from 'vitest';
import { DEFAULT_OPTIONS } from './pipeline';
import { PRESETS, applyPreset, matchPreset } from './presets';

describe('presets', () => {
  it('keeps ids unique', () => {
    const ids = PRESETS.map((preset) => preset.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('recognises every preset from its own options', () => {
    for (const preset of PRESETS) {
      const options = applyPreset(DEFAULT_OPTIONS, preset);
      expect(matchPreset(options), preset.id).toBe(preset.id);
    }
  });
});
