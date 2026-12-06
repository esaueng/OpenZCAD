import { beforeAll, describe, expect, it } from 'vitest';
import {
  addDatumPlane,
  addPrimitiveFeature,
  addSketchFeature,
  assertDocumentContentSchema,
  attachDerivedState,
  createProjectDocument,
  deleteFeature,
  EXTRUDE_START_PLANE_SCHEMA_VERSION,
  extrudeSketch,
  extrudeStartPlaneOffset,
  listFeaturesInOrder,
  normalizeDocument,
  updateFeature
} from '@openzcad/document-core';
import { commandFactories } from '@openzcad/command-system';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  toUserId,
  type BodyId,
  type ExtrudeStartPlane,
  type ExtrudeToFaceTarget,
  type ProjectDocument,
  type SketchObjectData
} from '@openzcad/shared';
import { CommandManager } from '@openzcad/command-system';
import { faceSketchAttachment } from '../apps/web/src/lib/faceSketchAttachment';
import {
  extrudeEditCommand,
  extrudeEditInitial
} from '../apps/web/src/lib/extrudeEditing';
import { extrudeStartPlaneInfo } from '../apps/web/src/lib/extrudeToFace';
import { featureValueSummary } from '../apps/web/src/lib/featureSummary';

/**
 * F01 (schema v172): an extrude that starts at a picked datum plane or
 * planar face parallel to its sketch, instead of at the sketch plane.
 *
 * `startPlane` is re-found at the extrude's history position on every
 * rebuild and stands for the start offset it puts the start at, so every
 * extent runs from it and the start follows the plane when it moves. A
 * 10 × 10 square profile makes every volume a closed form.
 */
const SQUARE: SketchObjectData = {
  objectKind: 'rectangle',
  width: 10,
  height: 10,
  centerX: 0,
  centerY: 0
};

const XY = { type: 'canonical', plane: 'XY', offset: 0 } as const;
const YZ = { type: 'canonical', plane: 'YZ', offset: 0 } as const;

function project(name: string): ProjectDocument {
  return createProjectDocument(name, toUserId('user_start_plane'));
}

function sketched(document: ProjectDocument) {
  return addSketchFeature(document, {
    name: 'Profile',
    planeRef: XY,
    objects: [SQUARE]
  });
}

/** A datum plane parallel to XY, `offset` above it. */
function datum(document: ProjectDocument, offset: number | string) {
  return addDatumPlane(document, {
    name: 'Start datum',
    definition: { kind: 'offset', source: XY, offset }
  });
}

/** A 20 × 20 × 8 block, lifted `z`. */
function block(document: ProjectDocument, z = 0) {
  const made = addPrimitiveFeature(document, {
    name: 'Block',
    primitiveKind: 'box',
    dimensions: { width: 20, height: 20, depth: 8 }
  });
  const bodyId = made.bodyOrder.at(-1)!;
  return {
    document: commandFactories
      .transformBody({
        name: 'Lift',
        targetBodyId: bodyId,
        translation: { x: -10, y: -10, z }
      })
      .apply(made),
    bodyId
  };
}

