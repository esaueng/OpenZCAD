import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RemusKernel, loadRemusTranslators } from './remus-runtime';
import { exactBooleanOutcome, exactCut } from './exact-boolean-refusal';
import { establishedBooleanCause } from './exact-boolean-cause';
import {
  COINCIDENT_CURVED_FACES_REASON,
  CREATES_SEALED_CAVITY_REASON,
  FREEFORM_FACE_CROSSED_REASON,
  kernelRefusalOf
} from './kernel-refusal';
import {
  cutGainedMaterialWitness,
  cutRemovalAccountsForOverlap,
  cutResultWithinTargetBox
} from './result-acceptance';

/**
 * Issues #2333, #2075, #2161 and #2175 on the real kernel: exact Subtracts
 * of valid geometry that the pinned kernel (Remus 2026.1.173) refuses.
 *
 * The rule under test: such a boolean builds the correct body, or refuses
 * for a cause it can stand behind. It never refuses with advice about an
 * input that plays no part, and it never returns a wrong body.
 *
 * Every case states the pinned kernel's outcome exactly, as
 * `sealed-cavity-refusal.test.ts` does, so a kernel update that starts
 * building one fails here instead of passing unnoticed. Each refusing case
 * carries the body it should build, from closed forms, and `settle` checks
 * that body in full the moment the case is flipped to `builds`.
 */

const DEFLECTION = 0.0005;

function translation(x: number, y: number, z: number): Float64Array {
  return Float64Array.of(1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1);
}

/** Local +z turned onto world +x, then moved to (`x`, `y`, `z`). */
function alongX(x: number, y: number, z: number): Float64Array {
  return Float64Array.of(0, 0, 1, x, 0, 1, 0, y, -1, 0, 0, z, 0, 0, 0, 1);
}

/** A turn of `degrees` about z, then a move to (`x`, `y`, `z`). */
function aboutZ(degrees: number, x: number, y: number, z: number) {
  const c = Math.cos((degrees * Math.PI) / 180);
  const s = Math.sin((degrees * Math.PI) / 180);
  return Float64Array.of(c, -s, 0, x, s, c, 0, y, 0, 0, 1, z, 0, 0, 0, 1);
}

interface Expected {
  volume: number;
  /** Face count of each shell, outer first. */
  shells: number[];
  bounds: number[];
}

/**
 * The outcome of a subtraction that either builds `expected` or refuses for
 * `reason` (undefined: with no established cause), checked in full either
 * way. Returns which one happened.
 */
function settle(
  kernel: RemusKernel,
  run: () => number,
  expected: Expected,
  reason: string | undefined
): 'builds' | 'refuses' {
  let solid: number;
  try {
    solid = run();
  } catch (error) {
    const refusal = kernelRefusalOf(error);
    expect(refusal, String(error)).not.toBeNull();
    expect(refusal!.category).toBe('quality_refused');
    expect(refusal!.kernelCode).toBe('exact_only_unattainable');
    expect(refusal!.kernelReason).toBe(reason);
    return 'refuses';
  }
  expect(kernel.validateSolid(solid)).toBe(0);
  expect(kernel.volume(solid, DEFLECTION)).toBeCloseTo(expected.volume, 3);
  expect(
    Array.from(
      kernel.getSolidShells(solid),
      (shell) => kernel.getShellFaces(shell).length
    )
  ).toEqual(expected.shells);
  Array.from(kernel.boundingBox(solid)).forEach((value, index) =>
    expect(value).toBeCloseTo(expected.bounds[index]!, 6)
  );
  return 'builds';
}

/** Composite Simpson over [`from`, `to`]; `steps` is even. */
function integrate(
  f: (x: number) => number,
  from: number,
  to: number,
  steps = 2_000
): number {
  const h = (to - from) / steps;
  let sum = f(from) + f(to);
  for (let index = 1; index < steps; index += 1) {
    sum += f(from + index * h) * (index % 2 === 1 ? 4 : 2);
  }
  return (sum * h) / 3;
}

