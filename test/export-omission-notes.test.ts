import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  deleteFeature,
  extrudeSketch,
  filletEdges,
  findSketch,
  listFeaturesInOrder,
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

/** Top-face (z = 5) edges of the block. */
function topEdges(derived: DerivedState, bodyId: BodyId): EdgeTopology[] {
  const edges = derived.bodyRepresentations[bodyId]?.topology?.edges ?? [];
  return edges.filter((edge) => {
    const n = edge.points.length;
    return Math.abs((edge.points[2]! + edge.points[n - 1]!) / 2 - 5) < 1e-9;
  });
}

function linked(edge: EdgeTopology, bodyId: BodyId): SketchObjectData {
  const outcome = projectEdgeToSketch(
    projectableCurveFromTopology(edge),
    basis
  );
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
