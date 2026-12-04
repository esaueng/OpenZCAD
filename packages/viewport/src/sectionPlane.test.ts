import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { FeatureId, SketchId } from '@openzcad/shared';
import {
  isFiniteSectionPlane,
  nearestSectionAxis,
  sectionBasisGeometry,
  sectionCutPoint,
  sectionOffsetRange,
  sectionOffsetRangeOfBoxes,
  sectionPlaneConstant,
  sectionPlaneGeometry,
  sectionPlaneThrough
} from './sectionPlane';
import { sectionClippingPlane, sectionClippingPlaneFor } from './scene/objects';
import { sectionCapGeometry } from './scene/sectionCaps';
import type { SectionPlaneSource, SectionViewSettings } from './types';

/** The planes the section view cut on before any other plane could exist. */
const LEGACY: Record<'XY' | 'XZ' | 'YZ', THREE.Vector3> = {
  XY: new THREE.Vector3(0, 0, -1),
  XZ: new THREE.Vector3(0, -1, 0),
  YZ: new THREE.Vector3(-1, 0, 0)
};

function capArea(geometry: THREE.BufferGeometry | null): number {
  expect(geometry).not.toBeNull();
  const p = geometry!.getAttribute('position');
  let sum = 0;
  for (let i = 0; i < p.count; i += 3) {
    sum += new THREE.Triangle(
      new THREE.Vector3().fromBufferAttribute(p, i),
      new THREE.Vector3().fromBufferAttribute(p, i + 1),
      new THREE.Vector3().fromBufferAttribute(p, i + 2)
    ).getArea();
  }
  return sum;
}

describe('the section plane resolver', () => {
  it.each(['XY', 'XZ', 'YZ'] as const)(
    'builds the %s clipping plane it always built',
    (plane) => {
      for (const offset of [0, 1, -2.5, 1e-9, -0]) {
        for (const flipped of [undefined, false, true]) {
          const legacy = new THREE.Plane(LEGACY[plane].clone(), offset);
          const expected = flipped ? legacy.negate() : legacy;
          const actual = sectionClippingPlane({
            plane,
            offset,
            ...(flipped === undefined ? {} : { flipped })
          });
          // Component by component with Object.is: a sign flip on a zero
          // would be a different plane object, if not a different cut.
          for (const axis of ['x', 'y', 'z'] as const) {
            expect(Object.is(actual.normal[axis], expected.normal[axis])).toBe(
              true
            );
          }
          expect(Object.is(actual.constant, expected.constant)).toBe(true);
        }
      }
    }
  );

  it('puts each axis plane on the world origin with its axis as normal', () => {
    expect(sectionPlaneGeometry({ plane: 'XY' })).toEqual({
      origin: [0, 0, 0],
      normal: [0, 0, 1]
    });
    expect(sectionPlaneGeometry({ plane: 'XZ' })).toEqual({
      origin: [0, 0, 0],
      normal: [0, 1, 0]
    });
    expect(sectionPlaneGeometry({ plane: 'YZ' })).toEqual({
      origin: [0, 0, 0],
      normal: [1, 0, 0]
    });
    // The cut point is the axis times the offset, exactly as before.
    expect(sectionCutPoint(sectionPlaneGeometry({ plane: 'XY' }), -2)).toEqual([
      0 * -2,
      0 * -2,
      -2
    ]);
    expect(sectionPlaneConstant(sectionPlaneGeometry({ plane: 'XZ' }), 7)).toBe(
      7
    );
  });

  it('normalises a plane through any point and refuses a degenerate normal', () => {
    const plane = sectionPlaneThrough([1, 2, 3], [0, 3, 4]);
    expect(plane.origin).toEqual([1, 2, 3]);
    expect(plane.normal[0]).toBe(0);
    expect(plane.normal[1]).toBeCloseTo(0.6, 15);
    expect(plane.normal[2]).toBeCloseTo(0.8, 15);
    expect(() => sectionPlaneThrough([0, 0, 0], [0, 0, 0])).toThrow(
      /degenerate/
    );
    expect(() => sectionPlaneThrough([0, 0, 0], [NaN, 0, 1])).toThrow(
      /degenerate/
    );
  });

  it('cuts an oblique plane at origin + offset * normal', () => {
    const plane = sectionPlaneThrough([1, 2, 3], [1, 1, 0]);
    const cut = sectionCutPoint(plane, Math.SQRT2);
    expect(cut[0]).toBeCloseTo(2, 12);
    expect(cut[1]).toBeCloseTo(3, 12);
    expect(cut[2]).toBe(3);
    // The constant is the cut's own distance from the world origin.
    expect(sectionPlaneConstant(plane, Math.SQRT2)).toBeCloseTo(
      5 / Math.SQRT2,
      12
    );
  });
});