describe('exact Subtracts of valid geometry the pinned kernel refuses', () => {
  let kernel: RemusKernel;
  const box = (dx: number, dy: number, dz: number, x = 0, y = 0, z = 0) =>
    kernel.copyAndTransformSolid(
      kernel.makeBox(dx, dy, dz),
      translation(x, y, z)
    );
  const cylinder = (r: number, h: number, x: number, y: number, z: number) =>
    kernel.copyAndTransformSolid(
      kernel.makeCylinder(r, h),
      translation(x, y, z)
    );
  const volume = (solid: number) => kernel.volume(solid, DEFLECTION);
  const shells = (solid: number) =>
    Array.from(
      kernel.getSolidShells(solid),
      (shell) => kernel.getShellFaces(shell).length
    );

  beforeAll(async () => {
    await loadRemusTranslators();
  });
  beforeEach(() => {
    kernel = new RemusKernel();
  });
  afterEach(() => {
    kernel.free();
  });

  describe('#2333: a tool wholly inside its target', () => {
    const torus = (minor: number, major = 20) =>
      kernel.makeTorus(major, minor, 32);
    const TORUS = (minor: number) => 2 * Math.PI ** 2 * 20 * minor ** 2;

    it('refuses the coaxial torus by naming the cavity it would leave', () => {
      expect(
        settle(
          kernel,
          () => exactCut(kernel, torus(3), torus(1.8)),
          {
            volume: TORUS(3) - TORUS(1.8),
            shells: [1, 1],
            bounds: [-23, -23, -3, 23, 23, 3]
          },
          CREATES_SEALED_CAVITY_REASON
        )
      ).toBe('refuses');
    }, 60_000);

    it('says so in the sentence, and offers no move', () => {
      const outcome = exactBooleanOutcome(kernel, 'cut', torus(3), torus(1.8), [
        'Outer',
        'Inner'
      ]);
      // The typed outcome is the kernel's own answer, with no diagnosis.
      expect(outcome.status).toBe('refused');
      let message = '';
      try {
        exactCut(kernel, torus(3), torus(1.8), ['Outer', 'Inner']);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message.split('\n')[0]).toBe(
        'Subtract refused: "Outer" and "Inner" could not be cut exactly because the tool lies entirely inside the body, so the cut would leave a sealed internal cavity. The exact modeling engine cannot build this enclosed void yet.'
      );
      expect(message).not.toMatch(/reposition/i);
    }, 60_000);

    it('refuses a sphere inside a sphere the same way', () => {
      expect(
        settle(
          kernel,
          () =>
            exactCut(
              kernel,
              kernel.makeSphere(10, 32),
              kernel.makeSphere(5, 32)
            ),
          {
            volume: (4 / 3) * Math.PI * (10 ** 3 - 5 ** 3),
            shells: [2, 2],
            bounds: [-10, -10, -10, 10, 10, 10]
          },
          CREATES_SEALED_CAVITY_REASON
        )
      ).toBe('refuses');
    }, 60_000);

    it('builds the same torus cavity in a box, as one solid with an inner shell', () => {
      const hollow = exactCut(
        kernel,
        box(60, 60, 10, -30, -30, -5),
        torus(1.8)
      );
      expect(kernel.validateSolid(hollow)).toBe(0);
      expect(shells(hollow)).toEqual([6, 1]);
      expect(volume(hollow)).toBeCloseTo(60 * 60 * 10 - TORUS(1.8), 3);
    }, 60_000);

    it('does not name a cavity for a tool that reaches the wall or crosses it', () => {
      // Internally tangent along the outer equator: 21.2 + 1.8 = 20 + 3.
      expect(
        establishedBooleanCause(kernel, 'cut', torus(3), torus(1.8, 21.2))
      ).not.toBe(CREATES_SEALED_CAVITY_REASON);
      // A cylinder through the tube breaks out on both sides.
      expect(
        establishedBooleanCause(
          kernel,
          'cut',
          torus(3),
          cylinder(1, 20, 20, 0, -10)
        )
      ).toBeNull();
      // Contained the other way round: the target is inside the tool.
      expect(
        establishedBooleanCause(kernel, 'cut', torus(1.8), torus(3))
      ).toBeNull();
      // A cavity is a Subtract's result only.
      expect(
        establishedBooleanCause(kernel, 'intersect', torus(3), torus(1.8))
      ).toBeNull();
      expect(
        establishedBooleanCause(kernel, 'fuse', torus(3), torus(1.8))
      ).toBeNull();
    }, 60_000);

    it('leaves the document kernel as it found it', () => {
      const outer = torus(3);
      const inner = torus(1.8);
      const before = kernel.serializeSolids(Uint32Array.of(outer, inner));
      expect(establishedBooleanCause(kernel, 'cut', outer, inner)).toBe(
        CREATES_SEALED_CAVITY_REASON
      );
      expect(
        Array.from(kernel.serializeSolids(Uint32Array.of(outer, inner)))
      ).toEqual(Array.from(before));
    }, 60_000);
  });

  describe('#2161: a cutter on a cylindrical face of the same radius', () => {
    /** A 20 × 20 × 8 block with an R5 boss centred on its x = 20 face. */
    const lug = () =>
      exactCut(
        kernel,
        // Fused through the typed outcome so the fixture itself is checked.
        (() => {
          const fused = exactBooleanOutcome(
            kernel,
            'fuse',
            box(20, 20, 8),
            cylinder(5, 8, 20, 10, 0)
          );
          if (fused.status !== 'ok') throw fused.refusal;
          return fused.solid;
        })(),
        // A cut that takes nothing: far from the lug.
        box(1, 1, 1, 500, 500, 500)
      );
    const LUG = 20 * 20 * 8 + (Math.PI * 25 * 8) / 2;
    const NOTCHED = 20 * 20 * 8 - (Math.PI * 25 * 8) / 2;

    it('builds the lug', () => {
      const solid = lug();
      expect(kernel.validateSolid(solid)).toBe(0);
      expect(volume(solid)).toBeCloseTo(LUG, 3);
    }, 60_000);

    it('refuses the coincident cutter by naming the coincident faces', () => {
      for (const [height, z] of [
        [10, -1],
        [8, 0]
      ] as const) {
        expect(
          settle(
            kernel,
            () => exactCut(kernel, lug(), cylinder(5, height, 20, 10, z)),
            { volume: NOTCHED, shells: [7], bounds: [0, 0, 0, 20, 20, 8] },
            COINCIDENT_CURVED_FACES_REASON
          )
        ).toBe('refuses');
      }
    }, 60_000);

    it('says so in the sentence, and promises no move', () => {
      let message = '';
      try {
        exactCut(kernel, lug(), cylinder(5, 10, 20, 10, -1), ['Lug', 'Cutter']);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message.split('\n')[0]).toBe(
        'Subtract refused: "Lug" and "Cutter" could not be cut exactly because a cylindrical face of one lies exactly on a cylindrical face of the other. The exact modeling engine cannot work along faces that coincide. A different radius or position sometimes clears it.'
      );
    }, 60_000);

    it('builds at a smaller radius and 1 mm off axis, the moves it names', () => {
      // R4.9: a bore inside the boss and the block, clear of both walls.
      const smaller = exactCut(kernel, lug(), cylinder(4.9, 10, 20, 10, -1));
      expect(kernel.validateSolid(smaller)).toBe(0);
      expect(volume(smaller)).toBeCloseTo(LUG - Math.PI * 4.9 ** 2 * 8, 3);
      // 1 mm along x: the faces cross.
      const moved = exactCut(kernel, lug(), cylinder(5, 10, 21, 10, -1));
      expect(kernel.validateSolid(moved)).toBe(0);
      expect(volume(moved)).toBeLessThan(LUG);
      expect(volume(moved)).toBeGreaterThan(NOTCHED);
    }, 60_000);

    it('still refuses 1 µm larger, which is why no move is promised', () => {
      // Not coincident, so no cause is named; the kernel refuses it all the
      // same. The expected body has the boss removed whole.
      const r = 5.001;
      expect(
        settle(
          kernel,
          () => exactCut(kernel, lug(), cylinder(r, 10, 20, 10, -1)),
          {
            volume: 20 * 20 * 8 - (Math.PI * r * r * 8) / 2,
            shells: [7],
            bounds: [0, 0, 0, 20, 20, 8]
          },
          undefined
        )
      ).toBe('refuses');
    }, 60_000);

    it('does not name coincidence for faces on one cylinder that share no area', () => {
      // The same R5 surface, end to end along the axis: the caps touch.
      expect(
        establishedBooleanCause(
          kernel,
          'cut',
          cylinder(5, 10, 0, 0, 0),
          cylinder(5, 10, 0, 0, 10)
        )
      ).toBeNull();
      // Coaxial, 1 µm apart in radius.
      expect(
        establishedBooleanCause(
          kernel,
          'cut',
          lug(),
          cylinder(5.001, 10, 20, 10, -1)
        )
      ).toBeNull();
      // Same radius, axes 1 mm apart.
      expect(
        establishedBooleanCause(
          kernel,
          'cut',
          lug(),
          cylinder(5, 10, 21, 10, -1)
        )
      ).toBeNull();
    }, 60_000);

    it("reads coincidence at the faces' own size, not the model's", () => {
      // The same lug on a blank 1,000 mm long: 1 nm off the R5 boss is a
      // different radius however large the part around it.
      const long = () => {
        const fused = exactBooleanOutcome(
          kernel,
          'fuse',
          box(20, 1_000, 8),
          cylinder(5, 8, 20, 10, 0)
        );
        if (fused.status !== 'ok') throw fused.refusal;
        return fused.solid;
      };
      expect(
        establishedBooleanCause(
          kernel,
          'cut',
          long(),
          cylinder(5.000001, 10, 20, 10, -1)
        )
      ).toBeNull();
      // The coincident cutter on the same blank still names it.
      expect(
        establishedBooleanCause(
          kernel,
          'cut',
          long(),
          cylinder(5, 10, 20, 10, -1)
        )
      ).toBe(COINCIDENT_CURVED_FACES_REASON);
    }, 60_000);
  });

  describe('#2175: a bore breaking out through an extruded spline wall', () => {
    /**
     * The issue's plate: three straight sides and a clamped cubic B-spline
     * over [(80,30), (60,`y1`), (24,45), (10,62), (0,32)], extruded 8.
     */
    const CONTROL = (y1: number): [number, number][] => [
      [80, 30],
      [60, y1],
      [24, 45],
      [10, 62],
      [0, 32]
    ];
    const KNOTS = [0, 0, 0, 0, 0.5, 1, 1, 1, 1];
    const plate = (y1: number) => {
      const control = CONTROL(y1);
      const edges = [
        kernel.makeLineEdge(0, 0, 0, 80, 0, 0),
        kernel.makeLineEdge(80, 0, 0, 80, 30, 0),
        kernel.makeNurbsEdge(
          80,
          30,
          0,
          0,
          32,
          0,
          3,
          Float64Array.from(KNOTS),
          Float64Array.from(control.flatMap(([x, y]) => [x, y, 0])),
          Float64Array.from(control.map(() => 1))
        ),
        kernel.makeLineEdge(0, 32, 0, 0, 0, 0)
      ];
      const face = kernel.makePlanarFaceFromWire(
        kernel.makeWire(Uint32Array.from(edges), true)
      );
      return kernel.extrude(face, 0, 0, 1, 8);
    };
    const bore = () => cylinder(6, 9, 60, 24, -1);

    /** The spline at parameter `t` (de Boor, cubic, one interior knot). */
    const splineAt = (y1: number, t: number): [number, number] => {
      const control = CONTROL(y1);
      const span = t < 0.5 ? 3 : 4;
      const d = [0, 1, 2, 3].map((j) => [...control[j + span - 3]!]);
      for (let r = 1; r <= 3; r += 1) {
        for (let j = 3; j >= r; j -= 1) {
          const i = j + span - 3;
          const alpha = (t - KNOTS[i]!) / (KNOTS[i + 3 - r + 1]! - KNOTS[i]!);
          d[j] = [
            (1 - alpha) * d[j - 1]![0]! + alpha * d[j]![0]!,
            (1 - alpha) * d[j - 1]![1]! + alpha * d[j]![1]!
          ];
        }
      }
      return [d[3]![0]!, d[3]![1]!];
    };
    /** The wall's height above `x`: x falls monotonically along the spline. */
    const wallAbove = (y1: number, x: number): number => {
      let low = 0;
      let high = 1;
      for (let step = 0; step < 60; step += 1) {
        const mid = (low + high) / 2;
        if (splineAt(y1, mid)[0] > x) low = mid;
        else high = mid;
      }
      return splineAt(y1, (low + high) / 2)[1];
    };
    /**
     * The area the R6 bore at (60, 24) takes out of the plate, integrated
     * over the angle of x = 60 + 6 sin θ so the chord has no square-root
     * ends.
     */
    const boreArea = (y1: number) =>
      integrate(
        (theta) => {
          const half = 6 * Math.cos(theta);
          const top = Math.min(
            24 + half,
            wallAbove(y1, 60 + 6 * Math.sin(theta))
          );
          return Math.max(0, top - (24 - half)) * half;
        },
        -Math.PI / 2,
        Math.PI / 2
      );

    it('builds the plate, and the bore while it stays inside the wall', () => {
      const whole = plate(26);
      expect(kernel.validateSolid(whole)).toBe(0);
      expect(
        Array.from(kernel.getSolidFaces(whole), (face) =>
          kernel.getSurfaceType(face)
        ).filter((type) => type === 'bspline')
      ).toHaveLength(1);
      // 0.026 mm clear of the wall, so the bore is a full circle.
      expect(boreArea(26)).toBeCloseTo(Math.PI * 36, 6);
      const cut = exactCut(kernel, plate(26), bore());
      expect(kernel.validateSolid(cut)).toBe(0);
      expect(shells(cut)).toEqual([7]);
      expect(volume(cut)).toBeCloseTo(volume(whole) - Math.PI * 36 * 8, 3);
    }, 60_000);

    it('refuses the breakout by naming the spline face it crosses', () => {
      const whole = volume(plate(24));
      // The circle now leaves the plate: less than its full area comes out.
      expect(boreArea(24)).toBeLessThan(Math.PI * 36 - 1);
      expect(
        settle(
          kernel,
          () => exactCut(kernel, plate(24), bore()),
          {
            volume: whole - boreArea(24) * 8,
            shells: [8],
            bounds: Array.from(kernel.boundingBox(plate(24)))
          },
          FREEFORM_FACE_CROSSED_REASON
        )
      ).toBe('refuses');
    }, 60_000);

    it('says so in the sentence, with the move that builds', () => {
      let message = '';
      try {
        exactCut(kernel, plate(24), bore(), ['Plate', 'Bore']);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message.split('\n')[0]).toBe(
        'Subtract refused: "Plate" and "Bore" could not be cut exactly where one passes through a free-form (spline) face of the other. The exact modeling engine cannot always split a spline face. Moving the overlap clear of that face avoids it.'
      );
    }, 60_000);

    it('does not name the spline face for a tool that stays clear of it', () => {
      expect(
        establishedBooleanCause(
          kernel,
          'cut',
          plate(24),
          cylinder(5, 9, 22, 24, -1)
        )
      ).toBeNull();
      // Wholly outside the plate, beyond the wall.
      expect(
        establishedBooleanCause(
          kernel,
          'cut',
          plate(24),
          cylinder(2, 9, 70, 50, -1)
        )
      ).toBeNull();
      // 0.026 mm inside the wall: nearer than the wall's own mesh stands
      // off it, so a point of that mesh could be inside the bore. Only
      // points on the exact face are asked.
      expect(
        establishedBooleanCause(kernel, 'cut', plate(26), bore())
      ).toBeNull();
    }, 60_000);
  });

  describe('#2075: a groove across a blind bore, breaking out of the side', () => {
    const STOCK = 96 * 36 * 56;
    const BORE = Math.PI * 16 * 38;
    /** What the bore and the groove share: both axes pass through one point. */
    const CROSSING = integrate(
      (t) => {
        const u = 4 * Math.sin(t);
        return 4 * (4 * Math.cos(t)) ** 2 * Math.sqrt(36 - u * u);
      },
      -Math.PI / 2,
      Math.PI / 2
    );
    /** The groove's section inside the block, its axis `y` from the side. */
    const grooveArea = (y: number) =>
      y >= 6
        ? 36 * Math.PI
        : 36 * Math.PI - 36 * Math.acos(y / 6) + y * Math.sqrt(36 - y * y);
    const expected = (y: number) =>
      STOCK - BORE - 53 * grooveArea(y) + CROSSING;

    /** The block with a blind Ø8 bore at (12, `y`), turned about its axis. */
    const bored = (y: number, turn = 0) =>
      exactCut(
        kernel,
        kernel.makeBox(96, 36, 56),
        kernel.copyAndTransformSolid(
          kernel.makeCylinder(4, 40),
          aboutZ(turn, 12, y, -2)
        )
      );
    const groove = (y: number) =>
      kernel.copyAndTransformSolid(
        kernel.makeCylinder(6, 106),
        alongX(-53, y, 18)
      );
    const built = { shells: [11], bounds: [0, 0, 0, 96, 36, 56] };

    it('builds the crossing while the groove stays inside the block', () => {
      for (const y of [16, 6.9]) {
        expect(
          settle(
            kernel,
            () => exactCut(kernel, bored(y), groove(y)),
            { ...built, volume: expected(y) },
            undefined
          )
        ).toBe('builds');
      }
    }, 60_000);

    it('builds the breakout where it does not cross the bore', () => {
      const solid = exactCut(kernel, bored(16), groove(5));
      expect(kernel.validateSolid(solid)).toBe(0);
      expect(volume(solid)).toBeCloseTo(STOCK - BORE - 53 * grooveArea(5), 3);
    }, 60_000);

    it('refuses the side-opening groove across the bore, with no cause it cannot prove', () => {
      for (const y of [5, 5.5]) {
        expect(
          settle(
            kernel,
            () => exactCut(kernel, bored(y), groove(y)),
            { ...built, volume: expected(y) },
            undefined
          )
        ).toBe('refuses');
      }
    }, 60_000);

    it('is handed a wrong body for the same cut with the bore turned about its axis', () => {
      // Turning a cylinder about its own axis moves no point of it, so the
      // body asked for is the same. The kernel reports this one built.
      const target = bored(5, 90);
      const tool = groove(5);
      expect(volume(target)).toBeCloseTo(STOCK - BORE, 3);
      const outcome = exactBooleanOutcome(kernel, 'cut', target, tool);
      if (outcome.status === 'refused') {
        // A kernel that refuses here has fixed the wrong body: drop this
        // case's `ok` expectations and keep the gate's controls below.
        expect(outcome.refusal.kernelCode).toBe('exact_only_unattainable');
        expect.fail('the pinned kernel no longer returns the wrong body');
      }
      const result = outcome.solid;
      expect(kernel.validateSolid(result)).toBe(0);
      // Closed, valid, and 600 mm³ too heavy: the bore above the groove
      // (14 mm of it, 703.7 mm³) is filled back in.
      expect(volume(result) - expected(5)).toBeGreaterThan(600);
      const witness = cutGainedMaterialWitness(kernel, target, tool, result);
      expect(witness).not.toBeNull();
      const [x, y, z] = witness!;
      expect(Math.hypot(x - 12, y - 5)).toBeLessThan(4);
      expect(z).toBeGreaterThan(24);
      expect(z).toBeLessThan(38);
      expect(kernel.classifyPoint(target, x, y, z, 1e-7)).toBe('outside');
      expect(kernel.classifyPoint(result, x, y, z, 1e-7)).toBe('inside');
    }, 60_000);

    it("finds the filled bore in stock 2,100 mm wide, at the bore's own size", () => {
      // Only the block's width changes: the bore, the groove and the wrong
      // body the kernel hands back are the same.
      const wide = 96 * 2_100 * 56;
      const target = exactCut(
        kernel,
        kernel.makeBox(96, 2_100, 56),
        kernel.copyAndTransformSolid(
          kernel.makeCylinder(4, 40),
          aboutZ(90, 12, 5, -2)
        )
      );
      const tool = groove(5);
      const outcome = exactBooleanOutcome(kernel, 'cut', target, tool);
      if (outcome.status === 'refused') {
        expect(outcome.refusal.kernelCode).toBe('exact_only_unattainable');
        expect.fail('the pinned kernel no longer returns the wrong body');
      }
      const correct = wide - BORE - 53 * grooveArea(5) + CROSSING;
      expect(volume(outcome.solid) - correct).toBeGreaterThan(600);
      const witness = cutGainedMaterialWitness(
        kernel,
        target,
        tool,
        outcome.solid
      );
      expect(witness).not.toBeNull();
      const [x, y, z] = witness!;
      expect(Math.hypot(x - 12, y - 5)).toBeLessThan(4);
      expect(z).toBeGreaterThan(24);
      expect(z).toBeLessThan(38);
    }, 60_000);

    it('is searched for only where the removed volume leaves the overlap unaccounted', () => {
      // The correct cut removes its overlap, to rounding.
      expect(cutRemovalAccountsForOverlap(5188.087, 5188.087)).toBe(true);
      expect(cutRemovalAccountsForOverlap(5188.085, 5188.087)).toBe(true);
      // The wrong body above: 721.565 mm³ of the overlap is still there.
      expect(cutRemovalAccountsForOverlap(4466.522, 5188.087)).toBe(false);
      // A part in a hundred thousand short is already unaccounted for.
      expect(cutRemovalAccountsForOverlap(5188.03, 5188.087)).toBe(false);
      expect(cutRemovalAccountsForOverlap(Number.NaN, 1)).toBe(false);
      expect(cutRemovalAccountsForOverlap(1, Number.NaN)).toBe(false);
      // Removing more than the overlap took material outside the tool, and
      // can hide material gained elsewhere: searched for as well.
      expect(cutRemovalAccountsForOverlap(5288.087, 5188.087)).toBe(false);
      expect(cutRemovalAccountsForOverlap(5188.09, 5188.087)).toBe(true);
    });

    it("searches a result that reaches past its target's box, whatever the volumes say", () => {
      const block = kernel.makeBox(20, 20, 20);
      const pocketed = exactCut(
        kernel,
        kernel.makeBox(20, 20, 20),
        box(10, 10, 10, 5, 5, 15)
      );
      expect(cutResultWithinTargetBox(kernel, block, pocketed)).toBe(true);
      expect(cutResultWithinTargetBox(kernel, block, block)).toBe(true);
      // A post standing up out of the pocket's floor, past the box.
      const grown = exactBooleanOutcome(
        kernel,
        'fuse',
        pocketed,
        box(4, 4, 10, 8, 8, 12)
      );
      if (grown.status !== 'ok') throw grown.refusal;
      expect(cutResultWithinTargetBox(kernel, block, grown.solid)).toBe(false);
    }, 60_000);

    it('finds no gained material in a correct cut', () => {
      for (const [y, turn] of [
        [16, 0],
        [16, 90],
        [6.9, 0]
      ] as const) {
        const target = bored(y, turn);
        const tool = groove(y);
        const result = exactCut(kernel, target, tool);
        expect(volume(result)).toBeCloseTo(expected(y), 3);
        expect(
          cutGainedMaterialWitness(kernel, target, tool, result)
        ).toBeNull();
      }
      // A cut that takes nothing, and one that only opens a pocket.
      const block = kernel.makeBox(20, 20, 20);
      expect(
        cutGainedMaterialWitness(kernel, block, box(1, 1, 1, 50, 50, 50), block)
      ).toBeNull();
      const pocketTool = box(10, 10, 10, 5, 5, 15);
      expect(
        cutGainedMaterialWitness(
          kernel,
          block,
          pocketTool,
          exactCut(
            kernel,
            kernel.makeBox(20, 20, 20),
            box(10, 10, 10, 5, 5, 15)
          )
        )
      ).toBeNull();
    }, 60_000);
  });
});
