import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  structurallyEqual,
  useStructurallyStable
} from './useStructurallyStable';

describe('structurallyEqual', () => {
  it('compares plain data by value', () => {
    expect(
      structurallyEqual(
        [{ key: 'a', anchor: { x: 1, y: -0 }, glyphs: [{ selected: true }] }],
        [{ key: 'a', anchor: { x: 1, y: -0 }, glyphs: [{ selected: true }] }]
      )
    ).toBe(true);
    expect(
      structurallyEqual(new Float64Array([1, 2]), new Float64Array([1, 2]))
    ).toBe(true);
    expect(structurallyEqual(Number.NaN, Number.NaN)).toBe(true);
    expect(structurallyEqual(undefined, undefined)).toBe(true);
  });

  it('reads any difference as a change', () => {
    expect(structurallyEqual({ x: 1 }, { x: 2 })).toBe(false);
    expect(structurallyEqual({ x: 1 }, { x: 1, y: undefined })).toBe(false);
    expect(
      structurallyEqual({ x: 1, y: undefined }, { x: 1, z: undefined })
    ).toBe(false);
    expect(structurallyEqual([1, 2], [1, 2, 3])).toBe(false);
    expect(structurallyEqual([1], { 0: 1, length: 1 })).toBe(false);
    expect(
      structurallyEqual(new Float64Array([1, 2]), new Float64Array([1, 3]))
    ).toBe(false);
    expect(
      structurallyEqual(new Float64Array([1]), new Float32Array([1]))
    ).toBe(false);
    expect(structurallyEqual(new Float64Array([1]), [1])).toBe(false);
    expect(structurallyEqual(undefined, new Float64Array())).toBe(false);
    expect(structurallyEqual(0, -0)).toBe(false);
  });

  it('reads a hole or a symbol key as data', () => {
    // eslint-disable-next-line no-sparse-arrays
    expect(structurallyEqual([, 1], [undefined, 1])).toBe(false);
    expect(structurallyEqual(new Array(1), [{ kind: 'horizontal' }])).toBe(
      false
    );
    expect(structurallyEqual([{ kind: 'horizontal' }], new Array(1))).toBe(
      false
    );
    const tag = Symbol('tag');
    expect(structurallyEqual({ [tag]: 1 }, { [tag]: 2 })).toBe(false);
    expect(structurallyEqual({ [tag]: 1 }, {})).toBe(false);
    expect(structurallyEqual({ [tag]: 1 }, { [tag]: 1 })).toBe(true);
  });

  it('reads enumerability, inheritance and the prototype as data', () => {
    expect(
      structurallyEqual(
        { glyph: 1 },
        Object.defineProperty({}, 'glyph', { value: 1 })
      )
    ).toBe(false);
    const inherited = new Array(1);
    Object.setPrototypeOf(
      inherited,
      Object.assign(Object.create(Array.prototype) as object, { 0: 'glyph' })
    );
    expect(structurallyEqual(inherited, ['glyph'])).toBe(false);
    expect(
      structurallyEqual(
        Object.assign(Object.create(null) as object, { x: 1 }),
        {
          x: 1
        }
      )
    ).toBe(false);
    expect(structurallyEqual(Object.assign([1], { extra: 2 }), [1])).toBe(
      false
    );
  });

  it('holds anything but plain data equal only to itself', () => {
    expect(structurallyEqual(new Map([[1, 1]]), new Map([[1, 1]]))).toBe(false);
    expect(structurallyEqual(new Set([1]), new Set([1]))).toBe(false);
    const run = () => {};
    expect(structurallyEqual({ run }, { run })).toBe(true);
    expect(structurallyEqual({ run }, { run: () => {} })).toBe(false);
  });
});

describe('useStructurallyStable', () => {
  // A save recomputes the sketch's relation glyphs from a new document; the
  // viewer rebuilt its whole glyph layer for each one, and the chips left
  // the page for a frame before the next draw put them back.
  it('keeps the first reference while recomputed data stays the same', () => {
    const chips = (x: number) => [
      { key: 'h:1', anchor: { x, y: 0 }, glyphs: [{ kind: 'horizontal' }] }
    ];
    const first = chips(1);
    const { result, rerender } = renderHook(
      ({ value }) => useStructurallyStable(value),
      { initialProps: { value: first } }
    );
    expect(result.current).toBe(first);
    rerender({ value: chips(1) });
    expect(result.current).toBe(first);
    const moved = chips(2);
    rerender({ value: moved });
    expect(result.current).toBe(moved);
    rerender({ value: chips(2) });
    expect(result.current).toBe(moved);
  });
});
