import { describe, expect, it } from 'vitest';
import {
  defaultsFor,
  dimensionsFromSearch,
  modelAtPath,
  modelPath,
  publicModels,
  validDimension
} from './publicModels';

describe('public model links', () => {
  it('round-trips all recipes and dimensional limits', () => {
    for (const model of publicModels) {
      const defaults = defaultsFor(model);
      expect(modelAtPath(modelPath(model))).toBe(model);
      expect(Object.keys(defaults)).toHaveLength(model.fields.length);
      expect(modelPath(model, defaults)).toBe('/models/' + model.slug);
      for (const field of model.fields) {
        expect(validDimension(field, String(field.initial))).toBe(true);
        for (const n of [field.min, field.max]) {
          const values = { ...defaults, [field.key]: String(n) };
          const link = new URL(modelPath(model, values), 'https://example.org');
          expect(dimensionsFromSearch(model, link.search)).toEqual(values);
        }
      }
    }
  });
  it('never resolves private projects or carries unrelated keys into a link', () => {
    expect(modelAtPath('/models/project_01')).toBeUndefined();
    expect(modelAtPath('/models/spacer/more')).toBeUndefined();
    const tray = modelAtPath('/models/parts-tray')!;
    const values = dimensionsFromSearch(
      tray,
      '?width=110.50&depth=65&project=private&share=x'
    );
    expect(modelPath(tray, values)).toBe('/models/parts-tray?width=110.5');
  });
  it.each([
    '0',
    '1.5',
    '13',
    '0x08',
    '1%2B2',
    'Infinity',
    '',
    '6&bolt_count=4'
  ])(
    'requires correction of an invalid or ambiguous hole count (%s)',
    (count) => {
      const model = modelAtPath('/models/pipe-flange')!;
      const values = dimensionsFromSearch(model, '?bolt_count=' + count);
      expect(values.bolt_count).toBe('');
      expect(values.bore_r).toBe('12');
    }
  );
});