describe('an oblique section clipping plane', () => {
  const plane = sectionPlaneThrough([1, 1, 0], [1, 1, 0]);

  it('cuts away the side the normal points to, and keeps it when flipped', () => {
    const clip = sectionClippingPlaneFor(plane, 1);
    const flipped = sectionClippingPlaneFor(plane, 1, true);
    // The cut passes through (1, 1, 0) + 1 * (1, 1, 0) / sqrt 2.
    const onCut = new THREE.Vector3(1 + Math.SQRT1_2, 1 + Math.SQRT1_2, 5);
    expect(clip.distanceToPoint(onCut)).toBeCloseTo(0, 12);
    expect(flipped.distanceToPoint(onCut)).toBeCloseTo(0, 12);
    // Beyond the cut along the normal: clipped (negative), kept flipped.
    const beyond = new THREE.Vector3(3, 3, -4);
    expect(clip.distanceToPoint(beyond)).toBeLessThan(0);
    expect(flipped.distanceToPoint(beyond)).toBeGreaterThan(0);
    // Short of it, including the plane's own origin: kept, clipped flipped.
    const origin = new THREE.Vector3(1, 1, 0);
    expect(clip.distanceToPoint(origin)).toBeCloseTo(1, 12);
    expect(flipped.distanceToPoint(origin)).toBeCloseTo(-1, 12);
    // A point off to the side along the plane is still on the cut.
    const along = onCut.clone().add(new THREE.Vector3(1, -1, 0));
    expect(clip.distanceToPoint(along)).toBeCloseTo(0, 12);
  });

  it('caps a cube on the diagonal with its true section area', () => {
    // A 10 mm cube centred on the world origin, cut through its centre on
    // the plane between X and Y: a 10 sqrt 2 by 10 rectangle.
    const cut = sectionClippingPlaneFor(
      sectionPlaneThrough([0, 0, 0], [1, 1, 0]),
      0
    );
    const cap = sectionCapGeometry(new THREE.BoxGeometry(10, 10, 10), cut);
    expect(capArea(cap)).toBeCloseTo(100 * Math.SQRT2, 6);
    const p = cap!.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      expect(
        cut.distanceToPoint(new THREE.Vector3().fromBufferAttribute(p, i))
      ).toBeCloseTo(0, 9);
    }
  });

  it('measures the offset range from the plane origin along its normal', () => {
    const corners = [
      [0, 0, 0],
      [2, 4, 6]
    ] as const;
    const range = sectionOffsetRange(plane, corners)!;
    // (0, 0) and (2, 4) project to 0 and 6 / sqrt 2; the origin to sqrt 2.
    expect(range.min).toBeCloseTo(-Math.SQRT2, 12);
    expect(range.max).toBeCloseTo(6 / Math.SQRT2 - Math.SQRT2, 12);
    // Every offset in the range clips somewhere inside those points.
    for (const offset of [range.min, range.max]) {
      const clip = sectionClippingPlaneFor(plane, offset);
      const distances = corners.map((corner) =>
        clip.distanceToPoint(new THREE.Vector3(...corner))
      );
      expect(Math.min(...distances)).toBeLessThanOrEqual(1e-12);
      expect(Math.max(...distances)).toBeGreaterThanOrEqual(-1e-12);
    }
    expect(sectionOffsetRange(plane, [])).toBeNull();
    expect(sectionOffsetRange(plane, [[1, 1, 0]])).toBeNull();
  });

  it('keeps a thin body thick on a plane far from the world origin', () => {
    // Projected from the world origin both faces round to the same large
    // value; projected from the plane's own origin the thickness survives.
    const far = sectionPlaneThrough([1000000000000.0001, 0, 0], [1, 1, 0]);
    const min = [1000000000000.0001, 0, 0] as const;
    const max = [1000000000000.0001 + 2 ** -13, 2 ** -15, 1] as const;
    const thickness = (2 ** -13 + 2 ** -15) / Math.SQRT2;
    const fromCorners = sectionOffsetRange(far, [min, max])!;
    expect(fromCorners.min).toBe(0);
    expect(fromCorners.max).toBeCloseTo(thickness, 15);
    const fromBox = sectionOffsetRangeOfBoxes(far, [{ min, max }])!;
    expect(fromBox.min).toBe(0);
    expect(fromBox.max).toBeCloseTo(thickness, 15);
  });

  it('gives a box the range its eight corners give, on any normal', () => {
    const boxes = [
      { min: [-3, 1, 2], max: [4, 5, 9] },
      { min: [10, -6, -1], max: [12, -2, 0.5] }
    ] as const;
    const corners = boxes.flatMap(({ min, max }) =>
      [min[0], max[0]].flatMap((x) =>
        [min[1], max[1]].flatMap((y) =>
          [min[2], max[2]].map((z) => [x, y, z] as const)
        )
      )
    );
    for (const normal of [
      [1, 1, 0],
      [-2, 1, 3],
      [0, -1, 0],
      [0.3, -0.7, -0.2]
    ] as const) {
      const tilted = sectionPlaneThrough([1, -2, 0.5], normal);
      const fromBox = sectionOffsetRangeOfBoxes(tilted, boxes)!;
      const fromCorners = sectionOffsetRange(tilted, corners)!;
      expect(fromBox.min).toBeCloseTo(fromCorners.min, 12);
      expect(fromBox.max).toBeCloseTo(fromCorners.max, 12);
    }
    expect(sectionOffsetRangeOfBoxes(plane, [])).toBeNull();
    // An empty box (as three.js leaves one) adds nothing, as on the axis
    // range, rather than widening the range to infinity.
    const empty = {
      min: [Infinity, Infinity, Infinity],
      max: [-Infinity, -Infinity, -Infinity]
    } as const;
    expect(sectionOffsetRangeOfBoxes(plane, [empty])).toBeNull();
    const xy = sectionPlaneGeometry({ plane: 'XY' });
    expect(sectionOffsetRangeOfBoxes(xy, [empty, ...boxes])).toEqual({
      min: -1,
      max: 9
    });
  });
});

