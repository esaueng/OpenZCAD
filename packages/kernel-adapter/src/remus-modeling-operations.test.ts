import { RemusKernel } from './remus-runtime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  inspectTriangleMeshClosure,
  isClosedConsistentlyOrientedMesh
} from './boolean-result-validation';
import { KernelRefusal } from './kernel-refusal';
import { createRemusModelingOperations } from './remus-modeling-operations';

const DEFLECTION = 0.001;

interface SolidReading {
  readonly bounds: number[];
  readonly faces: number[];
  readonly volume: number;
  readonly validationErrors: number;
}

function readSolid(kernel: RemusKernel, solid: number): SolidReading {
  return {
    bounds: Array.from(kernel.boundingBox(solid)),
    faces: Array.from(kernel.getSolidFaces(solid)),
    volume: kernel.volume(solid, DEFLECTION),
    validationErrors: kernel.validateSolid(solid)
  };
}

function topFace(kernel: RemusKernel, solid: number): number {
  const matches = Array.from(kernel.getSolidFaces(solid)).filter((face) => {
    const normal = Array.from(kernel.getFaceNormal(face));
    return (
      Math.abs(normal[0] ?? 0) < 1e-12 &&
      Math.abs(normal[1] ?? 0) < 1e-12 &&
      Math.abs((normal[2] ?? 0) - 1) < 1e-12
    );
  });
  if (matches.length !== 1) {
    throw new Error(`Expected one top face and found ${matches.length}.`);
  }
  return matches[0]!;
}

function sortedVertexPositions(kernel: RemusKernel, solid: number): number[][] {
  return Array.from(kernel.getSolidVertices(solid), (vertex) =>
    Array.from(kernel.getVertexPosition(vertex), (coordinate) =>
      Number(coordinate.toFixed(9))
    )
  ).sort((left, right) => {
    for (let index = 0; index < 3; index += 1) {
      const difference = left[index]! - right[index]!;
      if (difference !== 0) {
        return difference;
      }
    }
    return 0;
  });
}

