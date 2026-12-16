import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument,
  filletEdges,
  transformBody
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type BodyRepresentation,
  type EdgeTopology
} from '@openzcad/shared';
import {
  inspectTriangleMeshClosure,
  isClosedConsistentlyOrientedMesh
} from '../packages/kernel-adapter/src/boolean-result-validation';
import { approximateBlendAdvisory } from '../packages/kernel-adapter/src/exact-edge-modifiers';
import { RemusKernel } from '../packages/kernel-adapter/src/remus-runtime';
import { liveBodySolid } from './support/exact-adapter-access';

/**
 * Fillets where a block meets a round boss standing on its corner, through
 * the document and the exact adapter, mirroring the Remus fixtures that pin
 * three kernel fixes (Remus 2026.3.0):
 *
 * - remus#2354 (`fillet_edge_into_boss_wall.rs`): a straight convex top edge
 *   of the block that dead-ends in the boss wall. The rolling ball stops
 *   against the wall and the wall grows over the sliver the band uncovers;
 *   it used to be refused (`trimming-failure`).
 * - remus#2355 (`fillet_boss_corner_seam_angle.rs`): the corner where that
 *   top edge, the concave ruling below its end and the concave top arc meet.
 *   With the boss turned about its axis the arc comes in pieces, and the
 *   selection was refused (`unsupported-vertex-blend`) unless the boss seam
 *   sat on the corner.
 * - remus#2361 (`fillet_unequal_boss_corner.rs`): that equal-radius corner
 *   is a smooth G1 carrier — cubic across its exact sections — rather than
 *   the former degree-(2, 1) band ruled between them.
 *
 * The body is the Remus one: a 30 x 18 x 24 block with an R12, 40 tall
 * cylinder on its x = 0, y = 0 edge, the cylinder's seam turned `seam`
 * degrees from +X (the block's corner) by a body transform before the union.
 */

const BOSS = 12;
const TOP = 24;
const BLOCK = { width: 30, height: 18, depth: TOP };

/** Seam angles where the corner is built the same as with the seam on it. */
const CORNER_SEAMS = [0, 2, 30, 90];
const RADII = [1, 2];

type Point = [number, number, number];

const ends = (edge: EdgeTopology): [Point, Point] => {
  const p = edge.points;
  const n = p.length;
  return [
    [p[0]!, p[1]!, p[2]!],
    [p[n - 3]!, p[n - 2]!, p[n - 1]!]
  ];
};

const near = (a: Point, b: Point) =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-6;

const runsBetween = (a: Point, b: Point) => (edge: EdgeTopology) => {
  const [p, q] = ends(edge);
  return (near(p, a) && near(q, b)) || (near(p, b) && near(q, a));
};

/** The block's convex top edge on its y = 0 wall, ending at the boss. */
const FRONT_EDGE = runsBetween([BOSS, 0, TOP], [BLOCK.width, 0, TOP]);
/** The block's convex top edge on its x = 0 wall, ending at the boss. */
const SIDE_EDGE = runsBetween([0, BOSS, TOP], [0, BLOCK.height, TOP]);
/** The concave ruling up the y = 0 wall, below the front edge's end. */
const RULING = runsBetween([BOSS, 0, TOP], [BOSS, 0, 0]);
/** A piece of the concave quarter arc where the boss meets the block top. */
const TOP_ARC_PIECE = (edge: EdgeTopology) =>
  edge.curve?.type === 'CIRCLE' &&
  ends(edge).every(
    ([x, y, z]) =>
      Math.abs(z - TOP) < 1e-6 &&
      Math.abs(Math.hypot(x, y) - BOSS) < 1e-6 &&
      x > -1e-6 &&
      y > -1e-6
  );

/**
 * A convex top edge running end-on into the boss wall (the Remus `Run`):
 * its end on the wall, its other end, and the direction across the top
 * from it into the body.
 */
interface Run {
  corner: Point;
  far: Point;
  across: Point;
}

const FRONT: Run = {
  corner: [BOSS, 0, TOP],
  far: [BLOCK.width, 0, TOP],
  across: [0, 1, 0]
};
const SIDE: Run = {
  corner: [0, BOSS, TOP],
  far: [0, BLOCK.height, TOP],
  across: [1, 0, 0]
};

/**
 * The material a fillet of radius `r` takes off `run`, in closed form (the
 * Remus fixture's `removed_volume`): the corner's section outside the ball,
 * swept from the edge's far end to where the wall stands at each point of
 * the section. At `across = r(1 − sin φ)` the section is `r(1 − cos φ)`
 * deep, integrated by Simpson's rule over `φ`.
 */
