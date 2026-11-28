import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OperationCancellationToken, RemusKernel } from './remus-runtime';
import {
  EMPTY_INTERSECTION_CODE,
  ExactBooleanRefusal,
  exactBooleanOutcome,
  exactCut,
  exactFuse,
  exactFuseAll,
  exactIntersect,
  withSealedCavityCause
} from './exact-boolean-refusal';
import {
  exactCutWithCancellation,
  exactIntersectWithCancellation,
  isBuildCancelled,
  type BuildCancellation
} from './exact-cancellation';
import {
  MisfiledCavityExportError,
  misfiledCavityCount,
  refuseMisfiledCavityExport
} from './misfiled-cavity-export';
import {
  SEALED_CAVITY_REASON,
  kernelRefusalOf,
  kernelRefusalRecordOf
} from './kernel-refusal';
import { createRemusModelingOperations } from './remus-modeling-operations';

/**
 * Issues #2383–#2386 on the real kernel: exact operations on a solid with a
 * sealed internal cavity (an inner shell that encloses a void).
 *
 * The rule under test: such a solid is legitimate, and an operation on it
 * either builds the correct body (voids kept, volume = outer − voids) or
 * refuses naming the cavity. It never refuses for a reason it cannot stand
 * behind ("reposition the overlap", "try a smaller angle").
 *
 * Every case states the pinned kernel's outcome exactly, as
 * `test/qa-2026-11-14-p1.test.ts` does, so a kernel update that starts
 * building one fails here instead of passing unnoticed. Each refusing case
 * also carries the body it should build, from closed forms, and `settle`
 * checks that body in full the moment the case is flipped to `builds`.
 *
 * The fixtures are the issues' own: a 64 × 42 × 16 stock at the origin, an
 * R3 × 6 cylinder standing at (52, 21) from z = 5 to z = 11, and a
 * 23 × 19 × 4 box from (18, 10, 6). Both tools are strictly inside the stock.
 */

const DEFLECTION = 0.0005;
const STOCK = 64 * 42 * 16;
const CYLINDER = Math.PI * 3 ** 2 * 6;
const RECT = 23 * 19 * 4;

function translation(x: number, y: number, z: number): Float64Array {
  return Float64Array.of(1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1);
}

interface Reading {
  volume: number;
  /** Face count of each shell, outer first. */
  shells: number[];
  bounds: number[];
  validationErrors: number;
}

function read(kernel: RemusKernel, solid: number): Reading {
  return {
    volume: kernel.volume(solid, DEFLECTION),
    shells: Array.from(
      kernel.getSolidShells(solid),
      (shell) => kernel.getShellFaces(shell).length
    ),
    bounds: Array.from(kernel.boundingBox(solid)),
    validationErrors: kernel.validateSolid(solid)
  };
}

interface Expected {
  volume: number;
  shells: number[];
  bounds: number[];
}

/**
 * The outcome of an operation that either builds `expected` or refuses for
 * the cavity, checked in full either way. Returns which one happened.
 */
function settle(
  kernel: RemusKernel,
  run: () => number,
  expected: Expected
): 'builds' | 'refuses' {
  let solid: number;
  try {
    solid = run();
  } catch (error) {
    const refusal = kernelRefusalOf(error);
    expect(refusal, String(error)).not.toBeNull();
    expect(refusal!.kernelReason).toBe(SEALED_CAVITY_REASON);
    return 'refuses';
  }
  const result = read(kernel, solid);
  expect(result.validationErrors).toBe(0);
  expect(result.volume).toBeCloseTo(expected.volume, 3);
  expect(result.shells).toEqual(expected.shells);
  result.bounds.forEach((value, index) =>
    expect(value).toBeCloseTo(expected.bounds[index]!, 6)
  );
  return 'builds';
}

