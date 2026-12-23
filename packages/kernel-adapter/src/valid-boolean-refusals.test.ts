import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';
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
  inspectTriangleMeshClosure,
  isClosedConsistentlyOrientedMesh
} from './boolean-result-validation';
import { proveStraightSection } from './opening-recognition';
import {
  cutGainedMaterialRefusalFor,
  cutGainedMaterialWitness,
  cutResultBeyondTargetBox
} from './result-acceptance';

/**
 * Issues #2333, #2075, #2161 and #2175 on the real kernel: exact Subtracts
 * of valid geometry that the kernel refused as filed (Remus 2026.1.173).
 * From Remus 2b99337 the kernel builds the #2075 side-opening groove, and
 * from Remus c1aa1cd (esaueng/remus#2319) the #2333 torus inside a torus;
 * from Remus 2026.3.25 the #2333 sphere inside a sphere; all are held here
 * to their closed forms.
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
  /** Points that must be material, and points that must be void or outside. */
  inside?: readonly (readonly [number, number, number])[];
  outside?: readonly (readonly [number, number, number])[];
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
  for (const [points, side] of [
    [expected.inside ?? [], 'inside'],
    [expected.outside ?? [], 'outside']
  ] as const) {
    for (const point of points) {
      expect(kernel.classifyPoint(solid, ...point, 1e-7), String(point)).toBe(
        side
      );
    }
  }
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

