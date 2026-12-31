import { describe, expect, it } from 'vitest';
import type { Vector3 } from '@openzcad/shared';
import {
  defaultPatternSpacing,
  type PatternBox,
  type PatternSpacingInput
} from './patternSpacing';

const X: Vector3 = { x: 1, y: 0, z: 0 };
const Y: Vector3 = { x: 0, y: 1, z: 0 };

function box(x: number, y = x, z = x, at: Vector3 = { x: 0, y: 0, z: 0 }) {
  return { min: at, max: { x: at.x + x, y: at.y + y, z: at.z + z } };
}

function spacing(
  boxes: PatternBox | PatternBox[],
  input: Partial<PatternSpacingInput> = {}
) {
  return defaultPatternSpacing({
    boxes: Array.isArray(boxes) ? boxes : [boxes],
    direction: X,
    units: 'mm',
    ...input
  });
}

describe('defaultPatternSpacing', () => {
  it('keeps 20 mm for a body it clears', () => {
    expect(spacing(box(0.2))).toBe(20);
    expect(spacing(box(10))).toBe(20);
    expect(spacing(box(16))).toBe(20);
  });

  it('clears a wider body by a quarter of its size, to the next 5 mm', () => {
    expect(spacing(box(17))).toBe(25);
    expect(spacing(box(30))).toBe(40);
    expect(spacing(box(100))).toBe(125);
    expect(spacing(box(1234.5))).toBe(1545);
    expect(spacing(box(25_000))).toBe(31_250);
  });

  it('measures along the direction, either way', () => {
    const bar = box(100, 10, 10);
    expect(spacing(bar)).toBe(125);
    expect(spacing(bar, { direction: Y })).toBe(20);
    expect(spacing(bar, { direction: { x: -4, y: 0, z: 0 } })).toBe(125);
  });

  it('measures the box across an oblique direction', () => {
    // (100 + 20) / √2 = 84.85, and a quarter: 106.07.
    const plate = box(100, 20, 5);
    expect(spacing(plate, { direction: { x: 1, y: 1, z: 0 } })).toBe(110);
  });

  it('keeps the copies of any box apart, whichever way they run', () => {
    const sizes = [
      [30, 30, 30],
      [100, 10, 1],
      [3, 80, 250]
    ] as const;
    for (const [x, y, z] of sizes) {
      for (const [dx, dy, dz] of [
        [1, 0, 0],
        [1, 1, 0],
        [1, 1, 1],
        [0.02, 1, 0],
        [-3, 0.5, 2]
      ] as const) {
        const step =
          spacing(box(x, y, z), { direction: { x: dx, y: dy, z: dz } })! /
          Math.hypot(dx, dy, dz);
        // Two boxes are apart when some axis alone separates them.
        const clear = [
          [Math.abs(dx) * step, x],
          [Math.abs(dy) * step, y],
          [Math.abs(dz) * step, z]
        ].some(([moved, size]) => moved! > size!);
        expect(clear, `${x}×${y}×${z} along ${dx},${dy},${dz}`).toBe(true);
      }
    }
  });

  it('measures several bodies as one', () => {
    expect(spacing([box(10), box(10, 10, 10, { x: 30, y: 0, z: 0 })])).toBe(50);
  });

  it('takes no single-precision mesh noise for a larger size', () => {
    expect(spacing(box(Math.fround(16.000001)))).toBe(20);
    expect(spacing(box(Math.fround(20.000002)))).toBe(25);
  });

  it('is tidy in the unit the project is shown in', () => {
    const inch = (size: number) =>
      spacing(box(size), { units: 'inch', shown: 'inch' });
    // 20 mm, up to a quarter inch.
    expect(inch(0.5)).toBe(1);
    expect(inch(1)).toBe(1.25);
    expect(inch(3.1)).toBe(4);
    // Stored in millimetres, shown in inches: 1.5 in.
    expect(spacing(box(30), { shown: 'inch' })).toBe(38.1);
    expect(spacing(box(5), { shown: 'inch' })).toBe(25.4);
    // Stored in inches, shown in millimetres: 40 mm.
    expect(
      spacing(box(30 / 25.4), { units: 'inch', shown: 'mm' })! * 25.4
    ).toBeCloseTo(40, 9);
    expect(spacing(box(3), { units: 'cm' })).toBe(4);
    expect(spacing(box(0.036), { units: 'm' })).toBe(0.045);
  });

  it('says nothing where nothing is measured', () => {
    expect(spacing([])).toBeNull();
    expect(
      spacing({
        min: { x: Infinity, y: Infinity, z: Infinity },
        max: { x: -Infinity, y: -Infinity, z: -Infinity }
      })
    ).toBeNull();
    expect(
      spacing({ min: { x: NaN, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } })
    ).toBeNull();
    expect(spacing(box(30), { direction: { x: 0, y: 0, z: 0 } })).toBeNull();
  });

  describe('a feature on a part', () => {
    const hole = (size: number, x: number) =>
      box(size, size, 10, { x: x - size / 2, y: 10, z: 0 });

    it('is measured by its own size, never the part', () => {
      const plate = box(300, 60, 10);
      expect(spacing(hole(6, 50), { part: plate })).toBe(20);
      expect(spacing(hole(30, 50), { part: plate })).toBe(40);
    });

    it('comes closer to keep the copies on the part', () => {
      // 27 mm from the hole's edge to the plate's, a gap kept: 12.75 each.
      expect(spacing(hole(6, 30), { part: box(60, 60, 10) })).toBe(10);
      // Towards the other edge the room is on the other side.
      expect(
        spacing(hole(6, 50), {
          part: box(60, 60, 10),
          direction: { x: -1, y: 0, z: 0 }
        })
      ).toBe(20);
      // A 2 mm rib in the middle of a 20 mm deep bracket: whole millimetres.
      expect(
        spacing(box(2, 20, 20, { x: 9, y: 0, z: 0 }), { part: box(20) })
      ).toBe(4);
    });

    it('fits as many copies as the pattern has, never wider for more', () => {
      const part = box(60, 60, 10);
      const by = (count: number) => spacing(hole(6, 30), { part, count });
      expect([1, 2, 3, 4].map(by)).toEqual([20, 20, 10, 8]);
      // Five have no room 7.5 mm apart, and stay as close as four.
      expect([5, 6, 100].map(by)).toEqual([8, 8, 8]);
    });

    it('keeps the copies apart where the part has no room for them', () => {
      expect(spacing(hole(30, 20), { part: box(40, 60, 10) })).toBe(38);
      expect(spacing(hole(6, 57), { part: box(60, 60, 10) })).toBe(8);
    });

    it('takes a step mesh noise puts a hair under the size', () => {
      const at = (round: (value: number) => number) =>
        spacing(
          {
            min: { x: round(9.2), y: 0, z: 0 },
            max: { x: round(17.2), y: 8, z: 10 }
          },
          { part: box(40, 40, 10) }
        );
      expect(at((value) => value)).toBe(10);
      expect(at(Math.fround)).toBe(10);
    });

    it('never spreads the copies as the count grows, nor lets them touch', () => {
      for (const [units, shown, scale] of [
        ['mm', 'mm', 1],
        ['mm', 'inch', 1],
        ['cm', 'cm', 0.1],
        ['inch', 'inch', 1 / 25.4],
        ['m', 'm', 1e-3]
      ] as const) {
        for (const size of [
          0.0005, 0.3, 2, 4.804, 6, 8, 8.002, 16, 20.0035, 31.7
        ]) {
          for (const from of [0, 9.2, 10, 38]) {
            for (const width of [18.205, 40, 41, 60, 133.3, 900]) {
              const at = `${size} from ${from} on ${width} mm, ${units}/${shown}`;
              let last = Infinity;
              for (let count = 1; count <= 30; count += 1) {
                const step = spacing(
                  box(size * scale, scale, scale, {
                    x: from * scale,
                    y: 0,
                    z: 0
                  }),
                  { units, shown, count, part: box(width * scale) }
                )!;
                if (step > last)
                  expect.fail(`${at}: ${count} spread to ${step}`);
                if (step <= size * scale) expect.fail(`${at}: ${count} touch`);
                last = step;
              }
            }
          }
        }
      }
    });

    it('counts one boundary one way in decimal centimetres', () => {
      const on = (count: number) =>
        spacing(box(0.4804, 0.4, 1), {
          units: 'cm',
          count,
          part: box(1.8205, 4, 1)
        });
      expect([3, 4, 5].map(on)).toEqual([0.6, 0.6, 0.6]);
    });

    it('counts one boundary one way for the coarse step and the fine', () => {
      const from = Math.fround(0.027249998);
      const on = (count: number) =>
        spacing(
          { min: { x: from, y: 0, z: 0 }, max: { x: 20.03125, y: 9, z: 9 } },
          { count, part: box(80, 40, 10) }
        )!;
      expect(on(4)).toBeLessThanOrEqual(on(3));
    });

    it('starts a feature of no known size 20 mm apart, in any unit', () => {
      const point = (at: number) => box(0, 0, 0, { x: at, y: at, z: at });
      const part = box(0.04, 0.3, 0.1);
      for (const count of [2, 3, 4, 10]) {
        expect(spacing(point(0.038), { part, units: 'm', count })).toBe(0.02);
      }
    });

    it('reads the room along an oblique direction', () => {
      // 24 mm of y left, at 45°: 33.9 along it, less the gap, over two.
      const part = box(200, 40, 10);
      const corner = box(6, 6, 10, { x: 10, y: 10, z: 0 });
      expect(spacing(corner, { part, direction: { x: 1, y: 1, z: 0 } })).toBe(
        15
      );
    });
  });
});
