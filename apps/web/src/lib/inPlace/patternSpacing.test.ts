import { describe, expect, it } from 'vitest';
import type { Vector3 } from '@openzcad/shared';
import {
  defaultPatternSpacing,
  type PatternBox,
  type PatternRun,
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
    along: X,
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
    expect(spacing(bar, { along: Y })).toBe(20);
    expect(spacing(bar, { along: { x: -4, y: 0, z: 0 } })).toBe(125);
  });

  it('measures the box across an oblique direction', () => {
    // (100 + 20) / √2 = 84.85, and a quarter: 106.07.
    const plate = box(100, 20, 5);
    expect(spacing(plate, { along: { x: 1, y: 1, z: 0 } })).toBe(110);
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
          spacing(box(x, y, z), { along: { x: dx, y: dy, z: dz } }) /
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
      spacing(box(30 / 25.4), { units: 'inch', shown: 'mm' }) * 25.4
    ).toBeCloseTo(40, 9);
    expect(spacing(box(3), { units: 'cm' })).toBe(4);
    expect(spacing(box(0.036), { units: 'm' })).toBe(0.045);
  });

  it('starts as a small body does where nothing is measured, in any unit', () => {
    expect(spacing([])).toBe(20);
    expect(spacing([], { along: null })).toBe(20);
    expect(spacing(box(30), { along: null })).toBe(20);
    expect(spacing([], { units: 'cm' })).toBe(2);
    expect(spacing([], { units: 'm' })).toBe(0.02);
    // 20 mm is 0.79 in.
    expect(spacing([], { units: 'inch' })).toBe(1);
    // Stored in millimetres, shown in inches, and the other way about.
    expect(spacing([], { shown: 'inch' })).toBe(25.4);
    expect(spacing([], { units: 'inch', shown: 'mm' }) * 25.4).toBeCloseTo(
      20,
      9
    );
    for (const unmeasured of [
      {
        min: { x: Infinity, y: Infinity, z: Infinity },
        max: { x: -Infinity, y: -Infinity, z: -Infinity }
      },
      { min: { x: NaN, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }
    ]) {
      expect(spacing(unmeasured)).toBe(20);
    }
    expect(spacing(box(30), { along: { x: 0, y: 0, z: 0 } })).toBe(20);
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
          along: { x: -1, y: 0, z: 0 }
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
                );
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
        );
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
      expect(spacing(corner, { part, along: { x: 1, y: 1, z: 0 } })).toBe(15);
    });
  });

  describe('along a path', () => {
    const moved = (by: Vector3) => (point: Vector3) => ({
      x: point.x + by.x,
      y: point.y + by.y,
      z: point.z + by.z
    });
    const straight = (length: number): PatternRun => ({
      length,
      closed: false,
      at: (distance) => moved({ x: distance, y: 0, z: 0 })
    });
    /** Counter-clockwise from +x, `degrees` round. */
    const round = (radius: number, degrees: number): PatternRun => ({
      length: (radius * degrees * Math.PI) / 180,
      closed: degrees === 360,
      at: (distance) =>
        moved({
          x: radius * (Math.cos(distance / radius) - 1),
          y: radius * Math.sin(distance / radius),
          z: 0
        })
    });
    const along = (
      run: PatternRun,
      size = 10,
      input: Partial<PatternSpacingInput> = {}
    ) => spacing(box(size), { along: run, ...input });

    it('shares an open path out, from its start to its end', () => {
      expect(along(straight(120))).toBe(60);
      expect(along(straight(45))).toBe(22);
      expect(along(straight(500), 6)).toBe(250);
      const by = (count: number) => along(straight(120), 10, { count });
      expect([1, 2, 3, 4, 5].map(by)).toEqual([120, 120, 60, 40, 30]);
    });

    it('leaves the last gap of a closed one for the way back', () => {
      // 100π round.
      const by = (count: number) => along(round(50, 360), 10, { count });
      expect([2, 3, 4, 6].map(by)).toEqual([157, 104, 78, 52]);
    });

    it('keeps the last copy off the original where the ends nearly meet', () => {
      // A C, 296.7 long with 17.6 between its ends: 148 apart, the third
      // copy of a 20 mm body would stand in the first.
      const step = along(round(50, 340), 20);
      expect(step).toBeLessThan(148);
      const last = round(50, 340).at(step * 2)({ x: 0, y: 0, z: 0 });
      expect(Math.max(Math.abs(last.x), Math.abs(last.y))).toBeGreaterThan(20);
    });

    it('takes a finer step on a short path', () => {
      expect(along(straight(9.9), 1)).toBe(4.9);
      expect(along(straight(1), 0.1)).toBe(0.5);
      expect(along(straight(60), 0.1, { count: 100 })).toBe(0.6);
      expect(along(straight(0.002), 1e-4)).toBe(0.001);
    });

    it('stays on a path too short to keep the copies apart', () => {
      expect(along(straight(40), 30)).toBe(20);
      expect(along(straight(120), 30, { count: 10 })).toBe(13);
    });

    it('gives up the gap, then a tidy number, before it lets copies meet', () => {
      // 10.95 mm each: no room for the gap, and 10 mm is inside the body.
      expect(along(straight(21.9), 10.5)).toBe(10.9);
      expect(along(straight(20.02), 10)).toBe(10.01);
      expect(along(straight(301), 150.2)).toBe(150.5);
      // A gap that fits between whole millimetres is kept.
      expect(along(straight(25.2), 10)).toBe(12.6);
    });

    it('is not clear along a side thinner than the mesh noise allowed for', () => {
      // Up one side of a slot 2 mm wide and back down the other.
      const slot: PatternRun = {
        length: 102,
        closed: false,
        at: (distance) =>
          moved({
            x: distance < 50 ? distance : Math.min(50, 102 - distance),
            y: Math.min(Math.max(distance - 50, 0), 2),
            z: 0
          })
      };
      expect(spacing(box(10, 10, 0.003), { along: slot })).toBe(44);
      expect(spacing(box(10, 10, 10), { along: slot })).toBe(44);
    });

    /** Out along +x, across a slot and back, moved and never turned. */
    const slot = (out: number, across: number, back: number): PatternRun => ({
      length: out + across + back,
      closed: false,
      at: (distance) =>
        moved({
          x: Math.min(distance, out) - Math.max(distance - out - across, 0),
          y: Math.min(Math.max(distance - out, 0), across),
          z: 0
        })
    });

    it('finds the few spacings that do where nearly none does', () => {
      // Only from 25.05 to 25.15 mm does the last of three stand on the way
      // out, clear of the second: further on, it is back on the first.
      const narrow = slot(50.2, 2, 49.8);
      expect(along(narrow, 25.05)).toBe(25.1);
      expect(spacing(box(25.05, 25.05, 0.5), { along: narrow })).toBe(25.1);
      expect(
        along(slot(50.2 / 25.4, 0.1, 1.96), 25.05 / 25.4, { units: 'inch' })
      ).toBe(0.9875);
      expect(along(narrow, 25.05, { shown: 'inch' })).toBe(25.0825);
      // On longer paths, and for more copies, they are narrower still.
      expect(along(slot(5002, 2, 4998), 2500.5)).toBe(2501);
      expect(along(slot(300.1, 2, 299), 100, { count: 4 })).toBe(100.01);
    });

    it('places a bounded number of copies, however long the path is', () => {
      let placed = 0;
      const counted = (run: PatternRun): PatternRun => ({
        ...run,
        at: (distance) => {
          placed += 1;
          return run.at(distance);
        }
      });
      const cost = (
        run: PatternRun,
        boxes: PatternBox,
        part: PatternBox | null = null
      ) => {
        placed = 0;
        const step = spacing(boxes, { along: counted(run), part, count: 100 });
        return { step, placed };
      };
      // A 1 mm feature on a 100 mm part, along 990 m.
      const far = cost(straight(990_000), box(1), box(100));
      expect(far.step).toBe(1.3);
      expect(far.placed).toBeLessThan(1000);
      // Round and round one circle, where every copy comes to meet another.
      for (const turns of [3, 40, 1000]) {
        for (const size of [0.5, 5, 60]) {
          const { step, placed } = cost(round(50, 360 * turns + 1), box(size));
          expect(step).toBeGreaterThan(0);
          expect(placed, `${size} round ${turns} times`).toBeLessThan(5100);
        }
      }
    });

    it('is tidy in the unit the project is shown in', () => {
      // 4.72 in of path: 2.36 each, down to an eighth.
      expect(along(straight(120), 10, { shown: 'inch' })).toBe(57.15);
      expect(along(straight(5), 0.5, { units: 'inch' })).toBe(2.5);
      expect(along(straight(0.12), 0.01, { units: 'm' })).toBe(0.06);
      expect(along(straight(0.3), 0.05, { units: 'inch' })).toBe(0.15);
    });

    it('shares the path out for a body that is not measured', () => {
      expect(spacing([], { along: straight(120) })).toBe(60);
    });

    it('keeps a repeated feature on its part where the part has the room', () => {
      // The path runs on past a plate 40 mm from the hole.
      const at = { x: 57, y: 27, z: 0 };
      const hole = box(6, 6, 10, at);
      const part = box(100, 60, 10);
      const by = (count: number, plate = part) =>
        spacing(hole, { along: straight(200), part: plate, count });
      expect([2, 3, 4].map((count) => by(count))).toEqual([37, 18, 12]);
      // No room for six clear of each other: as close as they stay so.
      expect([6, 7].map((count) => by(count))).toEqual([8, 8]);
    });

    it('always fits on the path, and never spreads as the count grows', () => {
      for (const [units, shown, scale] of [
        ['mm', 'mm', 1],
        ['mm', 'inch', 1],
        ['cm', 'cm', 0.1],
        ['inch', 'inch', 1 / 25.4],
        ['m', 'm', 1e-3]
      ] as const) {
        for (const length of [0.7, 9.999, 45, 120, 333.3]) {
          for (const size of [0.2, 6]) {
            for (const part of [null, box(60 * scale)]) {
              const run = straight(length * scale);
              let last = Infinity;
              for (const count of [2, 3, 4, 5, 9, 12, 25, 26, 40]) {
                const at = `${size} on ${length} mm, ${count}, ${units}/${shown}`;
                const step = along(run, size * scale, {
                  units,
                  shown,
                  count,
                  part
                });
                if (!(step > 0)) expect.fail(`${at}: ${step}`);
                if (step * (count - 1) > run.length * (1 + 1e-9))
                  expect.fail(`${at}: ${step} runs off`);
                if (step > last) expect.fail(`${at}: spread to ${step}`);
                last = step;
              }
            }
          }
        }
      }
    });
  });
});
