import { afterEach, describe, expect, it } from 'vitest';
import {
  MASS_DENSITY_STORAGE_KEY,
  forgetMassDensitySelection,
  loadMassDensitySelection
} from './massDensityPreference';

afterEach(() => {
  window.localStorage.removeItem(MASS_DENSITY_STORAGE_KEY);
});

/** What a build before schema v176 left in this browser. */
function remember(selections: Record<string, unknown>): void {
  window.localStorage.setItem(
    MASS_DENSITY_STORAGE_KEY,
    JSON.stringify({ version: 1, selections })
  );
}

describe('mass density preference', () => {
  it('reads the choice a project was left with, and unit density for others', () => {
    remember({
      'proj-a': { kind: 'preset', presetId: 'steel' },
      'proj-c': { kind: 'custom', densityKgPerM3: 1200 }
    });
    expect(loadMassDensitySelection('proj-a')).toEqual({
      kind: 'preset',
      presetId: 'steel'
    });
    expect(loadMassDensitySelection('proj-b')).toEqual({ kind: 'unit' });
    expect(loadMassDensitySelection('proj-c')).toEqual({
      kind: 'custom',
      densityKgPerM3: 1200
    });
  });

  it('drops one project and keeps the others', () => {
    remember({
      'proj-a': { kind: 'preset', presetId: 'steel' },
      'proj-b': { kind: 'preset', presetId: 'brass' }
    });
    forgetMassDensitySelection('proj-a');
    expect(loadMassDensitySelection('proj-a')).toEqual({ kind: 'unit' });
    expect(loadMassDensitySelection('proj-b')).toEqual({
      kind: 'preset',
      presetId: 'brass'
    });
    expect(window.localStorage.getItem(MASS_DENSITY_STORAGE_KEY)).not.toContain(
      'proj-a'
    );
  });

  it('writes nothing for a project it holds nothing for', () => {
    forgetMassDensitySelection('proj-a');
    expect(window.localStorage.getItem(MASS_DENSITY_STORAGE_KEY)).toBeNull();
  });

  it('normalizes unknown presets and out-of-range customs to unit', () => {
    remember({
      'proj-a': { kind: 'preset', presetId: 'unobtainium' },
      'proj-b': { kind: 'custom', densityKgPerM3: -5 }
    });
    expect(loadMassDensitySelection('proj-a')).toEqual({ kind: 'unit' });
    expect(loadMassDensitySelection('proj-b')).toEqual({ kind: 'unit' });
  });

  it('survives corrupt storage and version drift', () => {
    window.localStorage.setItem(MASS_DENSITY_STORAGE_KEY, '{not json');
    expect(loadMassDensitySelection('proj-a')).toEqual({ kind: 'unit' });
    window.localStorage.setItem(
      MASS_DENSITY_STORAGE_KEY,
      JSON.stringify({
        version: 999,
        selections: { 'proj-a': { kind: 'preset', presetId: 'steel' } }
      })
    );
    expect(loadMassDensitySelection('proj-a')).toEqual({ kind: 'unit' });
  });
});
