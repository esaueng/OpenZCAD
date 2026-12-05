import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import {
  CommandManager,
  commandFactories,
  replayCommands
} from '@openzcad/command-system';
import {
  createProjectDocument,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  discoverStepLayout
} from '@openzcad/kernel-adapter/exact';
import {
  FEATURE_SUPPRESSED_METADATA_KEY,
  STEP_STRUCTURE_REFUSAL_KEY,
  isFeatureSuppressed,
  toUserId
} from '@openzcad/shared';
import {
  RemusKernel,
  loadRemusTranslators
} from '../packages/kernel-adapter/src/remus-runtime';
import { buildDocumentHistory } from '../packages/kernel-adapter/src/exact-build-loop';
import { transformMatrix } from '../packages/kernel-adapter/src/exact-math';
import {
  runStepImport,
  localStepImportSourceStore
} from '../apps/web/src/lib/stepImportRun';
import { createInFlightImportChecksums } from '../apps/web/src/lib/importArchival';

it('imports two exact solids through the real orchestration with shared source, placement, export and replay', async () => {
  const kernel = new RemusKernel();
  const io = await loadRemusTranslators();
  const sourceSolids = [
    kernel.makeBox(10, 20, 30),
    kernel.copyAndTransformSolid(
      kernel.makeBox(5, 6, 7),
      transformMatrix({ x: 50, y: 70, z: 90 }, { x: 0, y: 0, z: 0 })
    )
  ];
  // Optional local-only fixture: never publish a user's CAD source.
  const bytes = process.env.OZ_STEP_MULTI_BODY_FIXTURE
    ? new Uint8Array(readFileSync(process.env.OZ_STEP_MULTI_BODY_FIXTURE))
    : io.exportStep(kernel.serializeSolids(Uint32Array.from(sourceSolids)));
  const original = Array.from(kernel.deserializeSolids(io.importStep(bytes)));
  const originalBlobs = original.map((solid) => kernel.serializeSolid(solid));
  // Compare export against the same reader/writer round trip without the UI
  // split. Separately require byte-identical imported B-reps before export.
  const roundTripped = original.map(
    (solid) =>
      kernel.deserializeSolids(
        io.importStep(
          io.exportStep(kernel.serializeSolids(Uint32Array.of(solid)))
        )
      )[0]!
  );
  const expected = roundTripped.map((solid) => ({
    volume: kernel.volume(solid, 0.1),
    bounds: Array.from(kernel.boundingBox(solid)),
    faces: kernel.getSolidFaces(solid).length
  }));
  expect(expected).toHaveLength(2);
  const checksum = createHash('sha256').update(bytes).digest('hex');
  const ref = {
    marker: 'openzcad-source-ref',
    version: 1,
    hashAlgorithm: 'sha256',
    checksumSha256: checksum,
    logicalBytes: bytes.length
  } as const;
  const adapter = await createExactKernelAdapter({
    resolveSourceBytes: async () => bytes
  });
  const initial = createProjectDocument(
    'Separated import',
    toUserId('user_test')
  );
  const manager = new CommandManager(initial);
  try {
    const result = await runStepImport({
      file: new File([Uint8Array.from(bytes)], 'components.step'),
      contentType: 'model/step',
      inspectSolids: async () =>
        (await adapter.inspectStep(new TextDecoder().decode(bytes)))
          .solidIndices,
      store: {
        ...localStepImportSourceStore,
        ensureLocalProjectStorage: async () => 'ready',
        putSourceBlobIfAbsent: async () => ({ ref, created: true }),
        releaseSourceBlobClaim: async () => {}
      },
      archive: async () => 'artifact_shared',
      validatedFeature: {
        reserve: () => ({ release() {} }),
        run: async (command, options) => {
          const candidate = command.apply(manager.document);
          const derived = await adapter.syncDocument(candidate);
          expect(derived.warnings).toEqual([]);
          expect(options.targets).toHaveLength(2);
          for (const target of options.targets!)
            expect(
              derived.bodyRepresentations[target.resultBodyId]
            ).toBeDefined();
          manager.execute(await options.finalize!());
          return 'committed';
        }
      },
      status: { setStatus() {}, setFeatureFormError() {} },
      marks: {
        inFlight: createInFlightImportChecksums(),
        abandoned: new Set()
      },
      currentDocument: () => manager.document,
      editDisabledReason: () => null,
      newId: () => crypto.randomUUID()
    });
    expect(result.outcome).toBe('committed');
    expect(manager.document.bodyOrder).toHaveLength(2);
    const ids = [...manager.document.bodyOrder];
    const verify = async () => {
      const build = buildDocumentHistory(
        kernel,
        manager.document,
        new Map([[checksum, bytes]])
      );
      expect(build.warnings).toEqual([]);
      for (const [index, bodyId] of ids.entries()) {
        const shape = build.shapes.get(bodyId)!;
        expect(shape.solids).toHaveLength(1);
        expect(kernel.serializeSolid(shape.solids[0]!)).toEqual(
          originalBlobs[index]
        );
      }
      for (const [index, bodyId] of ids.entries()) {
        const text = await adapter.exportStep(manager.document, [bodyId]);
        const solids = Array.from(
          kernel.deserializeSolids(
            io.importStep(new TextEncoder().encode(text))
          )
        );
        expect(solids).toHaveLength(1);
        expect(kernel.volume(solids[0]!, 0.1)).toBeCloseTo(
          expected[index]!.volume,
          5
        );
        expect(kernel.getSolidFaces(solids[0]!).length).toBe(
          expected[index]!.faces
        );
        Array.from(kernel.boundingBox(solids[0]!)).forEach((value, axis) =>
          expect(value).toBeCloseTo(expected[index]!.bounds[axis]!, 6)
        );
      }
    };
    await verify();
    manager.undo();
    expect(manager.document.bodyOrder).toHaveLength(0);
    manager.redo();
    expect(manager.document.bodyOrder).toEqual(ids);
    await verify();
    const replayed = replayCommands(initial, manager.document.commandLog);
    expect(replayed.bodyOrder).toEqual(ids);
    const reopened = await adapter.syncDocument(
      structuredClone(manager.document)
    );
    expect(reopened.exportableBodyIds).toEqual(ids);
  } finally {
    adapter.dispose();
    kernel.free();
  }
}, 60_000);

