import { describe, expect, it } from 'vitest';
import { shortLabel } from './shortLabels';

describe('the phone’s short command names', () => {
  it('shortens every unit row, in either spelling', () => {
    // The preview check found US spellings left long beside short ones.
    for (const unit of [
      'millimeters',
      'millimetres',
      'centimeters',
      'centimetres',
      'meters',
      'metres',
      'inches'
    ]) {
      expect(shortLabel(`Show lengths in ${unit}`)).toBe(`Use ${unit}`);
    }
  });

  it('drops a trailing ellipsis and maps the known long names', () => {
    expect(shortLabel('Save revision as…')).toBe('Save as');
    expect(shortLabel('Duplicate project')).toBe('Duplicate');
    expect(shortLabel('Export image…')).toBe('Export image');
    expect(shortLabel('Export STEP')).toBe('Export STEP');
  });
});