describe('a section cut on a stored basis', () => {
  const datum: SectionPlaneSource = {
    kind: 'reference',
    ref: { type: 'datum', datumFeatureId: 'feat_datum' as FeatureId },
    label: 'Datum plane 1'
  };
  const sketch: SectionPlaneSource = {
    kind: 'sketch',
    sketchId: 'sketch_1' as SketchId,
    label: 'Sketch 1'
  };

  it('cuts on the basis of a reference or sketch source', () => {
    for (const source of [datum, sketch]) {
      const section: SectionViewSettings = {
        plane: 'XY',
        offset: 2,
        source,
        basis: { origin: [1, 2, 3], normal: [0, 3, 4] }
      };
      const geometry = sectionPlaneGeometry(section);
      expect(geometry.origin).toEqual([1, 2, 3]);
      expect(geometry.normal[0]).toBe(0);
      expect(geometry.normal[1]).toBeCloseTo(0.6, 15);
      expect(geometry.normal[2]).toBeCloseTo(0.8, 15);
      expect(sectionBasisGeometry(section)).toEqual(geometry);
      // The viewport clips on it: the cut passes through
      // origin + 2 * normal = (1, 3.2, 4.6) and removes the normal's side.
      const clip = sectionClippingPlane(section);
      expect(clip.distanceToPoint(new THREE.Vector3(1, 3.2, 4.6))).toBeCloseTo(
        0,
        12
      );
      expect(
        clip.distanceToPoint(new THREE.Vector3(1, 3.2 + 0.6, 4.6 + 0.8))
      ).toBeLessThan(0);
      expect(
        sectionClippingPlane({ ...section, flipped: true }).distanceToPoint(
          new THREE.Vector3(1, 3.2 + 0.6, 4.6 + 0.8)
        )
      ).toBeGreaterThan(0);
    }
  });

  it('never lets the caller move the plane it returned', () => {
    const basis = {
      origin: [1, 2, 3] as [number, number, number],
      normal: [0, 0, 2] as [number, number, number]
    };
    const geometry = sectionPlaneGeometry({
      plane: 'XY',
      source: sketch,
      basis
    });
    (geometry.origin as unknown as number[])[0] = 99;
    expect(basis.origin).toEqual([1, 2, 3]);
    expect(
      sectionPlaneGeometry({ plane: 'XY', source: sketch, basis })
    ).toEqual({ origin: [1, 2, 3], normal: [0, 0, 1] });
  });

  it('falls back to the axis on a basis that is not a plane', () => {
    for (const basis of [
      { origin: [0, 0, 0], normal: [0, 0, 0] },
      { origin: [0, 0, 0], normal: [1e-13, 0, 0] },
      { origin: [0, 0, 0], normal: [NaN, 0, 1] },
      { origin: [0, 0, 0], normal: [Infinity, 0, 0] },
      { origin: [NaN, 0, 0], normal: [0, 0, 1] },
      { origin: [0, Infinity, 0], normal: [0, 0, 1] }
    ] as const) {
      const section: SectionViewSettings = {
        plane: 'YZ',
        offset: 3,
        source: datum,
        basis
      };
      expect(sectionBasisGeometry(section)).toBeNull();
      expect(sectionPlaneGeometry(section)).toEqual({
        origin: [0, 0, 0],
        normal: [1, 0, 0]
      });
    }
    // No basis at all: the axis too.
    expect(
      sectionPlaneGeometry({ plane: 'XZ', source: sketch }).normal
    ).toEqual([0, 1, 0]);
  });

  it('falls back to the axis on finite numbers that cut at infinity', () => {
    const max = Number.MAX_VALUE;
    // The origin's own constant overflows: normal . origin = sqrt(2) * max.
    const overflowing: SectionViewSettings = {
      plane: 'XY',
      offset: 0,
      source: datum,
      basis: { origin: [max, max, 0], normal: [1, 1, 0] }
    };
    // Each number is finite, and so is the plane, but the cut at this
    // offset is not: origin + offset * normal = (0, 0, Infinity).
    const farOffset: SectionViewSettings = {
      plane: 'XY',
      offset: max,
      source: sketch,
      basis: { origin: [0, 0, max], normal: [0, 0, 1] }
    };
    for (const section of [overflowing, farOffset]) {
      expect(sectionBasisGeometry(section)).toBeNull();
      expect(sectionPlaneGeometry(section)).toEqual({
        origin: [0, 0, 0],
        normal: [0, 0, 1]
      });
      const clip = sectionClippingPlane(section);
      expect(Number.isFinite(clip.constant)).toBe(true);
      expect(
        [clip.normal.x, clip.normal.y, clip.normal.z].every(Number.isFinite)
      ).toBe(true);
    }
    // The far one is a plane; only its cut at that offset is not.
    expect(sectionBasisGeometry({ ...farOffset, offset: 0 })?.origin).toEqual([
      0,
      0,
      max
    ]);
    const plane = sectionPlaneThrough([0, 0, max], [0, 0, 1]);
    expect(isFiniteSectionPlane(plane)).toBe(true);
    expect(isFiniteSectionPlane(plane, -max)).toBe(true);
    expect(isFiniteSectionPlane(plane, max)).toBe(false);
  });

  it.each(['XY', 'XZ', 'YZ'] as const)(
    'keeps the %s cut bit-identical with an axis source or a stray basis',
    (plane) => {
      for (const extra of [
        { source: { kind: 'axis', plane } as const },
        // A basis without a face, datum or sketch to have resolved it.
        { basis: { origin: [5, 5, 5], normal: [1, 1, 1] } as const },
        {
          source: { kind: 'axis', plane } as const,
          basis: { origin: [5, 5, 5], normal: [1, 1, 1] } as const
        }
      ]) {
        for (const offset of [0, -0, 1, -2.5]) {
          const expected = sectionClippingPlane({ plane, offset });
          const actual = sectionClippingPlane({ plane, offset, ...extra });
          for (const axis of ['x', 'y', 'z'] as const) {
            expect(Object.is(actual.normal[axis], expected.normal[axis])).toBe(
              true
            );
          }
          expect(Object.is(actual.constant, expected.constant)).toBe(true);
        }
      }
    }
  );

  it('names the axis nearest a normal', () => {
    expect(nearestSectionAxis([0, 0, 1])).toBe('XY');
    expect(nearestSectionAxis([0, 0, -1])).toBe('XY');
    expect(nearestSectionAxis([0, -0.8, 0.6])).toBe('XZ');
    expect(nearestSectionAxis([0.9, 0.3, -0.3])).toBe('YZ');
    expect(nearestSectionAxis([1, 1, 1])).toBe('XY');
    expect(nearestSectionAxis([1, 1, 0])).toBe('XZ');
    expect(nearestSectionAxis([NaN, 0, 0.1])).toBe('XY');
  });
});