it('discovers original indices after rejecting an open middle shell', async () => {
  const kernel = new RemusKernel();
  const io = await loadRemusTranslators();
  const adapter = await createExactKernelAdapter();
  try {
    const bytes = io.exportStep(
      kernel.serializeSolids(
        Uint32Array.from([
          kernel.makeBox(10, 10, 10),
          kernel.makeBox(20, 20, 20),
          kernel.makeBox(30, 30, 30)
        ])
      )
    );
    let shell = 0;
    const source = new TextDecoder()
      .decode(bytes)
      .replace(
        /CLOSED_SHELL\('',\s*\(([^)]+)\)\)/g,
        (record, faces: string) => {
          shell += 1;
          return shell === 2
            ? `CLOSED_SHELL('',(${faces.split(',').slice(1).join(',')}))`
            : record;
        }
      );
    expect(shell).toBe(3);
    const inspection = await adapter.inspectStep(source);
    expect(inspection.solidIndices).toEqual([0, 2]);
    expect(inspection.reason).toContain('open shell');
    expect(
      (await discoverStepLayout(new TextEncoder().encode(source).buffer, false))
        .solidIndices
    ).toEqual([0, 2]);
  } finally {
    adapter.dispose();
    kernel.free();
  }
});

const refusal = 'unsupported entity MAPPED_ITEM';

function structureRefusalMessage(name: string): string {
  return `Feature "${name}": The assembly structure could not be read. Imported flat solids. ${refusal}`;
}

async function withFlatStep(
  verify: (
    source: string,
    adapter: Awaited<ReturnType<typeof createExactKernelAdapter>>
  ) => Promise<void>
) {
  const io = await loadRemusTranslators();
  const kernel = new RemusKernel();
  const adapter = await createExactKernelAdapter();
  try {
    const source = new TextDecoder().decode(
      io.exportStep(
        kernel.serializeSolids(
          Uint32Array.of(kernel.makeBox(10, 10, 10), kernel.makeBox(20, 20, 20))
        )
      )
    );
    await verify(source, adapter);
  } finally {
    adapter.dispose();
    kernel.free();
  }
}

