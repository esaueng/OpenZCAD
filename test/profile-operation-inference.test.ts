import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CommandManager,
  commandFactories,
  replayCommands
} from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  addSketchFeature,
  assertStorableDocument,
  createBodyFeatureIds,
  createProjectDocument,
  findSketch,
  getLatestBodyId,
  listFeaturesInOrder,
  normalizeDocument
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  toUserId,
  type ProfileOperationData,
  type ProjectDocument
} from '@openzcad/shared';
import { inferProfileOperation } from '../apps/web/src/lib/extrudeInference';
import { faceSketchAttachment } from '../apps/web/src/lib/faceSketchAttachment';
import { recordedBeforeV175 } from './support/pre-v175-revolve';

function fixture(
  tool: 'revolve' | 'loft' | 'sweep',
  enclosing: boolean,
  /** The commands of a document older than schema v175. */
  { older = false } = {}
) {
  const size = enclosing ? 24 : 8;
  let document = addPrimitiveFeature(
    createProjectDocument('Profile operation', toUserId('profile_operations')),
    {
      name: 'Stock',
      primitiveKind: 'box',
      dimensions: { width: size, height: size, depth: size }
    }
  );
  const targetBodyId = getLatestBodyId(document)!;
  // In the positive octant, with two rectangular sections a fixed distance apart.
  const first = addSketchFeature(document, {
    name: 'Start',
    plane: tool === 'revolve' ? 'XZ' : 'XY',
    offset: tool === 'revolve' ? 6 : 2,
    object: {
      objectKind: 'rectangle',
      centerX: 9,
      centerY: tool === 'revolve' ? -4 : 5,
      width: 4,
      height: 2
    }
  });
  const profile = {
    sketchId: first.sketchId,
    profile: {
      all: true as const,
      sourceEntityIds: findSketch(first.document, first.sketchId)!.objectIds
    }
  };
  document = first.document;
  const next = addSketchFeature(
    document,
    tool === 'sweep'
      ? {
          name: 'Path',
          plane: 'XZ',
          offset: 5,
          object: { objectKind: 'line', x1: 9, y1: -2, x2: 9, y2: -6 }
        }
      : {
          name: 'End',
          plane: 'XY',
          offset: 6,
          object: {
            objectKind: 'rectangle',
            centerX: 9,
            centerY: 5,
            width: 4,
            height: 2
          }
        }
  );
  document = next.document;
  const ids = createBodyFeatureIds();
  const name = 'Profile result';
  const commandFor = (
    operation: ProfileOperationData['operation'],
    target?: typeof targetBodyId
  ) => {
    const input = { name, ids, operation, targetBodyId: target };
    switch (tool) {
      case 'revolve': {
        const command = commandFactories.revolveSketch({
          ...input,
          sketchId: first.sketchId,
          axis: 'horizontal',
          angleDeg: 30
        });
        return older ? recordedBeforeV175(command) : command;
      }
      case 'loft':
        return commandFactories.loftSections({
          ...input,
          sections: [
            profile,
            {
              sketchId: next.sketchId,
              profile: {
                all: true,
                sourceEntityIds: findSketch(document, next.sketchId)!.objectIds
              }
            }
          ],
          mode: 'ruled'
        });
      case 'sweep':
        return commandFactories.sweepProfile({
          ...input,
          profile,
          path: {
            sketchId: next.sketchId,
            entityIds: findSketch(document, next.sketchId)!.objectIds
          },
          mode: 'standard',
          construction: 'in-place'
        });
    }
  };
  return { document, targetBodyId, ids, name, commandFor };
}

const PROFILE_OPERATION_SCHEMA = 165;

function atSchema(document: ProjectDocument, schemaVersion: number) {
  return {
    ...document,
    schemaVersion: schemaVersion as ProjectDocument['schemaVersion']
  };
}