function removedVolume(run: Run, r: number): number {
  const length = Math.hypot(
    run.corner[0] - run.far[0],
    run.corner[1] - run.far[1]
  );
  const along = [
    (run.corner[0] - run.far[0]) / length,
    (run.corner[1] - run.far[1]) / length
  ] as const;
  // How far past the corner, along the edge, the wall stands at `across`
  // from the edge: the nearer crossing of the boss circle.
  const wallPastCorner = (across: number) => {
    const qx = run.corner[0] + run.across[0] * across;
    const qy = run.corner[1] + run.across[1] * across;
    const b = qx * along[0] + qy * along[1];
    const c = qx * qx + qy * qy - BOSS * BOSS;
    const root = Math.sqrt(b * b - c);
    const [nearer, farther] = [-b - root, -b + root];
    return Math.abs(nearer) <= Math.abs(farther) ? nearer : farther;
  };
  const slice = (phi: number) =>
    r *
    (1 - Math.cos(phi)) *
    (length + wallPastCorner(r * (1 - Math.sin(phi)))) *
    r *
    Math.cos(phi);
  const steps = 2000;
  const h = Math.PI / 2 / steps;
  let sum = slice(0) + slice(Math.PI / 2);
  for (let k = 1; k < steps; k += 1) {
    sum += (k % 2 === 1 ? 4 : 2) * slice(k * h);
  }
  return (sum * h) / 3;
}

function expectClosedMesh(body: BodyRepresentation, label: string) {
  // Also requires triangles: an empty mesh has no open edges either.
  const closure = inspectTriangleMeshClosure(
    body.mesh.vertices,
    body.mesh.indices
  );
  expect(
    isClosedConsistentlyOrientedMesh(closure),
    `${label}: ${JSON.stringify(closure)}`
  ).toBe(true);
}

