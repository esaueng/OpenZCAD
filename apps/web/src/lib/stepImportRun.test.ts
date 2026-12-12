import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  createProjectDocument,
  listNodesByKind
} from '@openzcad/document-core';
import {
  MAX_STEP_IMPORT_BODIES,
  MAX_NODE_NAME_LENGTH,
  STEP_STRUCTURE_IMPORT_ID_KEY,
  STEP_STRUCTURE_REFUSAL_KEY,
  toUserId,
  type ProjectDocument
} from '@openzcad/shared';
import type { FileImportHost } from './fileImportRun';
import { createInFlightImportChecksums } from './importArchival';
import { stepStructureLayout } from './stepStructureLayout';
import type * as StepImportWorkerClient from './stepImportWorkerClient';
import {
  settledOrAborted,
  importSuccessMessage,
  localStepImportSourceStore,
  runCadFileImport,
  runStepImport
} from './stepImportRun';

// The IGES translator runs in a browser worker; here it restates the file as
// the STEP below, which is all the import downstream of it ever sees.
// W01: the inspection's translation writes, held open by a test that needs
// a stalled write; settled at once otherwise.
const inspectionWrites = vi.hoisted(() => ({
  settled: (): Promise<void> => Promise.resolve()
}));
vi.mock('./stepImportWorkerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof StepImportWorkerClient>()),
  stepInspectionWritesSettled: () => inspectionWrites.settled()
}));

const convertIges = vi.fn(
  async (file: File) => new File([STEP_TEXT], file.name, { type: 'model/step' })
);
vi.mock('./igesImport', () => ({ igesAsStepFile: convertIges }));

// A CAD exporter's generic top-level product name, as in the reported part.
const STEP_TEXT = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('sleeve'),'2;1');",
  "FILE_NAME('sleeve.step','2026-11-04T00:00:00',(''),(''),'','','');",
  "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));",
  'ENDSEC;',
  'DATA;',
  "#24=PRODUCT('root','root','',(#1));",
  'ENDSEC;',
  'END-ISO-10303-21;'
].join('\n');

async function importOnce(manager: CommandManager): Promise<void> {
  const result = await runStepImport({
    file: new File([STEP_TEXT], 'sleeve.step'),
    contentType: 'model/step',
    // An explicit factory skips kernel solid discovery; the command itself is
    // the ordinary STEP import.
    commandFactory: commandFactories.importStep,
    store: {
      ...localStepImportSourceStore,
      ensureLocalProjectStorage: async () => 'unavailable'
    },
    archive: async () => 'artifact_sleeve',
    validatedFeature: {
      reserve: () => ({ release() {} }),
      run: async (_command, options) => {
        manager.execute(await options.finalize!());
        return 'committed';
      }
    },
    status: { setStatus() {}, setFeatureFormError() {} },
    marks: { inFlight: createInFlightImportChecksums(), abandoned: new Set() },
    currentDocument: () => manager.document,
    editDisabledReason: () => null,
    newId: () => crypto.randomUUID()
  });
  expect(result.outcome).toBe('committed');
}

function names(document: ProjectDocument, kind: 'body' | 'feature') {
  return listNodesByKind(document, kind).map((node) => node.name);
}