describe('sealed internal cavities on the exact kernel', () => {
  let kernel: RemusKernel;
  const box = (
    dx: number,
    dy: number,
    dz: number,
    x: number,
    y: number,
    z: number
  ) =>
    kernel.copyAndTransformSolid(
      kernel.makeBox(dx, dy, dz),
      translation(x, y, z)
    );
  const stock = () => box(64, 42, 16, 0, 0, 0);
  const rect = () => box(23, 19, 4, 18, 10, 6);
  const cylinder = () =>
    kernel.copyAndTransformSolid(
      kernel.makeCylinder(3, 6),
      translation(52, 21, 5)
    );
  /** The stock with the sealed cylindrical cavity. */
  const housing = () => exactCut(kernel, stock(), cylinder());
  /** The stock with the sealed rectangular cavity. */
  const pocketed = () => exactCut(kernel, stock(), rect());
  /** A box whose floor at `z` clips everything below it off the stock. */
  const clipAbove = (z: number) => box(84, 62, 32, -10, -10, z);

  beforeEach(() => {
    kernel = new RemusKernel();
  });
  afterEach(() => {
    kernel.free();
  });

  it('builds each sealed cavity on its own as one solid with an inner shell', () => {
    expect(read(kernel, housing())).toMatchObject({
      shells: [6, 3],
      validationErrors: 0
    });
    expect(kernel.volume(housing(), DEFLECTION)).toBeCloseTo(
      STOCK - CYLINDER,
      3
    );
    expect(read(kernel, pocketed())).toMatchObject({
      shells: [6, 6],
      validationErrors: 0
    });
    expect(kernel.volume(pocketed(), DEFLECTION)).toBeCloseTo(STOCK - RECT, 3);
  });

  describe('#2383: a second disjoint cavity in one solid', () => {
    const both: Expected = {
      volume: STOCK - RECT - CYLINDER,
      shells: [6, 6, 3],
      bounds: [0, 0, 0, 64, 42, 16]
    };

    it('refuses the rectangular and cylindrical pair for the cavity, in both orders', () => {
      // Flip to 'builds' when the kernel carries the cavity; `settle` then
      // holds the result to 41,090.354 mm³ and two inner shells.
      expect(
        settle(kernel, () => exactCut(kernel, pocketed(), cylinder()), both)
      ).toBe('refuses');
      expect(
        settle(kernel, () => exactCut(kernel, housing(), rect()), {
          ...both,
          shells: [6, 3, 6]
        })
      ).toBe('refuses');
    });

    it('builds two rectangular cavities, and a cylinder that opens through the roof', () => {
      const second = box(5, 5, 4, 50, 18, 6);
      expect(
        settle(kernel, () => exactCut(kernel, pocketed(), second), {
          volume: STOCK - RECT - 100,
          shells: [6, 6, 6],
          bounds: [0, 0, 0, 64, 42, 16]
        })
      ).toBe('builds');
      // Raised to z = 11–17 the cylinder is a blind bore in the outer shell,
      // not a cavity: one inner shell, and the roof gains a hole.
      const bore = kernel.copyAndTransformSolid(
        kernel.makeCylinder(3, 6),
        translation(52, 21, 11)
      );
      const bored = read(kernel, exactCut(kernel, pocketed(), bore));
      expect(bored.validationErrors).toBe(0);
      expect(bored.shells).toEqual([8, 6]);
      expect(bored.volume).toBeCloseTo(STOCK - RECT - Math.PI * 3 ** 2 * 5, 3);
    });
  });

  describe('#2385: trimming a body that keeps its sealed cavity whole', () => {
    const upper: Expected = {
      volume: 64 * 42 * 13 - CYLINDER,
      shells: [6, 3],
      bounds: [0, 0, 3, 64, 42, 16]
    };

    it('refuses the clip 2 mm clear of the cylindrical cavity for the cavity', () => {
      // Flip to 'builds' when the kernel carries the cavity; `settle` then
      // holds the result to 34,774.354 mm³ and one inner shell.
      expect(
        settle(
          kernel,
          () => exactIntersect(kernel, housing(), clipAbove(3)),
          upper
        )
      ).toBe('refuses');
      expect(
        settle(
          kernel,
          () => exactIntersect(kernel, clipAbove(3), housing()),
          upper
        )
      ).toBe('refuses');
      // The equivalent Subtract: a box whose top takes the lower 3 mm off.
      expect(
        settle(
          kernel,
          () => exactCut(kernel, housing(), box(84, 62, 32, -10, -10, -29)),
          upper
        )
      ).toBe('refuses');
    });

    describe('through the cancellable entry points', () => {
      /** One build's cancellation, with a live kernel token. */
      const cancellation = (cancelled: () => boolean): BuildCancellation => ({
        signal: { isCancelled: cancelled },
        token: new OperationCancellationToken()
      });
      const lower = () => box(84, 62, 32, -10, -10, -29);

      it('refuses for the cavity while the build is live', () => {
        const live = cancellation(() => false);
        expect(
          settle(
            kernel,
            () =>
              exactIntersectWithCancellation(
                kernel,
                housing(),
                clipAbove(3),
                live
              ),
            upper
          )
        ).toBe('refuses');
        expect(
          settle(
            kernel,
            () => exactCutWithCancellation(kernel, housing(), lower(), live),
            upper
          )
        ).toBe('refuses');
        // A refusal is not a cancellation: the build's token stays unlatched.
        expect(live.token.isCancelled()).toBe(false);
      });

      it('answers a cancelled build as cancelled, and diagnoses nothing', () => {
        const serialized: number[] = [];
        const traced = Object.create(kernel) as RemusKernel;
        traced.serializeSolids = (solids: Uint32Array) => {
          serialized.push(...solids);
          return kernel.serializeSolids(solids);
        };
        const body = housing();
        const before = read(kernel, body);
        for (const run of [
          (cancelled: BuildCancellation) =>
            exactIntersectWithCancellation(
              traced,
              body,
              clipAbove(3),
              cancelled
            ),
          (cancelled: BuildCancellation) =>
            exactCutWithCancellation(traced, body, lower(), cancelled)
        ]) {
          const cancelled = cancellation(() => true);
          let thrown: unknown;
          try {
            run(cancelled);
          } catch (error) {
            thrown = error;
          }
          expect(isBuildCancelled(thrown)).toBe(true);
          const refusal = kernelRefusalOf(thrown);
          expect(refusal?.category).toBe('cancelled');
          expect(refusal?.kernelReason).toBeUndefined();
          expect(cancelled.token.isCancelled()).toBe(true);
        }
        expect(serialized).toEqual([]);
        expect(read(kernel, body)).toEqual(before);
      });

      it('answers a build cancelled during the boolean as cancelled', () => {
        // The signal fires while the kernel is inside the refusing boolean:
        // the cancellation is the answer, not the cavity the pair also has.
        let polls = 0;
        const during = cancellation(() => (polls += 1) > 1);
        let thrown: unknown;
        try {
          exactIntersectWithCancellation(
            kernel,
            housing(),
            clipAbove(3),
            during
          );
        } catch (error) {
          thrown = error;
        }
        expect(polls).toBe(2);
        expect(isBuildCancelled(thrown)).toBe(true);
        expect(kernelRefusalOf(thrown)?.kernelReason).toBeUndefined();
      });
    });

    it('keeps a rectangular cavity, opens a crossed one and clips plain stock', () => {
      expect(
        settle(kernel, () => exactIntersect(kernel, pocketed(), clipAbove(3)), {
          volume: 64 * 42 * 13 - RECT,
          shells: [6, 6],
          bounds: [0, 0, 3, 64, 42, 16]
        })
      ).toBe('builds');
      // At z = 8 the clip crosses the cavity, which opens onto the new face
      // as a 3 mm blind bore: no inner shell is left.
      expect(
        settle(kernel, () => exactIntersect(kernel, housing(), clipAbove(8)), {
          volume: 64 * 42 * 8 - Math.PI * 3 ** 2 * 3,
          shells: [8],
          bounds: [0, 0, 8, 64, 42, 16]
        })
      ).toBe('builds');
      expect(
        settle(kernel, () => exactIntersect(kernel, stock(), clipAbove(3)), {
          volume: 64 * 42 * 13,
          shells: [6],
          bounds: [0, 0, 3, 64, 42, 16]
        })
      ).toBe('builds');
    });

    it('says so in the sentence, and no longer advises repositioning', () => {
      let thrown: unknown;
      try {
        exactIntersect(kernel, housing(), clipAbove(3), ['Housing', 'Clip']);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ExactBooleanRefusal);
      const refusal = thrown as ExactBooleanRefusal;
      expect(kernelRefusalRecordOf(refusal)).toEqual({
        family: 'boolean',
        operation: 'intersect',
        category: 'quality_refused',
        code: 'exact_only_unattainable',
        reason: SEALED_CAVITY_REASON
      });
      const [sentence, detail] = refusal.message.split('\n');
      expect(sentence).toBe(
        'Intersect refused: "Housing" and "Clip" could not be intersected exactly because a body has a sealed internal cavity: the same intersect builds once the cavity is ignored. The exact modeling engine cannot carry this sealed cavity through the operation yet.'
      );
      expect(sentence).not.toMatch(/reposition/i);
      expect(detail).toMatch(
        /^Kernel refusal exact_only_unattainable \(quality_refused\): /
      );
    });
  });

  describe('the cavity is named only where it is the cause', () => {
    it('leaves a refusal that the filled body shares without a cause', () => {
      // A ~1 µm sliver contact on the roof refuses with or without the
      // cavity (`exact-boolean-refusal.test.ts`), so the cavity explains
      // nothing and the sentence keeps the category's own words.
      const sliver = () =>
        kernel.copyAndTransformSolid(
          kernel.makeCylinder(3, 10),
          translation(10, 10, 15.999999)
        );
      const plain = exactBooleanOutcome(kernel, 'fuse', stock(), sliver());
      expect(plain.status).toBe('refused');
      let thrown: unknown;
      try {
        exactFuseAll(kernel, [housing(), sliver()], ['Housing', 'Boss']);
      } catch (error) {
        thrown = error;
      }
      const refusal = kernelRefusalOf(thrown);
      expect(refusal?.category).toBe('quality_refused');
      expect(refusal?.kernelReason).toBeUndefined();
      expect(refusal?.message).toContain('Repositioning the overlap');
    });

    it('names no cavity for a pair that has none', () => {
      const a = kernel.makeSphere(1.0, 24);
      const b = kernel.copyAndTransformSolid(
        kernel.makeSphere(1.0, 24),
        translation(0.5, 0, 0)
      );
      let thrown: unknown;
      try {
        exactFuse(kernel, a, b);
      } catch (error) {
        thrown = error;
      }
      expect(kernelRefusalOf(thrown)?.category).toBe('quality_refused');
      expect(kernelRefusalOf(thrown)?.kernelReason).toBeUndefined();
    });

    describe('a tool that lies wholly inside the void', () => {
      // A 1 mm cube at (52, 21, 7): inside the R3 cavity, touching nothing.
      const cube = () => box(1, 1, 1, 52, 21, 7);
      const live = (): BuildCancellation => ({
        signal: { isCancelled: () => false },
        token: new OperationCancellationToken()
      });

      it('answers Intersect as sharing no volume, not as a cavity the engine cannot carry', () => {
        // The pair shares no material, so the answer is nothing. The kernel
        // refuses it as `exact_only_unattainable`, and with the cavity
        // filled the cube overlaps the stock by its whole 1 mm³: a retry
        // that builds, and no evidence that a cavity needed carrying.
        for (const run of [
          () => exactIntersect(kernel, housing(), cube(), ['Housing', 'Cube']),
          () => exactIntersect(kernel, cube(), housing(), ['Housing', 'Cube']),
          () =>
            exactIntersectWithCancellation(kernel, housing(), cube(), live(), [
              'Housing',
              'Cube'
            ])
        ]) {
          let thrown: unknown;
          try {
            run();
          } catch (error) {
            thrown = error;
          }
          expect(thrown).toBeInstanceOf(ExactBooleanRefusal);
          const refusal = thrown as ExactBooleanRefusal;
          expect(kernelRefusalRecordOf(refusal)).toEqual({
            family: 'boolean',
            operation: 'intersect',
            category: 'invalid_input',
            code: EMPTY_INTERSECTION_CODE
          });
          expect(refusal.kernelReason).toBeUndefined();
          expect(refusal.message.split('\n')[0]).toBe(
            'Intersect refused: "Housing" and "Cube" do not overlap, so nothing would be left. Move the bodies so they overlap, then try again.'
          );
        }
      });

      it('answers the same for a round tool that part fills the void', () => {
        // An R1 × 2 cylinder standing inside the R3 cavity.
        const plug = kernel.copyAndTransformSolid(
          kernel.makeCylinder(1, 2),
          translation(52, 21, 7)
        );
        let thrown: unknown;
        try {
          exactIntersect(kernel, housing(), plug);
        } catch (error) {
          thrown = error;
        }
        expect(kernelRefusalOf(thrown)?.kernelCode).toBe(
          EMPTY_INTERSECTION_CODE
        );
        expect(kernelRefusalOf(thrown)?.kernelReason).toBeUndefined();
      });

      it('still names the cavity where the body it should build keeps it', () => {
        // Subtracting the cube removes nothing and uniting it adds an island
        // inside the void: both answers are the housing with its cavity, so
        // the cavity is what the engine could not carry.
        expect(
          settle(kernel, () => exactCut(kernel, housing(), cube()), {
            volume: STOCK - CYLINDER,
            shells: [6, 3],
            bounds: [0, 0, 0, 64, 42, 16]
          })
        ).toBe('refuses');
        expect(
          settle(kernel, () => exactFuse(kernel, housing(), cube()), {
            volume: STOCK - CYLINDER + 1,
            shells: [6, 3, 6],
            bounds: [0, 0, 0, 64, 42, 16]
          })
        ).toBe('refuses');
      });
    });

    it('leaves the probes their plain answer and runs no diagnosis for them', () => {
      const trace: number[] = [];
      const traced = Object.create(kernel) as RemusKernel;
      traced.serializeSolids = (solids: Uint32Array) => {
        trace.push(...solids);
        return kernel.serializeSolids(solids);
      };
      const outcome = exactBooleanOutcome(
        traced,
        'intersect',
        housing(),
        clipAbove(3)
      );
      expect(outcome.status).toBe('refused');
      if (outcome.status === 'refused') {
        expect(outcome.refusal.kernelReason).toBeUndefined();
      }
      expect(trace).toEqual([]);
    });
  });

  it('names the cavity for a refused union member', () => {
    const boss = box(10, 10, 10, 5, 5, 12);
    expect(
      settle(
        kernel,
        () => exactFuseAll(kernel, [housing(), boss], ['Housing', 'Boss']),
        {
          volume: STOCK - CYLINDER + 10 * 10 * 6,
          shells: [11, 3],
          bounds: [0, 0, 0, 64, 42, 22]
        }
      )
    ).toBe('refuses');
  });

  describe('a through hole drilled clear of the sealed cavity', () => {
    // The one boolean found that builds beside a cylindrical cavity: the
    // hole's handle and the stray cavity piece cancel in the Euler count, so
    // the result is accepted. Its material is right.
    const drilled = () =>
      exactCut(
        kernel,
        housing(),
        kernel.copyAndTransformSolid(
          kernel.makeCylinder(2, 30),
          translation(10, 10, -5)
        )
      );

    it('removes exactly the hole and leaves a valid body', () => {
      const result = read(kernel, drilled());
      expect(result.validationErrors).toBe(0);
      expect(result.volume).toBeCloseTo(
        STOCK - CYLINDER - Math.PI * 2 ** 2 * 16,
        3
      );
    });

    // Pinned defect, same cause as the refusals above: the kept cavity is
    // filed in the outer shell (one shell of ten faces in two disconnected
    // sets), which an exact file would write as one CLOSED_SHELL. Until the
    // kernel files it as an inner shell ([7, 3], and no misfiled cavity),
    // the exact writers refuse the body (`misfiled-cavity-export.ts`).
    it('files the kept cavity in the outer shell, which the exact writers refuse', () => {
      const solid = drilled();
      expect(read(kernel, solid).shells).toEqual([10]);
      expect(misfiledCavityCount(kernel, solid)).toBe(1);
      let thrown: unknown;
      try {
        refuseMisfiledCavityExport(kernel, 'STEP', [
          { name: 'Stock', solids: [stock()] },
          { name: 'Housing', solids: [solid] }
        ]);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(MisfiledCavityExportError);
      const refusal = thrown as MisfiledCavityExportError;
      expect(refusal.format).toBe('STEP');
      expect(refusal.bodyNames).toEqual(['Housing']);
      expect(refusal.message).toBe(
        'STEP export refused: "Housing" has a sealed internal cavity that the exact modeling engine recorded as a loose part of the outer surface, which an exact STEP file cannot describe. Export "Housing" as a mesh (STL or 3MF) instead, or remove the cavity before exporting.'
      );
    });

    it('is the same body whichever tool is cut first', () => {
      // No order of the two cuts builds the inner shell on the pin, so the
      // export refusal names no order to try.
      const holeFirst = exactCut(
        kernel,
        exactCut(
          kernel,
          stock(),
          kernel.copyAndTransformSolid(
            kernel.makeCylinder(2, 30),
            translation(10, 10, -5)
          )
        ),
        cylinder()
      );
      expect(read(kernel, holeFirst).shells).toEqual([10]);
      expect(misfiledCavityCount(kernel, holeFirst)).toBe(1);
    });

    it('counts no misfiled cavity in a body whose shells are whole', () => {
      const hole = () =>
        kernel.copyAndTransformSolid(
          kernel.makeCylinder(2, 30),
          translation(10, 10, -5)
        );
      // Plain stock, an inner shell of its own, a through hole, and a hole
      // beside a planar cavity, which the kernel files correctly.
      const holedPocket = exactCut(kernel, pocketed(), hole());
      expect(read(kernel, holedPocket).shells).toEqual([7, 6]);
      for (const solid of [
        stock(),
        housing(),
        pocketed(),
        exactCut(kernel, stock(), hole()),
        holedPocket
      ]) {
        expect(misfiledCavityCount(kernel, solid)).toBe(0);
      }
      expect(() =>
        refuseMisfiledCavityExport(kernel, 'IGES', [
          { name: 'Housing', solids: [housing(), holedPocket] }
        ])
      ).not.toThrow();
    });

    it('leaves two separate pieces in one shell alone', () => {
      // Two boxes 5 mm apart united by the bare kernel: one shell in two
      // face sets, both facing outward. Not a cavity, and not this check's
      // to refuse.
      const pieces = kernel.fuseDetailed(
        box(1, 1, 1, 0, 0, 0),
        box(1, 1, 1, 5, 5, 5)
      );
      expect(pieces.status).toBe('ok');
      if (pieces.status !== 'ok') return;
      expect(read(kernel, pieces.value).shells).toEqual([12]);
      expect(misfiledCavityCount(kernel, pieces.value)).toBe(0);
    });
  });

  it('diagnoses in a kernel of its own: the document arena is neither grown nor scanned', () => {
    const arena = (): { allocatedSlots: number; retiredSlots: number } => {
      const stats = JSON.parse(
        (
          kernel as unknown as { checkpointMemoryStats(): string }
        ).checkpointMemoryStats()
      ) as { allocatedSlots: number; retiredSlots: number };
      return {
        allocatedSlots: stats.allocatedSlots,
        retiredSlots: stats.retiredSlots
      };
    };
    const body = housing();
    const clip = clipAbove(3);
    const outcome = exactBooleanOutcome(kernel, 'intersect', body, clip);
    expect(outcome.status).toBe('refused');
    if (outcome.status !== 'refused') return;
    const before = read(kernel, body);
    const slots = arena();

    // Every way the diagnosis could allocate in, or retire from, the
    // document's kernel. `deleteSolid` scans the live arena for references,
    // which is what made a refusal cost grow with the document.
    const calls: string[] = [];
    const traced = Object.create(kernel) as RemusKernel;
    for (const name of [
      'copySolid',
      'solidFromShell',
      'deleteSolid',
      'cutDetailed',
      'fuseDetailed',
      'intersectDetailed',
      'deserializeSolids'
    ]) {
      (traced as unknown as Record<string, unknown>)[name] = () => {
        calls.push(name);
        throw new Error(`the diagnosis called ${name} on the document kernel`);
      };
    }
    for (let run = 0; run < 5; run += 1) {
      expect(
        withSealedCavityCause(traced, outcome.refusal, body, clip).kernelReason
      ).toBe(SEALED_CAVITY_REASON);
    }
    expect(calls).toEqual([]);
    expect(arena()).toEqual(slots);
    expect(read(kernel, body)).toEqual(before);
    expect(kernel.volume(clip, DEFLECTION)).toBeCloseTo(84 * 62 * 32, 3);
  });

  describe('#2384 and #2386: Split and Draft on a body with a sealed cavity', () => {
    it('refuses Split by naming the cavity shells, wherever the plane is', () => {
      // The typed cause is read from this sentence
      // (`remus-operation-refusal.ts`); a kernel that words it differently,
      // or starts splitting the body, fails here.
      for (const z of [3, 8]) {
        expect(() => kernel.split(housing(), 0, 0, z, 0, 0, 1)).toThrowError(
          'split: unsupported configuration: solid has 1 cavity shell(s); split only operates on the outer shell'
        );
      }
      const halves = Array.from(
        kernel.split(stock(), 0, 0, 8, 0, 0, 1),
        (half) => read(kernel, half)
      );
      expect(halves.map((half) => half.shells)).toEqual([[6], [6]]);
      for (const half of halves) {
        expect(half.validationErrors).toBe(0);
        expect(half.volume).toBeCloseTo(STOCK / 2, 3);
      }
    });

    it('refuses Draft with the typed cavity cause and leaves the body as it was', () => {
      const body = housing();
      const before = read(kernel, body);
      const front = Array.from(kernel.getSolidFaces(body)).filter((face) => {
        try {
          return kernel.getFaceNormal(face)[1]! < -0.99;
        } catch {
          return false;
        }
      });
      expect(front).toHaveLength(1);
      for (const angleDegrees of [3, 1]) {
        let thrown: unknown;
        try {
          createRemusModelingOperations(kernel).draft({
            targetSolid: body,
            faces: front,
            pullDirection: { x: 0, y: 0, z: 1 },
            neutralPoint: { x: 0, y: 0, z: 0 },
            angleDegrees
          });
        } catch (error) {
          thrown = error;
        }
        expect(kernelRefusalRecordOf(thrown)).toEqual({
          family: 'modeling',
          category: 'unsupported',
          code: 'draft_refused',
          reason: SEALED_CAVITY_REASON
        });
        expect((thrown as Error).message).toBe(
          'Remus draft refused: draft: unsupported configuration: solid has 1 cavity shell(s); draft only operates on the outer shell'
        );
      }
      expect(read(kernel, body)).toEqual(before);
    });
  });
});