describe('exact Subtracts of valid geometry the kernel refused as filed', () => {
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

    it('builds the coaxial torus cavity as one solid with a toroidal inner shell', () => {
      // Refused as `creates_sealed_cavity` through Remus 2026.1.210. Remus
      // c1aa1cd (esaueng/remus#2319) keeps the whole inner torus as an inner
      // shell of its own: one toroidal face outside, one inside.
      expect(
        settle(
          kernel,
          () => exactCut(kernel, torus(3), torus(1.8)),
          {
            volume: TORUS(3) - TORUS(1.8),
            shells: [1, 1],
            bounds: [-23, -23, -3, 23, 23, 3],
            // Material between the r1.8 and r3 tubes about the R20 ring,
            // void inside the r1.8 one: a cavity moved in the tube fails.
            inside: [
              [20, 0, 2.4],
              [20, 0, -2.4],
              [17.6, 0, 0]
            ],
            outside: [
              [20, 0, -1.6],
              [20, 0, 1.6],
              [21.6, 0, 0],
              [20, 0, 3.4]
            ]
          },
          CREATES_SEALED_CAVITY_REASON
        )
      ).toBe('builds');
      const outcome = exactBooleanOutcome(kernel, 'cut', torus(3), torus(1.8));
      expect(outcome.status).toBe('ok');
    }, 60_000);

    it('builds a sphere inside a sphere as a typed success, with no refusal sentence', () => {
      // Refused with the sealed-cavity sentence through Remus 2026.3.8; the
      // kernel builds the cavity from 2026.3.25.
      const outer = () => kernel.makeSphere(10, 32);
      const inner = () => kernel.makeSphere(5, 32);
      const outcome = exactBooleanOutcome(kernel, 'cut', outer(), inner(), [
        'Outer',
        'Inner'
      ]);
      expect(outcome.status).toBe('ok');
      expect(() =>
        exactCut(kernel, outer(), inner(), ['Outer', 'Inner'])
      ).not.toThrow();
    }, 60_000);

    it('builds a sphere inside a sphere as one solid with a spherical inner shell', () => {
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
            bounds: [-10, -10, -10, 10, 10, 10],
            // Material between the r5 and r10 balls, void inside the r5 one.
            inside: [
              [7.5, 0, 0],
              [0, -7.5, 0],
              [0, 0, 7.5]
            ],
            outside: [
              [0, 0, 0],
              [4, 0, 0],
              [0, 0, -4],
              [10.5, 0, 0]
            ]
          },
          CREATES_SEALED_CAVITY_REASON
        )
      ).toBe('builds');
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
            { volume: NOTCHED, shells: [8], bounds: [0, 0, 0, 20, 20, 8] },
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

    it('builds 1 µm larger (esaueng/remus#2158)', () => {
      // Not coincident: the cutter clears the boss wall by 1 µm and notches
      // the block. The kernel refused it from a69a37a, whose cylinder wall
      // partition check (esaueng/remus#2151) declined the split, and builds
      // it again from Remus f9cdc51 (esaueng/remus#2187). The expected body
      // has eight faces: the block's x = 20 face in two pieces either side
      // of the notch, the notch wall, and the other five sides.
      const r = 5.001;
      expect(
        settle(
          kernel,
          () => exactCut(kernel, lug(), cylinder(r, 10, 20, 10, -1)),
          {
            volume: 20 * 20 * 8 - (Math.PI * r * r * 8) / 2,
            shells: [8],
            bounds: [0, 0, 0, 20, 20, 8]
          },
          undefined
        )
      ).toBe('builds');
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

    it('reads the radii as recorded, however far from the origin the faces sit', () => {
      // The same blank and cutters moved 1e10 mm along x and y, where
      // coordinates are held to 1.9e-6 mm. An axis there is only known to
      // that; a radius is a length, recorded as given.
      const far = (solid: number) =>
        kernel.copyAndTransformSolid(solid, translation(1e10, 1e10, 0));
      const long = () => {
        const fused = exactBooleanOutcome(
          kernel,
          'fuse',
          box(20, 1_000, 8),
          cylinder(5, 8, 20, 10, 0)
        );
        if (fused.status !== 'ok') throw fused.refusal;
        return far(fused.solid);
      };
      const radii = (solid: number) =>
        Array.from(kernel.getSolidFaces(solid))
          .filter((face) => kernel.getSurfaceType(face) === 'cylinder')
          .map(
            (face) =>
              (
                JSON.parse(kernel.getAnalyticSurfaceParams(face)) as {
                  radius: number;
                }
              ).radius
          );
      const larger = far(cylinder(5.000001, 10, 20, 10, -1));
      // The kernel's own records: 1.9e-6 mm apart, 3.8e-7 of the radius.
      expect(radii(long())).toEqual([5, 5]);
      expect(radii(larger)).toEqual([5.000001907348633]);
      expect(establishedBooleanCause(kernel, 'cut', long(), larger)).toBeNull();
      // The R5 cutter there is the boss's own surface, as at the origin.
      expect(
        establishedBooleanCause(
          kernel,
          'cut',
          long(),
          far(cylinder(5, 10, 20, 10, -1))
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

    it("names the spline face in the opening probe's reason as well", () => {
      // The straight-section proof clips the body between two planes. At
      // x = 5 and 15 both pass through the spline wall, the kernel refuses
      // the slab, and the refusal is the reason recognition reports.
      const reason = proveStraightSection(
        kernel,
        plate(24),
        'x',
        [5, 15],
        { min: { x: -5, y: -5, z: -5 }, max: { x: 85, y: 67, z: 13 } },
        1e-6,
        0.01,
        1
      );
      expect(typeof reason).toBe('string');
      expect((reason as string).split('\n')[0]).toBe(
        'Carving the section between the cuts failed: Intersect refused: these bodies could not be intersected exactly where one passes through a free-form (spline) face of the other. The exact modeling engine cannot always split a spline face. Moving the overlap clear of that face avoids it.'
      );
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
    /**
     * What the bore and the groove each take out of the groove's wall: two
     * patches of the Ø12 cylinder inside the Ø8 one, whose axes cross. With
     * sin φ = (2/3) sin t the patch is ∫∫ 6 dφ dx = 6 ∫ (16/3) cos² t /
     * √(1 − (4/9) sin² t) dt over t in [−π/2, π/2], smooth everywhere.
     */
    const HOLES =
      2 *
      6 *
      integrate(
        (t) =>
          ((16 / 3) * Math.cos(t) ** 2) /
          Math.sqrt(1 - (4 / 9) * Math.sin(t) ** 2),
        -Math.PI / 2,
        Math.PI / 2
      );
    /** The groove's wall inside the block, its axis `y` from the side. */
    const grooveWall = (y: number) =>
      6 * 53 * (2 * Math.PI - (y >= 6 ? 0 : 2 * Math.acos(y / 6))) - HOLES;

    /**
     * Whether a point is material of `bored(y)` cut by (or intersected
     * with) `groove(y)` in stock `width` wide, from the closed forms: null
     * within a micrometre of a boundary, where no answer is asked for.
     */
    const material =
      (y0: number, width: number, operation: 'cut' | 'intersect') =>
      (x: number, y: number, z: number): boolean | null => {
        const bore = Math.hypot(x - 12, y - y0);
        const tube = Math.hypot(y - y0, z - 18);
        const e = 1e-3;
        if (
          [x, x - 96, y, y - width, z, z - 56, z - 38, x - 53].some(
            (d) => Math.abs(d) < e
          ) ||
          Math.abs(bore - 4) < e ||
          Math.abs(tube - 6) < e
        )
          return null;
        const inBlock =
          x > 0 && x < 96 && y > 0 && y < width && z > 0 && z < 56;
        const inBore = bore < 4 && z < 38;
        const inGroove = tube < 6 && x < 53;
        return (
          inBlock && !inBore && (operation === 'cut' ? !inGroove : inGroove)
        );
      };

    /**
     * A built groove body held to its closed forms: a valid solid of
     * `volume`, a closed mesh exactly filling `bounds`, and the material at
     * a lattice of 6,000 points through the bore and the groove, the bore
     * above the groove included, where earlier kernels filled it back in.
     * The kernel's own `boundingBox` is not asked: it bounds an arc by its
     * whole circle, so for a groove breaking out of y = 0 it reaches y = −1.
     */
    function expectGrooveBody(
      solid: number,
      y0: number,
      width: number,
      operation: 'cut' | 'intersect',
      volumeExpected: number,
      bounds: number[]
    ): void {
      expect(kernel.validateSolid(solid)).toBe(0);
      expect(volume(solid)).toBeCloseTo(volumeExpected, 3);
      const mesh = kernel.tessellateSolid(solid, 0.01);
      const positions = mesh.positions;
      const indices = mesh.indices;
      mesh.free();
      expect(
        isClosedConsistentlyOrientedMesh(
          inspectTriangleMeshClosure(positions, indices)
        )
      ).toBe(true);
      // Off the triangles: the mesh also lists vertices no triangle uses.
      const low = [Infinity, Infinity, Infinity];
      const high = [-Infinity, -Infinity, -Infinity];
      for (const vertex of indices) {
        for (let axis = 0; axis < 3; axis += 1) {
          low[axis] = Math.min(low[axis]!, positions[vertex * 3 + axis]!);
          high[axis] = Math.max(high[axis]!, positions[vertex * 3 + axis]!);
        }
      }
      [...low, ...high].forEach((value, index) =>
        expect(value).toBeCloseTo(bounds[index]!, 6)
      );
      const inside = material(y0, width, operation);
      const wrong: string[] = [];
      let asked = 0;
      for (let i = 0; i < 25; i += 1) {
        for (let j = 0; j < 12; j += 1) {
          for (let k = 0; k < 20; k += 1) {
            const [x, y, z] = [
              0.31 + i * 2.3,
              y0 - 6.2 + j * 1.03,
              0.35 + k * 2.83
            ];
            const expected = inside(x, y, z);
            if (expected === null) continue;
            asked += 1;
            const found = kernel.classifyPoint(solid, x, y, z, 1e-7);
            if ((found === 'inside') !== expected || found === 'on') {
              wrong.push(`(${x}, ${y}, ${z}) ${found}`);
            }
          }
        }
      }
      expect(asked).toBeGreaterThan(5_900);
      expect(wrong).toEqual([]);
      // The bore above and below the groove is empty in either operation.
      for (const z of [5, 30, 36]) {
        expect(kernel.classifyPoint(solid, 12, y0, z, 1e-7)).toBe('outside');
      }
      // Either side of the bore's wall, 0.05 mm off it, all the way round,
      // below, through and above the groove: the lattice alone would miss
      // the bore a tenth of a millimetre out of place.
      for (const z of [3, 14, 18, 22, 33]) {
        for (let step = 0; step < 16; step += 1) {
          const angle = (step * Math.PI) / 8 + 0.1;
          for (const r of [3.95, 4.05]) {
            const [x, y] = [12 + r * Math.cos(angle), y0 + r * Math.sin(angle)];
            const expected = inside(x, y, z);
            if (expected === null) continue;
            const found = kernel.classifyPoint(solid, x, y, z, 1e-7);
            if ((found === 'inside') !== expected || found === 'on') {
              wrong.push(`bore wall (${x}, ${y}, ${z}) ${found}`);
            }
          }
        }
      }
      expect(wrong).toEqual([]);
    }

    /**
     * The face census of the built cut: the eleven faces of the crossing
     * inside the block, except that the groove's wall comes out as two faces
     * of its one cylinder. Together they are the whole wall, less the slot
     * it opens in y = 0 and the two patches the bore takes out of it.
     */
    function expectGrooveFaces(solid: number, y0: number): void {
      expect(shells(solid)).toEqual([12]);
      const faces = Array.from(kernel.getSolidFaces(solid));
      const types = faces.map((face) => kernel.getSurfaceType(face));
      expect(types.filter((type) => type === 'plane')).toHaveLength(8);
      expect(types.filter((type) => type === 'cylinder')).toHaveLength(4);
      const wall = faces.filter((face) => {
        if (kernel.getSurfaceType(face) !== 'cylinder') return false;
        const surface = JSON.parse(kernel.getAnalyticSurfaceParams(face)) as {
          axis: number[];
          radius: number;
        };
        return Math.abs(surface.axis[0]!) > 0.999 && surface.radius === 6;
      });
      expect(wall).toHaveLength(2);
      expect(
        wall.reduce((sum, face) => sum + kernel.faceArea(face, DEFLECTION), 0)
      ).toBeCloseTo(grooveWall(y0), 2);
    }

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

    it('measures the closed-form wall on the crossing inside the block', () => {
      // The control for `grooveWall`: inside the block the wall is one face,
      // the whole cylinder less the two patches the bore takes out.
      const solid = exactCut(kernel, bored(16), groove(16));
      const wall = Array.from(kernel.getSolidFaces(solid)).filter(
        (face) =>
          kernel.getSurfaceType(face) === 'cylinder' &&
          Math.abs(kernel.faceArea(face, DEFLECTION) - grooveWall(16)) < 0.01
      );
      expect(wall).toHaveLength(1);
      expect(grooveWall(16)).toBeCloseTo(1_890.706, 3);
    }, 60_000);

    it('builds the breakout where it does not cross the bore', () => {
      const solid = exactCut(kernel, bored(16), groove(5));
      expect(kernel.validateSolid(solid)).toBe(0);
      expect(volume(solid)).toBeCloseTo(STOCK - BORE - 53 * grooveArea(5), 3);
    }, 60_000);

    it('builds the side-opening groove across the bore, to its closed forms', () => {
      // Refused with no established cause up to Remus 8d9ff1a; built from
      // Remus 2b99337 (esaueng/remus#2173, rulings placed in the face
      // splitter's chart rescues).
      for (const y of [5, 5.5]) {
        const solid = exactCut(kernel, bored(y), groove(y));
        expectGrooveBody(solid, y, 36, 'cut', expected(y), built.bounds);
        expectGrooveFaces(solid, y);
        expect(
          cutGainedMaterialWitness(kernel, bored(y), groove(y), solid)
        ).toBeNull();
      }
    }, 60_000);

    it('builds the same body with the bore turned about its axis', () => {
      // Turning a cylinder about its own axis moves no point of it, so the
      // body asked for is the same. Kernels up to Remus 83f47a4 reported
      // this one built, with the bore above the groove (14 mm of it,
      // 703.7 mm³) filled back in; a69a37a to 8d9ff1a refused it. From
      // Remus 2b99337 it builds the same body as the unturned bore.
      const target = bored(5, 90);
      expect(volume(target)).toBeCloseTo(STOCK - BORE, 3);
      const solid = exactCut(kernel, target, groove(5));
      expectGrooveBody(solid, 5, 36, 'cut', expected(5), built.bounds);
      expectGrooveFaces(solid, 5);
      expect(
        cutGainedMaterialWitness(kernel, target, groove(5), solid)
      ).toBeNull();
    }, 60_000);

    it('builds the Intersect of the same pair, without the bore', () => {
      // Kernels up to Remus 83f47a4 returned the groove's whole section,
      // 5,755.576 mm³, with the bore's 567.489 mm³ still in it.
      const solid = exactBooleanOutcome(
        kernel,
        'intersect',
        bored(5),
        groove(5)
      );
      if (solid.status !== 'ok') throw solid.refusal;
      expectGrooveBody(
        solid.solid,
        5,
        36,
        'intersect',
        53 * grooveArea(5) - CROSSING,
        [0, 0, 12, 53, 11, 24]
      );
    }, 60_000);

    it("builds the cut in stock 2,100 mm wide, and finds gained bore material at the bore's own size", () => {
      // Only the block's width changes. The kernel now builds this cut, and
      // the result is held to the same closed forms. The gate is still
      // checked against a stand-in that keeps the whole Ø8 bore filled: the
      // unbored block. A search scaled to the whole block once looked past
      // the bore.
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
      if (outcome.status !== 'ok') throw outcome.refusal;
      expectGrooveBody(
        outcome.solid,
        5,
        2_100,
        'cut',
        96 * 2_100 * 56 - BORE - 53 * grooveArea(5) + CROSSING,
        [0, 0, 0, 96, 2_100, 56]
      );
      expect(
        cutGainedMaterialWitness(kernel, target, tool, outcome.solid)
      ).toBeNull();
      const filled = kernel.makeBox(96, 2_100, 56);
      const witness = cutGainedMaterialWitness(kernel, target, tool, filled);
      expect(witness).not.toBeNull();
      const [x, y, z] = witness!;
      expect(Math.hypot(x - 12, y - 5)).toBeLessThan(4);
      expect(z).toBeGreaterThan(0);
      expect(z).toBeLessThan(38);
      expect(kernel.classifyPoint(target, x, y, z, 1e-7)).toBe('outside');
      expect(kernel.classifyPoint(filled, x, y, z, 1e-7)).toBe('inside');
    }, 60_000);

    it('is searched for where the result weighs the same and stays in the box', () => {
      // A 20 mm cube with a 2 × 1 × 1 pocket in the side a sphere R5 is
      // centred on. The body handed back has the pocket filled (2 mm³) and
      // 0.005 mm off the far end (2 mm³): it removes exactly the overlap.
      const sphere = () =>
        kernel.copyAndTransformSolid(
          kernel.makeSphere(5, 32),
          translation(20, 10, 10)
        );
      const target = exactCut(
        kernel,
        kernel.makeBox(20, 20, 20),
        box(2, 1, 1, 18, 14, 14)
      );
      const correct = exactCut(kernel, target, sphere());
      const wrong = exactCut(
        kernel,
        box(19.995, 20, 20, 0.005, 0, 0),
        sphere()
      );
      expect(volume(wrong)).toBeCloseTo(volume(correct), 9);
      // The kernel boxes both 5 mm past the side, over the trimmed sphere,
      // and no point of either is there: the box check proves nothing.
      for (const result of [correct, wrong]) {
        expect(kernel.boundingBox(result)[3]).toBeCloseTo(25, 5);
        expect(
          cutResultBeyondTargetBox(kernel, target, result, sphere())
        ).toBeNull();
      }
      const refusal = cutGainedMaterialRefusalFor(
        kernel,
        'subtract',
        target,
        sphere(),
        wrong,
        'Cube'
      );
      expect(refusal?.acceptanceCode).toBe('cut_gained_material');
      expect(refusal?.reason).toBe(
        'Subtract refused: the exact kernel returned material that lies outside "Cube". The target and tools were left unchanged.'
      );
      const [x, y, z] = cutGainedMaterialWitness(
        kernel,
        target,
        sphere(),
        wrong
      )!;
      // In the pocket, outside the sphere.
      expect(x).toBeGreaterThan(18);
      expect(x).toBeLessThan(20);
      expect(y).toBeGreaterThan(14);
      expect(y).toBeLessThan(15);
      expect(z).toBeGreaterThan(14);
      expect(z).toBeLessThan(15);
      expect(Math.hypot(x - 20, y - 10, z - 10)).toBeGreaterThan(5);
      expect(kernel.classifyPoint(target, x, y, z, 1e-7)).toBe('outside');
      expect(kernel.classifyPoint(wrong, x, y, z, 1e-7)).toBe('inside');
      expect(
        cutGainedMaterialRefusalFor(
          kernel,
          'subtract',
          target,
          sphere(),
          correct
        )
      ).toBeNull();
    }, 60_000);

    it("finds a point of a result that reaches past its target's box", () => {
      const block = kernel.makeBox(20, 20, 20);
      const pocketed = exactCut(
        kernel,
        kernel.makeBox(20, 20, 20),
        box(10, 10, 10, 5, 5, 15)
      );
      expect(cutResultBeyondTargetBox(kernel, block, pocketed)).toBeNull();
      expect(cutResultBeyondTargetBox(kernel, block, block)).toBeNull();
      // A post standing up out of the pocket's floor, 2 mm past the box.
      const grown = exactBooleanOutcome(
        kernel,
        'fuse',
        pocketed,
        box(4, 4, 10, 8, 8, 12)
      );
      if (grown.status !== 'ok') throw grown.refusal;
      const witness = cutResultBeyondTargetBox(kernel, block, grown.solid);
      expect(witness).not.toBeNull();
      expect(witness!.excess).toBeCloseTo(2, 9);
      expect(witness!.point[2]).toBeCloseTo(22, 9);
      expect(kernel.classifyPoint(block, ...witness!.point, 1e-7)).toBe(
        'outside'
      );
    }, 60_000);

    it('finds the stock a cut was handed back in, 1 mm along from its target', () => {
      // A pocket in a 100 × 20 × 10 block, and the same pocket cut into
      // stock moved 1 mm along x. Both remove 500 mm³, so the volumes say
      // nothing, and the millimetre of added stock is 45 mm from the tool,
      // where no search near the tool looks.
      const block = box(100, 20, 10);
      const tool = box(10, 10, 5, 45, 5, 5);
      const handedBack = exactCut(kernel, box(100, 20, 10, 1, 0, 0), tool);
      expect(volume(block) - volume(handedBack)).toBeCloseTo(500, 9);
      const witness = cutResultBeyondTargetBox(kernel, block, handedBack);
      expect(witness).not.toBeNull();
      expect(witness!.excess).toBeCloseTo(1, 9);
      expect(witness!.point[0]).toBeCloseTo(101, 9);
      // The correct pocket leaves nothing past the box.
      expect(
        cutResultBeyondTargetBox(kernel, block, exactCut(kernel, block, tool))
      ).toBeNull();
    }, 60_000);

    it("finds stock 0.04 mm past the box, under the sag of the measurement mesh's chords", () => {
      // An R10 × 20 cylinder with its seam turned 0.1 rad, and a 4 × 4 × 4
      // pocket in its top. The body handed back is the same pocket in stock
      // moved 0.04 mm along x: 64 mm³ comes out either way. It reaches
      // x = 10.04, between two vertices of its 0.08 mm mesh, whose farthest
      // stands at 10 cos 0.1 + 0.04 = 9.99004, inside the target's box.
      const stock = (dx: number) => {
        const c = Math.cos(0.1);
        const s = Math.sin(0.1);
        return kernel.copyAndTransformSolid(
          kernel.makeCylinder(10, 20),
          Float64Array.of(c, -s, 0, dx, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)
        );
      };
      const tool = () => box(4, 4, 4, -2, -2, 16);
      const target = stock(0);
      const correct = exactCut(kernel, stock(0), tool());
      const wrong = exactCut(kernel, stock(0.04), tool());
      expect(volume(target) - volume(wrong)).toBeCloseTo(64, 9);
      expect(volume(target) - volume(correct)).toBeCloseTo(64, 9);
      expect(kernel.boundingBox(wrong)[3]).toBeCloseTo(10.04, 9);
      const coarse = kernel.tessellateSolid(wrong, 0.08);
      try {
        let farthest = -Infinity;
        for (let at = 0; at < coarse.positions.length; at += 3) {
          farthest = Math.max(farthest, coarse.positions[at]!);
        }
        expect(farthest).toBeCloseTo(10 * Math.cos(0.1) + 0.04, 6);
      } finally {
        coarse.free();
      }
      // With the cut's scale from the tool, and with the target's alone.
      for (const witness of [
        cutResultBeyondTargetBox(kernel, target, wrong, tool()),
        cutResultBeyondTargetBox(kernel, target, wrong)
      ]) {
        expect(witness).not.toBeNull();
        expect(witness!.excess).toBeGreaterThan(0.03);
        expect(witness!.excess).toBeLessThanOrEqual(0.04 + 1e-9);
        expect(witness!.point[0]).toBeGreaterThan(10.03);
        expect(kernel.classifyPoint(target, ...witness!.point, 1e-7)).toBe(
          'outside'
        );
      }
      expect(
        cutGainedMaterialRefusalFor(kernel, 'subtract', target, tool(), wrong)
          ?.kernelMessage
      ).toContain("outside the target's bounding box");
      expect(
        cutResultBeyondTargetBox(kernel, target, correct, tool())
      ).toBeNull();
      expect(
        cutGainedMaterialRefusalFor(kernel, 'subtract', target, tool(), correct)
      ).toBeNull();
    }, 60_000);

    it("does not take the kernel's box of a trimmed curved face for the result's extent", () => {
      // Correct cuts whose tool pokes out through a face of a 20 mm cube.
      // The kernel boxes each result past that face, over surface the trim
      // took away; no point of the result is there.
      const turned = (() => {
        const c = Math.cos(0.5);
        const s = Math.sin(0.5);
        return Float64Array.of(
          ...[c, 0, s, 10],
          ...[0, 1, 0, 10],
          ...[-s, 0, c, -5],
          ...[0, 0, 0, 1]
        );
      })();
      for (const [tool, boxedTo] of [
        [
          kernel.copyAndTransformSolid(
            kernel.makeSphere(5, 32),
            translation(20, 10, 10)
          ),
          25
        ],
        [
          kernel.copyAndTransformSolid(kernel.makeCylinder(3, 40), turned),
          25.265495
        ],
        [
          kernel.copyAndTransformSolid(
            kernel.makeCone(5, 1, 30),
            translation(18, 10, -5)
          ),
          22.333333
        ]
      ] as const) {
        const target = kernel.makeBox(20, 20, 20);
        const result = exactCut(kernel, target, tool);
        expect(kernel.validateSolid(result)).toBe(0);
        expect(kernel.boundingBox(result)[3]).toBeCloseTo(boxedTo, 5);
        expect(cutResultBeyondTargetBox(kernel, target, result)).toBeNull();
        expect(
          cutGainedMaterialWitness(kernel, target, tool, result)
        ).toBeNull();
      }
    }, 60_000);

    it('builds a large inclined bore whose fitted trim overruns the bar', () => {
      // An R80 bore tilted 22° through an R200 × 1,200 bar, at the origin
      // and 100 km off it: main builds both; a mesh corner follows the
      // fitted trim 4.4 um past the bar's box.
      const c = Math.cos((22 * Math.PI) / 180);
      const s = Math.sin((22 * Math.PI) / 180);
      for (const [ox, oy, oz] of [
        [0, 0, 0],
        [100000, -100000, 25000]
      ] as const) {
        const target = kernel.copyAndTransformSolid(
          kernel.makeCylinder(200, 1200),
          alongX(ox - 600, oy, oz)
        );
        const tool = () =>
          kernel.copyAndTransformSolid(
            kernel.makeCylinder(80, 1200),
            Float64Array.of(
              ...[1, 0, 0, ox],
              ...[0, c, -s, oy + 600 * s],
              ...[0, s, c, oz - 600 * c],
              ...[0, 0, 0, 1]
            )
          );
        const result = exactCut(kernel, target, tool());
        expect(kernel.validateSolid(result)).toBe(0);
        expect(
          cutResultBeyondTargetBox(kernel, target, result, tool()),
          `at ${ox}, ${oy}, ${oz}`
        ).toBeNull();
      }
    }, 180_000);

    it('builds inclined bores whose mesh corners sit a hair past the bar', () => {
      // An R10 × 60 bar along x less a cylinder through the origin tilted
      // from z about x. Main builds each; a mesh corner of the result lies
      // up to 0.22 um past the bar's box (R4 at 22°), which both
      // classifiers call outside: within the mesh's own deflection of the
      // exact surface, so no proof of gained material.
      for (const [radius, degrees] of [
        [4, 20],
        [4, 22],
        [6, 34],
        [6, 35]
      ] as const) {
        const c = Math.cos((degrees * Math.PI) / 180);
        const s = Math.sin((degrees * Math.PI) / 180);
        const target = kernel.copyAndTransformSolid(
          kernel.makeCylinder(10, 60),
          alongX(-30, 0, 0)
        );
        const tool = () =>
          kernel.copyAndTransformSolid(
            kernel.makeCylinder(radius, 60),
            Float64Array.of(
              ...[1, 0, 0, 0],
              ...[0, c, -s, 30 * s],
              ...[0, s, c, -30 * c],
              ...[0, 0, 0, 1]
            )
          );
        const result = exactCut(kernel, target, tool());
        expect(kernel.validateSolid(result), `R${radius} at ${degrees}°`).toBe(
          0
        );
        expect(
          cutResultBeyondTargetBox(kernel, target, result, tool()),
          `R${radius} at ${degrees}°`
        ).toBeNull();
        expect(
          cutGainedMaterialRefusalFor(
            kernel,
            'subtract',
            target,
            tool(),
            result
          ),
          `R${radius} at ${degrees}°`
        ).toBeNull();
      }
    }, 120_000);

    it("reads the result's extent off its triangles, not off vertices no triangle uses", () => {
      // An R10 × 60 bar along x less an R6 cylinder through it at 20°: a
      // correct cut. The kernel boxes it 1.449 mm past the bar in z, over
      // the bore's trimmed wall, so the result is meshed. Until 2026.3.55
      // that mesh listed vertices that no triangle uses, one 1,480 mm past
      // the bar's end, and read as a point of the result it refused the cut.
      // The kernel lists none now, so one is added here.
      const c = Math.cos((20 * Math.PI) / 180);
      const s = Math.sin((20 * Math.PI) / 180);
      const target = kernel.copyAndTransformSolid(
        kernel.makeCylinder(10, 60),
        alongX(-30, 0, 0)
      );
      const tool = () =>
        kernel.copyAndTransformSolid(
          kernel.makeCylinder(6, 60),
          Float64Array.of(
            ...[1, 0, 0, 0],
            ...[0, c, -s, 30 * s],
            ...[0, s, c, -30 * c],
            ...[0, 0, 0, 1]
          )
        );
      const result = exactCut(kernel, target, tool());
      expect(kernel.validateSolid(result)).toBe(0);
      expect(kernel.boundingBox(target)[5]).toBeCloseTo(10, 6);
      expect(kernel.boundingBox(result)[5]).toBeCloseTo(11.449045, 5);
      const tessellate = kernel.tessellateSolid.bind(kernel);
      const strayed = vi
        .spyOn(kernel, 'tessellateSolid')
        .mockImplementation((solid, deflection) => {
          const real = tessellate(solid, deflection);
          return {
            positions: Float64Array.of(...real.positions, 1510, 0, 0),
            normals: Float64Array.of(...real.normals, 1, 0, 0),
            indices: real.indices,
            free: () => real.free()
          } as unknown as typeof real;
        });
      const mesh = kernel.tessellateSolid(result, 0.08);
      try {
        const used = new Set(mesh.indices);
        const reach = (vertices: number[]) =>
          Math.max(...vertices.map((vertex) => mesh.positions[vertex * 3]!));
        const all = Array.from(
          { length: mesh.positions.length / 3 },
          (_, vertex) => vertex
        );
        expect(reach(all)).toBeGreaterThan(1500);
        expect(reach(all.filter((vertex) => used.has(vertex)))).toBeCloseTo(
          30,
          6
        );
      } finally {
        mesh.free();
      }
      expect(
        cutResultBeyondTargetBox(kernel, target, result, tool())
      ).toBeNull();
      expect(
        cutGainedMaterialRefusalFor(kernel, 'subtract', target, tool(), result)
      ).toBeNull();
      expect(strayed.mock.calls.length).toBeGreaterThan(1);
      strayed.mockRestore();
    }, 60_000);

    it('looks at the faces the tool crosses before the ones that only stand near it', () => {
      // A 120 × 40 × 10 plate with a pocket and 17 shallow slots in its
      // top. The cutter runs in from the front edge under the slots, 0.04 mm
      // below their floors, and on through the pocket. That is nearer than
      // the plate's mesh stands off its faces, so the slots' 68 walls are
      // all admitted beside the pocket's four, and 64 faces are examined.
      const slotted = (stock: number) => {
        let solid = stock;
        for (let index = 0; index < 17; index += 1) {
          solid = exactCut(
            kernel,
            solid,
            box(6, 0.6, 1, 41, 1 + 1.3 * index, 9.5)
          );
        }
        return solid;
      };
      const pocket = () => box(20, 9, 6, 30, 25, 5);
      const cutter = () => box(8, 31, 6.46, 40, -1, 3);
      // The body handed back: the pocket filled in outside the cutter
      // (721.6 mm³), and the plate 1.804 mm shorter to weigh the same.
      const handedBack = () =>
        exactCut(kernel, slotted(box(118.196, 40, 10)), cutter());
      // Either order of building the plate, so the pocket's faces come
      // after the slots' in one of them.
      for (const target of [
        slotted(exactCut(kernel, box(120, 40, 10), pocket())),
        exactCut(kernel, slotted(box(120, 40, 10)), pocket())
      ]) {
        expect(kernel.getSolidFaces(target)).toHaveLength(96);
        const correct = exactCut(kernel, target, cutter());
        const wrong = handedBack();
        expect(volume(wrong)).toBeCloseTo(volume(correct), 6);
        expect(cutResultBeyondTargetBox(kernel, target, wrong)).toBeNull();
        const witness = cutGainedMaterialWitness(
          kernel,
          target,
          cutter(),
          wrong
        );
        expect(witness).not.toBeNull();
        const [x, y, z] = witness!;
        // In the pocket, outside the cutter.
        expect(x).toBeGreaterThan(30);
        expect(x).toBeLessThan(50);
        expect(y).toBeGreaterThan(25);
        expect(y).toBeLessThan(34);
        expect(z).toBeGreaterThan(5);
        expect(z).toBeLessThan(10);
        expect(x < 40 || x > 48 || y > 30 || z > 9.46).toBe(true);
        expect(kernel.classifyPoint(target, x, y, z, 1e-7)).toBe('outside');
        expect(kernel.classifyPoint(wrong, x, y, z, 1e-7)).toBe('inside');
        expect(
          cutGainedMaterialWitness(kernel, target, cutter(), correct)
        ).toBeNull();
      }
    }, 120_000);

    it('examines the same faces however the target was built, where more meet the tool than the budget', () => {
      // The plate above with the cutter's top raised from z = 9.46 to 11,
      // through the slots. All 85 of their faces now meet the cutter's box,
      // beside the pocket's and the plate's own: 89 for a budget of 64. The
      // body handed back is a 117.9 mm plate with its slots, the channel
      // and the pocket filled in.
      const slotted = (stock: number) => {
        let solid = stock;
        for (let index = 0; index < 17; index += 1) {
          solid = exactCut(
            kernel,
            solid,
            box(6, 0.6, 1, 41, 1 + 1.3 * index, 9.5)
          );
        }
        return solid;
      };
      const pocket = () => box(20, 9, 6, 30, 25, 5);
      const cutter = () => box(8, 31, 8, 40, -1, 3);
      const witnesses = [
        // The pocket cut first: its faces are stored behind the slots'.
        slotted(exactCut(kernel, box(120, 40, 10), pocket())),
        exactCut(kernel, slotted(box(120, 40, 10)), pocket())
      ].map((target) => {
        expect(kernel.getSolidFaces(target)).toHaveLength(96);
        const wrong = slotted(box(117.9, 40, 10));
        expect(cutResultBeyondTargetBox(kernel, target, wrong)).toBeNull();
        const witness = cutGainedMaterialWitness(
          kernel,
          target,
          cutter(),
          wrong
        );
        expect(witness).not.toBeNull();
        const [x, y, z] = witness!;
        // In the pocket, outside the cutter.
        expect(x).toBeGreaterThan(30);
        expect(x).toBeLessThan(50);
        expect(y).toBeGreaterThan(25);
        expect(y).toBeLessThan(34);
        expect(z).toBeGreaterThan(5);
        expect(z).toBeLessThan(10);
        expect(x < 40 || x > 48 || y > 30).toBe(true);
        expect(kernel.classifyPoint(target, x, y, z, 1e-7)).toBe('outside');
        expect(kernel.classifyPoint(wrong, x, y, z, 1e-7)).toBe('inside');
        expect(
          cutGainedMaterialWitness(
            kernel,
            target,
            cutter(),
            exactCut(kernel, target, cutter())
          )
        ).toBeNull();
        return witness!;
      });
      // The same faces in the same order, so the same point.
      witnesses[0]!.forEach((value, axis) =>
        expect(value).toBeCloseTo(witnesses[1]![axis]!, 6)
      );
    }, 120_000);

    it("ranks faces meeting the tool's box by their distance to the tool itself", () => {
      // A 60 × 60 × 20 block and an R20 cutter 10 mm into its top. Twenty
      // slots stand in the four corners of the cutter's box, 2 mm clear of
      // the cutter: 100 faces, each larger than any face of the 1 × 0.3 ×
      // 0.3 pocket that straddles the cutter's wall. With the block's top
      // and the pocket's walls, 105 faces meet the cutter's box. Largest
      // first, the slots' faces use the budget of 64; nearest the tool
      // first, the pocket's come straight after the block's top.
      const cutter = () => cylinder(20, 20, 30, 30, 10);
      const slotted = (stock: number) => {
        let solid = stock;
        for (const [x, y] of [
          [10.6, 10.6],
          [45.4, 10.6],
          [10.6, 46.2],
          [45.4, 46.2]
        ] as const) {
          for (let index = 0; index < 5; index += 1) {
            solid = exactCut(
              kernel,
              solid,
              box(4, 0.4, 2, x, y + 0.8 * index, 18.5)
            );
          }
        }
        return solid;
      };
      const pocket = () => box(1, 0.3, 1, 49.5, 29.85, 19.7);
      const wrong = exactCut(kernel, slotted(box(60, 60, 20)), cutter());
      for (const target of [
        slotted(exactCut(kernel, box(60, 60, 20), pocket())),
        exactCut(kernel, slotted(box(60, 60, 20)), pocket())
      ]) {
        expect(kernel.getSolidFaces(target)).toHaveLength(111);
        const witness = cutGainedMaterialWitness(
          kernel,
          target,
          cutter(),
          wrong
        );
        expect(witness).not.toBeNull();
        const [x, y, z] = witness!;
        // In the pocket, outside the cutter.
        expect(x).toBeGreaterThan(50);
        expect(x).toBeLessThan(50.5);
        expect(y).toBeGreaterThan(29.85);
        expect(y).toBeLessThan(30.15);
        expect(z).toBeGreaterThan(19.7);
        expect(z).toBeLessThan(20);
        expect(Math.hypot(x - 30, y - 30)).toBeGreaterThan(20);
        expect(kernel.classifyPoint(target, x, y, z, 1e-7)).toBe('outside');
        expect(kernel.classifyPoint(wrong, x, y, z, 1e-7)).toBe('inside');
        expect(
          cutGainedMaterialWitness(
            kernel,
            target,
            cutter(),
            exactCut(kernel, target, cutter())
          )
        ).toBeNull();
      }
    }, 120_000);

    it('keeps a coarse ranking from rounding distinct faces to touching', () => {
      // 22 tangential slots round the torus's inner wall and a small pocket
      // on its outer one. On the 0.64 mm meshes the budget takes, 63 of the
      // top 64 distances rounded to touching and slot faces pushed the
      // pocket walls from ranks 43-44 to 68-69, past the cap. The body
      // handed back is the torus cut with the slots and the pocket filled.
      const cutter = kernel.copyAndTransformSolid(
        kernel.makeTorus(15, 5, 32),
        translation(30, 30, 20)
      );
      const slots = Array.from({ length: 22 }, (_, i) => {
        const angle = (2 * Math.PI * (i + 0.5)) / 22;
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        return kernel.copyAndTransformSolid(
          kernel.makeBox(0.25, 1, 0.65),
          Float64Array.of(
            ...[c, -s, 0, 30 + 9.4 * c + 0.5 * s],
            ...[s, c, 0, 30 + 9.4 * s - 0.5 * c],
            ...[0, 0, 1, 19.55],
            ...[0, 0, 0, 1]
          )
        );
      });
      const allSlots = (stock: number) =>
        slots.reduce((solid, slot) => exactCut(kernel, solid, slot), stock);
      const stock = box(60, 60, 20);
      const target = exactCut(
        kernel,
        allSlots(stock),
        box(0.5, 0.2, 0.5, 39.7, 29.9, 19.7)
      );
      const wrong = allSlots(exactCut(kernel, stock, cutter));
      expect(kernel.validateSolid(wrong)).toBe(0);
      expect(
        cutResultBeyondTargetBox(kernel, target, wrong, cutter)
      ).toBeNull();
      expect(
        cutGainedMaterialRefusalFor(kernel, 'subtract', target, cutter, wrong)
          ?.acceptanceCode
      ).toBe('cut_gained_material');
    }, 180_000);

    it('proves a gain past the target by its mesh corner at any size', () => {
      // A pocket cut into stock shifted along x: the volume is right, and
      // material is gained past the far end. The margin is a micrometre and
      // twenty parts per million of the target, so gains past it are proved
      // at every size; smaller ones are left to the search (#2476).
      for (const [length, width, height, shift, pocket] of [
        [2500, 1000, 100, 0.1, [10, 10, 5, 45, 5, 95]],
        [10000, 1000, 100, 0.3, [10, 10, 5, 45, 5, 95]],
        [1, 1, 1, 0.015, [0.2, 0.2, 0.2, 0.1, 0.1, 0.8]]
      ] as const) {
        const [dx, dy, dz, px, py, pz] = pocket;
        const cutter = () => box(dx, dy, dz, px, py, pz);
        const target = box(length, width, height);
        const wrong = exactCut(
          kernel,
          box(length, width, height, shift, 0, 0),
          cutter()
        );
        expect(kernel.validateSolid(wrong)).toBe(0);
        const witness = cutResultBeyondTargetBox(
          kernel,
          target,
          wrong,
          cutter()
        );
        expect(witness, `${length} mm by ${shift}`).not.toBeNull();
        expect(witness!.point[0]).toBeGreaterThan(length);
      }
    }, 180_000);

    it('proves a gain under the corner margin on an edge that stands on its faces (#2476)', () => {
      // A pocket cut into stock moved along x: the volume is right, and the
      // moved stock reaches past the target's box. Each gain is under the
      // corner margin of a micrometre and twenty parts per million, or (the
      // R10 cylinder) hidden by the sag of the mesh that margin is read on:
      // its 1.2 um shows as 0.5 um there, and the R1000 cylinder's 75 um
      // shows nowhere past the box. Every edge past the box is a line or a
      // circle, which stands on the surfaces it joins.
      const turned = (r: number, h: number, seam: number) => (dx: number) => {
        const c = Math.cos(seam);
        const s = Math.sin(seam);
        return kernel.copyAndTransformSolid(
          kernel.makeCylinder(r, h),
          Float64Array.of(c, -s, 0, dx, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)
        );
      };
      for (const [label, stock, shift, tool, least] of [
        [
          'R10 × 20',
          turned(10, 20, 0.01),
          0.0012,
          () => box(4, 4, 4, -2, -2, 16),
          0.001
        ],
        [
          '2,500 mm block',
          (dx: number) => box(2500, 1000, 100, dx, 0, 0),
          0.04,
          () => box(10, 10, 5, 45, 5, 95),
          0.04 - 1e-9
        ],
        [
          '10,000 mm block',
          (dx: number) => box(10000, 1000, 100, dx, 0, 0),
          0.09,
          () => box(10, 10, 5, 45, 5, 95),
          0.09 - 1e-9
        ],
        [
          'R1000 × 10,000',
          turned(1000, 10000, 0.0126),
          0.075,
          () => box(100, 100, 100, -50, -50, 9900),
          0.07
        ]
      ] as const) {
        const target = stock(0);
        const outer = Array.from(kernel.boundingBox(target));
        const size = Math.hypot(
          ...[0, 1, 2].map((axis) => outer[axis + 3]! - outer[axis]!)
        );
        // Under the corner margin, except the R10 cylinder's 1.2 um.
        if (label !== 'R10 × 20') {
          expect(shift, label).toBeLessThan(size * 2e-5);
        }
        const wrong = exactCut(kernel, stock(shift), tool());
        expect(kernel.validateSolid(wrong), label).toBe(0);
        expect(volume(target) - volume(wrong), label).toBeCloseTo(
          volume(target) - volume(exactCut(kernel, stock(0), tool())),
          3
        );
        const witness = cutResultBeyondTargetBox(kernel, target, wrong, tool());
        expect(witness, label).not.toBeNull();
        expect(witness!.excess, label).toBeGreaterThan(least);
        expect(witness!.excess, label).toBeLessThanOrEqual(shift + 1e-9);
        expect(witness!.point[0], label).toBeGreaterThan(outer[3]!);
        expect(kernel.classifyPoint(target, ...witness!.point, 1e-9)).toBe(
          'outside'
        );
        expect(
          cutGainedMaterialRefusalFor(kernel, 'subtract', target, tool(), wrong)
            ?.kernelMessage,
          label
        ).toContain("outside the target's bounding box");
        // The correct cut of the same target.
        expect(
          cutResultBeyondTargetBox(
            kernel,
            target,
            exactCut(kernel, stock(0), tool()),
            tool()
          ),
          label
        ).toBeNull();
      }
    }, 180_000);

    it('builds large cuts whose fitted trims stand off the bar, and cuts the kernel boxes past the target (#2476)', () => {
      // Valid cuts main builds. An R80 bore at 22° through R200 bars of
      // 4.8 and 9.6 m, at the origin and 100 km off it, and an R640 one
      // through an R1600 × 9,600 bar: the fitted trims stand off the bar's
      // surface, and the bore's wall reaches past the bar's box (9.1 um on
      // the R200 bars, against a standoff of 16.7 um). Those edges keep the
      // corner margin: eight times their standoff is past it.
      const c = Math.cos((22 * Math.PI) / 180);
      const s = Math.sin((22 * Math.PI) / 180);
      for (const [radius, bore, length, ox] of [
        [200, 80, 4800, 0],
        [200, 80, 4800, 100000],
        [200, 80, 9600, 0],
        [1600, 640, 9600, 0]
      ] as const) {
        const label = `R${bore} in R${radius} × ${length} at x = ${ox}`;
        const target = kernel.copyAndTransformSolid(
          kernel.makeCylinder(radius, length),
          alongX(ox - length / 2, 0, 0)
        );
        const reach = Math.max(length, 6 * radius);
        const tool = () =>
          kernel.copyAndTransformSolid(
            kernel.makeCylinder(bore, reach),
            Float64Array.of(
              ...[1, 0, 0, ox],
              ...[0, c, -s, (reach / 2) * s],
              ...[0, s, c, -(reach / 2) * c],
              ...[0, 0, 0, 1]
            )
          );
        const result = exactCut(kernel, target, tool());
        expect(kernel.validateSolid(result), label).toBe(0);
        // The kernel boxes the result past the bar, over the bore's wall.
        expect(kernel.boundingBox(result)[5], label).toBeGreaterThan(
          radius + 1
        );
        expect(
          cutResultBeyondTargetBox(kernel, target, result, tool()),
          label
        ).toBeNull();
      }
      // An R50 sphere centred on the end of a 2,500 mm block, at the origin
      // and 100 km off it: the trims are circles on the block's end and
      // the kernel boxes the result 50 mm past it.
      for (const [ox, oy, oz] of [
        [0, 0, 0],
        [100000, -100000, 25000]
      ] as const) {
        const target = box(2500, 1000, 100, ox, oy, oz);
        const tool = () =>
          kernel.copyAndTransformSolid(
            kernel.makeSphere(50, 32),
            translation(ox + 2500, oy + 500, oz + 50)
          );
        const result = exactCut(kernel, target, tool());
        expect(kernel.validateSolid(result)).toBe(0);
        expect(kernel.boundingBox(result)[3]! - ox).toBeCloseTo(2550, 6);
        expect(
          cutResultBeyondTargetBox(kernel, target, result, tool()),
          `at x = ${ox}`
        ).toBeNull();
      }
    }, 300_000);

    it('proves a gain on a face whose own mesh would outgrow any budget, without meshing it (#2476)', () => {
      // An R200 sphere cut flat 90 mm below its centre, with a 4 mm pocket
      // in its top, handed back in stock moved 8.314 um along x: under the
      // 20 ppm corner margin of 9.9 um. The sphere's seam crosses its
      // equator at +x, where the gain is read.
      const stock = (dx: number) =>
        exactCut(
          kernel,
          kernel.copyAndTransformSolid(
            kernel.makeSphere(200, 32),
            translation(dx, 0, 0)
          ),
          box(500, 500, 500, -250, -250, -590)
        );
      const tool = () => box(4, 4, 4, -2, -2, 198);
      const target = stock(0);
      const wrong = exactCut(kernel, stock(0.008314), tool());
      expect(kernel.validateSolid(wrong)).toBe(0);
      // Meshed alone, its two faces were 753,865 triangles in 7.9 s: the
      // check meshes no face alone.
      const spy = vi.spyOn(kernel, 'tessellateFace');
      let witness: ReturnType<typeof cutResultBeyondTargetBox>;
      try {
        witness = cutResultBeyondTargetBox(kernel, target, wrong, tool());
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
      expect(witness).not.toBeNull();
      expect(witness!.excess).toBeGreaterThan(0.008);
      expect(witness!.excess).toBeLessThanOrEqual(0.008314 + 1e-9);
      expect(witness!.point[0]).toBeGreaterThan(200);
      expect(
        cutResultBeyondTargetBox(
          kernel,
          target,
          exactCut(kernel, stock(0), tool()),
          tool()
        )
      ).toBeNull();
    }, 120_000);

    it('meshes no face alone where one face would outgrow the whole body (#2476)', () => {
      // An R700 sphere cut flat 315 mm below its centre, less an R133
      // sphere centred on its top: valid. The kernel boxes the result past
      // the top over the small sphere's trimmed wall. The large spherical
      // face meshed alone is more triangles than the whole body's mesh
      // (515,503 built in 3.8 s, for 234,134): no face is meshed alone.
      const target = exactCut(
        kernel,
        kernel.makeSphere(700, 32),
        box(2000, 2000, 1000, -1000, -1000, -1315)
      );
      const tool = () =>
        kernel.copyAndTransformSolid(
          kernel.makeSphere(133, 32),
          translation(0, 0, 700)
        );
      const result = exactCut(kernel, target, tool());
      expect(kernel.validateSolid(result)).toBe(0);
      expect(kernel.boundingBox(result)[5]).toBeGreaterThan(700);
      const spy = vi.spyOn(kernel, 'tessellateFace');
      try {
        expect(
          cutResultBeyondTargetBox(kernel, target, result, tool())
        ).toBeNull();
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    }, 120_000);

    it('takes no point of surface a trim took away for the result (#2476)', () => {
      // A 20 mm cube less an R0.05 sphere centred 0.025 mm past its +x
      // side: valid. The kernel boxes the result past that side over the
      // sphere's wall, and the wall's exact surface carried on to its pole,
      // 0.075 mm past the side, which the cut discarded. Both classifiers
      // call the pole the result's boundary and it lies 0.086 mm from the
      // mesh. Only the sphere's edges are read, and none passes the side.
      const target = box(20, 20, 20);
      const tool = () =>
        kernel.copyAndTransformSolid(
          kernel.makeSphere(0.05, 32),
          translation(20.025, 10, 10)
        );
      const result = exactCut(kernel, target, tool());
      expect(kernel.validateSolid(result)).toBe(0);
      expect(kernel.boundingBox(result)[3]).toBeGreaterThan(20);
      expect(
        cutResultBeyondTargetBox(kernel, target, result, tool())
      ).toBeNull();
    }, 120_000);

    it("takes no point of a cone's surface past its trim for the result (#2476)", () => {
      // A 1,200 mm cube less a cone, R3 to R1.5 over 1,800 mm, turned 0.5
      // rad about z and moved to (1198.2, 600, -300): valid. The kernel
      // boxes the result past the cube's +x side over the cone's wall. A
      // point of the cone's surface 15.6 um past that side, which the cut
      // discarded, lies at 0 from the cone's trimmed face by the kernel's
      // distance, and both classifiers call it the result's boundary. Only
      // the cone's edges are read, and none passes the side.
      const target = box(1200, 1200, 1200);
      const tool = () =>
        kernel.copyAndTransformSolid(
          kernel.makeCone(3, 1.5, 1800),
          aboutZ((0.5 * 180) / Math.PI, 1198.2, 600, -300)
        );
      const result = exactCut(kernel, target, tool());
      expect(kernel.validateSolid(result)).toBe(0);
      expect(kernel.boundingBox(result)[3]).toBeGreaterThan(1200);
      expect(
        cutResultBeyondTargetBox(kernel, target, result, tool())
      ).toBeNull();
      expect(
        cutGainedMaterialRefusalFor(kernel, 'subtract', target, tool(), result)
      ).toBeNull();
    }, 120_000);

    it('reads the corners at full precision 100 km from the origin (#2476)', () => {
      // A 20 mm cube turned 15° about z and moved 100 km along x, with a
      // 4 mm pocket in its top, handed back in stock moved a further
      // 0.5 um along x. Single precision rounds the cube's farthest edge,
      // at x = 100,019.3190, to 100,019.3203: 1.3 um past the true box,
      // and so 0.8 um past the gain. The edge is read in double precision.
      const at = (dx: number) => aboutZ(15, 100_000 + dx, 0, 0);
      const stock = (dx: number) =>
        kernel.copyAndTransformSolid(kernel.makeBox(20, 20, 20), at(dx));
      const tool = () =>
        kernel.copyAndTransformSolid(box(4, 4, 4, 8, 8, 18), at(0));
      const target = stock(0);
      const wrong = exactCut(kernel, stock(0.0005), tool());
      expect(kernel.validateSolid(wrong)).toBe(0);
      const witness = cutResultBeyondTargetBox(kernel, target, wrong, tool());
      expect(witness).not.toBeNull();
      expect(witness!.excess).toBeGreaterThan(0.0004);
      expect(witness!.excess).toBeLessThanOrEqual(0.0005 + 1e-9);
      expect(
        cutResultBeyondTargetBox(
          kernel,
          target,
          exactCut(kernel, stock(0), tool()),
          tool()
        )
      ).toBeNull();
    }, 120_000);

    it('proves a gain on a part whose two meshes list different vertices (#2476)', () => {
      // An R40 × 6 disc with an M6 × 1 internal thread through its bore,
      // a 1 mm pocket in its top, handed back in stock moved 0.9 um along
      // x: under the 20 ppm corner margin of 2.3 um. The thread meshes with
      // fewer vertices grouped by face than whole, so no vertex of one mesh
      // can be looked up in the other; the disc's rim is read instead.
      const depth = 0.541265877365274;
      const chamfer = { kind: 'chamfer', angle: 45 };
      const plain = exactCut(
        kernel,
        kernel.makeCylinder(40, 6),
        cylinder(3 - depth, 8, 0, 0, -1)
      );
      const threaded = Array.from(kernel.getSolidFaces(plain))
        .map((face) =>
          kernel.cutThreadDetailed(
            plain,
            face,
            JSON.stringify({
              pitch: 1,
              depth,
              crestWidth: 0.125,
              upperFlankAngle: 30,
              lowerFlankAngle: 30,
              majorDiameter: 6,
              length: 6,
              start: chamfer,
              end: chamfer
            })
          )
        )
        .find((outcome) => outcome.status === 'ok');
      expect(threaded?.status).toBe('ok');
      if (threaded?.status !== 'ok') return;
      const target = threaded.value;
      const tool = () => box(1, 1, 2, 30, -0.5, 5);
      const stock = (dx: number) =>
        kernel.copyAndTransformSolid(target, translation(dx, 0, 0));
      const wrong = exactCut(kernel, stock(0.0009), tool());
      expect(kernel.validateSolid(wrong)).toBe(0);
      const witness = cutResultBeyondTargetBox(kernel, target, wrong, tool());
      expect(witness).not.toBeNull();
      expect(witness!.excess).toBeGreaterThan(0.0008);
      expect(witness!.excess).toBeLessThanOrEqual(0.0009 + 1e-9);
      expect(
        cutResultBeyondTargetBox(
          kernel,
          target,
          exactCut(kernel, stock(0), tool()),
          tool()
        )
      ).toBeNull();
    }, 120_000);

    it('measures every face against the tool where the finest meshes outrun the budget', () => {
      // The block above under a torus, major radius 15 and minor 5, centred
      // on its top: the same 105 faces meet its box, and the pocket
      // straddles its outer wall. At the measurement deflection the torus
      // is 8,700 triangles, so the budget measured 30 faces. The other 75
      // kept the distance 0 of a face that touches the tool, went ahead of
      // the slot walls measured 2 mm off it, and the slots' faces among
      // them took the 64 places. The body handed back is the cut of the
      // block with no pocket.
      const cutter = () =>
        kernel.copyAndTransformSolid(
          kernel.makeTorus(15, 5, 32),
          translation(30, 30, 20)
        );
      const pocket = () => box(1, 0.3, 1, 49.5, 29.85, 19.7);
      Array.from(kernel.boundingBox(cutter())).forEach((value, slot) =>
        expect(value).toBeCloseTo([10, 10, 15, 50, 50, 25][slot]!, 6)
      );
      // The slots 0.4 mm apart as above, and 0.2 mm apart.
      for (const pitch of [0.8, 0.6]) {
        const slotted = (stock: number) => {
          let solid = stock;
          for (const [x, y] of [
            [10.6, 10.6],
            [45.4, 10.6],
            [10.6, 46.2],
            [45.4, 46.2]
          ] as const) {
            for (let index = 0; index < 5; index += 1) {
              solid = exactCut(
                kernel,
                solid,
                box(4, 0.4, 2, x, y + pitch * index, 18.5)
              );
            }
          }
          return solid;
        };
        const unpocketed = slotted(box(60, 60, 20));
        const wrong = exactCut(kernel, unpocketed, cutter());
        expect(kernel.validateSolid(wrong)).toBe(0);
        // The same body is the correct cut of the block with no pocket, and
        // nothing is found in it on the coarser meshes either.
        expect(
          cutGainedMaterialWitness(kernel, unpocketed, cutter(), wrong)
        ).toBeNull();
        const witnesses = [
          // The pocket cut last, then first.
          exactCut(kernel, slotted(box(60, 60, 20)), pocket()),
          slotted(exactCut(kernel, box(60, 60, 20), pocket()))
        ].map((target) => {
          expect(kernel.getSolidFaces(target)).toHaveLength(111);
          expect(cutResultBeyondTargetBox(kernel, target, wrong)).toBeNull();
          const witness = cutGainedMaterialWitness(
            kernel,
            target,
            cutter(),
            wrong
          );
          expect(witness).not.toBeNull();
          const [x, y, z] = witness!;
          // In the pocket, outside the torus.
          expect(x).toBeGreaterThan(49.5);
          expect(x).toBeLessThan(50.5);
          expect(y).toBeGreaterThan(29.85);
          expect(y).toBeLessThan(30.15);
          expect(z).toBeGreaterThan(19.7);
          expect(z).toBeLessThan(20);
          expect(
            Math.hypot(Math.hypot(x - 30, y - 30) - 15, z - 20)
          ).toBeGreaterThan(5);
          expect(kernel.classifyPoint(target, x, y, z, 1e-7)).toBe('outside');
          expect(kernel.classifyPoint(wrong, x, y, z, 1e-7)).toBe('inside');
          expect(
            cutGainedMaterialRefusalFor(
              kernel,
              'subtract',
              target,
              cutter(),
              wrong
            )?.acceptanceCode
          ).toBe('cut_gained_material');
          return witness!;
        });
        // The same faces in the same order, so the same point.
        witnesses[0]!.forEach((value, axis) =>
          expect(value).toBeCloseTo(witnesses[1]![axis]!, 6)
        );
      }
    }, 120_000);

    it('ranks a face the budget never reached behind the ones it measured', () => {
      // 72 slots in two bands of the block's top, under an R21 sphere that
      // dips 6 mm into it between them: 361 faces meet the sphere's box and
      // none of the slots' touches the sphere. Its coarsest useful mesh is
      // 1,224 triangles, which the budget carries across 215 of them. The
      // 146 left over are the slots' end walls and two of their floors. At
      // the distance 0 of a face that touches the tool they took the places
      // ahead of every wall that was measured, and the slot nearest the
      // sphere, filled in, went unseen.
      const tool = () =>
        kernel.copyAndTransformSolid(
          kernel.makeSphere(21, 32),
          translation(30, 30, 35)
        );
      const slotted = (filled: boolean) => {
        let solid = box(60, 60, 20);
        for (let column = 0; column < 9; column += 1) {
          for (const y of [10.2, 46.6]) {
            for (let row = 0; row < 4; row += 1) {
              if (filled && column === 4 && y === 10.2 && row === 3) continue;
              solid = exactCut(
                kernel,
                solid,
                box(4, 0.4, 2, 10 + 4.5 * column, y + 0.8 * row, 18.5)
              );
            }
          }
        }
        return solid;
      };
      const target = slotted(false);
      expect(kernel.getSolidFaces(target)).toHaveLength(366);
      const wrong = exactCut(kernel, slotted(true), tool());
      expect(kernel.validateSolid(wrong)).toBe(0);
      expect(cutResultBeyondTargetBox(kernel, target, wrong)).toBeNull();
      const witness = cutGainedMaterialWitness(kernel, target, tool(), wrong);
      expect(witness).not.toBeNull();
      const [x, y, z] = witness!;
      // In the filled slot.
      expect(x).toBeGreaterThan(28);
      expect(x).toBeLessThan(32);
      expect(y).toBeGreaterThan(12.6);
      expect(y).toBeLessThan(13);
      expect(z).toBeGreaterThan(18.5);
      expect(z).toBeLessThan(20);
      expect(kernel.classifyPoint(target, x, y, z, 1e-7)).toBe('outside');
      expect(kernel.classifyPoint(wrong, x, y, z, 1e-7)).toBe('inside');
      expect(
        cutGainedMaterialWitness(
          kernel,
          target,
          tool(),
          exactCut(kernel, target, tool())
        )
      ).toBeNull();
    }, 120_000);

    it('finds material gained on a convex wall, at the size of the part and of the cut', () => {
      // An R10 × 30 cylinder with a 0.3 mm cube clipping its side, handed
      // back as an R10.5 × 25 cylinder with the cube's notch gone. At the
      // cut's size the candidates stand 0.4 and 4 µm off the wall, less than
      // the wall's own chords sag inside it.
      const tool = () => box(0.3, 0.3, 0.3, 9.9, -0.15, 15);
      const onWall = (witness: readonly number[] | null) => {
        expect(witness).not.toBeNull();
        const [x, y, z] = witness as [number, number, number];
        expect(Math.hypot(x, y)).toBeGreaterThan(10);
        expect(Math.hypot(x, y)).toBeLessThan(10.5);
        expect(z).toBeGreaterThan(0);
        expect(z).toBeLessThan(25);
        return [x, y, z] as const;
      };
      const target = cylinder(10, 30, 0, 0, 0);
      const wrong = cylinder(10.5, 25, 0, 0, 0);
      const [x, y, z] = onWall(
        cutGainedMaterialWitness(kernel, target, tool(), wrong)
      );
      expect(kernel.classifyPoint(target, x, y, z, 1e-7)).toBe('outside');
      expect(kernel.classifyPoint(wrong, x, y, z, 1e-7)).toBe('inside');
      expect(
        cutGainedMaterialWitness(
          kernel,
          target,
          tool(),
          exactCut(kernel, target, tool())
        )
      ).toBeNull();

      // The same boss on a 2,000 mm plate. A point 2.8 mm off the wall, the
      // part's own scale, is past the R10.5 body, and the body stays in the
      // plate's box: only the cut's scale, started on the exact wall, sees
      // the half millimetre.
      const onPlate = (r: number, h: number) => {
        const fused = exactBooleanOutcome(
          kernel,
          'fuse',
          box(2_000, 2_000, 10, -1_000, -1_000, -10),
          cylinder(r, h, 0, 0, 0)
        );
        if (fused.status !== 'ok') throw fused.refusal;
        return fused.solid;
      };
      const plate = onPlate(10, 30);
      const fatter = onPlate(10.5, 25);
      expect(cutResultBeyondTargetBox(kernel, plate, fatter)).toBeNull();
      const [px, py, pz] = onWall(
        cutGainedMaterialWitness(kernel, plate, tool(), fatter)
      );
      expect(Math.hypot(px, py)).toBeLessThan(10.01);
      expect(kernel.classifyPoint(plate, px, py, pz, 1e-7)).toBe('outside');
      expect(kernel.classifyPoint(fatter, px, py, pz, 1e-7)).toBe('inside');
      expect(
        cutGainedMaterialWitness(
          kernel,
          plate,
          tool(),
          exactCut(kernel, plate, tool())
        )
      ).toBeNull();
    }, 120_000);

    it("keeps a candidate on the exact wall where the surface's normal cannot be read", () => {
      // The boss on the 2,000 mm plate again, with the kernel made to throw
      // when asked for a surface normal. The projection before it succeeded:
      // dropping it for the chord's centroid put every candidate of the
      // cut's scale inside the wall, and neither scale saw the body.
      const tool = () => box(0.3, 0.3, 0.3, 9.9, -0.15, 15);
      const onPlate = (r: number, h: number) => {
        const fused = exactBooleanOutcome(
          kernel,
          'fuse',
          box(2_000, 2_000, 10, -1_000, -1_000, -10),
          cylinder(r, h, 0, 0, 0)
        );
        if (fused.status !== 'ok') throw fused.refusal;
        return fused.solid;
      };
      const plate = onPlate(10, 30);
      const fatter = onPlate(10.5, 25);
      const project = vi.spyOn(kernel, 'projectPointOnSurface');
      const normal = vi
        .spyOn(kernel, 'evaluateSurfaceNormal')
        .mockImplementation(() => {
          throw new Error('injected: no normal');
        });
      try {
        const witness = cutGainedMaterialWitness(kernel, plate, tool(), fatter);
        expect(normal).toHaveBeenCalled();
        expect(project.mock.results.at(-1)?.type).toBe('return');
        expect(witness).not.toBeNull();
        const [x, y, z] = witness!;
        expect(Math.hypot(x, y)).toBeGreaterThan(10);
        expect(Math.hypot(x, y)).toBeLessThan(10.01);
        expect(z).toBeGreaterThan(0);
        expect(z).toBeLessThan(25);
        expect(kernel.classifyPoint(plate, x, y, z, 1e-7)).toBe('outside');
        expect(kernel.classifyPoint(fatter, x, y, z, 1e-7)).toBe('inside');
        expect(
          cutGainedMaterialWitness(
            kernel,
            plate,
            tool(),
            exactCut(kernel, plate, tool())
          )
        ).toBeNull();
      } finally {
        normal.mockRestore();
        project.mockRestore();
      }
    }, 120_000);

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