/** Face census by surface type, with each analytic face's radii. */
function census(body: BodyRepresentation): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const face of body.topology!.faces) {
    const geometry = face.geometry;
    const key =
      geometry?.surfaceType === 'cylinder'
        ? `cylinder ${geometry.radius!.toFixed(3)}`
        : geometry?.surfaceType === 'torus'
          ? `torus ${geometry.majorRadius!.toFixed(3)}/${geometry.minorRadius!.toFixed(3)}`
          : (geometry?.surfaceType ?? 'unknown');
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

/** NURBS degrees of each free-form face of `solid`, as `[u, v]`. */
function freeformDegrees(kernel: RemusKernel, solid: number) {
  return Array.from(kernel.getSolidFaces(solid)).flatMap((face) => {
    const data = JSON.parse(kernel.getNurbsSurfaceDataParity(face)) as {
      degreeU: number;
      degreeV: number;
    } | null;
    return data ? [[data.degreeU, data.degreeV]] : [];
  });
}

describe(
  'fillets where a block meets a boss on its corner',
  { timeout: 600_000 },
  () => {
    let adapter: ExactKernelAdapter;
    beforeAll(async () => {
      adapter = await createExactKernelAdapter();
    });
    afterAll(() => adapter.dispose());

    /** The block ∪ the boss, its seam turned `seam` degrees about its axis. */
    async function bossBody(seam: number) {
      let document = addPrimitiveFeature(
        createProjectDocument('Boss corner', toUserId('user_boss_corner')),
        { name: 'Block', primitiveKind: 'box', dimensions: BLOCK }
      );
      const block = document.bodyOrder[0]!;
      document = addPrimitiveFeature(document, {
        name: 'Boss',
        primitiveKind: 'cylinder',
        dimensions: { radius: BOSS, height: 40 }
      });
      const boss = document.bodyOrder[1]!;
      if (seam !== 0) {
        document = transformBody(document, {
          name: 'Turn boss',
          targetBodyId: boss,
          translation: { x: 0, y: 0, z: 0 },
          rotationDeg: { x: 0, y: 0, z: seam },
          pivot: { x: 0, y: 0, z: 0 }
        }).document;
      }
      const joined = booleanBodies(document, {
        name: 'Union',
        operation: 'union',
        targetBodyIds: [block, boss]
      });
      const derived = await adapter.syncDocument(joined.document);
      expect(derived.warnings).toEqual([]);
      return {
        document: joined.document,
        bodyId: joined.bodyId,
        body: derived.bodyRepresentations[joined.bodyId]!
      };
    }

    /** The STEP writer takes the body: a solid, not just the flag. */
    async function expectStepWrites(
      result: { document: Parameters<typeof filletEdges>[0]; bodyId: BodyId },
      label?: string
    ) {
      const step = await adapter.exportStep(result.document, [result.bodyId]);
      expect(step, label).toContain('MANIFOLD_SOLID_BREP');
    }

    /** Fillets the edges `pick` takes at radius `r` as one feature. */
    async function filleted(
      seam: number,
      pick: (edge: EdgeTopology) => boolean,
      r: number
    ) {
      const base = await bossBody(seam);
      const edges = base.body.topology!.edges.filter(
        (edge) => edge.displayRole !== 'seam' && pick(edge)
      );
      const result = filletEdges(base.document, {
        name: 'Round',
        targetBodyId: base.bodyId,
        edgeHashes: edges.map((edge) => edge.hash),
        size: r
      });
      const derived = await adapter.syncDocument(result.document);
      // Any typed refusal is a failure: only advisories may ride along.
      expect(
        (derived.featureWarnings ?? []).filter(
          (entry) => entry.kind !== 'advisory'
        )
      ).toEqual([]);
      const body = derived.bodyRepresentations[result.bodyId];
      expect(body).toBeDefined();
      // Read straight after the sync, before the next one retires it.
      const live = liveBodySolid(adapter, result.bodyId);
      expect(live).not.toBeNull();
      return {
        document: result.document,
        bodyId: result.bodyId,
        edges,
        before: base.body,
        derived,
        body: body!,
        kernel: live!.kernel,
        solid: live!.solid,
        degrees: freeformDegrees(live!.kernel, live!.solid),
        valid: live!.kernel.validateSolid(live!.solid)
      };
    }

    describe('a straight top edge that dead-ends in the boss wall (remus#2354)', () => {
      const cases: Array<[string, number, number, Run[]]> = [
        ...[0.5, 1, 2, 3].flatMap(
          (r): Array<[string, number, number, Run[]]> => [
            ['front', 0, r, [FRONT]],
            ['side', 0, r, [SIDE]]
          ]
        ),
        // The seam over the block's top, beside the corner, round the back.
        ['front', 2, 1, [FRONT]],
        ['front', 30, 2, [FRONT]],
        ['front', 200, 2, [FRONT]],
        ['side', 88, 1, [SIDE]],
        // Both edges into the boss in one feature.
        ['front + side', 0, 1, [FRONT, SIDE]],
        ['front + side', 2, 3, [FRONT, SIDE]],
        ['front + side', 200, 3, [FRONT, SIDE]]
      ];

      it.each(cases)(
        '%s edge, seam %d°, r %d: an exact closed body with the closed-form material removed',
        async (_, seam, r, runs) => {
          const pick = (edge: EdgeTopology) =>
            (runs.includes(FRONT) && FRONT_EDGE(edge)) ||
            (runs.includes(SIDE) && SIDE_EDGE(edge));
          const result = await filleted(seam, pick, r);
          expect(result.edges).toHaveLength(runs.length);
          // Exact: no disclosure, no advisory, nothing sampled.
          expect(result.derived.warnings).toEqual([]);
          expect(result.degrees).toEqual([]);
          expect(census(result.body)).toEqual({
            plane: 7,
            'cylinder 12.000': 1,
            [`cylinder ${r.toFixed(3)}`]: runs.length
          });
          expect(result.valid).toBe(0);
          expect(result.body.exportableStep).toBe(true);
          await expectStepWrites(result);
          expectClosedMesh(result.body, 'filleted body');
          const removed = runs.reduce(
            (sum, run) => sum + removedVolume(run, r),
            0
          );
          // Planes and cylinders integrate exactly: the measured difference
          // agrees with the closed form to about 1e-9 (Remus holds its own
          // tessellated measure to 2e-3).
          expect(
            Math.abs(result.before.volume - result.body.volume - removed)
          ).toBeLessThan(1e-6);
        }
      );
    });

    describe('the boss corner wherever the boss seam lies (remus#2355, remus#2361)', () => {
      /** The front edge, the ruling below its end and every top-arc piece. */
      const corner = (edge: EdgeTopology) =>
        FRONT_EDGE(edge) || RULING(edge) || TOP_ARC_PIECE(edge);

      async function cornerFillet(seam: number, r: number) {
        const result = await filleted(seam, corner, r);
        // Every piece of the quarter arc is in the selection, however many
        // pieces the turned boss leaves it in.
        const arc = result.edges.filter(TOP_ARC_PIECE);
        expect(arc.length).toBeGreaterThan(0);
        expect(arc.reduce((sum, edge) => sum + edge.length!, 0)).toBeCloseTo(
          (BOSS * Math.PI) / 2,
          6
        );
        expect(result.edges).toHaveLength(arc.length + 2);
        return result;
      }

      it.each(RADII)(
        'R%d builds the same corner at every seam angle, closed by a smooth G1 patch',
        async (r) => {
          let referenceVolume: number | null = null;
          for (const seam of CORNER_SEAMS) {
            const label = `seam ${seam}°, R${r}`;
            const result = await cornerFillet(seam, r);
            // The corner patch has no exact form: the fillet discloses it and
            // nothing else.
            expect(result.derived.warnings, label).toEqual([
              `Feature "Round": ${approximateBlendAdvisory('fillet')}`
            ]);
            // The seam blend's torus and ruling cylinder, the round's
            // cylinder, the boss and one free-form corner patch: the curved
            // census of the Remus fixture's R12 / R1 body.
            expect(census(result.body), label).toEqual({
              plane: 7,
              bspline: 1,
              'cylinder 12.000': 1,
              [`cylinder ${r.toFixed(3)}`]: 2,
              [`torus ${(BOSS + r).toFixed(3)}/${r.toFixed(3)}`]: 1
            });
            expect(result.valid, label).toBe(0);
            expect(result.body.exportableStep, label).toBe(true);
            await expectStepWrites(result, label);
            expectClosedMesh(result.body, label);
            // remus#2361: the patch is cubic across its sections (the former
            // ruled band was degree (2, 1)) ...
            expect(result.degrees, label).toEqual([[2, 3]]);
            // ... and meets every neighbour G1 by the kernel's own verdict.
            const patch = result.body.topology!.faces.find(
              (face) => face.geometry?.surfaceType === 'bspline'
            )!;
            const boundary = result.body.topology!.edges.filter((edge) =>
              edge.adjacentFaceHashes?.includes(patch.hash)
            );
            expect(boundary.length, label).toBeGreaterThanOrEqual(4);
            expect(
              boundary.map((edge) => edge.isSmooth),
              label
            ).toEqual(boundary.map(() => true));
            // The seam's place changes nothing about the solid.
            referenceVolume ??= result.body.volume;
            expect(
              Math.abs(result.body.volume - referenceVolume) / referenceVolume,
              label
            ).toBeLessThan(1e-7);
            // It adds material: the concave runs fill more than the round
            // takes off.
            expect(result.body.volume, label).toBeGreaterThan(
              result.before.volume
            );
          }
        }
      );

      it('keeps the smooth corner through a serialize round trip into a fresh kernel', async () => {
        const result = await cornerFillet(30, 1);
        const volume = result.kernel.volume(result.solid, 0.002);
        const bytes = result.kernel.serializeSolids(
          Uint32Array.of(result.solid)
        );
        const fresh = new RemusKernel();
        try {
          const [restored] = Array.from(fresh.deserializeSolids(bytes));
          expect(fresh.validateSolid(restored!)).toBe(0);
          expect(freeformDegrees(fresh, restored!)).toEqual([[2, 3]]);
          expect(
            Math.abs(fresh.volume(restored!, 0.002) - volume) / volume
          ).toBeLessThan(1e-9);
        } finally {
          fresh.free();
        }
      });

      /**
       * remus#2408. With the seam on the far side of the boss (180°, −135°)
       * the union's face unification leaves the boss side as one face and its
       * top arc cut at 45°; on that body the pinned kernel still builds the
       * corner (no refusal) but with the former ruled degree-(2, 1) carrier,
       * two of its boundary edges not G1, and more material than at every
       * other seam angle (R1: +4.975 against +4.806; R2: +18.818 against
       * +17.639). The raw, unmerged fuse builds the smooth corner there.
       */
      /** Material the R1 ruled corner adds on the unified boss (remus#2408). */
      const UNIFIED_BOSS_R1_ADDED: Record<number, number> = {
        180: 4.9753,
        [-135]: 4.9753
      };
      for (const seam of [180, -135]) {
        it(`seam ${seam}° on the unified boss builds the known ruled corner or the smooth one`, async () => {
          const reference = await cornerFillet(0, 1);
          const result = await cornerFillet(seam, 1);
          expect(result.valid).toBe(0);
          expect(result.body.exportableStep).toBe(true);
          await expectStepWrites(result);
          const added = result.body.volume - result.before.volume;
          if (result.degrees[0]?.[1] === 3) {
            // remus#2408 fixed: the smooth corner and the same material as 0°.
            expect(result.degrees).toEqual([[2, 3]]);
            expect(
              Math.abs(result.body.volume - reference.body.volume) /
                reference.body.volume
            ).toBeLessThan(1e-7);
          } else {
            // remus#2408 as filed: the ruled carrier and its known excess, so
            // any other wrong corner fails here.
            expect(result.degrees).toEqual([[2, 1]]);
            expect(added).toBeCloseTo(UNIFIED_BOSS_R1_ADDED[seam]!, 3);
          }
        });

        // When remus#2408 is fixed this starts passing: drop the `.fails`
        // and move the angle into CORNER_SEAMS.
        it.fails(
          `seam ${seam}° on the unified boss builds the smooth corner (remus#2408)`,
          async () => {
            const reference = await cornerFillet(0, 1);
            const result = await cornerFillet(seam, 1);
            expect(result.degrees).toEqual([[2, 3]]);
            expect(
              Math.abs(result.body.volume - reference.body.volume) /
                reference.body.volume
            ).toBeLessThan(1e-7);
          }
        );
      }
    });
  }
);
