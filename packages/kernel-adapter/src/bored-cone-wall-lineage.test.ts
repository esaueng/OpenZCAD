/**
 * #2200: a Thicken on a bored frustum's conical wall lost the wall after a
 * valid radius edit. The bore leaves the wall exactly as it was, yet the
 * boolean published no name for it: the face witness has no carrier term for
 * a cone, so the carrier check could never pass, and the pick stored a hash
 * alone. Any change to the cone renamed that hash ("A selected face no longer
 * exists"). The wall is now carried when its exact witness is unchanged; a
 * wall the boolean did cut still stays hash-only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  createProjectDocument,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  requireExactBody,
  toUserId,
  type BodyId,
  type FaceWitnessV1,
  type FeatureId,
  type ProjectDocument
} from '@openzcad/shared';

import { createExactKernelAdapter, type ExactKernelAdapter } from './exact';
import { topologyCandidatesForSolid } from './exact-lineage-builders';
import {
  createRemusSemanticLineage,
  decodeRemusBooleanEntityEvolution,
  deriveRemusBooleanEvolutionLineage,
  type RemusTopologyCandidate
} from './remus-lineage';
import { RemusKernel } from './remus-runtime';

describe(
  'a bored frustum keeps its conical wall named (#2200)',
  {
    timeout: 120_000
  },
  () => {
    let kernel: ExactKernelAdapter;

    beforeAll(async () => {
      kernel = await createExactKernelAdapter();
    });

    afterAll(() => {
      kernel.dispose();
    });

    async function rebuilt(manager: CommandManager): Promise<ProjectDocument> {
      return manager.commitDerivedState(
        await kernel.syncDocument(manager.document)
      );
    }

    const FRUSTUM = { bottomRadius: 12, topRadius: 6, height: 30 };

    /** A 30 mm frustum, r12 to r6, with `cutter` subtracted from it. */
    function bored(
      manager: CommandManager,
      cutter: {
        radius: number;
        height: number;
        translation: { x: number; y: number; z: number };
        rotation?: { x: number; y: number; z: number };
      },
      topRadius = FRUSTUM.topRadius
    ): BodyId {
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Fitting',
          primitiveKind: 'cone',
          dimensions: { ...FRUSTUM, topRadius }
        })
      );
      const cone = manager.document.bodyOrder.at(-1)!;
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Bore',
          primitiveKind: 'cylinder',
          dimensions: { radius: cutter.radius, height: cutter.height }
        })
      );
      const bore = manager.document.bodyOrder.at(-1)!;
      manager.execute(
        commandFactories.transformBody({
          name: 'Place bore',
          targetBodyId: bore,
          translation: cutter.translation,
          ...(cutter.rotation ? { rotationDeg: cutter.rotation } : {})
        })
      );
      manager.execute(
        commandFactories.booleanBodies({
          name: 'Bore through',
          operation: 'subtract',
          targetBodyIds: [cone, bore]
        })
      );
      return manager.document.bodyOrder.at(-1)!;
    }

    function coneWalls(document: ProjectDocument, bodyId: BodyId) {
      return (
        document.derived.bodyRepresentations[bodyId]?.topology?.faces ?? []
      ).filter((face) => face.geometry?.surfaceType === 'cone');
    }

    function resizeTop(manager: CommandManager, topRadius: number) {
      const fitting = listFeaturesInOrder(manager.document)[0]!;
      manager.execute(
        commandFactories.updateFeature({
          featureId: fitting.featureId,
          data: { dimensions: { ...FRUSTUM, topRadius } }
        })
      );
    }

    it('names the wall a concentric bore leaves alone, and a Thicken on it survives r6 → r7', async () => {
      const manager = new CommandManager(
        createProjectDocument('Bored frustum', toUserId('user_2200'))
      );
      const body = bored(manager, {
        radius: 2.5,
        height: 40,
        translation: { x: 0, y: 0, z: -5 }
      });
      const cut = await rebuilt(manager);
      const [wall] = coneWalls(cut, body);
      expect(wall?.reference?.lineageName).toBe(
        'boolean.face.operand.0.primitive.cone.face.wall'
      );
      manager.execute(
        commandFactories.thickenFace({
          name: 'Wall',
          targetBodyId: body,
          faceHash: wall!.hash,
          faceReference: wall!.reference,
          thickness: -2
        })
      );
      const thickened = await rebuilt(manager);
      expect(thickened.derived.featureWarnings ?? []).toEqual([]);
      const shell = listFeaturesInOrder(thickened).at(-1)!;
      const before = requireExactBody(
        thickened.derived.bodyRepresentations[shell.bodyId!]!
      );

      resizeTop(manager, 7);
      const grown = await rebuilt(manager);
      expect(grown.derived.featureWarnings ?? []).toEqual([]);
      // The wall itself changed, so its hash did: the name carried it.
      expect(coneWalls(grown, body)[0]?.hash).not.toBe(wall!.hash);
      const after = requireExactBody(
        grown.derived.bodyRepresentations[shell.bodyId!]!
      );
      expect(after.volume).toBeGreaterThan(before.volume);

      // The control: the same wall picked afresh on a frustum built at r7.
      const control = new CommandManager(
        createProjectDocument('Bored frustum r7', toUserId('user_2200r'))
      );
      const controlBody = bored(
        control,
        { radius: 2.5, height: 40, translation: { x: 0, y: 0, z: -5 } },
        7
      );
      const controlCut = await rebuilt(control);
      const [controlWall] = coneWalls(controlCut, controlBody);
      control.execute(
        commandFactories.thickenFace({
          name: 'Wall',
          targetBodyId: controlBody,
          faceHash: controlWall!.hash,
          thickness: -2
        })
      );
      const picked = await rebuilt(control);
      const expected = requireExactBody(
        picked.derived.bodyRepresentations[
          listFeaturesInOrder(picked).at(-1)!.bodyId!
        ]!
      );
      expect(after.volume).toBeCloseTo(expected.volume, 6);
      for (const axis of ['x', 'y', 'z'] as const) {
        expect(after.bbox.min[axis]).toBeCloseTo(expected.bbox.min[axis], 6);
        expect(after.bbox.max[axis]).toBeCloseTo(expected.bbox.max[axis], 6);
      }
    });

    it('offers a saved hash-only pick of the wall its name', async () => {
      const manager = new CommandManager(
        createProjectDocument('Saved bored frustum', toUserId('user_2200b'))
      );
      const body = bored(manager, {
        radius: 2.5,
        height: 40,
        translation: { x: 0, y: 0, z: -5 }
      });
      const cut = await rebuilt(manager);
      const [wall] = coneWalls(cut, body);
      manager.execute(
        commandFactories.thickenFace({
          name: 'Wall',
          targetBodyId: body,
          faceHash: wall!.hash,
          thickness: -2
        })
      );
      const derived = await kernel.syncDocument(manager.document);
      const thicken = listFeaturesInOrder(manager.document).at(-1)!;
      expect(
        derived.faceReferenceRepairs?.find(
          (repair) => repair.featureId === thicken.featureId
        )?.faceReference
      ).toMatchObject({
        lineageName: 'boolean.face.operand.0.primitive.cone.face.wall',
        currentHash: wall!.hash
      });
    });

    it('leaves a wall the boolean cut through hash-only', async () => {
      const manager = new CommandManager(
        createProjectDocument('Cross-drilled frustum', toUserId('user_2200c'))
      );
      // A Ø4 cross hole along X at mid-height pierces the wall twice.
      const body = bored(manager, {
        radius: 2,
        height: 40,
        translation: { x: -20, y: 0, z: 15 },
        rotation: { x: 0, y: 90, z: 0 }
      });
      const cut = await rebuilt(manager);
      expect(cut.derived.featureWarnings ?? []).toEqual([]);
      const walls = coneWalls(cut, body);
      expect(walls.length).toBeGreaterThan(0);
      for (const wall of walls) expect(wall.reference).toBeUndefined();
    });
  }
);