describe('runStepImport naming', () => {
  // Regression: importing the same file twice listed two bodies and two
  // History rows both named "root" that could not be told apart.
  it('numbers a repeated import like any other new feature', async () => {
    const manager = new CommandManager(
      createProjectDocument('Sleeve', toUserId('user_step_naming'))
    );
    await importOnce(manager);
    await importOnce(manager);
    expect(names(manager.document, 'feature')).toEqual(['root', 'root 2']);
    expect(names(manager.document, 'body')).toEqual(['root', 'root 2']);
  });

  it.each([
    {
      supplied: ['Pin', 'Pin', null],
      expected: ['Pin', 'Pin (2)', 'sleeve — Body 3']
    },
    {
      // A trailing number is part of a product's name, never a copy count.
      supplied: ['Screw M3 x 10', 'Screw M3 x 10', 'Screw M3 x 2'],
      expected: ['Screw M3 x 10', 'Screw M3 x 10 (2)', 'Screw M3 x 2']
    },
    {
      supplied: ['Screw M3 x 10', 'Screw M3 x 10', 'Screw M3 x 10'],
      expected: ['Screw M3 x 10', 'Screw M3 x 10 (2)', 'Screw M3 x 10 (3)']
    },
    {
      supplied: undefined,
      expected: ['sleeve — Body 1', 'sleeve — Body 2', 'sleeve — Body 3']
    },
    {
      supplied: [
        'P'.repeat(MAX_NODE_NAME_LENGTH),
        'P'.repeat(MAX_NODE_NAME_LENGTH),
        null
      ],
      expected: [
        'P'.repeat(MAX_NODE_NAME_LENGTH),
        'P'.repeat(MAX_NODE_NAME_LENGTH - 4) + ' (2)',
        'sleeve — Body 3'
      ]
    }
  ])('names flat fallback bodies $expected', async ({ supplied, expected }) => {
    const manager = new CommandManager(
      createProjectDocument('Sleeve', toUserId('user_step_naming'))
    );
    const result = await runStepImport({
      file: new File([STEP_TEXT], 'sleeve.step'),
      contentType: 'model/step',
      inspectStructure: async () => ({
        solidIndices: [0, 2, 4],
        structureRefusal: 'unsupported entity MAPPED_ITEM',
        ...(supplied ? { flatProductNames: supplied } : {})
      }),
      store: {
        ...localStepImportSourceStore,
        ensureLocalProjectStorage: async () => 'unavailable'
      },
      archive: async () => 'artifact_sleeve',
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
    expect(result.outcome).toBe('committed');
    expect(names(manager.document, 'feature')).toEqual(expected);
    expect(names(manager.document, 'body')).toEqual(expected);
    const features = listNodesByKind(manager.document, 'feature');
    expect(features.map((feature) => feature.metadata)).toEqual(
      expected.map(() => ({
        [STEP_STRUCTURE_REFUSAL_KEY]: 'unsupported entity MAPPED_ITEM',
        [STEP_STRUCTURE_IMPORT_ID_KEY]: features[0]!.id
      }))
    );
  });

  it('keeps the file product name for a single flat body without its own product', async () => {
    const manager = new CommandManager(
      createProjectDocument('Sleeve', toUserId('user_step_naming'))
    );
    const result = await runStepImport({
      file: new File([STEP_TEXT], 'sleeve.step'),
      contentType: 'model/step',
      inspectStructure: async () => ({
        solidIndices: [0],
        structureRefusal: 'unsupported entity MAPPED_ITEM',
        flatProductNames: [null]
      }),
      store: {
        ...localStepImportSourceStore,
        ensureLocalProjectStorage: async () => 'unavailable'
      },
      archive: async () => 'artifact_sleeve',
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
    expect(result.outcome).toBe('committed');
    expect(names(manager.document, 'body')).toEqual(['root']);
  });
});

describe('runStepImport layout', () => {
  it('lays out a 3,000-body assembly with repeated part names', () => {
    const count = 3_000;
    expect(MAX_STEP_IMPORT_BODIES).toBeGreaterThanOrEqual(count);
    const solidIndices = Array.from({ length: count }, (_, i) => i);
    const layout = stepStructureLayout({
      document: null,
      fileStem: 'frame',
      solidIndices,
      structure: {
        nodes: [
          { name: 'Frame', parent: null },
          { name: 'Fasteners', parent: 0 }
        ],
        solids: solidIndices.map(() => ({
          node: 1,
          name: 'Bolt',
          color: null,
          faceColor: null
        }))
      }
    });
    expect(layout?.bodies).toHaveLength(count);
    expect(layout?.bodies[0]).toEqual({ name: 'Bolt', solidIndices: [0] });
    expect(layout?.bodies.at(-1)).toEqual({
      name: 'Bolt 3000',
      solidIndices: [2999]
    });
  });

  it('refuses an over-budget solid list before laying out bodies', async () => {
    const layout = vi.fn();
    const status = vi.fn<(message: string) => void>();
    const run = vi.fn();
    const document = createProjectDocument(
      'Target',
      toUserId('user_step_limit')
    );
    await runStepImport({
      file: new File([STEP_TEXT], 'many.step'),
      contentType: 'model/step',
      inspectSolids: async () =>
        Array.from({ length: MAX_STEP_IMPORT_BODIES + 1 }, (_, i) => i),
      layout,
      store: {
        ...localStepImportSourceStore,
        ensureLocalProjectStorage: async () => 'unavailable'
      },
      archive: async () => 'unused',
      validatedFeature: { reserve: () => ({ release() {} }), run },
      status: { setStatus: status, setFeatureFormError() {} },
      marks: {
        inFlight: createInFlightImportChecksums(),
        abandoned: new Set()
      },
      currentDocument: () => document,
      editDisabledReason: () => null,
      newId: () => crypto.randomUUID()
    });
    expect(layout).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(
      status.mock.calls.some(([message]) => message.includes('bodies per file'))
    ).toBe(true);
  });

  it('groups solids into the bodies a layout names, with its extras, in one step', async () => {
    const manager = new CommandManager(
      createProjectDocument('Target', toUserId('user_step_layout'))
    );
    const finished: string[] = [];
    const seen: (readonly number[])[] = [];
    const result = await runStepImport({
      file: new File([STEP_TEXT], 'Gearbox.step'),
      contentType: 'model/step',
      inspectSolids: async () => [0, 1, 2],
      layout: ({ solidIndices }) => {
        seen.push(solidIndices);
        return {
          label: 'Insert Gearbox',
          bodies: [
            { name: 'Housing', solidIndices: [0, 1] },
            { name: 'Shaft', solidIndices: [2] }
          ],
          extras: (ids) => [
            commandFactories.setNodeMetadata({
              nodeId: ids[1]!.bodyNodeId,
              metadata: { color: '#5f8fe8', colorChosen: true }
            })
          ]
        };
      },
      store: {
        ...localStepImportSourceStore,
        ensureLocalProjectStorage: async () => 'unavailable'
      },
      archive: async () => 'artifact_gearbox',
      validatedFeature: {
        reserve: () => ({ release() {} }),
        run: async (_command, options) => {
          manager.execute(await options.finalize!());
          return 'committed';
        }
      },
      status: { setStatus() {}, setFeatureFormError() {} },
      progress: {
        start() {},
        update() {},
        finish: (outcome) => finished.push(outcome.message)
      },
      marks: {
        inFlight: createInFlightImportChecksums(),
        abandoned: new Set()
      },
      currentDocument: () => manager.document,
      editDisabledReason: () => null,
      newId: () => crypto.randomUUID()
    });
    expect(result.outcome).toBe('committed');
    expect(seen).toEqual([[0, 1, 2]]);
    const features = listNodesByKind(manager.document, 'feature');
    expect(features.map((feature) => feature.name)).toEqual([
      'Housing',
      'Shaft'
    ]);
    expect(
      features.map((feature) =>
        feature.data.featureKind === 'imported-step'
          ? feature.data.solidIndices
          : null
      )
    ).toEqual([[0, 1], [2]]);
    const shaft = listNodesByKind(manager.document, 'body')[1]!;
    expect(shaft.metadata).toMatchObject({
      color: '#5f8fe8',
      colorChosen: true
    });
    // One undo removes the whole insert.
    manager.undo();
    expect(listNodesByKind(manager.document, 'feature')).toEqual([]);
    expect(finished).toEqual(['2 bodies']);
  });
});

describe('runStepImport project guard', () => {
  // Review P1 (#1506): the commit hook binds to whichever project is open
  // when it starts, so a switch during solid discovery landed the bodies in
  // the project switched to.
  it('lands nothing when the project changes during solid discovery', async () => {
    const original = new CommandManager(
      createProjectDocument('Original', toUserId('user_step_guard'))
    );
    const other = new CommandManager(
      createProjectDocument('Other', toUserId('user_step_guard'))
    );
    let open = original;
    let ran = false;
    const statuses: string[] = [];
    const result = await runStepImport({
      file: new File([STEP_TEXT], 'Gearbox.step'),
      contentType: 'model/step',
      inspectSolids: async () => {
        open = other;
        return [0];
      },
      stillCurrent: () => open === original,
      store: {
        ...localStepImportSourceStore,
        ensureLocalProjectStorage: async () => 'unavailable'
      },
      archive: async () => 'artifact_gearbox',
      validatedFeature: {
        reserve: () => ({ release() {} }),
        run: async (_command, options) => {
          ran = true;
          open.execute(await options.finalize!());
          return 'committed';
        }
      },
      status: {
        setStatus: (message) => statuses.push(message),
        setFeatureFormError() {}
      },
      marks: {
        inFlight: createInFlightImportChecksums(),
        abandoned: new Set()
      },
      currentDocument: () => open.document,
      editDisabledReason: () => null,
      newId: () => crypto.randomUUID()
    });
    expect(result.outcome).toBe('failed');
    expect(ran).toBe(false);
    expect(listNodesByKind(original.document, 'feature')).toEqual([]);
    expect(listNodesByKind(other.document, 'feature')).toEqual([]);
    expect(statuses.at(-1)).toContain(
      'the project changed before it could land'
    );
  });
});

describe('IGES import naming (#2103, #2380)', () => {
  it('rejects an oversized source before calling the converter', async () => {
    convertIges.mockClear();
    const refuse = vi.fn();
    await runCadFileImport({
      file: new File(['12345'], 'large.iges'),
      contentType: 'model/iges',
      limits: { maxSourceBytes: 4 },
      archive: async () => 'unused',
      validatedFeature: { reserve: () => null, run: vi.fn() },
      status: { setStatus() {}, setFeatureFormError() {} },
      marks: {
        inFlight: createInFlightImportChecksums(),
        abandoned: new Set()
      },
      currentDocument: () => null,
      editDisabledReason: () => null,
      newId: () => 'unused',
      refuse
    });
    expect(refuse).toHaveBeenCalledWith(
      expect.stringContaining('IGES import is limited')
    );
    expect(convertIges).not.toHaveBeenCalled();
  });

  it('names the IGES format, and archives its STEP translation as STEP', async () => {
    const manager = new CommandManager(
      createProjectDocument('Plate', toUserId('user_iges_naming'))
    );
    const archived: { fileName: string; contentType: string }[] = [];
    const messages: string[] = [];
    await runCadFileImport({
      file: new File(['IGES bytes'], 'plate.igs', { type: 'model/iges' }),
      contentType: 'model/iges',
      commandFactory: commandFactories.importStep,
      store: {
        ...localStepImportSourceStore,
        ensureLocalProjectStorage: async () => 'unavailable'
      },
      archive: async (input) => {
        archived.push({
          fileName: input.fileName,
          contentType: input.contentType
        });
        expect(await input.body.text()).toMatch(/^ISO-10303-21;/);
        return 'artifact_plate';
      },
      validatedFeature: {
        reserve: () => ({ release() {} }),
        run: async (_command, options) => {
          manager.execute(await options.finalize!());
          messages.push(
            typeof options.successMessage === 'function'
              ? options.successMessage()
              : options.successMessage
          );
          return 'committed';
        }
      },
      status: { setStatus() {}, setFeatureFormError() {} },
      refuse: (message) => {
        throw new Error(message);
      },
      marks: {
        inFlight: createInFlightImportChecksums(),
        abandoned: new Set()
      },
      currentDocument: () => manager.document,
      editDisabledReason: () => null,
      newId: () => crypto.randomUUID()
    });
    // The feature keeps the file the user chose; the archive is named for
    // the bytes it holds.
    const [feature] = listNodesByKind(manager.document, 'feature');
    expect(
      feature?.data.featureKind === 'imported-step' && feature.data.sourceName
    ).toBe('plate.igs');
    expect(archived).toEqual([
      { fileName: 'plate.igs.step', contentType: 'model/step' }
    ]);
    expect(messages).toEqual([
      'Imported editable IGES solid from plate.igs: exact body rebuilt, STEP translation archived. The original IGES file is not stored; its STEP translation is what saves, backs up and rebuilds.'
    ]);
  });

  it('words single and multi-body imports by format, and leaves STEP as it was', () => {
    expect(
      importSuccessMessage({
        fileName: 'Frame.step',
        archived: true,
        bodies: 1
      })
    ).toBe(
      'Imported editable STEP solid from Frame.step: exact body rebuilt, source archived.'
    );
    expect(
      importSuccessMessage({
        fileName: 'Frame.step',
        archived: false,
        bodies: 2
      })
    ).toBe(
      'Imported 2 editable STEP bodies from Frame.step: exact bodies rebuilt (cloud archive unavailable; source saved locally).'
    );
    // The account's reason, when it gave one: a full allowance needs space
    // freed, not another try.
    expect(
      importSuccessMessage({
        fileName: 'Frame.step',
        archived: false,
        bodies: 2,
        archiveFailure: 'your account storage is full (100 MB allowance)'
      })
    ).toBe(
      'Imported 2 editable STEP bodies from Frame.step: exact bodies rebuilt, source saved locally only (cloud archive failed: your account storage is full (100 MB allowance)).'
    );
    expect(
      importSuccessMessage({
        fileName: 'Mixed.IGES',
        archived: false,
        bodies: 3
      })
    ).toBe(
      'Imported 3 editable IGES bodies from Mixed.IGES: exact bodies rebuilt (cloud archive unavailable; STEP translation saved locally). The original IGES file is not stored; its STEP translation is what saves, backs up and rebuilds.'
    );
  });
});

describe('waiting on the inspection’s translation writes (W01)', () => {
  it('stops waiting when the import is cancelled', async () => {
    const controller = new AbortController();
    let finished = false;
    const wait = settledOrAborted(
      new Promise<void>(() => undefined),
      controller.signal
    ).then(() => {
      finished = true;
    });
    await Promise.resolve();
    expect(finished).toBe(false);
    controller.abort();
    await wait;
    expect(finished).toBe(true);
  });

  it('releases the commit lock on cancel while a write is stalled', async () => {
    inspectionWrites.settled = () => new Promise<void>(() => undefined);
    try {
      const manager = new CommandManager(
        createProjectDocument('Stalled', toUserId('user_step_stalled'))
      );
      const controller = new AbortController();
      let released = false;
      let ran = false;
      const run = runStepImport({
        file: new File([STEP_TEXT], 'Stalled.step'),
        contentType: 'model/step',
        inspectSolids: async () => {
          // Cancelled once the inspection has answered, while its
          // translation write is still pending.
          setTimeout(() => controller.abort(), 0);
          return [0];
        },
        signal: controller.signal,
        store: {
          ...localStepImportSourceStore,
          ensureLocalProjectStorage: async () => 'ready',
          putSourceBlobIfAbsent: async () => ({
            ref: {
              marker: 'openzcad-source-ref',
              version: 1,
              hashAlgorithm: 'sha256',
              checksumSha256: 'c'.repeat(64),
              logicalBytes: STEP_TEXT.length
            },
            created: false
          }),
          deleteSourceBlobIfUnreferenced: async () => false,
          releaseSourceBlobClaim: async () => undefined
        },
        archive: async () => 'artifact_stalled',
        validatedFeature: {
          reserve: () => ({
            release() {
              released = true;
            }
          }),
          run: async () => {
            ran = true;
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
      const result = await Promise.race([
        run,
        new Promise<'still waiting'>((resolve) =>
          setTimeout(() => resolve('still waiting'), 2_000)
        )
      ]);
      expect(result).not.toBe('still waiting');
      expect(released).toBe(true);
      expect(ran).toBe(false);
    } finally {
      inspectionWrites.settled = () => Promise.resolve();
    }
  });

  it('waits for the writes otherwise', async () => {
    let release: () => void = () => undefined;
    const writes = new Promise<void>((resolve) => {
      release = resolve;
    });
    let finished = false;
    const wait = settledOrAborted(writes, new AbortController().signal).then(
      () => {
        finished = true;
      }
    );
    await Promise.resolve();
    expect(finished).toBe(false);
    release();
    await wait;
    expect(finished).toBe(true);
  });
});

describe('Import CAD files from the workspace host', () => {
  type Host = FileImportHost;

  function harness(options: { belongs?: boolean } = {}) {
    const manager = new CommandManager(
      createProjectDocument('Plate', toUserId('user_cad_host'))
    );
    const statuses: string[] = [];
    const refused: Array<[string, string]> = [];
    const aborts: { started: AbortController[]; finished: AbortController[] } =
      { started: [], finished: [] };
    const host = {
      document: manager.document,
      manager: () => manager,
      setStatus: (message: string) => statuses.push(message),
      setFeatureFormError() {},
      importStillBelongs: vi.fn(() => options.belongs ?? true),
      refuseImportOnCard: (fileName: string, message: string) =>
        refused.push([fileName, message]),
      archiveArtifact: async () => 'artifact_unused',
      validatedFeature: {
        reserve: () => null,
        run: vi.fn()
      },
      importMarks: () => ({
        inFlight: createInFlightImportChecksums(),
        abandoned: new Set<string>()
      }),
      editDisabledReason: () => null,
      startImportAbort: () => {
        const abort = new AbortController();
        aborts.started.push(abort);
        return abort;
      },
      finishImportAbort: (abort: AbortController) =>
        aborts.finished.push(abort),
      createImportProgressSink: () => ({
        start() {},
        update() {},
        finish() {}
      })
    } as unknown as Host;
    return { host, manager, statuses, refused, aborts };
  }

  // First use of the arm: the module loads the way the workspace loads it.
  const load = () => import('./stepImportRun');

  it('starts nothing once another project is open', async () => {
    const { importCadFileFromHost } = await load();
    const run = harness({ belongs: false });
    const file = new File([STEP_TEXT], 'sleeve.step');
    await importCadFileFromHost(run.host, file, 'model/step', run.manager);
    expect(run.host.importStillBelongs).toHaveBeenCalledWith(
      run.manager.document.projectId,
      [file]
    );
    expect(run.aborts.started).toEqual([]);
    expect(run.statuses).toEqual([]);
  });

  it('refuses an oversized IGES on the card and lets its abort go', async () => {
    const { importCadFileFromHost, MAX_SOURCE_IMPORT_BYTES } = await load();
    convertIges.mockClear();
    const run = harness();
    const file = new File(['x'], 'large.iges');
    Object.defineProperty(file, 'size', { value: MAX_SOURCE_IMPORT_BYTES + 1 });
    await importCadFileFromHost(run.host, file, 'model/iges', run.manager);
    expect(run.refused).toEqual([
      ['large.iges', expect.stringContaining('IGES import is limited')]
    ]);
    expect(convertIges).not.toHaveBeenCalled();
    expect(run.aborts.finished).toEqual(run.aborts.started);
    expect(run.aborts.started).toHaveLength(1);
  });

  it("starts the host's validation worker under the import's own abort, and releases it", async () => {
    const { importCadFileFromHost } = await load();
    // A device with storage, as the workspace host's import has.
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal(
      'Worker',
      class {
        onmessage: ((event: MessageEvent) => void) | null = null;
        onerror = null;
        onmessageerror = null;
        terminate() {}
        postMessage(message: { file?: File }) {
          if (message.file)
            queueMicrotask(() =>
              this.onmessage?.({
                data: { ok: true, solidIndices: [0] }
              } as MessageEvent)
            );
        }
      }
    );
    const run = harness();
    const signals: AbortSignal[] = [];
    const release = vi.fn();
    const validate = vi.fn(async () => {
      // Still held while validation runs: only the run's end lets it go.
      expect(release).not.toHaveBeenCalled();
      return 'rejected' as const;
    });
    const host = {
      ...run.host,
      validatedFeature: { reserve: () => ({ release() {} }), run: validate },
      prewarmFirstStepImport: (signal: AbortSignal) => {
        signals.push(signal);
        return release;
      }
    } as unknown as Host;
    try {
      await importCadFileFromHost(
        host,
        new File([STEP_TEXT], 'sleeve.step'),
        'model/step',
        run.manager
      );
    } finally {
      vi.unstubAllGlobals();
    }
    expect(validate).toHaveBeenCalledOnce();
    expect(signals).toEqual([run.aborts.started[0]!.signal]);
    expect(release).toHaveBeenCalledOnce();
  });
});

describe('runStepImport workers started ahead of the file', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function deps(
    manager: CommandManager,
    signal: AbortSignal,
    overrides: Partial<Parameters<typeof runStepImport>[0]> = {}
  ): Parameters<typeof runStepImport>[0] {
    return {
      file: new File([STEP_TEXT], 'sleeve.step'),
      contentType: 'model/step',
      signal,
      inspectStructure: async () => ({ solidIndices: [0] }),
      store: {
        ...localStepImportSourceStore,
        ensureLocalProjectStorage: async () => 'unavailable'
      },
      archive: async () => 'artifact_sleeve',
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
      newId: () => crypto.randomUUID(),
      ...overrides
    };
  }

  it('starts the validation worker before inspection, under its own signal, and releases it after', async () => {
    const events: string[] = [];
    const controller = new AbortController();
    const manager = new CommandManager(
      createProjectDocument('Sleeve', toUserId('user_step_prewarm'))
    );
    const result = await runStepImport(
      deps(manager, controller.signal, {
        prewarmValidation: (signal) => {
          expect(signal).toBe(controller.signal);
          events.push('prewarm');
          return () => events.push('release');
        },
        inspectStructure: async () => {
          events.push('inspect');
          return { solidIndices: [0] };
        },
        validatedFeature: {
          reserve: () => ({ release() {} }),
          run: async (_command, options) => {
            events.push('validate');
            manager.execute(await options.finalize!());
            return 'committed';
          }
        }
      })
    );
    expect(result.outcome).toBe('committed');
    expect(events).toEqual(['prewarm', 'inspect', 'validate', 'release']);
  });

  it('releases a prewarmed worker an import never validated in, and starts none for a guided import', async () => {
    const events: string[] = [];
    const prewarmValidation = () => {
      events.push('prewarm');
      return () => events.push('release');
    };
    const manager = new CommandManager(
      createProjectDocument('Sleeve', toUserId('user_step_prewarm'))
    );
    const refused = await runStepImport(
      deps(manager, new AbortController().signal, {
        prewarmValidation,
        inspectStructure: async () => {
          throw new Error('STEP inspection failed.');
        }
      })
    );
    expect(refused.outcome).not.toBe('committed');
    expect(events).toEqual(['prewarm', 'release']);

    events.length = 0;
    await runStepImport(
      deps(manager, new AbortController().signal, {
        prewarmValidation,
        commandFactory: commandFactories.importStep,
        inspectStructure: undefined
      })
    );
    expect(events).toEqual([]);
  });

  it('creates the inspection worker before it reads the file, and inspects in it', async () => {
    const workers: {
      onmessage: ((event: MessageEvent) => void) | null;
      postMessage: ReturnType<typeof vi.fn>;
      terminate: ReturnType<typeof vi.fn>;
    }[] = [];
    class InspectionWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror = null;
      onmessageerror = null;
      terminate = vi.fn();
      postMessage = vi.fn((message: { file?: File }) => {
        if (message.file)
          queueMicrotask(() =>
            this.onmessage?.({
              data: { ok: true, solidIndices: [0] }
            } as MessageEvent)
          );
      });
      constructor() {
        workers.push(this);
      }
    }
    vi.stubGlobal('Worker', InspectionWorker);
    let workersWhenRead = -1;
    class ObservedFile extends File {
      override async text() {
        workersWhenRead = workers.length;
        return super.text();
      }
    }
    const manager = new CommandManager(
      createProjectDocument('Sleeve', toUserId('user_step_prewarm'))
    );
    const result = await runStepImport(
      deps(manager, new AbortController().signal, {
        file: new ObservedFile([STEP_TEXT], 'sleeve.step'),
        inspectStructure: undefined
      })
    );
    expect(result.outcome).toBe('committed');
    // Already loading while the file was read.
    expect(workersWhenRead).toBe(1);
    expect(workers).toHaveLength(1);
    expect(
      workers[0]!.postMessage.mock.calls.map(([m]) => m as unknown)
    ).toEqual([{ warm: true }, expect.objectContaining({ structure: true })]);
    expect(workers[0]!.terminate).toHaveBeenCalledOnce();
  });

  it('terminates the early inspection worker of an import refused before inspecting', async () => {
    const terminate = vi.fn();
    vi.stubGlobal(
      'Worker',
      class {
        onmessage = null;
        onerror = null;
        onmessageerror = null;
        postMessage = vi.fn();
        terminate = terminate;
      }
    );
    const manager = new CommandManager(
      createProjectDocument('Sleeve', toUserId('user_step_prewarm'))
    );
    const controller = new AbortController();
    const result = await runStepImport(
      deps(manager, controller.signal, {
        file: new (class extends File {
          override async text() {
            controller.abort();
            expect(terminate).toHaveBeenCalledOnce();
            return super.text();
          }
        })([STEP_TEXT], 'sleeve.step'),
        inspectStructure: undefined
      })
    );
    expect(result.outcome).toBe('cancelled');
    expect(terminate).toHaveBeenCalledOnce();
  });
});
