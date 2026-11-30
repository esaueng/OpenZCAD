import { describe, expect, it } from 'vitest';
import {
  carrySectionOffset,
  sectionAxisRangeForBodies
} from './sectionAxisRange';

describe('section plane range', () => {
  const staged = {
    consumed: false,
    bbox: {
      min: { x: 100, y: 200, z: 300 },
      max: { x: 120, y: 210, z: 340 }
    }
  };

  it.each([
    ['XY', 300, 340],
    ['XZ', 200, 210],
    ['YZ', 100, 120]
  ] as const)('centers %s on the displayed staged body', (plane, min, max) => {
    const range = sectionAxisRangeForBodies(plane, [staged]);
    expect(range).toEqual({ min, max });
    expect((range!.min + range!.max) / 2).toBe((min + max) / 2);
  });

  it('excludes consumed bodies from the visible range', () => {
    const consumed = {
      consumed: true,
      bbox: {
        min: { x: -1000, y: -1000, z: -1000 },
        max: { x: 1000, y: 1000, z: 1000 }
      }
    };
    expect(sectionAxisRangeForBodies('XY', [staged, consumed])).toEqual({
      min: 300,
      max: 340
    });
  });

  it('has no sliding range without a displayed extent', () => {
    expect(sectionAxisRangeForBodies('XY', [])).toBeNull();
    expect(
      sectionAxisRangeForBodies('XY', [
        {
          consumed: false,
          bbox: { min: staged.bbox.min, max: staged.bbox.min }
        }
      ])
    ).toBeNull();
  });
});

describe('carrying a cut to another plane', () => {
  it('starts the first cut at the exact middle', () => {
    expect(carrySectionOffset(null, { min: -12, max: 25 })).toBe(6.5);
  });

  it('keeps a middle cut at the exact middle', () => {
    expect(
      carrySectionOffset(
        { offset: 6.5, range: { min: -12, max: 25 } },
        { min: 0, max: 47 }
      )
    ).toBe(23.5);
  });

  it('keeps the thumb where it was, on the new slider grid', () => {
    // 20% of the way through Front lands 20% of the way through Top (9.4),
    // on the 0.25 grid a 47 m span steps on.
    expect(
      carrySectionOffset(
        { offset: -4.6, range: { min: -12, max: 25 } },
        { min: 0, max: 47 }
      )
    ).toBe(9.5);
    // The ends stay the ends.
    expect(
      carrySectionOffset(
        { offset: 25, range: { min: -12, max: 25 } },
        { min: 0, max: 47 }
      )
    ).toBe(47);
  });

  it('keeps a cut at either end at that end, off the grid', () => {
    const range = { min: 0.026, max: 9.924 };
    expect(
      carrySectionOffset({ offset: 0, range: { min: 0, max: 40 } }, range)
    ).toBe(0.026);
    expect(
      carrySectionOffset({ offset: 40, range: { min: 0, max: 40 } }, range)
    ).toBe(9.924);
    // An end that came back from another unit a float tail off the range.
    expect(
      carrySectionOffset(
        {
          offset: 0.023437500000000003,
          range: { min: 0.0234375, max: 40 }
        },
        { min: 0.03125, max: 10 }
      )
    ).toBe(0.03125);
    // mm to inch and back at 100 m: the top end returns a tail short.
    expect(
      carrySectionOffset(
        {
          offset: 99_999.99999999999,
          range: { min: 99_999.99, max: 100_000 }
        },
        { min: 0.03125, max: 9.924 }
      )
    ).toBe(9.924);
  });

  it('keeps the top end of a narrow range far from the origin at the top', () => {
    expect(
      carrySectionOffset(
        {
          offset: 900_000_000.00075,
          range: { min: 900_000_000, max: 900_000_000.00075 }
        },
        { min: 2.6, max: 1002.6 }
      )
    ).toBe(1002.6);
  });

  it('carries a cut typed just inside an end as an interior cut', () => {
    // 0.05 mm into a 100 m range is a choice, not roundoff.
    expect(
      carrySectionOffset(
        { offset: 0.05, range: { min: 0, max: 100_000 } },
        { min: 2.6, max: 1002.6 }
      )
    ).toBe(5);
  });

  it('falls back to the middle when the old range is gone or empty', () => {
    const range = { min: 0, max: 10 };
    expect(carrySectionOffset({ offset: 3, range: null }, range)).toBe(5);
    expect(
      carrySectionOffset({ offset: 3, range: { min: 3, max: 3 } }, range)
    ).toBe(5);
  });
});
