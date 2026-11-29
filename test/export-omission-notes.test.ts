import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  deleteFeature,
  draftBody,
  extrudeSketch,
  filletEdges,
  findSketch,
  listFeaturesInOrder,
  moveFeature,
  transformBody
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  frameForPlaneRef,
  projectEdgeToSketch,
  projectableCurveFromTopology
} from '@openzcad/geometry';
import {
  FEATURE_SUPPRESSED_METADATA_KEY,
  toUserId,
  type BodyId,
  type DerivedState,
  type EdgeTopology,
  type ProjectDocument,
  type SketchObjectData,
  type SketchPlaneRef
} from '@openzcad/shared';
import { failedHistoryExportBodies } from '../apps/web/src/lib/failedHistoryExport';
import {
  omittedExportMessage,
  omittedFailedHistoryBodies,
  staleProjectionExportBodies,
  staleProjectionExportMessage
} from '../apps/web/src/lib/exportOmissions';
import {
  exportScope,
  exportScopeLabel,
  unavailableExportMessage
} from '../apps/web/src/lib/exportScope';

/**
 * #2254 and #2255 against the exact kernel. An all-bodies export must name
 * every body it leaves out or writes from retained geometry:
 *
 * - a new-body Extrude that fails to rebuild leaves no body on screen, so the
 *   failed-history guard had nothing to withhold and the export wrote the
 *   stock alone with a plain "Exported 1 body";
 * - a sketch whose linked projection breaks keeps building from its last
 *   valid geometry, so its Extrude reports no failure and the export wrote
 *   the stale solid with a plain success.
 */
const above: SketchPlaneRef = { type: 'canonical', plane: 'XY', offset: 8 };
const basis = frameForPlaneRef(above, (value) => Number(value));

/** The edges of a body's top face, at height `z` (the block's is 5). */
function topEdges(
  derived: DerivedState,
  bodyId: BodyId,
  z = 5
): EdgeTopology[] {
  const edges = derived.bodyRepresentations[bodyId]?.topology?.edges ?? [];
  return edges.filter((edge) => {
    const n = edge.points.length;
    return Math.abs((edge.points[2]! + edge.points[n - 1]!) / 2 - z) < 1e-9;
  });
}

function linked(
  edge: EdgeTopology,
  bodyId: BodyId,
  onto = basis
): SketchObjectData {
  const outcome = projectEdgeToSketch(projectableCurveFromTopology(edge), onto);
  if (outcome.status !== 'projected') throw new Error(outcome.reason);
  return {
    ...outcome.data,
    projection: {
      mode: 'linked',
      source: { bodyId, edgeReference: edge.reference! }
    }
  };
}

