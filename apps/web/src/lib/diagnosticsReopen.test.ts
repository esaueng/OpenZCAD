import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { act, renderHook } from '@testing-library/react';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  createProjectDocument,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  FEATURE_SUPPRESSED_METADATA_KEY,
  toUserId,
  type FeatureWarning,
  type ProjectDocument
} from '@openzcad/shared';
import { useGeometryWorker } from '../hooks/useGeometryWorker';
import type { GeometryWorkerResult } from '../worker/geometryWorker';
import { shownFeatureWarnings } from './diagnosticsRows';
import {
  failedHistoryExportBodies,
  failedHistoryFeatures
} from './failedHistoryExport';
import { omittedFailedHistoryBodies } from './exportOmissions';
import { blockedFailures, failedFeatureIds } from './featureRepair';
import { loadLocalProject, saveLocalProject } from './localProjectStore';
import { workspaceDiagnostics } from './workspaceDiagnostics';

/** Stands in for the geometry worker; results are posted by the test. */
class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((event: MessageEvent<GeometryWorkerResult>) => void) | null =
    null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  postMessage = vi.fn();
  terminate = vi.fn();
  constructor() {
    FakeWorker.instances.push(this);
  }
  emit(message: GeometryWorkerResult) {
    this.onmessage?.({ data: message } as MessageEvent<GeometryWorkerResult>);
  }
}

/**
 * #2248: the Diagnostics rows of one saved state must not depend on how it
 * reached the screen. During editing a rebuild attaches its typed record,
 * which marks a suppressed feature's note as a state. Reopening a project
 * whose geometry is still ready reuses it without a rebuild, so the stored
 * `derived` arrives with its `warnings` and no record; the session record
 * belongs to the `derived` object it was taken from and no longer applies.
 * Both surfaces are read through `workspaceDiagnostics`, the function the
 * workspace's Diagnostics list and warning badge are built from, with the
 * record App selects for the model on screen when no preview is up.
 */
function shownRows(
  document: ProjectDocument,
  attribution: {
    derived: object;
    featureWarnings: readonly FeatureWarning[];
  } | null
) {
  return workspaceDiagnostics(
    document,
    document.derived.bodyRepresentations,
    document.derived.warnings,
    shownFeatureWarnings(document.derived, attribution)
  );
}

