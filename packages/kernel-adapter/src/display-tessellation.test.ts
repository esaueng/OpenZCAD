import { describe, expect, it } from 'vitest';
import {
  DISPLAY_ANGULAR_DEFLECTION,
  DISPLAY_DEFLECTION_HOLD_RATIO,
  DISPLAY_LINEAR_DEFLECTION_RATIO,
  DISPLAY_MIN_LINEAR_DEFLECTION,
  displayTessellationForExtents,
  heldDisplayTessellation
} from './display-tessellation';

describe('displayTessellationForExtents', () => {
  it('scales the chord target with the largest finite extent', () => {
    const tess = displayTessellationForExtents(74, 53, Number.NaN);
    expect(tess.linearDeflection).toBeCloseTo(
      74 * DISPLAY_LINEAR_DEFLECTION_RATIO,
      12
    );
    expect(tess.angularDeflection).toBe(DISPLAY_ANGULAR_DEFLECTION);
    expect(displayTessellationForExtents(0, 0, 0).linearDeflection).toBe(
      DISPLAY_MIN_LINEAR_DEFLECTION
    );
  });
});

describe('the display chord floor', () => {
  // One millimetre in metre and inch document units.
  const M = 1e-3;
  const INCH = 1 / 25.4;

  it('is the same physical chord in every unit system', () => {
    for (const millimetre of [1, M, INCH])
      expect(
        displayTessellationForExtents(0, 0, 0, millimetre).linearDeflection /
          millimetre
      ).toBeCloseTo(DISPLAY_MIN_LINEAR_DEFLECTION, 18);
  });

  it('leaves millimetre documents as they were', () => {
    for (const extent of [0, 1e-3, 0.05, 1, 74])
      expect(displayTessellationForExtents(extent, 0, 0, 1)).toEqual(
        displayTessellationForExtents(extent, 0, 0)
      );
  });

  it.each([
    ['m', M],
    ['inch', INCH]
  ] as const)(
    'gives a small %s-document body its millimetre chord',
    (_units, millimetre) => {
      // A 20 mm body was floored at 1e-5 m (10 µm) in a metre document,
      // against 4 µm in millimetres; a 1 mm body at 1e-5 in (0.25 µm)
      // against 0.2 µm.
      for (const extentMm of [1, 20])
        expect(
          displayTessellationForExtents(extentMm * millimetre, 0, 0, millimetre)
            .linearDeflection / millimetre
        ).toBeCloseTo(
          displayTessellationForExtents(extentMm, 0, 0).linearDeflection,
          15
        );
    }
  );
});

describe('heldDisplayTessellation', () => {
  const nominal = displayTessellationForExtents(74, 53, 58);

  it('uses the nominal value when nothing is held', () => {
    expect(heldDisplayTessellation(nominal, undefined)).toEqual(nominal);
    expect(heldDisplayTessellation(nominal, 0)).toEqual(nominal);
    expect(heldDisplayTessellation(nominal, Number.NaN)).toEqual(nominal);
  });

  it('keeps the held value while the body stays within the band', () => {
    // A −6 mm face move on a 74 mm body: the nominal shrinks by 8 %.
    const after = displayTessellationForExtents(68, 53, 58);
    expect(after.linearDeflection).not.toBe(nominal.linearDeflection);
    const held = heldDisplayTessellation(after, nominal.linearDeflection);
    expect(held.linearDeflection).toBe(nominal.linearDeflection);
    expect(held.angularDeflection).toBe(after.angularDeflection);
    // Growth inside the band is held too.
    expect(
      heldDisplayTessellation(
        displayTessellationForExtents(90, 53, 58),
        nominal.linearDeflection
      ).linearDeflection
    ).toBe(nominal.linearDeflection);
  });

  it('re-anchors once the body has really changed size', () => {
    const grown = displayTessellationForExtents(
      74 * DISPLAY_DEFLECTION_HOLD_RATIO * 1.01,
      53,
      58
    );
    expect(
      heldDisplayTessellation(grown, nominal.linearDeflection).linearDeflection
    ).toBe(grown.linearDeflection);
    const shrunk = displayTessellationForExtents(
      74 / (DISPLAY_DEFLECTION_HOLD_RATIO * 1.01),
      53,
      58
    );
    expect(
      heldDisplayTessellation(shrunk, nominal.linearDeflection).linearDeflection
    ).toBe(shrunk.linearDeflection);
  });
});