describe.each(['revolve', 'loft', 'sweep'] as const)(
  '%s operation schema',
  (tool) => {
    it.each(['operation', 'targetBodyId'] as const)(
      'names the %s field when a pre-v165 document or command carries it',
      (field) => {
        const { document, targetBodyId, ids, commandFor } = fixture(
          tool,
          true,
          {
            older: true
          }
        );
        const older = atSchema(document, PROFILE_OPERATION_SCHEMA - 1);
        const data =
          field === 'operation'
            ? { operation: 'new-body' as const }
            : { targetBodyId };
        const message = `${tool} ${field} fields require project schema v165 or newer.`;
        const create = commandFor(data.operation, data.targetBodyId);

        const stored = commandFor(undefined).apply(document);
        Object.assign(listFeaturesInOrder(stored).at(-1)!.data, data);
        expect(() =>
          assertStorableDocument(atSchema(stored, PROFILE_OPERATION_SCHEMA - 1))
        ).toThrow(message);
        expect(() => create.apply(older)).toThrow(message);
        expect(() => replayCommands(older, [create.serialize()])).toThrow(
          message
        );

        const standalone = commandFor(undefined).apply(older);
        const update = commandFactories.updateFeature({
          featureId: ids.featureId,
          data
        });
        expect(() => update.apply(standalone)).toThrow(message);
        expect(() =>
          normalizeDocument({
            ...older,
            commandLog: [commandFor(undefined).serialize(), update.serialize()]
          })
        ).toThrow(message);
      }
    );

    it('loads v165 operations and preserves standalone features from v164', () => {
      const { document, targetBodyId, commandFor } = fixture(tool, true, {
        older: true
      });
      const cut = commandFor('cut', targetBodyId).apply(document);
      const current = assertStorableDocument(
        atSchema(cut, PROFILE_OPERATION_SCHEMA)
      );
      expect(listFeaturesInOrder(current).at(-1)!.data).toMatchObject({
        operation: 'cut',
        targetBodyId
      });

      const standalone = commandFor(undefined).apply(document);
      const older = assertStorableDocument(
        atSchema(standalone, PROFILE_OPERATION_SCHEMA - 1)
      );
      const data = listFeaturesInOrder(older).at(-1)!.data;
      expect(data).not.toHaveProperty('operation');
      expect(data).not.toHaveProperty('targetBodyId');
      expect(JSON.stringify(data)).toBe(
        JSON.stringify(listFeaturesInOrder(standalone).at(-1)!.data)
      );
    });

    it('checks operations stored only in undo history', () => {
      const { document, targetBodyId, ids, commandFor } = fixture(tool, true, {
        older: true
      });
      const manager = new CommandManager(commandFor(undefined).apply(document));
      manager.execute(
        commandFactories.updateFeature({
          featureId: ids.featureId,
          data: { operation: 'cut', targetBodyId }
        })
      );
      manager.undo();
      const older = atSchema(manager.document, PROFILE_OPERATION_SCHEMA - 1);
      expect(() =>
        normalizeDocument({ ...older, editHistory: undefined })
      ).not.toThrow();
      expect(() => assertStorableDocument(older)).toThrow(
        `${tool} operation fields require project schema v165 or newer.`
      );
    });
  }
);

it('allows kind-less edits to older Extrude operations', () => {
  const { document, targetBodyId, ids } = fixture('revolve', true);
  const older = atSchema(document, PROFILE_OPERATION_SCHEMA - 1);
  const sketchId = older.sketchOrder[0]!;
  const create = commandFactories.extrudeSketch({
    name: 'Extrude',
    ids,
    sketchId,
    distance: 8,
    operation: 'new-body'
  });
  const update = commandFactories.updateFeature({
    featureId: ids.featureId,
    data: { operation: 'add', targetBodyId }
  });
  const replayed = replayCommands(older, [
    create.serialize(),
    update.serialize()
  ]);
  expect(listFeaturesInOrder(replayed).at(-1)!.data).toMatchObject({
    featureKind: 'extrude',
    operation: 'add',
    targetBodyId
  });
});