describe('F01 start from a plane', { timeout: 60_000 }, () => {
  let adapter: ExactKernelAdapter;
  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  });

  const derive = (document: ProjectDocument) => adapter.syncDocument(document);

  /** The planar face of `bodyId` whose outward normal is `nz` along Z. */
  async function face(
    document: ProjectDocument,
    bodyId: BodyId,
    nz: 1 | -1
  ): Promise<ExtrudeToFaceTarget> {
    const built = attachDerivedState(document, await derive(document));
    const picked = built.derived.bodyRepresentations[
      bodyId
    ]!.topology!.faces.find(
      (candidate) => (candidate.geometry?.normal?.z ?? 0) * nz > 0.99
    )!;
    const attachment = faceSketchAttachment({
      bodyId,
      pickedHash: picked.hash,
      face: picked
    });
    if (!attachment.ok || attachment.attachment !== 'associative') {
      throw new Error('Expected an associative planar face.');
    }
    return attachment.planeRef as ExtrudeToFaceTarget;
  }

  function riser(
    document: ProjectDocument,
    startPlane: ExtrudeStartPlane | undefined,
    patch: Record<string, unknown> = {}
  ) {
    const drawn = sketched(document);
    return {
      ...extrudeSketch(drawn.document, {
        name: 'Riser',
        sketchId: drawn.sketchId,
        distance: 10,
        ...(startPlane ? { startPlane } : {}),
        ...patch
      }),
      sketchId: drawn.sketchId
    };
  }

  describe('document contract', () => {
    it('stores the start plane at schema v172 and keeps an absent one byte for byte', () => {
      expect(PROJECT_DOCUMENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(172);
      expect(EXTRUDE_START_PLANE_SCHEMA_VERSION).toBe(172);
      const planed = datum(project('Contract'), 5);
      const plane = {
        type: 'datum',
        datumFeatureId: planed.featureId
      } as const;
      const started = riser(planed.document, plane);
      expect(listFeaturesInOrder(started.document).at(-1)!.data).toMatchObject({
        startPlane: plane
      });
      const plain = riser(planed.document, undefined);
      expect(
        listFeaturesInOrder(plain.document).at(-1)!.data
      ).not.toHaveProperty('startPlane');
      const saved = JSON.parse(
        JSON.stringify(started.document)
      ) as ProjectDocument;
      expect(JSON.stringify(normalizeDocument(saved))).toBe(
        JSON.stringify(saved)
      );
    });

    it('refuses a start plane in a document older than v172', () => {
      const planed = datum(project('Gate'), 5);
      const started = riser(planed.document, {
        type: 'datum',
        datumFeatureId: planed.featureId
      });
      expect(() => assertDocumentContentSchema(started.document)).not.toThrow();
      expect(() =>
        assertDocumentContentSchema({
          ...started.document,
          // One below the gate, as a literal: never the constant minus one.
          schemaVersion: 171
        } as unknown as ProjectDocument)
      ).toThrow(/Extrudes that start from a plane require project schema v172/);
    });

    it('refuses a start plane beside a start offset, through all, or malformed', () => {
      const planed = datum(project('Entry'), 5);
      const plane = {
        type: 'datum',
        datumFeatureId: planed.featureId
      } as const;
      expect(() => riser(planed.document, plane, { startOffset: 2 })).toThrow(
        /starts at a start plane or at a start offset, not both/
      );
      const target = block(planed.document);
      expect(() =>
        riser(target.document, plane, {
          operation: 'cut',
          targetBodyId: target.bodyId,
          endCondition: 'through-all',
          throughAllSide: 'both'
        })
      ).toThrow(/through-all extrude .* has no start plane/);
      expect(() => riser(planed.document, { type: 'face' } as never)).toThrow(
        /A start plane is a datum plane or a planar face/
      );
    });

    it('validates the start plane source at command entry', () => {
      const planed = datum(project('Command'), 5);
      const drawn = sketched(planed.document);
      const command = commandFactories.extrudeSketch({
        name: 'Ghost',
        sketchId: drawn.sketchId,
        distance: 10,
        startPlane: {
          type: 'datum',
          datumFeatureId: 'feature_missing' as never
        }
      });
      expect(() => command.validate(drawn.document)).toThrow(
        /The start plane's datum plane feature_missing does not exist/
      );
    });
  });

  describe('shared offset rule', () => {
    it('reads a parallel plane as its signed height and refuses a tilted one', () => {
      const sketch = {
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 1 }
      };
      expect(
        extrudeStartPlaneOffset(sketch, {
          origin: { x: 3, y: 4, z: 5 },
          normal: { x: 0, y: 0, z: -1 }
        })
      ).toBe(5);
      expect(
        extrudeStartPlaneOffset(sketch, {
          origin: { x: 0, y: 0, z: 5 },
          normal: { x: 0, y: Math.sin(0.01), z: Math.cos(0.01) }
        })
      ).toBeNull();
    });
  });

  describe('exact build', () => {
    it('starts at a datum plane: the solid is offset exactly', async () => {
      const planed = datum(project('Datum'), 5);
      const started = riser(planed.document, {
        type: 'datum',
        datumFeatureId: planed.featureId
      });
      const derived = await derive(started.document);
      expect(derived.warnings).toEqual([]);
      const body = derived.bodyRepresentations[started.bodyId]!;
      expect(body.volume).toBeCloseTo(1000, 9);
      expect(body.bbox.min.z).toBeCloseTo(5, 12);
      expect(body.bbox.max.z).toBeCloseTo(15, 12);
      // The same solid a start offset of 5 gives.
      const offset = riser(planed.document, undefined, { startOffset: 5 });
      const reference = (await derive(offset.document)).bodyRepresentations[
        offset.bodyId
      ]!;
      expect(body.bbox).toEqual(reference.bbox);
    });

    it('follows the datum plane when it moves, with nothing derived stored', async () => {
      const planed = datum(project('Moved'), 5);
      const started = riser(planed.document, {
        type: 'datum',
        datumFeatureId: planed.featureId
      });
      const moved = updateFeature(started.document, {
        featureId: planed.featureId,
        data: {
          featureKind: 'datum-plane',
          definition: { kind: 'offset', source: XY, offset: -7 }
        }
      });
      const derived = await derive(moved);
      expect(derived.warnings).toEqual([]);
      const body = derived.bodyRepresentations[started.bodyId]!;
      expect(body.bbox.min.z).toBeCloseTo(-7, 12);
      expect(body.bbox.max.z).toBeCloseTo(3, 12);
      expect(listFeaturesInOrder(moved).at(-1)!.data).not.toHaveProperty(
        'startOffset'
      );
    });

    it('starts at a planar face and grows from it, joined to the block', async () => {
      const placed = block(project('Face'), 0);
      const top = await face(placed.document, placed.bodyId, 1);
      const started = riser(placed.document, top, {
        operation: 'add',
        targetBodyId: placed.bodyId
      });
      const derived = await derive(started.document);
      expect(derived.warnings).toEqual([]);
      const body = derived.bodyRepresentations[started.bodyId]!;
      expect(body.volume).toBeCloseTo(20 * 20 * 8 + 1000, 9);
      expect(body.bbox.max.z).toBeCloseTo(18, 12);
      // Lift the block 4: the boss starts on its top, now at z = 12.
      const lift = listFeaturesInOrder(started.document).find(
        (feature) => feature.name === 'Lift'
      )!;
      const lifted = updateFeature(started.document, {
        featureId: lift.featureId,
        data: {
          transform: {
            translation: { x: -10, y: -10, z: 4 },
            rotationDeg: { x: 0, y: 0, z: 0 },
            pivot: { x: 0, y: 0, z: 0 }
          }
        }
      });
      const relifted = await derive(lifted);
      expect(relifted.warnings).toEqual([]);
      const grown = relifted.bodyRepresentations[started.bodyId]!;
      expect(grown.volume).toBeCloseTo(20 * 20 * 8 + 1000, 9);
      expect(grown.bbox.max.z).toBeCloseTo(22, 12);
    });

    it('runs a to-face extent from the start plane', async () => {
      const planed = datum(project('To face'), 5);
      const ceiling = block(planed.document, 20);
      const underside = await face(ceiling.document, ceiling.bodyId, -1);
      const started = riser(
        ceiling.document,
        { type: 'datum', datumFeatureId: planed.featureId },
        { endCondition: 'to-face', toFace: underside, distance: 1 }
      );
      const derived = await derive(started.document);
      expect(derived.warnings).toEqual([]);
      const body = derived.bodyRepresentations[started.bodyId]!;
      // From z = 5 up to the ceiling's underside at z = 20.
      expect(body.volume).toBeCloseTo(100 * 15, 9);
      expect(body.bbox.min.z).toBeCloseTo(5, 12);
    });

    it('refuses a plane that is not parallel to the sketch, by name', async () => {
      const planed = addDatumPlane(project('Tilted'), {
        name: 'Side datum',
        definition: { kind: 'offset', source: YZ, offset: 5 }
      });
      const started = riser(planed.document, {
        type: 'datum',
        datumFeatureId: planed.featureId
      });
      const derived = await derive(started.document);
      expect(derived.bodyRepresentations[started.bodyId]).toBeUndefined();
      expect(derived.warnings.join('\n')).toMatch(
        /Feature "Riser": Start plane is not parallel to the sketch: it leans 90° off the sketch plane/
      );
    });

    it('refuses a start face that no longer resolves, by name', async () => {
      const placed = block(project('Deleted'), 0);
      const top = await face(placed.document, placed.bodyId, 1);
      const started = riser(placed.document, top);
      const blockFeature = listFeaturesInOrder(started.document).find(
        (feature) => feature.name === 'Block'
      )!;
      const broken = deleteFeature(started.document, {
        featureId: blockFeature.featureId
      });
      const derived = await derive(broken);
      expect(derived.bodyRepresentations[started.bodyId]).toBeUndefined();
      expect(derived.warnings.join('\n')).toMatch(
        /Feature "Riser": Start plane is unresolved: /
      );
    });

    it('edits a start plane on and off through one undoable update', async () => {
      const planed = datum(project('Edit'), 5);
      const plain = riser(planed.document, undefined);
      const feature = listFeaturesInOrder(plain.document).at(-1)!;
      const command = commandFactories.updateFeature({
        featureId: feature.featureId,
        data: {
          featureKind: 'extrude',
          startPlane: { type: 'datum', datumFeatureId: planed.featureId }
        }
      });
      const edited = command.apply(plain.document);
      let derived = await derive(edited);
      expect(derived.warnings).toEqual([]);
      expect(derived.bodyRepresentations[plain.bodyId]!.bbox.min.z).toBeCloseTo(
        5,
        12
      );
      const cleared = commandFactories
        .updateFeature({
          featureId: feature.featureId,
          clearData: ['startPlane']
        })
        .apply(edited);
      derived = await derive(cleared);
      expect(derived.bodyRepresentations[plain.bodyId]!.bbox.min.z).toBeCloseTo(
        0,
        12
      );
      expect(JSON.stringify(listFeaturesInOrder(cleared).at(-1)!.data)).toBe(
        JSON.stringify(feature.data)
      );
    });
  });
  describe('editor', () => {
    it('round-trips a start plane through the edit command and undo', async () => {
      const planed = datum(project('Editor'), 5);
      const plane = {
        type: 'datum',
        datumFeatureId: planed.featureId
      } as const;
      const started = riser(planed.document, plane);
      const feature = listFeaturesInOrder(started.document).at(-1)!;
      expect(extrudeEditInitial(feature)).toMatchObject({ startPlane: plane });
      const value = {
        name: 'Riser',
        sketchId: started.sketchId,
        distance: 10,
        symmetric: false,
        backDistance: 0,
        choice: { operation: 'new-body' as const }
      };
      const manager = new CommandManager(started.document);
      // A typed start offset replaces the plane.
      manager.execute(
        extrudeEditCommand(feature, { ...value, startOffset: 2 })
      );
      const edited = listFeaturesInOrder(manager.document).at(-1)!.data;
      expect(edited).toMatchObject({ startOffset: 2 });
      expect(edited).not.toHaveProperty('startPlane');
      expect(
        (await derive(manager.document)).bodyRepresentations[started.bodyId]!
          .bbox.min.z
      ).toBeCloseTo(2, 12);
      manager.undo();
      expect(listFeaturesInOrder(manager.document).at(-1)!.data).toMatchObject({
        startPlane: plane
      });
      // Unchanged, it writes the feature back as it was.
      manager.execute(
        extrudeEditCommand(feature, { ...value, startPlane: plane })
      );
      expect(
        JSON.stringify(listFeaturesInOrder(manager.document).at(-1)!.data)
      ).toBe(JSON.stringify(feature.data));
    });

    it('reads where a start plane puts the start from the projection', async () => {
      const planed = datum(project('Info'), 5);
      const tilted = addDatumPlane(planed.document, {
        name: 'Side datum',
        definition: { kind: 'offset', source: YZ, offset: 5 }
      });
      const drawn = sketched(tilted.document);
      const built = attachDerivedState(
        drawn.document,
        await derive(drawn.document)
      );
      expect(
        extrudeStartPlaneInfo(built, drawn.sketchId, {
          type: 'datum',
          datumFeatureId: planed.featureId
        })
      ).toEqual({ label: 'Start datum', offset: 5 });
      expect(
        extrudeStartPlaneInfo(built, drawn.sketchId, {
          type: 'datum',
          datumFeatureId: tilted.featureId
        })
      ).toEqual({ label: 'Side datum', offset: null });
    });

    it('reads the start plane in the History row', () => {
      const row = (startPlane: unknown) =>
        featureValueSummary(
          {
            featureId: 'feat_riser',
            name: 'Riser',
            data: { featureKind: 'extrude', distance: 10, startPlane }
          } as never,
          {},
          'mm',
          (bodyId) => (bodyId === 'body_block' ? 'Block' : undefined)
        );
      expect(row({ type: 'datum', datumFeatureId: 'feat_datum' })).toBe(
        '10 mm · starts at a datum plane'
      );
      expect(row({ type: 'face', bodyId: 'body_block' })).toBe(
        '10 mm · starts at Block'
      );
    });
  });
});
