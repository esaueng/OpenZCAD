import { describe, expect, it, vi } from 'vitest';
import { createProjectDocument } from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import {
  applyAccountProjectRefresh,
  loadAccountRefresh,
  ownedRefreshWrite
} from '../apps/web/src/lib/accountProjectRefresh';
import {
  ApiError,
  PROJECT_DOCUMENT_UNAVAILABLE_CODE
} from '../apps/web/src/lib/api';
import { CloudProjectAutosave } from '../apps/web/src/lib/cloudProjectAutosave';
import {
  LocalProjectSaveSupersededError,
  LocalProjectWriteFencedError
} from '../apps/web/src/lib/localProjectStore';
import type { ProjectStorageOwnership } from '../apps/web/src/lib/projectTabOwnership';

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

function harness() {
  const before = createProjectDocument('Device copy', toUserId('owner'));
  const remote = {
    ...before,
    name: 'Other device',
    version: before.version + 1
  };
  let live: ProjectDocument | null = before;
  let disk = before;
  let baseline = before.version;
  const writes: number[] = [];
  const controller = new CloudProjectAutosave({
    api: {
      saveProjectDocument: async ({ expectedVersion, document }) => {
        writes.push(expectedVersion);
        return {
          projectId: document.projectId,
          version: document.version,
          updatedAt: ''
        };
      }
    },
    connectivity: { isOnline: () => true, subscribe: () => () => undefined }
  });
  controller.openProject(before.projectId, before.version);
  const options = {
    before,
    remote,
    current: () => live,
    isActive: () => true,
    hasPendingChanges: () => controller.hasPendingChanges,
    saveLocal: vi.fn(async (document: ProjectDocument): Promise<boolean> => {
      disk = document;
      return true;
    }),
    apply: vi.fn((document: ProjectDocument) => {
      controller.adoptAccountVersion(document.projectId, document.version);
      live = document;
    }),
    saveBaseline: vi.fn(async (document: ProjectDocument) => {
      baseline = document.version;
    }),
    onDiverged: vi.fn((document: ProjectDocument) =>
      controller.haltForConflict(document.projectId)
    )
  };
  return {
    before,
    remote,
    controller,
    options,
    writes,
    get disk() {
      return disk;
    },
    /** Another tab's save of the project, landing on the shared store. */
    storeElsewhere(document: ProjectDocument) {
      disk = document;
    },
    get baseline() {
      return baseline;
    },
    setLive(document: ProjectDocument | null) {
      live = document;
    }
  };
}

describe('account freshness pull', () => {
  it('restores a racing local edit and retains the old fence for conflict resolution', async () => {
    const h = harness();
    const held = gate();
    const saveLocal = h.options.saveLocal.getMockImplementation()!;
    h.options.saveLocal.mockImplementationOnce(async (document) => {
      await held.wait;
      return saveLocal(document);
    });
    const pulling = applyAccountProjectRefresh(h.options);
    const local = {
      ...h.before,
      name: 'Unsaved local edit',
      version: h.remote.version + 1
    };
    h.setLive(local);
    h.controller.schedule(local);
    held.open();
    expect(await pulling).toBe('diverged');
    expect(h.disk).toBe(local);
    expect(h.baseline).toBe(h.before.version);
    expect(h.controller.syncedVersion).toBe(h.before.version);
    expect(h.controller.hasPendingChanges).toBe(true);
    expect(h.options.apply).not.toHaveBeenCalled();
    expect(h.options.saveBaseline).not.toHaveBeenCalled();
    await h.controller.flushPending();
    expect(h.writes).toEqual([]);
    h.controller.dispose();
  });

  it('adopts the pulled model before baseline storage so subsequent edits keep their queue', async () => {
    const h = harness();
    const held = gate();
    const started = gate();
    h.options.saveBaseline.mockImplementationOnce(async () => {
      started.open();
      await held.wait;
    });
    const pulling = applyAccountProjectRefresh(h.options);
    await started.wait;
    const local = {
      ...h.remote,
      name: 'Edit after pull',
      version: h.remote.version + 1
    };
    h.setLive(local);
    h.controller.schedule(local);
    held.open();
    expect(await pulling).toBe('applied');
    expect(h.options.apply).toHaveBeenCalledWith(h.remote);
    expect(h.controller.hasPendingChanges).toBe(true);
    await h.controller.flushPending();
    expect(h.writes).toEqual([h.remote.version]);
    h.controller.dispose();
  });

  it('skips a stale pull without writing or rebasing another project', async () => {
    const h = harness();
    h.setLive(createProjectDocument('Different project', toUserId('owner')));
    expect(await applyAccountProjectRefresh(h.options)).toBe('stale');
    expect(h.options.saveLocal).not.toHaveBeenCalled();
    expect(h.options.saveBaseline).not.toHaveBeenCalled();
    expect(h.options.apply).not.toHaveBeenCalled();
    h.controller.dispose();
  });
});