describe(
  'export notes for omitted and stale bodies',
  { timeout: 120_000 },
  () => {
    let adapter: ExactKernelAdapter;

    beforeAll(async () => {
      adapter = await createExactKernelAdapter();
    }, 120_000);
    afterAll(() => adapter.dispose());

    const rebuild = async (document: ProjectDocument) => ({
      ...document,
      derived: await adapter.syncDocument(document)
    });

    /**
     * A sound Stock box, a Block, and a Plate extruded as a new body from the
     * Block's top edges projected (linked) into a sketch above it.
     */
    async function model() {
      let document = addPrimitiveFeature(
        createProjectDocument('Export notes', toUserId('user_export_notes')),
        {
          name: 'Stock',
          primitiveKind: 'box',
          dimensions: { width: 6, height: 6, depth: 6 }
        }
      );
      const stockId = document.bodyOrder.at(-1)!;
      document = addPrimitiveFeature(document, {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 10, depth: 5 }
      });
      const blockId = document.bodyOrder.at(-1)!;
      const edges = topEdges(await adapter.syncDocument(document), blockId);
      expect(edges).toHaveLength(4);
      const sketched = addSketchFeature(document, {
        name: 'Outline',
        planeRef: above,
        objects: edges.map((edge) => linked(edge, blockId))
      });
      const sketch = findSketch(sketched.document, sketched.sketchId)!;
      const extruded = extrudeSketch(sketched.document, {
        name: 'Plate',
        sketchId: sketched.sketchId,
        distance: 3,
        profiles: [{ all: true, sourceEntityIds: [...sketch.objectIds] }]
      });
      const built = await rebuild(extruded.document);
      expect(built.derived.featureWarnings ?? []).toEqual([]);
      expect(staleProjectionExportBodies(built)).toEqual([]);
      expect(omittedFailedHistoryBodies(built)).toEqual([]);
      return { document: built, stockId, blockId, plateId: extruded.bodyId };
    }

    it('names a failed new-body Extrude the export leaves out (#2254)', async () => {
      const { document, stockId, plateId } = await model();
      const plate = listFeaturesInOrder(document).find(
        (feature) => feature.name === 'Plate'
      )!;
      // The profile no longer closes: its saved region names an edge the
      // sketch does not have, so the Extrude builds nothing.
      const broken = structuredClone(document);
      const node = Object.values(broken.nodes).find(
        (entry) =>
          entry.kind === 'feature' && entry.featureId === plate.featureId
      );
      if (node?.kind !== 'feature' || node.data.featureKind !== 'extrude')
        throw new Error('Plate is not an extrude.');
      node.data.profiles = [{ sourceEntityIds: ['missing_edge'] }] as never;
      const failed = await rebuild(broken);
      expect(failed.derived.featureWarnings).toEqual([
        expect.objectContaining({ featureName: 'Plate', kind: 'build-failed' })
      ]);
      expect(failed.derived.bodyRepresentations[plateId]).toBeUndefined();
      // Nothing is on screen to withhold, so the old guard saw nothing.
      expect(failedHistoryExportBodies(failed).size).toBe(0);

      const omitted = omittedFailedHistoryBodies(failed);
      expect(omitted).toEqual([
        expect.objectContaining({ bodyId: plateId, featureName: 'Plate' })
      ]);
      expect(omittedExportMessage(omitted)).toBe(
        'Plate Body not exported: “Plate” failed to rebuild, so it has no geometry to write. Fix or suppress the failed feature in History to export it.'
      );
      // The sound Stock and Block still export, counted against the whole.
      const scope = {
        ...exportScope(
          Object.values(failed.derived.bodyRepresentations).map((body) => ({
            bodyId: body.bodyId,
            exportable: body.exportableStep && !body.consumed,
            hidden: false,
            withheld: false
          })),
          null
        ),
        omittedIds: omitted.map((entry) => entry.bodyId)
      };
      expect(scope.bodyIds).toContain(stockId);
      expect(exportScopeLabel(scope)).toBe('2 of 3 bodies');
      expect(
        unavailableExportMessage(scope, omittedExportMessage(omitted))
      ).toBe('Create a body before exporting.');
    });

    it('names a solid built from a broken linked projection (#2255)', async () => {
      const { document, stockId, plateId } = await model();
      const block = listFeaturesInOrder(document).find(
        (feature) => feature.name === 'Block'
      )!;
      // The projected edges' body is gone: the sketch keeps its last valid
      // outline, and the Plate still builds from it without a failure.
      const stale = await rebuild(
        deleteFeature(document, { featureId: block.featureId })
      );
      expect(
        Object.values(stale.derived.sketchProjections ?? {}).every(
          (state) => state.status === 'broken'
        )
      ).toBe(true);
      expect(
        (stale.derived.featureWarnings ?? []).filter(
          (warning) =>
            warning.kind === 'build-failed' || warning.kind === 'refusal'
        )
      ).toEqual([]);
      expect(stale.derived.bodyRepresentations[plateId]?.volume).toBeCloseTo(
        20 * 10 * 3,
        6
      );

      const bodies = staleProjectionExportBodies(stale);
      expect(bodies).toEqual([
        expect.objectContaining({ bodyId: plateId, sketchName: 'Outline' })
      ]);
      // The unrelated Stock is sound and not named.
      expect(bodies.some((entry) => entry.bodyId === stockId)).toBe(false);
      expect(
        staleProjectionExportMessage(
          bodies,
          (bodyId) => stale.derived.bodyRepresentations[bodyId]!.name
        )
      ).toBe(
        'Plate Body is exported from the last valid geometry of “Outline”, whose linked projection is broken, so it does not follow the edited model. Re-pick or unlink the broken projection to update it.'
      );
    });

    /** The Plate's profile names an edge the sketch does not have. */
    function withBrokenPlateProfile(document: ProjectDocument) {
      const plate = listFeaturesInOrder(document).find(
        (feature) => feature.name === 'Plate'
      )!;
      const broken = structuredClone(document);
      const node = Object.values(broken.nodes).find(
        (entry) =>
          entry.kind === 'feature' && entry.featureId === plate.featureId
      );
      if (node?.kind !== 'feature' || node.data.featureKind !== 'extrude')
        throw new Error('Plate is not an extrude.');
      node.data.profiles = [{ sourceEntityIds: ['missing_edge'] }] as never;
      return broken;
    }

    it('names a failed new-body Extrude that a Move edits in place', async () => {
      const { document, plateId } = await model();
      // A Move keeps the body id: it edits the Plate, it does not replace it.
      const moved = await rebuild(
        transformBody(document, {
          name: 'Move plate',
          targetBodyId: plateId,
          translation: { x: 5, y: 0, z: 0 }
        }).document
      );
      expect(moved.derived.bodyRepresentations[plateId]).toBeDefined();
      const failed = await rebuild(withBrokenPlateProfile(moved));
      expect(
        (failed.derived.featureWarnings ?? []).some(
          (warning) =>
            warning.featureName === 'Plate' && warning.kind === 'build-failed'
        )
      ).toBe(true);
      expect(failed.derived.bodyRepresentations[plateId]).toBeUndefined();
      // The sound Stock and Block still export, so the file is partial.
      expect(failedHistoryExportBodies(failed).size).toBe(0);
      expect(omittedFailedHistoryBodies(failed)).toEqual([
        expect.objectContaining({ bodyId: plateId, featureName: 'Plate' })
      ]);
    });

    it('names a stale solid a suppressed fillet hands on under its own id', async () => {
      const { document, plateId } = await model();
      const edge =
        document.derived.bodyRepresentations[plateId]!.topology!.edges[0]!;
      const filleted = filletEdges(document, {
        name: 'Round',
        targetBodyId: plateId,
        edgeHashes: [edge.hash],
        edgeReferences: [edge.reference!],
        size: 0.5
      });
      const built = await rebuild(filleted.document);
      expect(built.derived.featureWarnings ?? []).toEqual([]);
      const suppressed = structuredClone(built);
      const round = Object.values(suppressed.nodes).find(
        (node) => node.kind === 'feature' && node.name === 'Round'
      )!;
      round.metadata = {
        ...round.metadata,
        [FEATURE_SUPPRESSED_METADATA_KEY]: true
      };
      const block = listFeaturesInOrder(suppressed).find(
        (feature) => feature.name === 'Block'
      )!;
      const stale = await rebuild(
        deleteFeature(suppressed, { featureId: block.featureId })
      );
      // The suppressed fillet passes the stale Plate through under its id.
      const shown = stale.derived.bodyRepresentations[filleted.bodyId];
      expect(shown?.consumed).not.toBe(true);
      expect(shown?.volume).toBeCloseTo(20 * 10 * 3, 6);
      expect(staleProjectionExportBodies(stale)).toEqual([
        expect.objectContaining({
          bodyId: filleted.bodyId,
          sketchName: 'Outline'
        })
      ]);
    });

    it('follows a stale solid through a projection of its own edges (P2)', async () => {
      const { document, stockId, blockId, plateId } = await model();
      // A second sketch projects the Plate's top edges (z = 8 + 3), and a
      // Cap is built from it; a third projects the Cap's, for a Crown.
      // Neither sketch projects the Block, so neither projection breaks
      // when the Block goes: both resolve, to edges of a solid that no
      // longer follows the model.
      const stack = async (
        from: ProjectDocument,
        source: BodyId,
        z: number,
        sketchName: string,
        name: string
      ) => {
        const planeRef: SketchPlaneRef = {
          type: 'canonical',
          plane: 'XY',
          offset: z + 2
        };
        const edges = topEdges(from.derived, source, z);
        expect(edges).toHaveLength(4);
        const onto = frameForPlaneRef(planeRef, (value) => Number(value));
        const sketched = addSketchFeature(from, {
          name: sketchName,
          planeRef,
          objects: edges.map((edge) => linked(edge, source, onto))
        });
        const sketch = findSketch(sketched.document, sketched.sketchId)!;
        const extruded = extrudeSketch(sketched.document, {
          name,
          sketchId: sketched.sketchId,
          distance: 1,
          profiles: [{ all: true, sourceEntityIds: [...sketch.objectIds] }]
        });
        return {
          document: await rebuild(extruded.document),
          bodyId: extruded.bodyId
        };
      };
      const capped = await stack(document, plateId, 11, 'Rim', 'Cap');
      const crowned = await stack(
        capped.document,
        capped.bodyId,
        14,
        'Crest',
        'Crown'
      );
      expect(crowned.document.derived.featureWarnings ?? []).toEqual([]);
      expect(staleProjectionExportBodies(crowned.document)).toEqual([]);

      const block = listFeaturesInOrder(crowned.document).find(
        (feature) => feature.name === 'Block'
      )!;
      expect(blockId).toBe(block.bodyId);
      const stale = await rebuild(
        deleteFeature(crowned.document, { featureId: block.featureId })
      );
      // Only the Outline's projections are broken: the later ones resolve.
      const outlineFeature = listFeaturesInOrder(stale).find(
        (feature) => feature.name === 'Outline'
      )!;
      if (outlineFeature.data.featureKind !== 'sketch')
        throw new Error('Outline is not a sketch.');
      const outline = findSketch(stale, outlineFeature.data.sketchId)!;
      const states = stale.derived.sketchProjections ?? {};
      const outlined = new Set<string>(outline.objectIds);
      for (const [objectId, state] of Object.entries(states))
        expect(state.status === 'broken').toBe(outlined.has(objectId));
      for (const bodyId of [capped.bodyId, crowned.bodyId])
        expect(stale.derived.bodyRepresentations[bodyId]).toBeDefined();

      const bodies = staleProjectionExportBodies(stale);
      // Each is named for the sketch to repair: the broken one.
      expect(bodies.map((entry) => [entry.bodyId, entry.sketchName])).toEqual([
        [plateId, 'Outline'],
        [capped.bodyId, 'Outline'],
        [crowned.bodyId, 'Outline']
      ]);
      expect(bodies.some((entry) => entry.bodyId === stockId)).toBe(false);
    });

    it('names a stale solid for the nearest broken sketch it reads (#2445)', async () => {
      const { document, plateId } = await model();
      // A Rim projects the Plate's top edges (z = 8 + 3), and a Cap is
      // built from it.
      const planeRef: SketchPlaneRef = {
        type: 'canonical',
        plane: 'XY',
        offset: 13
      };
      const onto = frameForPlaneRef(planeRef, (value) => Number(value));
      const plateEdges = topEdges(document.derived, plateId, 11);
      expect(plateEdges).toHaveLength(4);
      const rim = addSketchFeature(document, {
        name: 'Rim',
        planeRef,
        objects: plateEdges.map((edge) => linked(edge, plateId, onto))
      });
      const rimIds = findSketch(rim.document, rim.sketchId)!.objectIds;
      const cap = extrudeSketch(rim.document, {
        name: 'Cap',
        sketchId: rim.sketchId,
        distance: 1,
        profiles: [{ all: true, sourceEntityIds: [...rimIds] }]
      });
      const capped = await rebuild(cap.document);
      expect(capped.derived.featureWarnings ?? []).toEqual([]);
      // A small draft of the Plate's long walls, placed before the Rim:
      // the Rim's projections of its top edges lose their verified edges.
      const walls = capped.derived.bodyRepresentations[
        plateId
      ]!.topology!.faces.filter(
        (face) =>
          face.geometry?.surfaceType === 'plane' &&
          Math.abs(face.geometry.normal?.y ?? 0) > 0.999
      );
      expect(walls).toHaveLength(2);
      const drafted = draftBody(capped, {
        name: 'Draft',
        targetBodyId: plateId,
        faceHashes: walls.map((face) => face.hash),
        ...(walls.every((face) => face.reference)
          ? { faceReferences: walls.map((face) => face.reference!) }
          : {}),
        pullDirection: { x: 0, y: 0, z: 1 },
        neutralPoint: { x: 0, y: 0, z: 8 },
        angleDeg: 2
      });
      const order = listFeaturesInOrder(drafted.document);
      const draft = order.at(-1)!;
      const placed = moveFeature(drafted.document, {
        featureId: draft.featureId,
        toIndex: order.findIndex((feature) => feature.name === 'Rim')
      });
      // And then the Outline's source Block goes.
      const block = listFeaturesInOrder(placed).find(
        (feature) => feature.name === 'Block'
      )!;
      const stale = await rebuild(
        deleteFeature(placed, { featureId: block.featureId })
      );
      const states = stale.derived.sketchProjections ?? {};
      for (const objectId of rimIds)
        expect(states[objectId]?.status).toBe('broken');
      expect(stale.derived.bodyRepresentations[cap.bodyId]).toBeDefined();
      // The Cap builds from the Rim's last valid geometry: the Rim is the
      // sketch to repair, though the Plate it projects is stale through
      // the Outline, and the Outline's walk reaches the Cap first.
      expect(
        staleProjectionExportBodies(stale).map((entry) => [
          entry.bodyId,
          entry.sketchName
        ])
      ).toEqual([
        [drafted.bodyId, 'Outline'],
        [cap.bodyId, 'Rim']
      ]);
    });

    it('names a stale solid for the projection its profile reads (P3)', async () => {
      const { document, plateId } = await model();
      // A second stale chain beside the first: a Slab, its top edges
      // projected into "Slab outline", and a Tile extruded from that.
      let grown = addPrimitiveFeature(document, {
        name: 'Slab',
        primitiveKind: 'box',
        dimensions: { width: 12, height: 8, depth: 5 }
      });
      const slabId = grown.bodyOrder.at(-1)!;
      grown = await rebuild(grown);
      const slabEdges = topEdges(grown.derived, slabId);
      expect(slabEdges).toHaveLength(4);
      const slabSketch = addSketchFeature(grown, {
        name: 'Slab outline',
        planeRef: above,
        objects: slabEdges.map((edge) => linked(edge, slabId))
      });
      const tile = extrudeSketch(slabSketch.document, {
        name: 'Tile',
        sketchId: slabSketch.sketchId,
        distance: 3,
        profiles: [
          {
            all: true,
            sourceEntityIds: [
              ...findSketch(slabSketch.document, slabSketch.sketchId)!.objectIds
            ]
          }
        ]
      });
      const tiled = await rebuild(tile.document);
      // One sketch projects both solids: an edge of the Plate first, as
      // construction geometry nothing reads, then the Tile's top edges,
      // which are the Cap's profile.
      const planeRef: SketchPlaneRef = {
        type: 'canonical',
        plane: 'XY',
        offset: 13
      };
      const onto = frameForPlaneRef(planeRef, (value) => Number(value));
      const [plateEdge] = topEdges(tiled.derived, plateId, 11);
      const tileEdges = topEdges(tiled.derived, tile.bodyId, 11);
      expect(plateEdge).toBeDefined();
      expect(tileEdges).toHaveLength(4);
      const rim = addSketchFeature(tiled, {
        name: 'Rim',
        planeRef,
        objects: [
          { ...linked(plateEdge!, plateId, onto), construction: true },
          ...tileEdges.map((edge) => linked(edge, tile.bodyId, onto))
        ]
      });
      const rimIds = findSketch(rim.document, rim.sketchId)!.objectIds;
      const cap = extrudeSketch(rim.document, {
        name: 'Cap',
        sketchId: rim.sketchId,
        distance: 1,
        profiles: [{ all: true, sourceEntityIds: rimIds.slice(1) }]
      });
      const built = await rebuild(cap.document);
      expect(built.derived.featureWarnings ?? []).toEqual([]);
      expect(staleProjectionExportBodies(built)).toEqual([]);

      // Both source bodies go: each chain is stale on its own.
      let pruned: ProjectDocument = built;
      for (const name of ['Block', 'Slab'])
        pruned = deleteFeature(pruned, {
          featureId: listFeaturesInOrder(pruned).find(
            (feature) => feature.name === name
          )!.featureId
        });
      const stale = await rebuild(pruned);
      expect(stale.derived.bodyRepresentations[cap.bodyId]).toBeDefined();
      // The Rim's own projections resolve, on the two stale solids.
      for (const objectId of rimIds)
        expect(stale.derived.sketchProjections?.[objectId]?.status).not.toBe(
          'broken'
        );
      // The Cap is the Tile's outline, so "Slab outline" is the sketch to
      // repair; "Outline" feeds only the projection the Cap leaves unused.
      expect(
        staleProjectionExportBodies(stale).map((entry) => [
          entry.bodyId,
          entry.sketchName
        ])
      ).toEqual([
        [plateId, 'Outline'],
        [tile.bodyId, 'Slab outline'],
        [cap.bodyId, 'Slab outline']
      ]);
    });

    it('leaves a solid from an independent profile unnamed', async () => {
      const { document, blockId, stockId } = await model();
      // One construction-only projection of a Block edge, and beside it a
      // rectangle nothing ties to that projection.
      const [edge] = topEdges(document.derived, blockId);
      const sketched = addSketchFeature(document, {
        name: 'Pad outline',
        planeRef: above,
        objects: [
          { ...linked(edge!, blockId), construction: true },
          {
            objectKind: 'rectangle',
            width: 4,
            height: 4,
            centerX: 40,
            centerY: 40
          }
        ]
      });
      const sketch = findSketch(sketched.document, sketched.sketchId)!;
      const rectangle = sketch.objectIds[1]!;
      const padded = extrudeSketch(sketched.document, {
        name: 'Pad',
        sketchId: sketched.sketchId,
        distance: 2,
        profiles: [{ all: true, sourceEntityIds: [rectangle] }]
      });
      const built = await rebuild(padded.document);
      expect(built.derived.featureWarnings ?? []).toEqual([]);
      const plate = listFeaturesInOrder(built).find(
        (feature) => feature.name === 'Plate'
      )!;
      const outline = listFeaturesInOrder(built).find(
        (feature) => feature.name === 'Outline'
      )!;
      // Without the Plate and its sketch the Block can go, which breaks the
      // Pad sketch's construction projection alone.
      let pruned = deleteFeature(built, { featureId: plate.featureId });
      pruned = deleteFeature(pruned, { featureId: outline.featureId });
      const block = listFeaturesInOrder(pruned).find(
        (feature) => feature.name === 'Block'
      )!;
      const stale = await rebuild(
        deleteFeature(pruned, { featureId: block.featureId })
      );
      expect(stale.derived.sketchProjections?.[sketch.objectIds[0]!]).toEqual(
        expect.objectContaining({ status: 'broken' })
      );
      expect(
        stale.derived.bodyRepresentations[padded.bodyId]?.volume
      ).toBeCloseTo(4 * 4 * 2, 6);
      expect(stale.derived.bodyRepresentations[stockId]).toBeDefined();
      expect(staleProjectionExportBodies(stale)).toEqual([]);
    });
  }
);