describe('diagnostics after a reopen (#2248)', { timeout: 60_000 }, () => {
  let kernel: ExactKernelAdapter;

  beforeAll(async () => {
    kernel = await createExactKernelAdapter();
  });

  afterAll(() => {
    kernel.dispose();
  });

  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Rebuilds and commits like the workspace, then saves and reopens. */
  async function liveAndReopened(manager: CommandManager) {
    const derived = await kernel.syncDocument(manager.document);
    const committed = manager.commitDerivedState(derived);
    // The session's record, held beside the exact `derived` it describes.
    const attribution = {
      derived: committed.derived,
      featureWarnings: derived.featureWarnings ?? []
    };
    await saveLocalProject(committed);
    const reopened = await loadLocalProject(committed.projectId);
    if (!reopened) throw new Error('The saved project did not reopen.');
    return { committed, attribution, reopened };
  }

  function suppress(manager: CommandManager, name: string) {
    const feature = listFeaturesInOrder(manager.document).find(
      (candidate) => candidate.name === name
    )!;
    manager.execute(
      commandFactories.setNodeMetadata(
        {
          nodeId: feature.id,
          metadata: { [FEATURE_SUPPRESSED_METADATA_KEY]: true }
        },
        `Suppress ${name}`
      )
    );
  }

  function cylinder(manager: CommandManager, name: string) {
    manager.execute(
      commandFactories.addPrimitive({
        name,
        primitiveKind: 'cylinder',
        dimensions: { radius: 5, height: 10 }
      })
    );
    return manager.document.bodyOrder.at(-1)!;
  }

  it('lists the same rows after a reopen as after the live rebuild', async () => {
    const manager = new CommandManager(
      createProjectDocument('Reopen suppression', toUserId('user_reopen'))
    );
    cylinder(manager, 'Primary source R13');
    cylinder(manager, 'Spare source');
    suppress(manager, 'Primary source R13');

    const { committed, attribution, reopened } =
      await liveAndReopened(manager);
    const note =
      'Feature "Primary source R13": Suppressed; skipped during exact rebuild.';
    // The cause: the reopened state keeps the note but has no record.
    expect(reopened.derived.warnings).toContain(note);
    expect(reopened.derived.featureWarnings).toBeUndefined();
    expect(
      shownFeatureWarnings(reopened.derived, attribution)
    ).toBeUndefined();

    const live = shownRows(committed, attribution);
    expect(live).toEqual([]);
    expect(shownRows(reopened, attribution)).toEqual(live);
    // Nor does it take a record from this session at all: a fresh tab.
    expect(shownRows(reopened, null)).toEqual(live);
  });

  it('keeps a warning a suppression causes actionable on both surfaces', async () => {
    const manager = new CommandManager(
      createProjectDocument('Reopen dependent', toUserId('user_reopen'))
    );
    const primary = cylinder(manager, 'Primary source');
    const spare = cylinder(manager, 'Spare source');
    manager.execute(
      commandFactories.booleanBodies({
        name: 'Join sources',
        operation: 'union',
        targetBodyIds: [primary, spare]
      })
    );
    suppress(manager, 'Primary source');

    const { committed, attribution, reopened } =
      await liveAndReopened(manager);
    const live = shownRows(committed, attribution);
    // The union cannot run without the suppressed body: that is a real
    // problem, and only it is listed — never the suppression note.
    expect(live.length).toBeGreaterThan(0);
    expect(live.every((row) => row.featureName === 'Join sources')).toBe(true);
    // The same rows, read as a person reads them. (The kernel's category
    // rides on the session record, which these reads never re-key; a reopen
    // onto retained geometry does, see #3149.)
    const seen = (rows: typeof live) =>
      rows.map(({ key, featureName, message }) => ({
        key,
        featureName,
        message
      }));
    expect(seen(shownRows(reopened, attribution))).toEqual(seen(live));
    expect(seen(shownRows(reopened, null))).toEqual(seen(live));
  });

  it('keeps the typed record when a reopen retains the ready geometry (#3149)', async () => {
    const manager = new CommandManager(
      createProjectDocument('Reopen retained', toUserId('user_reopen'))
    );
    const primary = cylinder(manager, 'Primary source');
    const spare = cylinder(manager, 'Spare source');
    manager.execute(
      commandFactories.booleanBodies({
        name: 'Join sources',
        operation: 'union',
        targetBodyIds: [primary, spare]
      })
    );
    suppress(manager, 'Primary source');

    // The workspace's live rebuild: the worker posts the kernel's result,
    // the host commits it and records it beside the committed `derived`.
    FakeWorker.instances = [];
    vi.stubGlobal('Worker', FakeWorker);
    const derived = await kernel.syncDocument(manager.document);
    let attribution: {
      derived: ProjectDocument['derived'];
      featureWarnings: readonly FeatureWarning[];
    } | null = null;
    // As App's `recordFeatureAttribution`.
    const record = (
      document: ProjectDocument,
      live: ProjectDocument['derived']
    ) => {
      attribution = {
        derived: document.derived,
        featureWarnings: live.featureWarnings ?? []
      };
    };
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => manager,
        onDerived: (live) => record(manager.commitDerivedState(live), live),
        onRetained: record,
        onError: (message) => {
          throw new Error(message);
        }
      })
    );
    const worker = FakeWorker.instances[0]!;
    act(() => {
      result.current.sync(manager.document);
      worker.emit({
        type: 'sync',
        ok: true,
        projectId: manager.document.projectId,
        version: manager.document.version,
        derived
      });
      worker.emit({
        type: 'state',
        phase: 'ready',
        projectId: manager.document.projectId,
        version: manager.document.version,
        stale: false
      });
    });
    const committed = manager.document;
    expect(attribution!.derived).toBe(committed.derived);
    // What App reads for the document on screen: the record of exactly
    // its `derived`, or none.
    const recordOf = (document: ProjectDocument) =>
      attribution?.derived === document.derived
        ? attribution.featureWarnings
        : undefined;
    const marks = (document: ProjectDocument) => {
      const warnings = recordOf(document);
      return {
        rows: workspaceDiagnostics(
          document,
          document.derived.bodyRepresentations,
          document.derived.warnings,
          shownFeatureWarnings(document.derived, attribution)
        ),
        failed: [...failedFeatureIds(warnings)],
        failedHistory: failedHistoryFeatures(warnings),
        blocked: [...blockedFailures(document, warnings)],
        withheld: [...failedHistoryExportBodies(document, warnings)],
        omitted: omittedFailedHistoryBodies(document, warnings)
      };
    };
    const live = marks(committed);
    // The live record types the union's failure, with the kernel's category,
    // and marks its row failed.
    expect(live.failed).toHaveLength(1);
    expect(live.failedHistory).toEqual([
      { featureId: live.failed[0], featureName: 'Join sources' }
    ]);
    expect(live.rows).toEqual([
      expect.objectContaining({
        featureName: 'Join sources',
        category: 'invalid_input'
      })
    ]);

    await saveLocalProject(committed);
    const reopened = await loadLocalProject(committed.projectId);
    if (!reopened) throw new Error('The saved project did not reopen.');
    expect(reopened.derived).not.toBe(committed.derived);
    expect(reopened.derived.featureWarnings).toBeUndefined();
    act(() => {
      expect(result.current.retainReadyGeometry(reopened)).toBe(true);
    });

    // The reopened document presents the same, category and marks included.
    expect(marks(reopened)).toEqual(live);
  });
});