describe('Remus modeling operations', () => {
  let kernel: RemusKernel;

  beforeEach(() => {
    kernel = new RemusKernel();
  });

  afterEach(() => {
    kernel.free();
  });

  it('mirrors a box across a translated, rotated plane without changing the input', () => {
    const source = kernel.makeBox(10, 20, 30);
    const before = readSolid(kernel, source);
    const operations = createRemusModelingOperations(kernel);
    const inverseSqrtTwo = 1 / Math.sqrt(2);

    const mirrored = operations.mirror({
      targetSolid: source,
      planePoint: { x: 20, y: 10, z: 5 },
      planeNormal: { x: inverseSqrtTwo, y: inverseSqrtTwo, z: 0 }
    });

    expect(mirrored).not.toBe(source);
    expect(readSolid(kernel, source)).toEqual(before);
    const mirroredReading = readSolid(kernel, mirrored);
    expect(mirroredReading.validationErrors).toBe(0);
    expect(mirroredReading.volume).toBeCloseTo(6000, 8);
    mirroredReading.bounds.forEach((coordinate, index) => {
      expect(coordinate).toBeCloseTo([10, 20, 0, 30, 30, 30][index]!, 8);
    });
    expect(sortedVertexPositions(kernel, mirrored)).toEqual([
      [10, 20, 0],
      [10, 20, 30],
      [10, 30, 0],
      [10, 30, 30],
      [30, 20, 0],
      [30, 20, 30],
      [30, 30, 0],
      [30, 30, 30]
    ]);
  });

  it('shells a box through a unique opening face without changing the input', () => {
    const source = kernel.makeBox(10, 20, 30);
    const before = readSolid(kernel, source);
    const operations = createRemusModelingOperations(kernel);

    const shelled = operations.shell({
      targetSolid: source,
      thickness: 1,
      openingFaces: [topFace(kernel, source)]
    });

    const output = readSolid(kernel, shelled);
    expect(readSolid(kernel, source)).toEqual(before);
    expect(output.validationErrors).toBe(0);
    expect(output.bounds).toEqual(before.bounds);
    expect(output.faces.length).toBeGreaterThan(before.faces.length);
    expect(output.volume).toBeGreaterThan(0);
    expect(output.volume).toBeLessThan(before.volume);
  });

  it('offsets a box outward with offsetSolidV2 without changing the input', () => {
    const source = kernel.makeBox(10, 20, 30);
    const before = readSolid(kernel, source);
    const operations = createRemusModelingOperations(kernel);

    const offset = operations.offsetSolid({ targetSolid: source, distance: 1 });

    expect(readSolid(kernel, source)).toEqual(before);
    const offsetReading = readSolid(kernel, offset);
    expect(offsetReading.validationErrors).toBe(0);
    expect(offsetReading.volume).toBeCloseTo(8448, 8);
    offsetReading.bounds.forEach((coordinate, index) => {
      expect(coordinate).toBeCloseTo([-1, -1, -1, 11, 21, 31][index]!, 8);
    });
  });

  it('refuses a mirror whose output does not preserve the input volume', () => {
    // A reflection is rigid, so this preflight only ever fires on a broken
    // kernel — which is why nothing built from real geometry can exercise it.
    // `test/modeling-operation-preflight.test.ts` used to, on a heat sink the
    // old tessellator measured differently before and after reflecting; that
    // was a measurement defect and it is fixed, so the guard needs its own
    // cover or retiring it becomes invisible. A kernel that answers `mirror`
    // with a differently sized solid must be refused by name.
    const source = kernel.makeBox(10, 20, 30);
    const wrong = kernel.makeBox(10, 20, 29);
    const brokenKernel = {
      ...kernel,
      mirror: () => wrong,
      shell: kernel.shell.bind(kernel),
      offsetSolidV2: kernel.offsetSolidV2.bind(kernel),
      draft: kernel.draft.bind(kernel),
      thicken: kernel.thicken.bind(kernel),
      boundingBox: kernel.boundingBox.bind(kernel),
      getSolidFaces: kernel.getSolidFaces.bind(kernel),
      getSolidShells: kernel.getSolidShells.bind(kernel),
      validateSolid: kernel.validateSolid.bind(kernel),
      volume: kernel.volume.bind(kernel)
    };
    const operations = createRemusModelingOperations(brokenKernel);

    expect(() =>
      operations.mirror({
        targetSolid: source,
        planePoint: { x: 0, y: 0, z: 0 },
        planeNormal: { x: 1, y: 0, z: 0 }
      })
    ).toThrow(/did not preserve exact solid volume/);
    // A kernel that returns the input handle is refused before the volume
    // gate, so the two failure modes stay distinguishable.
    expect(() =>
      createRemusModelingOperations({
        ...brokenKernel,
        mirror: () => source
      }).mirror({
        targetSolid: source,
        planePoint: { x: 0, y: 0, z: 0 },
        planeNormal: { x: 1, y: 0, z: 0 }
      })
    ).toThrow(/did not return a new solid handle/);
    // The real kernel passes the same gate on the same box.
    expect(
      readSolid(
        kernel,
        createRemusModelingOperations(kernel).mirror({
          targetSolid: source,
          planePoint: { x: 0, y: 0, z: 0 },
          planeNormal: { x: 1, y: 0, z: 0 }
        })
      ).volume
    ).toBeCloseTo(6000, 8);
  });

  describe('mirror volume readings measured on the tessellation', () => {
    // `kernel.volume` falls back to the mesh for faces outside its exact
    // integrator and does not say so. A reflected copy's facets sit
    // differently, so two sampled readings of congruent solids differ by a
    // deflection-dependent amount (a periodic-spline shaft read 68912.5825
    // against 68912.5106 at 0.024 under Remus 2026.1.130). These kernels
    // answer with such readings: `error(d)` is the sampled reading's
    // deflection-dependent error, which shrinks as the mesh is refined.
    function sampledKernel(
      volumeOf: (solid: number, deflection: number) => number,
      mirrorTo: number
    ) {
      return {
        ...kernel,
        mirror: () => mirrorTo,
        shell: kernel.shell.bind(kernel),
        offsetSolidV2: kernel.offsetSolidV2.bind(kernel),
        draft: kernel.draft.bind(kernel),
        thicken: kernel.thicken.bind(kernel),
        boundingBox: kernel.boundingBox.bind(kernel),
        getSolidFaces: kernel.getSolidFaces.bind(kernel),
        getSolidShells: kernel.getSolidShells.bind(kernel),
        validateSolid: kernel.validateSolid.bind(kernel),
        volume: volumeOf
      };
    }
    const mirrorX = {
      planePoint: { x: 0, y: 0, z: 0 },
      planeNormal: { x: 1, y: 0, z: 0 }
    };

    it('accepts congruent solids whose sampled readings converge', () => {
      const source = kernel.makeBox(10, 20, 30);
      const reflected = kernel.makeBox(10, 20, 30);
      // Both readings carry an error of order d^2 times the solid's size,
      // with different constants for the two facet layouts.
      const operations = createRemusModelingOperations(
        sampledKernel(
          (solid, deflection) =>
            6000 - (solid === source ? 4e5 : 3.9e5) * deflection ** 2,
          reflected
        )
      );

      expect(operations.mirror({ targetSolid: source, ...mirrorX })).toBe(
        reflected
      );
    });

    it('refuses a wrong solid whose sampled difference does not shrink', () => {
      const source = kernel.makeBox(10, 20, 30);
      const wrong = kernel.makeBox(10, 20, 29);
      const operations = createRemusModelingOperations(
        sampledKernel(
          (solid, deflection) =>
            (solid === source ? 6000 : 5800) - 4e5 * deflection ** 2,
          wrong
        )
      );

      expect(() =>
        operations.mirror({ targetSolid: source, ...mirrorX })
      ).toThrow(/did not preserve exact solid volume.*sampling/);
    });

    it('keeps the refusal when the finer reading fails', () => {
      const source = kernel.makeBox(10, 20, 30);
      const reflected = kernel.makeBox(10, 20, 30);
      const coarse = 30 * 1e-4;
      const operations = createRemusModelingOperations(
        sampledKernel((solid, deflection) => {
          if (deflection < coarse) {
            throw new Error('tessellation failed');
          }
          return solid === source ? 6000 : 5999.9;
        }, reflected)
      );

      expect(() =>
        operations.mirror({ targetSolid: source, ...mirrorX })
      ).toThrow(/did not preserve exact solid volume/);
    });
  });

  it('rejects invalid mirror planes and zero or non-finite distances', () => {
    const source = kernel.makeBox(10, 20, 30);
    const operations = createRemusModelingOperations(kernel);
    const point = { x: 0, y: 0, z: 0 };

    expect(() =>
      operations.mirror({
        targetSolid: source,
        planePoint: point,
        planeNormal: { x: 0, y: 0, z: 0 }
      })
    ).toThrow(/normalized/);
    expect(() =>
      operations.mirror({
        targetSolid: source,
        planePoint: { x: Number.NaN, y: 0, z: 0 },
        planeNormal: { x: 1, y: 0, z: 0 }
      })
    ).toThrow(/finite coordinates/);
    expect(() =>
      operations.mirror({
        targetSolid: source,
        planePoint: point,
        planeNormal: { x: 2, y: 0, z: 0 }
      })
    ).toThrow(/normalized/);
    for (const thickness of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        operations.shell({
          targetSolid: source,
          thickness,
          openingFaces: [topFace(kernel, source)]
        })
      ).toThrow(/finite and positive/);
    }
    for (const distance of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        operations.offsetSolid({ targetSolid: source, distance })
      ).toThrow(/finite and positive/);
    }
  });

  it('rejects empty, duplicate, foreign, and invalid opening face handles', () => {
    const source = kernel.makeBox(10, 20, 30);
    const other = kernel.makeBox(4, 4, 4);
    const opening = topFace(kernel, source);
    const foreign = topFace(kernel, other);
    const operations = createRemusModelingOperations(kernel);

    expect(() =>
      operations.shell({ targetSolid: source, thickness: 1, openingFaces: [] })
    ).toThrow(/at least one/);
    expect(() =>
      operations.shell({
        targetSolid: source,
        thickness: 1,
        openingFaces: [opening, opening]
      })
    ).toThrow(/unique/);
    expect(() =>
      operations.shell({
        targetSolid: source,
        thickness: 1,
        openingFaces: [foreign]
      })
    ).toThrow(/does not belong/);
    expect(() =>
      operations.shell({
        targetSolid: source,
        thickness: 1,
        openingFaces: [Number.NaN]
      })
    ).toThrow(/safe integer/);
  });

  it('refuses oversized walls before calling the kernel', () => {
    const source = kernel.makeBox(10, 20, 30);
    const before = readSolid(kernel, source);
    const operations = createRemusModelingOperations(kernel);

    expect(() =>
      operations.shell({
        targetSolid: source,
        thickness: 5,
        openingFaces: [topFace(kernel, source)]
      })
    ).toThrow(/oversized/);
    expect(readSolid(kernel, source)).toEqual(before);
  });

  describe('a shell wall is limited by the walls left standing (#2153)', () => {
    const face = (solid: number, normal: readonly number[]): number => {
      const matches = Array.from(kernel.getSolidFaces(solid)).filter(
        (candidate) =>
          kernel.getSurfaceType(candidate) === 'plane' &&
          Array.from(kernel.getFaceNormal(candidate)).every(
            (value, axis) => Math.abs(value - normal[axis]!) < 1e-12
          )
      );
      expect(matches).toHaveLength(1);
      return matches[0]!;
    };

    it('builds an open-top tray whose floor is thicker than half the height', () => {
      const source = kernel.makeBox(84, 56, 30);
      const before = readSolid(kernel, source);
      const operations = createRemusModelingOperations(kernel);
      for (const wall of [14.9, 16, 27.9]) {
        const tray = readSolid(
          kernel,
          operations.shell({
            targetSolid: source,
            thickness: wall,
            openingFaces: [face(source, [0, 0, 1])]
          })
        );
        expect(tray.validationErrors).toBe(0);
        // The box less the pocket the three pairs of walls and the floor
        // leave; 123,648 at 16 mm, the issue's subtracted control.
        expect(tray.volume).toBeCloseTo(
          84 * 56 * 30 - (84 - 2 * wall) * (56 - 2 * wall) * (30 - wall),
          6
        );
        expect(tray.bounds).toEqual(before.bounds);
      }
      expect(readSolid(kernel, source)).toEqual(before);
    });

    it('counts no wall along an axis opened at both ends', () => {
      const source = kernel.makeBox(84, 56, 30);
      const sleeve = readSolid(
        kernel,
        createRemusModelingOperations(kernel).shell({
          targetSolid: source,
          thickness: 16,
          openingFaces: [face(source, [0, 0, 1]), face(source, [0, 0, -1])]
        })
      );
      expect(sleeve.validationErrors).toBe(0);
      expect(sleeve.volume).toBeCloseTo(84 * 56 * 30 - 52 * 24 * 30, 6);
    });

    it('still refuses a wall the standing walls cannot fit, before the kernel', () => {
      const source = kernel.makeBox(84, 56, 30);
      const before = readSolid(kernel, source);
      const shell = vi.spyOn(kernel, 'shell');
      const operations = createRemusModelingOperations(kernel);
      for (const [normal, wall] of [
        // A side opened: the floor and the top both stand along the height.
        [[1, 0, 0], 16],
        [[1, 0, 0], 15],
        // The top opened: the two side walls fill the 56 mm width at 28,
        // and the floor alone fills the height at 30.
        [[0, 0, 1], 28],
        [[0, 0, 1], 30]
      ] as const) {
        expect(() =>
          operations.shell({
            targetSolid: source,
            thickness: wall,
            openingFaces: [face(source, normal)]
          })
        ).toThrow(/oversized/);
      }
      expect(shell).not.toHaveBeenCalled();
      expect(readSolid(kernel, source)).toEqual(before);
    });

    it('keeps the closed-body rule for a kernel that cannot read the opening', () => {
      const source = kernel.makeBox(84, 56, 30);
      const top = face(source, [0, 0, 1]);
      const blind = {
        mirror: kernel.mirror.bind(kernel),
        shell: kernel.shell.bind(kernel),
        offsetSolidV2: kernel.offsetSolidV2.bind(kernel),
        draft: kernel.draft.bind(kernel),
        thicken: kernel.thicken.bind(kernel),
        boundingBox: kernel.boundingBox.bind(kernel),
        getSolidFaces: kernel.getSolidFaces.bind(kernel),
        getSolidShells: kernel.getSolidShells.bind(kernel),
        validateSolid: kernel.validateSolid.bind(kernel),
        volume: kernel.volume.bind(kernel)
      };
      const operations = createRemusModelingOperations(blind);
      expect(() =>
        operations.shell({
          targetSolid: source,
          thickness: 16,
          openingFaces: [top]
        })
      ).toThrow(/oversized/);
      expect(
        readSolid(
          kernel,
          operations.shell({
            targetSolid: source,
            thickness: 14.9,
            openingFaces: [top]
          })
        ).validationErrors
      ).toBe(0);
    });
  });

  describe('a refused shell carries the cause its B-rep proves', () => {
    const planes = (solid: number, normal: readonly number[]): number[] =>
      Array.from(kernel.getSolidFaces(solid)).filter(
        (candidate) =>
          kernel.getSurfaceType(candidate) === 'plane' &&
          Array.from(kernel.getFaceNormal(candidate)).every(
            (value, axis) => Math.abs(value - normal[axis]!) < 1e-12
          )
      );
    const refusal = (run: () => unknown): KernelRefusal => {
      try {
        run();
      } catch (error) {
        expect(error).toBeInstanceOf(KernelRefusal);
        return error as KernelRefusal;
      }
      throw new Error('The shell was expected to be refused.');
    };
    /** R22 over z 0..20 united with R14 over z 18..44 (#2240). */
    const stepped = (): { solid: number; ends: number[] } => {
      const wide = kernel.makeCylinder(22, 20);
      const narrow = kernel.makeCylinder(14, 26);
      kernel.transformSolid(
        narrow,
        Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 18, 0, 0, 0, 1)
      );
      const solid = kernel.fuse(wide, narrow);
      const level = (candidate: number) =>
        kernel.getVertexPosition(kernel.getFaceVertices(candidate)[0]!)[2]!;
      return {
        solid,
        ends: [
          ...planes(solid, [0, 0, -1]),
          ...planes(solid, [0, 0, 1]).filter(
            (candidate) => Math.abs(level(candidate) - 44) < 1e-9
          )
        ]
      };
    };

    /** A valid shell of `solid` with a closed display mesh, read back. */
    const built = (
      solid: number,
      thickness: number,
      openingFaces: readonly number[]
    ): SolidReading => {
      const shelled = createRemusModelingOperations(kernel).shell({
        targetSolid: solid,
        thickness,
        openingFaces
      });
      const mesh = kernel.tessellateSolid(shelled, 0.05);
      try {
        expect(
          isClosedConsistentlyOrientedMesh(
            inspectTriangleMeshClosure(mesh.positions, mesh.indices)
          )
        ).toBe(true);
      } finally {
        mesh.free();
      }
      const reading = readSolid(kernel, shelled);
      expect(reading.validationErrors).toBe(0);
      return reading;
    };

    it('opens faces of a box that share an edge, in either order (#2239)', () => {
      const source = kernel.makeBox(60, 44, 26);
      const before = readSolid(kernel, source);
      const top = planes(source, [0, 0, 1])[0]!;
      const right = planes(source, [1, 0, 0])[0]!;
      const front = planes(source, [0, -1, 0])[0]!;
      for (const [openingFaces, t, cavity] of [
        [[top, right], 4, 56 * 36 * 22],
        [[right, top], 4, 56 * 36 * 22],
        [[right, top], 0.5, 59.5 * 43 * 25.5],
        [[top, right, front], 4, 56 * 40 * 22]
      ] as const) {
        const shelled = built(source, t, openingFaces);
        expect(shelled.volume).toBeCloseTo(60 * 44 * 26 - cavity, 6);
        expect(shelled.bounds).toEqual(before.bounds);
      }
      expect(readSolid(kernel, source)).toEqual(before);
    });

    /** The 60 x 44 x 26 box less `tool`, moved to x, y, z. */
    const cutBox = (tool: number, x: number, y: number, z: number): number => {
      kernel.transformSolid(
        tool,
        Float64Array.of(1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1)
      );
      return kernel.cut(kernel.makeBox(60, 44, 26), tool);
    };

    it('names openings that share an edge where the kernel cannot close their rim', () => {
      const source = cutBox(kernel.makeCylinder(5, 60), 25, 20, -10);
      const before = readSolid(kernel, source);
      const counts = Array.from(kernel.getEntityCounts(source));
      const operations = createRemusModelingOperations(kernel);
      const top = planes(source, [0, 0, 1])[0]!;
      const right = planes(source, [1, 0, 0])[0]!;
      for (const [openingFaces, thickness] of [
        [[top, right], 4],
        [[right, top], 4],
        [[right, top], 0.5]
      ] as const) {
        const refused = refusal(() =>
          operations.shell({ targetSolid: source, thickness, openingFaces })
        );
        expect(refused).toMatchObject({
          family: 'modeling',
          category: 'unsupported',
          kernelCode: 'shell_refused',
          kernelReason: 'adjacent_openings'
        });
        expect(refused.limit).toBeUndefined();
        expect(refused.builds).toBeUndefined();
        expect(refused.message).toMatch(/^Remus shell refused: shell: /);
      }
      // The half-thick trials left nothing behind.
      expect(readSolid(kernel, source)).toEqual(before);
      expect(Array.from(kernel.getEntityCounts(source))).toEqual(counts);
    });

    it('says a thinner wall builds where one does, not that the openings share an edge', () => {
      // A 20 x 15 pocket 16 mm deep, 12 mm from the wall beside it: two 6 mm
      // walls fill the gap between them, two 3 mm ones do not.
      const source = cutBox(kernel.makeBox(20, 15, 30), 20, 12, 10);
      const openingFaces = [
        planes(source, [0, 0, 1]).find(
          (face) =>
            Math.abs(
              kernel.getVertexPosition(kernel.getFaceVertices(face)[0]!)[2]! -
                26
            ) < 1e-9
        )!,
        planes(source, [1, 0, 0]).find(
          (face) =>
            Math.abs(
              kernel.getVertexPosition(kernel.getFaceVertices(face)[0]!)[0]! -
                60
            ) < 1e-9
        )!
      ];
      const refused = refusal(() =>
        createRemusModelingOperations(kernel).shell({
          targetSolid: source,
          thickness: 6,
          openingFaces
        })
      );
      expect(refused.kernelReason).toBe('thinner_wall_builds');
      expect(refused.builds).toBe(3);
      expect(built(source, 3, openingFaces).volume).toBeCloseTo(
        60 * 44 * 26 - 20 * 15 * 16 - (57 * 38 * 23 - 26 * 21 * (26 - 10 + 3)),
        6
      );
    });

    /** The top edges of a solid whose ends all satisfy `at`. */
    const topEdges = (
      solid: number,
      z: number,
      at: (x: number, y: number) => boolean
    ): Uint32Array =>
      Uint32Array.from(
        Array.from(kernel.getSolidEdges(solid)).filter((candidate) => {
          const ends = kernel.getEdgeVertices(candidate);
          return (
            Math.abs(ends[2]! - z) < 1e-9 &&
            Math.abs(ends[5]! - z) < 1e-9 &&
            at(ends[0]!, ends[1]!) &&
            at(ends[3]!, ends[4]!)
          );
        })
      );

    it('refuses a wall thinner than a fillet that runs into the opened face (#1630)', () => {
      // The kernel builds these with the wall run straight up through the
      // fillet, so that it thins to nothing short of the opened face.
      const plate = kernel.makeBox(65, 40, 10);
      const straight = kernel.fillet(
        plate,
        topEdges(plate, 10, (x) => x === 0),
        2
      );
      const puck = kernel.makeCylinder(20, 15);
      const round = kernel.fillet(
        puck,
        topEdges(puck, 15, () => true),
        2
      );
      for (const solid of [straight, round]) {
        const before = readSolid(kernel, solid);
        const counts = Array.from(kernel.getEntityCounts(solid));
        for (const thickness of [0.5, 1, 1.99]) {
          const refused = refusal(() =>
            createRemusModelingOperations(kernel).shell({
              targetSolid: solid,
              thickness,
              openingFaces: planes(solid, [0, 0, 1])
            })
          );
          expect(refused).toMatchObject({
            family: 'modeling',
            category: 'unsupported',
            kernelCode: 'shell_refused',
            kernelReason: 'rounded_face_at_opening'
          });
          expect(refused.builds).toBeCloseTo(2, 9);
          expect(refused.limit).toBeUndefined();
        }
        expect(readSolid(kernel, solid)).toEqual(before);
        expect(Array.from(kernel.getEntityCounts(solid))).toEqual(counts);
      }
    });

    it('builds a wall at least as thick as a fillet that runs into the opened face', () => {
      const lost = 2 * 2 * (1 - Math.PI / 4);
      for (const thickness of [2, 3, 4]) {
        const plate = kernel.makeBox(65, 40, 10);
        const straight = kernel.fillet(
          plate,
          topEdges(plate, 10, (x) => x === 0),
          2
        );
        expect(
          built(straight, thickness, planes(straight, [0, 0, 1])).volume
        ).toBeCloseTo(
          65 * 40 * 10 -
            lost * 40 -
            (65 - 2 * thickness) * (40 - 2 * thickness) * (10 - thickness),
          6
        );
        const cylinder = kernel.makeCylinder(20, 15);
        const round = kernel.fillet(
          cylinder,
          topEdges(cylinder, 15, () => true),
          2
        );
        const whole = kernel.volume(round, 0.001);
        // Pappus: the corner the fillet took off, at its own centroid.
        expect(whole).toBeCloseTo(
          Math.PI * 20 * 20 * 15 -
            2 * Math.PI * (2 * 2 * 19 - (Math.PI * 18 + (4 * 2) / 3) * 1),
          6
        );
        expect(
          built(round, thickness, planes(round, [0, 0, 1])).volume
        ).toBeCloseTo(
          whole - Math.PI * (20 - thickness) ** 2 * (15 - thickness),
          6
        );
      }
    });

    it('leaves the foot of a step that runs into the opened face to the kernel', () => {
      // The fillet stands on the opened floor, not under it: the wall behind
      // it would be thicker, not thinner, and the kernel still refuses.
      const step = kernel.fuse(
        kernel.makeBox(50, 50, 15),
        kernel.makeBox(20, 50, 30)
      );
      const solid = kernel.fillet(
        step,
        topEdges(step, 15, (x) => x === 20),
        2
      );
      const floor = planes(solid, [0, 0, 1]).filter(
        (face) =>
          Math.abs(
            kernel.getVertexPosition(kernel.getFaceVertices(face)[0]!)[2]! - 15
          ) < 1e-9
      );
      for (const thickness of [1, 3]) {
        const refused = refusal(() =>
          createRemusModelingOperations(kernel).shell({
            targetSolid: solid,
            thickness,
            openingFaces: floor
          })
        );
        expect(refused.kernelReason).toBe('rounded_face_at_opening');
        expect(refused.builds).toBeUndefined();
        expect(refused.message).toContain('lies in none of the opened faces');
      }
    });

    it('does not take a fillet across the opened face for one that runs into it', () => {
      const plate = kernel.makeBox(65, 40, 10);
      const operations = createRemusModelingOperations(kernel);
      // A fillet that only crosses the opened face, on a vertical edge, is
      // no obstacle, and is not read as one: the shell builds.
      const corner = Array.from(kernel.getSolidEdges(plate)).filter(
        (candidate) => {
          const ends = kernel.getEdgeVertices(candidate);
          return (
            ends[0] === 0 && ends[3] === 0 && ends[1] === 0 && ends[4] === 0
          );
        }
      );
      const rounded = kernel.fillet(plate, Uint32Array.from(corner), 2);
      expect(
        readSolid(
          kernel,
          operations.shell({
            targetSolid: rounded,
            thickness: 3,
            openingFaces: planes(rounded, [0, 0, 1])
          })
        ).validationErrors
      ).toBe(0);
    });

    it('names the wall that fills a round section, and the wall to stay under (#2240)', () => {
      const { solid, ends } = stepped();
      const before = readSolid(kernel, solid);
      const counts = Array.from(kernel.getEntityCounts(solid));
      const operations = createRemusModelingOperations(kernel);
      for (const thickness of [14, 15, 20]) {
        const refused = refusal(() =>
          operations.shell({
            targetSolid: solid,
            thickness,
            openingFaces: ends
          })
        );
        expect(refused).toMatchObject({
          category: 'unsupported',
          kernelCode: 'shell_refused',
          kernelReason: 'wall_closes_round_section'
        });
        expect(refused.limit).toBeCloseTo(14, 12);
      }
      // The trial shell that proved it left nothing behind.
      expect(readSolid(kernel, solid)).toEqual(before);
      expect(Array.from(kernel.getEntityCounts(solid))).toEqual(counts);
      // And a wall under the limit builds, as the refusal says.
      const bored = readSolid(
        kernel,
        operations.shell({
          targetSolid: solid,
          thickness: 13.99,
          openingFaces: ends
        })
      );
      expect(bored.validationErrors).toBe(0);
      expect(bored.volume).toBeCloseTo(
        Math.PI *
          (22 * 22 * 20 + 14 * 14 * 24 - 8.01 ** 2 * 6.01 - 0.01 ** 2 * 37.99),
        2
      );
    });

    it('names no cause it has not proved', () => {
      // Opened through the narrow end alone, a wall just under 14 mm is
      // refused as well, so "thinner than 14" would be false: no cause.
      const { solid, ends } = stepped();
      const operations = createRemusModelingOperations(kernel);
      const refused = refusal(() =>
        operations.shell({
          targetSolid: solid,
          thickness: 14,
          openingFaces: [ends[1]!]
        })
      );
      expect(refused.kernelCode).toBe('shell_refused');
      expect(refused.kernelReason).toBeUndefined();
      expect(refused.limit).toBeUndefined();
    });

    it('does not read a coplanar seam between two openings as a shared edge', () => {
      // A 44 x 44 x 20 box under a centred R14 post (z 18..44), with a 4 mm
      // square imprinted on the bottom. The square and the face around it
      // are one opening in one plane: the edges between them are a seam in
      // that plane, not an edge the rim has to turn, and the body shells
      // through the bottom and the post's cap like the #2240 one does.
      const post = kernel.makeCylinder(14, 26);
      kernel.transformSolid(
        post,
        Float64Array.of(1, 0, 0, 22, 0, 1, 0, 22, 0, 0, 1, 18, 0, 0, 0, 1)
      );
      const fused = kernel.fuse(kernel.makeBox(44, 44, 20), post);
      const imprinted = JSON.parse(
        kernel.imprintPlanarPolygon(
          fused,
          planes(fused, [0, 0, -1])[0]!,
          Float64Array.of(20, 20, 0, 24, 20, 0, 24, 24, 0, 20, 24, 0)
        )
      ) as { solid: number; innerFace: number; surroundFace: number };
      const solid = imprinted.solid;
      const bottom = planes(solid, [0, 0, -1]);
      expect([...bottom].sort()).toEqual(
        [imprinted.innerFace, imprinted.surroundFace].sort()
      );
      const openingFaces = [...bottom, ...planes(solid, [0, 0, 1])].filter(
        (candidate) =>
          bottom.includes(candidate) ||
          Math.abs(
            kernel.getVertexPosition(
              kernel.getFaceVertices(candidate)[0]!
            )[2]! - 44
          ) < 1e-9
      );
      expect(openingFaces).toHaveLength(3);
      const operations = createRemusModelingOperations(kernel);
      const refused = refusal(() =>
        operations.shell({ targetSolid: solid, thickness: 14, openingFaces })
      );
      // Not `adjacent_openings`: a wall just under 14 mm builds.
      expect(refused).toMatchObject({
        category: 'unsupported',
        kernelCode: 'shell_refused',
        kernelReason: 'wall_closes_round_section'
      });
      expect(refused.limit).toBeCloseTo(14, 12);
      // And the thinner wall does help: 13.986 mm builds.
      const bored = readSolid(
        kernel,
        operations.shell({
          targetSolid: solid,
          thickness: 13.986,
          openingFaces
        })
      );
      expect(bored.validationErrors).toBe(0);
      expect(bored.volume).toBeCloseTo(
        44 * 44 * 20 +
          Math.PI * 14 * 14 * 24 -
          16.028 ** 2 * 6.014 -
          Math.PI * 0.014 ** 2 * 37.986,
        2
      );
      // With a side opened as well the seam changes nothing either: the
      // openings share a real edge with it, and the shell is exact.
      expect(
        built(solid, 4, [...bottom, planes(solid, [1, 0, 0])[0]!]).volume
      ).toBeCloseTo(
        44 * 44 * 20 +
          Math.PI * 14 * 14 * 24 -
          40 * 36 * 16 -
          Math.PI * 10 * 10 * 24,
        6
      );
    });

    it('reads two roof faces a hair off one plane the same in either order', () => {
      // A 30 mm profile whose roof rises 0.000025 mm over its first 28 mm
      // and is flat over the last 2, extruded 20 mm. The two roof faces are
      // within the angle tolerance of parallel, and the flat face's
      // centroid lies within tolerance of the sloped plane, but the sloped
      // face's centroid stands 0.0000125 mm off the flat plane: not one
      // plane, so their shared edge is one the rim has to turn, whichever
      // face is picked first. Reading only the first face's plane said
      // nothing for the sloped face first.
      const rise = 0.000025;
      const solid = kernel.extrude(
        kernel.makePolygon(
          Float64Array.of(
            0,
            0,
            0,
            30,
            0,
            0,
            30,
            0,
            10,
            28,
            0,
            10,
            0,
            0,
            10 - rise
          )
        ),
        0,
        1,
        0,
        20
      );
      const roof = Array.from(kernel.getSolidFaces(solid)).filter(
        (candidate) =>
          kernel.getSurfaceType(candidate) === 'plane' &&
          kernel.getFaceNormal(candidate)[2]! > 0.999
      );
      expect(roof).toHaveLength(2);
      const operations = createRemusModelingOperations(kernel);
      const reasons = [roof, [...roof].reverse()].map(
        (openingFaces) =>
          refusal(() =>
            operations.shell({ targetSolid: solid, thickness: 2, openingFaces })
          ).kernelReason
      );
      expect(reasons).toEqual(['adjacent_openings', 'adjacent_openings']);
    });

    it('says only that a thinner wall builds where the cavity never reaches the round section', () => {
      // The #2240 body with the R14 section cut down to z 18..22, opened
      // through the wide end alone. A 13.986 mm wall builds, but as a blind
      // pocket 6 mm deep (with a sliver on its axis up to z 8) that ends far
      // below the R14 section at z 20: nothing shows that section is what
      // refused 14 mm, so it is not named.
      const wide = kernel.makeCylinder(22, 20);
      const narrow = kernel.makeCylinder(14, 4);
      kernel.transformSolid(
        narrow,
        Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 18, 0, 0, 0, 1)
      );
      const solid = kernel.fuse(wide, narrow);
      const before = readSolid(kernel, solid);
      const openingFaces = planes(solid, [0, 0, -1]);
      expect(openingFaces).toHaveLength(1);
      const operations = createRemusModelingOperations(kernel);
      const refused = refusal(() =>
        operations.shell({ targetSolid: solid, thickness: 14, openingFaces })
      );
      expect(refused).toMatchObject({
        category: 'unsupported',
        kernelCode: 'shell_refused',
        kernelReason: 'thinner_wall_builds'
      });
      expect(refused.builds).toBeCloseTo(13.986, 12);
      expect(refused.limit).toBeUndefined();
      expect(readSolid(kernel, solid)).toEqual(before);
      // What the refusal says is true: that wall builds, as a pocket.
      const pocket = operations.shell({
        targetSolid: solid,
        thickness: 13.986,
        openingFaces
      });
      const reading = readSolid(kernel, pocket);
      expect(reading.validationErrors).toBe(0);
      expect(reading.volume).toBeCloseTo(
        Math.PI *
          (22 * 22 * 20 + 14 * 14 * 2 - 8.014 ** 2 * 6.014 - 0.014 ** 2 * 2),
        2
      );
      expect(kernel.classifyPoint(pocket, 0, 0, 3, 1e-6)).toBe('outside');
      expect(kernel.classifyPoint(pocket, 0, 0, 9, 1e-6)).toBe('inside');
      expect(kernel.classifyPoint(pocket, 0, 0, 21, 1e-6)).toBe('inside');
    });

    it('reads no trial shell without a checkpoint to discard it to', () => {
      const { solid, ends } = stepped();
      const shell = vi.fn(kernel.shell.bind(kernel));
      const operations = createRemusModelingOperations({
        mirror: kernel.mirror.bind(kernel),
        shell,
        offsetSolidV2: kernel.offsetSolidV2.bind(kernel),
        draft: kernel.draft.bind(kernel),
        thicken: kernel.thicken.bind(kernel),
        boundingBox: kernel.boundingBox.bind(kernel),
        getSolidFaces: kernel.getSolidFaces.bind(kernel),
        getSolidShells: kernel.getSolidShells.bind(kernel),
        validateSolid: kernel.validateSolid.bind(kernel),
        volume: kernel.volume.bind(kernel),
        getFaceEdges: kernel.getFaceEdges.bind(kernel),
        getFaceVertices: kernel.getFaceVertices.bind(kernel),
        getVertexPosition: kernel.getVertexPosition.bind(kernel),
        getSurfaceType: kernel.getSurfaceType.bind(kernel),
        getFaceNormal: kernel.getFaceNormal.bind(kernel),
        getAnalyticSurfaceParams: kernel.getAnalyticSurfaceParams.bind(kernel),
        classifyPoint: kernel.classifyPoint.bind(kernel)
      });
      const refused = refusal(() =>
        operations.shell({
          targetSolid: solid,
          thickness: 14,
          openingFaces: ends
        })
      );
      expect(refused.kernelReason).toBeUndefined();
      expect(shell).toHaveBeenCalledOnce();
    });
  });

  // QA 2026-11-14 finding #12: the wall cap (half the thinnest extent) was
  // also applied to the outward-only solid offset, refusing +11 on a
  // 40 x 40 x 20 box although growing a box never runs out of material.
  it('grows a box outward past half its thinnest extent', () => {
    const source = kernel.makeBox(40, 40, 20);
    const operations = createRemusModelingOperations(kernel);

    for (const distance of [11, 25]) {
      const offset = operations.offsetSolid({ targetSolid: source, distance });
      const reading = readSolid(kernel, offset);
      expect(reading.validationErrors).toBe(0);
      const [minX, minY, minZ, maxX, maxY, maxZ] = reading.bounds;
      expect(maxX! - minX!).toBeCloseTo(40 + 2 * distance, 6);
      expect(maxY! - minY!).toBeCloseTo(40 + 2 * distance, 6);
      expect(maxZ! - minZ!).toBeCloseTo(20 + 2 * distance, 6);
      expect(reading.volume).toBeGreaterThan(
        (40 + 2 * distance) ** 2 * (20 + 2 * distance) * 0.9
      );
    }
  });

  it('refuses a non-manifold concave offset and leaves its input unchanged', () => {
    const horizontal = kernel.makeBox(20, 5, 10);
    const vertical = kernel.makeBox(5, 20, 10);
    const source = kernel.fuse(horizontal, vertical);
    const before = readSolid(kernel, source);
    const operations = createRemusModelingOperations(kernel);

    expect(() =>
      operations.offsetSolid({ targetSolid: source, distance: 0.5 })
    ).toThrow(/Remus solid offset refused/);
    expect(readSolid(kernel, source)).toEqual(before);
  });
});
