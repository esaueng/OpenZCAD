import { describe, expect, it } from 'vitest';
import {
  defaultsFor,
  dimensionsFromSearch,
  fieldUnit,
  isDefault,
  modelAtPath,
  modelPath,
  publicModels,
  sliderStep,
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
        for (const n of field.choices ?? [field.min, field.max]) {
          const values = { ...defaults, [field.key]: String(n) };
          const link = new URL(modelPath(model, values), 'https://example.org');
          expect(dimensionsFromSearch(model, link.search)).toEqual(values);
        }
      }
    }
  });
  it('only accepts published sizes and ignores size on a fixed design', () => {
    const holder = modelAtPath('/models/hammer-holder-wall-mount')!;
    expect(dimensionsFromSearch(holder, '?size=41')).toEqual({ size: '' });
    expect(dimensionsFromSearch(holder, '?size=36&size=46')).toEqual({
      size: ''
    });
    const foot = modelAtPath('/models/walking-stick-foot')!;
    expect(dimensionsFromSearch(foot, '?size=28.5')).toEqual({ size: '' });
    const tv = modelAtPath('/models/apple-tv-4k-wall-mount')!;
    expect(dimensionsFromSearch(tv, '?size=46')).toEqual({});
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

describe('model sliders', () => {
  const fields = publicModels
    .filter((model) => model.category !== 'Printables')
    .flatMap((model) =>
      model.fields.map((field) => ({
        name: model.slug + ' ' + field.key,
        field
      }))
    );
  it.each(fields)('$name reaches both ends and its default', ({ field }) => {
    const step = sliderStep(field);
    for (const value of [field.max, field.initial]) {
      const steps = (value - field.min) / step;
      expect(Math.abs(steps - Math.round(steps))).toBeLessThan(1e-6);
    }
    if (field.integer) expect(step).toBe(1);
    // Fine enough to feel continuous under a finger.
    else expect((field.max - field.min) / step).toBeGreaterThanOrEqual(30);
  });

  it('names units and recognizes the default sizes', () => {
    const drive = modelAtPath('/models/spur-gear-drive')!;
    const units = Object.fromEntries(
      drive.fields.map((f) => [f.key, fieldUnit(f)])
    );
    expect(units.position).toBe('°');
    expect(Object.values(units)).toContain(' mm');
    const bin = modelAtPath('/models/gridfinity-bin')!;
    expect(fieldUnit(bin.fields[0])).toBe('');

    const defaults = defaultsFor(bin);
    const [first] = bin.fields;
    expect(isDefault(bin, defaults)).toBe(true);
    expect(
      isDefault(bin, { ...defaults, [first.key]: first.initial + '.0' })
    ).toBe(true);
    expect(
      isDefault(bin, { ...defaults, [first.key]: String(first.max) })
    ).toBe(false);
  });
});