describe(
  'profile operation inference with exact solids',
  { timeout: 45_000 },
  () => {
    let kernel: ExactKernelAdapter;
    beforeAll(async () => {
      kernel = await createExactKernelAdapter();
    });
    afterAll(() => kernel?.dispose());

    it.each([
      { direction: 'away', offset: 14, operation: 'add', resultVolume: 4096 },
      { direction: 'into', offset: 6, operation: 'cut', resultVolume: 3928 }
    ] as const)(
      'uses a Loft start face when travel is $direction',
      async ({ direction, offset, operation, resultVolume }) => {
        const document = addPrimitiveFeature(
          createProjectDocument('Face loft', toUserId('profile_operations')),
          {
            name: 'Stock',
            primitiveKind: 'box',
            dimensions: { width: 20, height: 20, depth: 10 }
          }
        );
        const targetBodyId = getLatestBodyId(document)!;
        const derived = await kernel.syncDocument(document);
        const face = derived.bodyRepresentations[
          targetBodyId
        ]!.topology!.faces.find(
          (candidate) =>
            candidate.reference?.lineageName === 'primitive.box.face.z-max'
        )!;
        const attachment = faceSketchAttachment({
          bodyId: targetBodyId,
          pickedHash: face.hash,
          face
        });
        if (!attachment.ok) throw new Error(attachment.reason);
        // The inward profile overhangs the edge by 2 mm, so its solid is only
        // partially enclosed and direction must win over raw volume.
        const rectangle = {
          objectKind: 'rectangle' as const,
          centerX: 0,
          centerY: direction === 'into' ? 8 : 0,
          width: 3,
          height: 8
        };
        const start = addSketchFeature(
          { ...document, derived },
          {
            name: 'Start',
            planeRef: attachment.planeRef,
            objects: [rectangle]
          }
        );
        const end = addSketchFeature(start.document, {
          name: 'End',
          planeRef: {
            type: 'frame',
            frame: {
              ...attachment.planeRef.frame,
              origin: { ...attachment.planeRef.frame.origin, z: offset }
            }
          },
          objects: [rectangle]
        });
        const ids = createBodyFeatureIds();
        const name = 'Face loft';
        const sections = [start.sketchId, end.sketchId].map((sketchId) => ({
          sketchId,
          profile: {
            all: true as const,
            sourceEntityIds: findSketch(end.document, sketchId)!.objectIds
          }
        }));
        const result = await inferProfileOperation({
          base: end.document,
          toolName: 'loft',
          result: { ...ids, name },
          faceAttachment: { bodyId: targetBodyId, direction },
          commandFor: (operation, targetBodyId) =>
            commandFactories.loftSections({
              name,
              ids,
              operation,
              targetBodyId,
              sections,
              mode: 'ruled'
            }),
          derive: (candidate) => kernel.syncDocument(candidate)
        });
        expect(result.inference).toMatchObject({
          operation,
          targetBodyId,
          reason: direction === 'into' ? 'into-face-body' : 'onto-face-body'
        });
        expect(result.derived.warnings).toEqual([]);
        expect(
          result.derived.bodyRepresentations[ids.bodyId]?.volume
        ).toBeCloseTo(resultVolume, 5);
      }
    );

    for (const tool of ['revolve', 'loft', 'sweep'] as const) {
      it.each([
        { enclosing: true, operation: 'cut' },
        { enclosing: false, operation: 'add' }
      ])(
        `${tool} infers $operation and replays the stored operation`,
        async ({ enclosing, operation }) => {
          const { document, targetBodyId, ids, name, commandFor } = fixture(
            tool,
            enclosing
          );
          const derive = (doc: typeof document) => kernel.syncDocument(doc);
          const resolved = await inferProfileOperation({
            base: document,
            toolName: tool,
            result: { ...ids, name },
            commandFor,
            derive
          });
          expect(resolved.inference).toMatchObject({ operation, targetBodyId });
          expect(
            listFeaturesInOrder(resolved.document).at(-1)?.data
          ).toMatchObject({
            featureKind: tool,
            operation,
            targetBodyId
          });
          const rebuilt = await derive(
            normalizeDocument(
              JSON.parse(JSON.stringify(resolved.document)) as ProjectDocument
            )
          );
          expect(rebuilt.warnings).toEqual([]);
          expect(rebuilt.bodyRepresentations[targetBodyId]?.consumed).toBe(
            true
          );
          const volume = rebuilt.bodyRepresentations[ids.bodyId]!.volume;
          const original = rebuilt.bodyRepresentations[targetBodyId]!.volume;
          if (enclosing) expect(volume).toBeLessThan(original);
          else expect(volume).toBeGreaterThan(original);
        }
      );

      it(`${tool} preserves a legacy new body and can undo a persisted override`, async () => {
        const { document, targetBodyId, ids, commandFor } = fixture(
          tool,
          true,
          {
            older: true
          }
        );
        const legacy = commandFor(undefined).apply(document);
        const normalized = normalizeDocument(
          JSON.parse(
            JSON.stringify({
              ...legacy,
              schemaVersion: PROJECT_DOCUMENT_SCHEMA_VERSION - 1
            })
          ) as ProjectDocument
        );
        const feature = listFeaturesInOrder(normalized).at(-1)!;
        expect(feature.data).not.toHaveProperty('operation');
        const old = await kernel.syncDocument(normalized);
        expect(old.warnings).toEqual([]);
        expect(old.bodyRepresentations[targetBodyId]?.consumed).toBe(false);

        const manager = new CommandManager(normalized);
        const currentData = () =>
          listFeaturesInOrder(manager.document).at(-1)?.data;
        manager.execute(
          commandFactories.updateFeature({
            featureId: ids.featureId,
            data: { featureKind: tool, operation: 'cut', targetBodyId }
          })
        );
        expect(currentData()).toMatchObject({ operation: 'cut', targetBodyId });
        manager.undo();
        expect(currentData()).toEqual(feature.data);
        manager.redo();
        expect(currentData()).toMatchObject({ operation: 'cut', targetBodyId });
        manager.execute(
          commandFactories.updateFeature({
            featureId: ids.featureId,
            data: { featureKind: tool, operation: 'new-body' }
          })
        );
        expect(currentData()).toEqual(feature.data);
      });
    }
  }
);
