import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CommandManager,
  commandFactories,
  composeCommands,
  replayCommands
} from '@openzcad/command-system';
import {
  assertDocumentContentSchema,
  createFeatureOnlyIds,
  createProjectDocument,
  normalizeDocument
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  requireExactBody,
  toUserId,
  type BodyId,
  type DerivedState,
  type FeatureId,
  type ProjectDocument
} from '@openzcad/shared';
import { edgeAxisLine } from '../apps/web/src/lib/inPlace/datumPicks';
import {
  IN_PLACE_TOOL_SPECS,
  requestNewAxis,
  resolveNewAxis,
  type InPlaceContext,
  type InPlaceSlots
} from '../apps/web/src/lib/inPlace/tools';
import type { RevolveAxisCandidate } from '../apps/web/src/lib/inPlace/revolve';
import {
  box,
  cornerBox,
  edgeBetween,
  extrudedBlock,
  type Block
} from './support/m10-blocks';

/**
 * M10: rotate a body about a picked straight model edge or a datum axis,
 * through the shipping Rotate about axis command (App `inPlaceCommandFor`):
 * a picked edge becomes a datum axis that follows the edge by its lineage,
 * composed into the same step as the Move that turns about it. Every
 * expected box is written out by hand for the cube, never computed with the
 * kernel's or the app's own transform.
 */
