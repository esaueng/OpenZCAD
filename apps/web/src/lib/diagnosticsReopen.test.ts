import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
import { shownFeatureWarnings } from './diagnosticsRows';
import { loadLocalProject, saveLocalProject } from './localProjectStore';
import { workspaceDiagnostics } from './workspaceDiagnostics';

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
    // rides on the session record only, so a reopen cannot group by it.)
    const seen = (rows: typeof live) =>
      rows.map(({ key, featureName, message }) => ({
        key,
        featureName,
        message
      }));
    expect(seen(shownRows(reopened, attribution))).toEqual(seen(live));
    expect(seen(shownRows(reopened, null))).toEqual(seen(live));
  });
});