describe('the boolean evolution carries a cone wall only unchanged (#2200)', () => {
  const FEATURE_ID = 'feature_bored_frustum' as FeatureId;
  const named = (
    candidates: readonly RemusTopologyCandidate[],
    prefix: string
  ) =>
    createRemusSemanticLineage(
      FEATURE_ID,
      'primitive',
      candidates.map((candidate, index) => ({
        ...candidate,
        lineageName: `${prefix}.${candidate.kind}.${index}`
      }))
    );
  const isCone = (candidate: RemusTopologyCandidate) =>
    candidate.kind === 'face' &&
    (candidate.witness as FaceWitnessV1).surfaceType === 'cone';

  /** The 30 mm r12 → r6 frustum minus a cylinder placed by `placement`. */
  function derive(radius: number, placement: number[]) {
    const kernel = new RemusKernel();
    const frustum = kernel.makeCone(12, 6, 30);
    const tool = kernel.makeCylinder(radius, 40);
    kernel.transformSolid(tool, new Float64Array(placement));
    const frustumCandidates = topologyCandidatesForSolid(kernel, frustum);
    const toolCandidates = topologyCandidatesForSolid(kernel, tool);
    const evolution = decodeRemusBooleanEntityEvolution(
      kernel.cutWithEntityEvolution(frustum, tool)
    );
    const resultCandidates = topologyCandidatesForSolid(
      kernel,
      evolution.solid
    );
    const wall = frustumCandidates.find(isCone)!;
    const derived = deriveRemusBooleanEvolutionLineage({
      producingFeatureId: FEATURE_ID,
      evolution,
      resultSolid: evolution.solid,
      operands: [
        {
          lineage: named(frustumCandidates, 'frustum'),
          candidates: frustumCandidates,
          role: 'target'
        },
        {
          lineage: named(toolCandidates, 'bore'),
          candidates: toolCandidates,
          role: 'tool'
        }
      ],
      resultCandidates
    });
    const walls = resultCandidates.filter(isCone);
    return { wall, walls, derived, evolution };
  }

  it('names the wall a concentric bore leaves exactly as it was', () => {
    // Along Z through the axis, from z -5 to 35.
    const { wall, walls, derived } = derive(
      2.5,
      [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -5, 0, 0, 0, 1]
    );
    expect(walls).toHaveLength(1);
    expect(walls[0]!.witness).toEqual(wall.witness);
    expect(derived.faceReferences.get(walls[0]!.handle)?.lineageName).toMatch(
      /frustum\.face\.\d+$/
    );
  });

  it('claims a cross-drilled wall but refuses it: its witness changed', () => {
    // Along X at mid-height, from x -20 to 20: it pierces the wall twice.
    const { wall, walls, derived, evolution } = derive(
      2,
      [0, 0, 1, -20, 0, 1, 0, 0, -1, 0, 0, 15, 0, 0, 0, 1]
    );
    expect(walls.length).toBeGreaterThan(0);
    // The evolution does hand the cut wall back to the frustum's wall, so the
    // refusal below is the cone check's, not a missing claim.
    const claimed = walls.filter(
      (face) => evolution.faces.get(face.handle) === wall.handle
    );
    expect(claimed.length).toBeGreaterThan(0);
    for (const face of claimed) {
      expect(face.witness).not.toEqual(wall.witness);
      expect(derived.faceReferences.has(face.handle)).toBe(false);
    }
    expect(
      derived.diagnostics.some(
        (entry) =>
          (entry.code === 'boolean-evolution-unverified' ||
            entry.code === 'boolean-split-source') &&
          entry.sourceHandle === wall.handle
      )
    ).toBe(true);
  });
});