describe(
  'rotate about a model edge or datum axis (M10)',
  { timeout: 120_000 },
  () => {
    let adapter: ExactKernelAdapter;
    beforeAll(async () => {
      adapter = await createExactKernelAdapter();
    });
    afterAll(() => adapter.dispose());

    const user = toUserId('user_m10_edge_rotate');
    const axisRotate = IN_PLACE_TOOL_SPECS['axis-rotate'];

    async function build(document: ProjectDocument): Promise<DerivedState> {
      const derived = await adapter.syncDocument(document);
      expect(derived.warnings).toEqual([]);
      return derived;
    }

    const slots = (
      bodyId: BodyId,
      axis: RevolveAxisCandidate
    ): InPlaceSlots => ({
      profiles: [],
      axis,
      path: [],
      guide: [],
      faces: [],
      bodies: [
        { bodyId, min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }
      ],
      plane: null,
      edges: [],
      refs: [],
      image: null
    });

    /** What Done commits for an in-place Rotate about axis of `angle`. */
    function rotateCommand(
      bodyId: BodyId,
      axis: RevolveAxisCandidate,
      angle: number
    ) {
      const request = axisRotate.request(
        slots(bodyId, axis),
        { angle },
        {},
        {} as InPlaceContext
      );
      expect(request).toMatchObject({
        tool: 'transform',
        targetBodyId: bodyId,
        axisRotation: { angleDeg: angle }
      });
      const definition = requestNewAxis(request!);
      const ids = definition ? createFeatureOnlyIds() : null;
      const resolved = resolveNewAxis(request!, ids?.featureId ?? null);
      if (resolved?.tool !== 'transform' || !resolved.axisRotation)
        throw new Error('The request did not resolve onto a datum.');
      const move = commandFactories.transformBody({
        name: 'Rotate',
        targetBodyId: resolved.targetBodyId,
        translation: resolved.translation,
        axisRotation: resolved.axisRotation
      });
      if (!definition || !ids) return { command: move, datumId: null };
      return {
        command: composeCommands('Rotate', [
          commandFactories.addDatumAxis({ name: 'Axis 1', definition, ids }),
          move
        ]),
        datumId: ids.featureId
      };
    }

    /** A unit cube, rotated 90° about its top edge along +Y at x = 1. */
    async function cubeTurnedAboutEdge(angle = 90) {
      const manager = new CommandManager(createProjectDocument('Cube', user));
      const cube = extrudedBlock(manager, 'Cube', [0, 0, 1, 1], 1);
      const derived = await build(manager.document);
      const edge = edgeBetween(
        derived,
        cube.bodyId,
        { x: 1, y: 0, z: 1 },
        { x: 1, y: 1, z: 1 }
      );
      const axis = edgeAxisLine(
        { ...manager.document, derived },
        { bodyId: cube.bodyId, kind: 'edge', hash: edge.hash }
      );
      if ('reason' in axis) throw new Error(axis.reason);
      // The line runs from the edge's end 0, (1, 0, 1), along +Y.
      expect(axis.origin).toEqual({ x: 1, y: 0, z: 1 });
      expect(axis.direction).toEqual({ x: 0, y: 1, z: 0 });
      const { command, datumId } = rotateCommand(cube.bodyId, axis, angle);
      expect(datumId).not.toBeNull();
      manager.execute(command);
      return { manager, cube, datumId: datumId! };
    }

    // 90° right-handed about +Y through (1, y, 1) takes (x, z) to
    // (z, 2 − x): the cube tips over its top edge onto x ∈ [0, 1],
    // z ∈ [1, 2].
    const TIPPED = box([0, 0, 1], [1, 1, 2]);

    it('turns a unit cube 90° about a picked edge to where it should land', async () => {
      const { manager, cube, datumId } = await cubeTurnedAboutEdge();
      const derived = await build(manager.document);
      expect(cornerBox(derived, cube.bodyId)).toEqual(TIPPED);
      // The picked edge lies on the axis, so it stays where it was.
      edgeBetween(
        derived,
        cube.bodyId,
        { x: 1, y: 0, z: 1 },
        { x: 1, y: 1, z: 1 }
      );
      expect(derived.datumAxes?.[datumId]).toEqual({
        origin: { x: 1, y: 0, z: 1 },
        direction: { x: 0, y: 1, z: 0 }
      });
      expect(
        requireExactBody(derived.bodyRepresentations[cube.bodyId]!).volume
      ).toBeCloseTo(1, 9);
      // −90° tips it the other way: (x, z) to (2 − z, x).
      const other = await cubeTurnedAboutEdge(-90);
      expect(
        cornerBox(await build(other.manager.document), other.cube.bodyId)
      ).toEqual(box([1, 0, 0], [2, 1, 1]));
    });

    it('turns about an existing datum axis as it is, adding none', async () => {
      const manager = new CommandManager(createProjectDocument('Cube', user));
      const cube = extrudedBlock(manager, 'Cube', [0, 0, 1, 1], 1);
      const axisIds = createFeatureOnlyIds();
      manager.execute(
        commandFactories.addDatumAxis({
          name: 'Post',
          definition: {
            kind: 'two-point',
            points: [
              { type: 'point', point: { x: 2, y: 0, z: 0 } },
              { type: 'point', point: { x: 2, y: 0, z: 5 } }
            ]
          },
          ids: axisIds
        })
      );
      const derived = await build(manager.document);
      const line = derived.datumAxes![axisIds.featureId]!;
      const { command, datumId } = rotateCommand(
        cube.bodyId,
        {
          id: `datum:${axisIds.featureId}`,
          label: 'Post',
          origin: line.origin,
          direction: line.direction,
          choice: { datumFeatureId: axisIds.featureId }
        },
        90
      );
      expect(datumId).toBeNull();
      const features = manager.document.featureOrder.length;
      manager.execute(command);
      expect(manager.document.featureOrder).toHaveLength(features + 1);
      // 90° about +Z through (2, 0) takes (x, y) to (2 − y, x − 2).
      expect(cornerBox(await build(manager.document), cube.bodyId)).toEqual(
        box([1, -2, 0], [2, -1, 1])
      );
    });

    it('follows the edge when an upstream edit moves it, and replays', async () => {
      const { manager, cube, datumId } = await cubeTurnedAboutEdge();
      manager.execute(
        commandFactories.updateFeature({
          featureId: cube.extrudeId,
          data: { featureKind: 'extrude', distance: 2 }
        })
      );
      const taller = await build(manager.document);
      // The edge is now at z = 2: the axis follows it, and 90° about
      // (1, y, 2) takes (x, z) to (z − 1, 3 − x) for the 1 × 1 × 2 block.
      expect(taller.datumAxes?.[datumId]).toEqual({
        origin: { x: 1, y: 0, z: 2 },
        direction: { x: 0, y: 1, z: 0 }
      });
      expect(cornerBox(taller, cube.bodyId)).toEqual(
        box([-1, 0, 2], [1, 1, 3])
      );

      // Saved and reopened, and replayed from the command log in a fresh
      // kernel, it lands in the same place.
      const saved = normalizeDocument(
        JSON.parse(JSON.stringify(manager.document)) as ProjectDocument
      );
      assertDocumentContentSchema(saved);
      const replayed = replayCommands(
        createProjectDocument('Cube', user),
        manager.document.commandLog
      );
      const fresh = await createExactKernelAdapter();
      try {
        for (const reopened of [saved, replayed]) {
          const derived = await fresh.syncDocument(reopened);
          expect(derived.warnings).toEqual([]);
          expect(cornerBox(derived, cube.bodyId)).toEqual(
            box([-1, 0, 2], [1, 1, 3])
          );
        }
      } finally {
        fresh.dispose();
      }

      // Undo puts the edge, the axis and the cube back.
      manager.undo();
      expect(cornerBox(await build(manager.document), cube.bodyId)).toEqual(
        TIPPED
      );
    });

    async function refusedAfter(
      edit: (
        cube: Block
      ) => ReturnType<typeof commandFactories.updateSketchObject>
    ) {
      const { manager, cube, datumId } = await cubeTurnedAboutEdge();
      manager.execute(edit(cube));
      const derived = await adapter.syncDocument(manager.document);
      return { manager, cube, datumId, derived };
    }

    function expectRefusedByName(derived: DerivedState, datumId: FeatureId) {
      const warnings = derived.warnings.join('\n');
      // The datum names the edge it lost, and the Move names the datum.
      expect(warnings).toMatch(
        /Datum axis "Axis 1" cannot run along an edge of source feature "Cube"/
      );
      expect(warnings).toMatch(
        /Move "Rotate" cannot use datum axis "Axis 1" because it is unavailable/
      );
      expect(derived.datumAxes?.[datumId]).toBeUndefined();
    }

    it('refuses by name when an upstream edit takes the edge away or curves it', async () => {
      // The line under the edge becomes an arc bulging out: the side face
      // is a cylinder and its top edge an arc, no longer the edge picked.
      const curved = await refusedAfter((cube) =>
        commandFactories.updateSketchObject({
          sketchId: cube.sketchId,
          objectId: cube.lineIds[1]!,
          data: {
            objectKind: 'arc',
            centerX: 1,
            centerY: 0.5,
            radius: 0.5,
            startAngleDeg: -90,
            endAngleDeg: 90
          }
        })
      );
      expectRefusedByName(curved.derived, curved.datumId);
      // Nothing stands in for the axis: the cube is not turned about any
      // other line, it stays where the extrude made it.
      const unturned = cornerBox(curved.derived, curved.cube.bodyId);
      expect(unturned.min).toEqual({ x: 0, y: 0, z: 0 });
      expect(unturned.max.z).toBe(1);
      // Undoing the edit brings the edge, and the turn, back.
      curved.manager.undo();
      expect(
        cornerBox(await build(curved.manager.document), curved.cube.bodyId)
      ).toEqual(TIPPED);
    });
  }
);
