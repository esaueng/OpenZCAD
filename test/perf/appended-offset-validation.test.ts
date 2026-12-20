/**
 * Opt-in W02 probe, not a CI gate: how long the release check of a face
 * offset takes on a warm kernel, after a filleted union (NURBS junction
 * blend) and about sixty appended offsets, with the history whole and rolled
 * back. Run deliberately:
 *
 *   APPENDED_OFFSET_PERF=1 pnpm exec vitest run test/perf/appended-offset-validation.test.ts
 *
 * The target is under two seconds; every check must restore the history up
 * to the feature before the edit (or the rollback marker before the paused
 * tail, which runs no kernel work) and replay nothing else.
 */
import { performance } from 'node:perf_hooks';
import { expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import { directEditBody, listFeaturesInOrder } from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type RebuildCacheEvent
} from '@openzcad/kernel-adapter/exact';
import {
  FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY,
  type BodyId,
  type FaceTopology,
  type ProjectDocument
} from '@openzcad/shared';
import { filletedUnion, unionEndFace } from '../support/filleted-union';

const OFFSETS = 60;
const TARGET_MS = 2_000;
const CHECK = { lineageDemand: [] as BodyId[], proposeCarry: true };

function offset(face: FaceTopology, value: number) {
  return {
    kind: 'offset-face' as const,
    faceHash: face.hash,
    ...(face.reference ? { faceReference: face.reference } : {}),
    sourceSurfaceType: 'plane' as const,
    sourceArea: face.geometry!.area,
    sourceCenter: face.geometry!.center,
    sourceNormal: face.geometry!.normal!,
    offset: value
  };
}

function top(derived: ProjectDocument['derived'], bodyId: BodyId) {
  return derived.bodyRepresentations[bodyId]!.topology!.faces.find(
    (face) =>
      face.reference?.lineageName ===
      'boolean.face.operand.1.primitive.box.face.z-max'
  )!;
}

it.skipIf(!process.env.APPENDED_OFFSET_PERF).each([
  ['whole', 0],
  ['rolled back', 20]
])(
  'checks an offset after %s history within the target',
  async (_label, paused) => {
    const events: RebuildCacheEvent[] = [];
    const adapter = await createExactKernelAdapter({
      onRebuildCacheEvent: (event) => events.push(event)
    });
    try {
      const model = await filletedUnion(adapter, { heightEdit: false });
      const face = top(model.document.derived, model.bodyId);
      let document = directEditBody(model.document, {
        name: 'Length adjustment',
        targetBodyId: model.bodyId,
        operation: offset(unionEndFace(model.body), 0.5)
      }).document;
      for (let index = 1; index < OFFSETS; index += 1)
        document = directEditBody(document, {
          name: `Height adjustment ${index}`,
          targetBodyId: model.bodyId,
          operation: offset(face, index % 2 === 0 ? 0.2 : -0.15)
        }).document;
      if (paused > 0) {
        const nodes = { ...document.nodes };
        for (const feature of listFeaturesInOrder(document).slice(-paused))
          nodes[feature.featureId] = {
            ...feature,
            metadata: {
              ...feature.metadata,
              [FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY]: true
            }
          };
        document = { ...document, nodes };
      }
      const derived = await adapter.syncDocument(
        document,
        undefined,
        undefined,
        undefined,
        { lineageDemand: [] }
      );
      document = { ...document, derived };
      const timings: number[] = [];
      for (const value of [-1, 0.5, -0.5]) {
        const command = commandFactories.directEditBody({
          name: 'Offset face',
          targetBodyId: model.bodyId,
          operation: offset(top(document.derived, model.bodyId), value)
        });
        // The release check builds the command applied to the document.
        const candidate = command.apply(document);
        const started = performance.now();
        await adapter.syncDocument(
          candidate,
          undefined,
          undefined,
          undefined,
          CHECK
        );
        timings.push(performance.now() - started);
        const manager = new CommandManager(document);
        manager.execute(command);
        const active = listFeaturesInOrder(document).length - paused;
        expect(events.at(-1)).toMatchObject({ restored: active });
        const settled = await adapter.syncDocument(
          manager.document,
          undefined,
          undefined,
          undefined,
          { lineageDemand: [] }
        );
        document = { ...manager.document, derived: settled };
      }
      console.log(
        `W02 offset check, ${_label} history of ${listFeaturesInOrder(document).length}: ${timings.map((ms) => Math.round(ms)).join(', ')} ms`
      );
      for (const ms of timings) expect(ms).toBeLessThan(TARGET_MS);
    } finally {
      adapter.dispose();
    }
  },
  600_000
);