/** This tab's storage claim on `projectId`, which a test can take away. */
function claim(projectId: string, owned = true) {
  let holds = 0;
  const ownership: ProjectStorageOwnership = {
    projectId,
    settled: Promise.resolve(),
    owned,
    retain: () => {
      holds += 1;
      return () => {
        holds -= 1;
      };
    }
  };
  return {
    read: () => ownership,
    lose() {
      ownership.owned = false;
    },
    get holds() {
      return holds;
    }
  };
}

describe('account freshness pull under the storage claim', () => {
  // Each store stand-in keeps `saveLocalProject`'s fence contract: a save
  // that waits (a quota error retried once the translation cache is
  // released) checks the fence where its transaction opens, and refuses
  // with nothing written once it is false.
  it('drops a pull whose quota-delayed device write outlives this tab owning the project', async () => {
    const h = harness();
    const ownership = claim(h.before.projectId);
    const relief = gate();
    const retrying = gate();
    h.options.saveLocal.mockImplementation(
      ownedRefreshWrite(ownership.read, async (document, { fence }) => {
        // The first attempt ran out of quota; its retry waits for relief.
        retrying.open();
        await relief.wait;
        if (!fence())
          throw new LocalProjectWriteFencedError(document.projectId);
        h.storeElsewhere(document);
      })
    );
    const pulling = applyAccountProjectRefresh(h.options);
    await retrying.wait;
    expect(ownership.holds).toBe(1);
    // Another tab takes the project over and saves an edit meanwhile.
    ownership.lose();
    const nextOwner = {
      ...h.before,
      name: 'Next owner edit',
      version: h.remote.version + 1
    };
    h.storeElsewhere(nextOwner);
    relief.open();
    expect(await pulling).toBe('stale');
    expect(h.disk).toBe(nextOwner);
    expect(h.options.apply).not.toHaveBeenCalled();
    expect(h.options.saveBaseline).not.toHaveBeenCalled();
    expect(h.options.onDiverged).not.toHaveBeenCalled();
    expect(h.baseline).toBe(h.before.version);
    expect(h.controller.syncedVersion).toBe(h.before.version);
    expect(ownership.holds).toBe(0);
    h.controller.dispose();
  });

  it("leaves the next owner's copy when a restoration is delayed past the takeover", async () => {
    const h = harness();
    const ownership = claim(h.before.projectId);
    const relief = gate();
    const restoring = gate();
    const local = {
      ...h.before,
      name: 'Unsaved local edit',
      version: h.remote.version + 1
    };
    let writes = 0;
    h.options.saveLocal.mockImplementation(
      ownedRefreshWrite(ownership.read, async (document, { fence }) => {
        writes += 1;
        if (writes === 1) {
          // The pulled copy lands, and an edit races it.
          h.storeElsewhere(document);
          h.setLive(local);
          h.controller.schedule(local);
          return;
        }
        restoring.open();
        await relief.wait;
        if (!fence())
          throw new LocalProjectWriteFencedError(document.projectId);
        h.storeElsewhere(document);
      })
    );
    const pulling = applyAccountProjectRefresh(h.options);
    await restoring.wait;
    // A further edit while the restoration waits: once refused, it is not
    // retried against storage this tab no longer holds.
    const later = { ...local, name: 'Later edit', version: local.version + 1 };
    h.setLive(later);
    h.controller.schedule(later);
    ownership.lose();
    const nextOwner = {
      ...h.before,
      name: 'Next owner edit',
      version: later.version + 1
    };
    h.storeElsewhere(nextOwner);
    relief.open();
    expect(await pulling).toBe('diverged');
    expect(writes).toBe(2);
    expect(h.options.saveLocal).toHaveBeenCalledTimes(2);
    expect(h.disk).toBe(nextOwner);
    expect(h.options.onDiverged).toHaveBeenCalledWith(local);
    expect(h.options.apply).not.toHaveBeenCalled();
    expect(h.options.saveBaseline).not.toHaveBeenCalled();
    expect(h.controller.syncedVersion).toBe(h.before.version);
    await h.controller.flushPending();
    expect(h.writes).toEqual([]);
    expect(ownership.holds).toBe(0);
    h.controller.dispose();
  });

  it('writes nothing while another tab holds the project', async () => {
    const h = harness();
    const ownership = claim(h.before.projectId, false);
    const save = vi.fn(async () => undefined);
    h.options.saveLocal.mockImplementation(
      ownedRefreshWrite(ownership.read, save)
    );
    expect(await applyAccountProjectRefresh(h.options)).toBe('stale');
    expect(save).not.toHaveBeenCalled();
    expect(h.disk).toBe(h.before);
    expect(h.options.apply).not.toHaveBeenCalled();
    expect(h.options.saveBaseline).not.toHaveBeenCalled();
    h.controller.dispose();
  });

  it('treats a write superseded during quota relief as stale, not a failure', async () => {
    const h = harness();
    const ownership = claim(h.before.projectId);
    h.options.saveLocal.mockImplementation(
      ownedRefreshWrite(ownership.read, async (document) => {
        throw new LocalProjectSaveSupersededError(document.projectId);
      })
    );
    expect(await applyAccountProjectRefresh(h.options)).toBe('stale');
    expect(h.options.apply).not.toHaveBeenCalled();
    expect(h.options.saveBaseline).not.toHaveBeenCalled();
    h.controller.dispose();
  });

  it('still reports other device-write failures', async () => {
    const h = harness();
    const ownership = claim(h.before.projectId);
    const failure = new Error('disk full');
    h.options.saveLocal.mockImplementation(
      ownedRefreshWrite(ownership.read, async () => {
        throw failure;
      })
    );
    await expect(applyAccountProjectRefresh(h.options)).rejects.toBe(failure);
    expect(h.options.apply).not.toHaveBeenCalled();
    expect(ownership.holds).toBe(0);
    h.controller.dispose();
  });
});

describe('loadAccountRefresh', () => {
  it('turns an account copy this browser cannot open into a repair verdict', async () => {
    // ADR-024 Phase 1: a poll that meets a version the browser refuses must
    // stop sync the way opening the project does, not report nothing new.
    const refused = new ApiError(
      503,
      'The account copy of this project cannot be opened here: objectFolders',
      PROJECT_DOCUMENT_UNAVAILABLE_CODE
    );
    await expect(
      loadAccountRefresh(() => Promise.reject(refused))
    ).resolves.toEqual({ kind: 'repair', error: refused });
    const document = createProjectDocument('Fresh', toUserId('owner'));
    await expect(loadAccountRefresh(async () => document)).resolves.toEqual({
      kind: 'document',
      document
    });
    // An outage or a missing copy is left to the next poll or write.
    for (const error of [
      new ApiError(500, 'Internal error'),
      new TypeError('offline')
    ])
      await expect(
        loadAccountRefresh(() => Promise.reject(error))
      ).resolves.toEqual({ kind: 'skip' });
    await expect(loadAccountRefresh(async () => null)).resolves.toEqual({
      kind: 'skip'
    });
  });
});