it('advises each fallback body and keeps one diagnostic per import after deleting its first body', async () => {
  await withFlatStep(async (source, adapter) => {
    const initial = createProjectDocument(
      'Flat imports',
      toUserId('user_test')
    );
    const manager = new CommandManager(initial);
    const importFlat = () =>
      runStepImport({
        file: new File([source], 'boxes.step'),
        contentType: 'model/step',
        inspectStructure: async () => ({
          solidIndices: [0, 1],
          flatProductNames: ['Box A', 'Box B'],
          structureRefusal: refusal
        }),
        store: {
          ...localStepImportSourceStore,
          ensureLocalProjectStorage: async () => 'unavailable'
        },
        // A content-addressed archive can return the same id for both runs.
        archive: async () => 'artifact_shared',
        validatedFeature: {
          reserve: () => ({ release() {} }),
          run: async (_command, options) => {
            manager.execute(await options.finalize!());
            return 'committed';
          }
        },
        status: { setStatus() {}, setFeatureFormError() {} },
        marks: {
          inFlight: createInFlightImportChecksums(),
          abandoned: new Set()
        },
        currentDocument: () => manager.document,
        editDisabledReason: () => null,
        newId: () => crypto.randomUUID()
      });
    expect((await importFlat()).outcome).toBe('committed');
    expect((await importFlat()).outcome).toBe('committed');
    const verify = async (representatives: string[]) => {
      const replayed = replayCommands(initial, manager.document.commandLog);
      const features = listFeaturesInOrder(replayed).filter(
        (feature) => !isFeatureSuppressed(feature)
      );
      const derived = await adapter.syncDocument(replayed);
      // A suppressed body keeps only its own "Suppressed" warning.
      const structural = (message: string) =>
        message.includes('The assembly structure could not be read.');
      expect(derived.warnings.filter(structural)).toEqual(
        representatives.map(structureRefusalMessage)
      );
      expect(
        (derived.featureWarnings ?? []).filter(({ message }) =>
          structural(message)
        )
      ).toEqual(
        features.map(({ featureId, name }) => ({
          featureId,
          featureName: name,
          kind: 'advisory',
          message: structureRefusalMessage(name)
        }))
      );
    };
    await verify(['Box A', 'Box A (2)']);
    const [first, second] = listFeaturesInOrder(manager.document);
    // A suppressed first body neither advises nor stands for its import.
    const suppress = (value: boolean) =>
      manager.execute(
        commandFactories.setNodeMetadata({
          nodeId: first!.id,
          metadata: { [FEATURE_SUPPRESSED_METADATA_KEY]: value }
        })
      );
    suppress(true);
    await verify(['Box B', 'Box A (2)']);
    suppress(false);
    await verify(['Box A', 'Box A (2)']);
    manager.execute(
      commandFactories.deleteFeature({ featureId: first!.featureId })
    );
    await verify(['Box B', 'Box A (2)']);
    manager.execute(
      commandFactories.deleteFeature({ featureId: second!.featureId })
    );
    await verify(['Box A (2)']);
  });
});

it('keeps a legacy first-body structure refusal attributed to that feature', async () => {
  await withFlatStep(async (stepText, adapter) => {
    const manager = new CommandManager(
      createProjectDocument('Legacy flat import', toUserId('user_test'))
    );
    for (const index of [0, 1]) {
      manager.execute(
        commandFactories.importStep({
          name: `Box ${index + 1}`,
          artifactId: 'artifact_legacy',
          sourceName: 'boxes.step',
          stepText,
          solidIndices: [index]
        })
      );
    }
    const [first] = listFeaturesInOrder(manager.document);
    manager.execute(
      commandFactories.setNodeMetadata({
        nodeId: first!.id,
        metadata: { [STEP_STRUCTURE_REFUSAL_KEY]: refusal }
      })
    );
    const derived = await adapter.syncDocument(manager.document);
    const message = structureRefusalMessage('Box 1');
    expect(derived.warnings).toEqual([message]);
    expect(derived.featureWarnings).toEqual([
      {
        featureId: first!.featureId,
        featureName: 'Box 1',
        kind: 'advisory',
        message
      }
    ]);
  });
});
