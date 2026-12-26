import { afterEach, describe, expect, it, vi } from 'vitest';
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
  freshnessPullAuthorization,
  setMigrationElsewhere
} from '../apps/web/src/lib/migrationStatus';
import {
  LocalProjectSaveSupersededError,
  LocalProjectWriteFencedError
} from '../apps/web/src/lib/localProjectStore';
import {
  pinProjectStorageAcquisition,
  trackProjectStorage,
  writeOwnedProjectStorage,
  type ProjectStorageOwnership
} from '../apps/web/src/lib/projectTabOwnership';
import { withLockManager } from '../apps/web/src/test/fakeLockManager';

afterEach(() => {
  vi.unstubAllGlobals();
});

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

describe('a freshness pull overlapping a move to encrypted storage', () => {
  function pull() {
    const h = harness();
    const encrypted = { now: false };
    const projectId = h.before.projectId;
    const authorized = freshnessPullAuthorization({
      projectId,
      isHalted: () => h.controller.isHalted,
      isEncrypted: () => encrypted.now
    });
    return { h, encrypted, projectId, authorized };
  }
  afterEach(() => vi.restoreAllMocks());

  it.each([
    [
      'autosave is halted for it',
      ({ h, projectId }: ReturnType<typeof pull>) =>
        h.controller.haltForMigration(projectId)
    ],
    [
      'the project is locked for it',
      ({ projectId }: ReturnType<typeof pull>) =>
        setMigrationElsewhere(projectId, true)
    ],
    [
      'the project is found stored encrypted',
      ({ encrypted }: ReturnType<typeof pull>) => {
        encrypted.now = true;
      }
    ]
  ])('applies nothing it fetched once %s', async (_, move) => {
    const p = pull();
    expect(p.authorized()).toBe(true);
    // The document answers with the encrypted copy that replaced this one.
    move(p);
    expect(p.authorized()).toBe(false);
    expect(
      await applyAccountProjectRefresh({
        ...p.h.options,
        isActive: p.authorized
      })
    ).toBe('stale');
    expect(p.h.options.saveLocal).not.toHaveBeenCalled();
    expect(p.h.options.apply).not.toHaveBeenCalled();
    expect(p.h.controller.syncedVersion).toBe(p.h.before.version);
    setMigrationElsewhere(p.projectId, false);
    p.h.controller.dispose();
  });

  // The tab keeps the project throughout: only the pull is called off.
  it.each([
    [
      'autosave is halted',
      ({ h, projectId }: ReturnType<typeof pull>) =>
        h.controller.haltForMigration(projectId)
    ],
    [
      'the project is locked',
      ({ projectId }: ReturnType<typeof pull>) =>
        setMigrationElsewhere(projectId, true)
    ]
  ])(
    'stores nothing when its device write waits on quota relief while %s',
    async (_, move) => {
      const p = pull();
      const ownership = claim(p.projectId);
      const relief = gate();
      const retrying = gate();
      p.h.options.saveLocal.mockImplementation(
        ownedRefreshWrite(ownership.read, async (document, { fence }) => {
          retrying.open();
          await relief.wait;
          if (!fence())
            throw new LocalProjectWriteFencedError(document.projectId);
          p.h.storeElsewhere(document);
        })
      );
      const pulling = applyAccountProjectRefresh({
        ...p.h.options,
        isActive: p.authorized
      });
      await retrying.wait;
      move(p);
      relief.open();
      expect(await pulling).toBe('stale');
      expect(ownership.read()?.owned).toBe(true);
      expect(p.h.disk).toBe(p.h.before);
      expect(p.h.baseline).toBe(p.h.before.version);
      expect(p.h.controller.syncedVersion).toBe(p.h.before.version);
      expect(p.h.options.apply).not.toHaveBeenCalled();
      expect(p.h.options.saveBaseline).not.toHaveBeenCalled();
      expect(ownership.holds).toBe(0);
      setMigrationElsewhere(p.projectId, false);
      p.h.controller.dispose();
    }
  );

  it('still restores the user’s edit after its own conflict halt ends the pull', async () => {
    const p = pull();
    const ownership = claim(p.projectId);
    const local = {
      ...p.h.before,
      name: 'Unsaved local edit',
      version: p.h.before.version + 1
    };
    let writes = 0;
    p.h.options.saveLocal.mockImplementation(
      ownedRefreshWrite(ownership.read, async (document, { fence }) => {
        expect(fence()).toBe(true);
        p.h.storeElsewhere(document);
        if (++writes > 1) return;
        p.h.setLive(local);
        p.h.controller.schedule(local);
      })
    );
    expect(
      await applyAccountProjectRefresh({
        ...p.h.options,
        isActive: p.authorized
      })
    ).toBe('diverged');
    expect(p.authorized()).toBe(false);
    expect(p.h.disk).toBe(local);
    p.h.controller.dispose();
  });

  it('neither hydrates nor lifts the halt when it starts during the device write', async () => {
    const p = pull();
    const saveLocal = p.h.options.saveLocal.getMockImplementation()!;
    p.h.options.saveLocal.mockImplementationOnce(async (document) => {
      p.h.controller.haltForMigration(p.projectId);
      return saveLocal(document);
    });
    expect(
      await applyAccountProjectRefresh({
        ...p.h.options,
        isActive: p.authorized
      })
    ).toBe('stale');
    expect(p.h.options.apply).not.toHaveBeenCalled();
    expect(p.h.controller.isHalted).toBe(true);
    p.h.controller.dispose();
  });

  it.each([false, true])(
    'still applies an ordinary pull of the same format (encrypted: %s)',
    async (stored) => {
      const h = harness();
      const authorized = freshnessPullAuthorization({
        projectId: h.before.projectId,
        isHalted: () => h.controller.isHalted,
        isEncrypted: () => stored
      });
      expect(
        await applyAccountProjectRefresh({ ...h.options, isActive: authorized })
      ).toBe('applied');
      expect(h.options.apply).toHaveBeenCalledWith(h.remote);
      h.controller.dispose();
    }
  );
});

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
    acquisition: 1,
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

  it('does not adopt a write that finished after a loss and regain', async () => {
    const h = harness();
    const ownership = claim(h.before.projectId);
    h.options.saveLocal.mockImplementation(
      ownedRefreshWrite(ownership.read, async (document) => {
        h.storeElsewhere(document);
        ownership.lose();
        ownership.read().acquisition++;
        ownership.read().owned = true;
      })
    );
    expect(await applyAccountProjectRefresh(h.options)).toBe('stale');
    expect(h.options.apply).not.toHaveBeenCalled();
    expect(h.options.saveBaseline).not.toHaveBeenCalled();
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

/**
 * Two tabs on one project through the real tracker and lock manager: A,
 * which pulls, and B, which takes the project from A and saves its own
 * edit to the shared store before handing it back.
 */
async function twoTabs(h: ReturnType<typeof harness>) {
  withLockManager();
  const projectId = h.before.projectId;
  const regained = vi.fn();
  const lost = vi.fn();
  const a = trackProjectStorage(projectId, {
    onAnswered: () => undefined,
    onPromoted: regained,
    onLost: lost
  });
  await a.ownership.settled;
  expect(a.ownership.owned).toBe(true);
  const b = trackProjectStorage(projectId, {
    onAnswered: () => undefined,
    onPromoted: () => undefined
  });
  await b.ownership.settled;
  expect(b.ownership.owned).toBe(false);
  return {
    a,
    readA: () => a.ownership,
    /**
     * B takes the project over, saves `edit` under its own claim, and lets
     * the project go: A, queued again behind it, is promoted back.
     */
    async takeSaveAndHandBack(edit: ProjectDocument) {
      await expect(b.takeOver()).resolves.toBe(true);
      await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(1));
      expect(a.ownership.owned).toBe(false);
      await expect(
        writeOwnedProjectStorage(
          () => b.ownership,
          projectId,
          async (held) => {
            expect(held()).toBe(true);
            h.storeElsewhere(edit);
          }
        )
      ).resolves.toBe(true);
      b.giveUp();
      await vi.waitFor(() => expect(regained).toHaveBeenCalledTimes(1));
      expect(a.ownership.owned).toBe(true);
    },
    dispose() {
      a.giveUp();
      b.giveUp();
    }
  };
}

describe('account freshness pull across a loss and regain of the project', () => {
  // Sol P1: A's tracker record outlives the takeover, so `owned` is true
  // again once A gets the project back. A restoration that waited through
  // B's tenure must not land A's older edit over the one B saved.
  it('refuses a restoration whose quota wait spans another tab saving', async () => {
    const h = harness();
    const tabs = await twoTabs(h);
    const relief = gate();
    const restoring = gate();
    const local = {
      ...h.before,
      name: 'Unsaved local edit',
      version: h.remote.version + 1
    };
    // B's edit carries the same version as A's: versions cannot tell
    // them apart, only the tenure each was written under.
    const nextOwner = { ...local, name: 'Next owner edit' };
    let attempts = 0;
    let fencedAtCommit: boolean | null = null;
    h.options.saveLocal.mockImplementation(
      ownedRefreshWrite(
        pinProjectStorageAcquisition(tabs.readA),
        async (document, { fence }) => {
          attempts += 1;
          if (attempts === 1) {
            h.storeElsewhere(document);
            h.setLive(local);
            h.controller.schedule(local);
            return;
          }
          // The restoration ran out of quota; its retry waits for relief.
          restoring.open();
          await relief.wait;
          fencedAtCommit = !fence();
          if (fencedAtCommit)
            throw new LocalProjectWriteFencedError(document.projectId);
          h.storeElsewhere(document);
        }
      )
    );
    const pulling = applyAccountProjectRefresh(h.options);
    await restoring.wait;
    await tabs.takeSaveAndHandBack(nextOwner);
    relief.open();
    expect(await pulling).toBe('diverged');
    expect(fencedAtCommit).toBe(true);
    expect(h.disk).toBe(nextOwner);
    expect(h.options.apply).not.toHaveBeenCalled();
    expect(h.options.saveBaseline).not.toHaveBeenCalled();
    tabs.dispose();
    h.controller.dispose();
  });

  it('refuses a restoration that starts only after the project was regained', async () => {
    const h = harness();
    const tabs = await twoTabs(h);
    const local = {
      ...h.before,
      name: 'Unsaved local edit',
      version: h.remote.version + 1
    };
    const nextOwner = { ...local, name: 'Next owner edit' };
    const save = vi.fn(async (document: ProjectDocument) => {
      h.storeElsewhere(document);
    });
    const write = ownedRefreshWrite(
      pinProjectStorageAcquisition(tabs.readA),
      save
    );
    let calls = 0;
    h.options.saveLocal.mockImplementation(async (document) => {
      calls += 1;
      const written = await write(document);
      if (calls === 1) {
        // The pulled copy has landed; an edit races it, and before the
        // restoration's write is granted B takes the project, saves, and
        // hands it back.
        h.setLive(local);
        h.controller.schedule(local);
        await tabs.takeSaveAndHandBack(nextOwner);
      }
      return written;
    });
    expect(await applyAccountProjectRefresh(h.options)).toBe('diverged');
    expect(h.options.saveLocal).toHaveBeenCalledTimes(2);
    // A owns the project again, yet the pull's restoration never ran.
    expect(tabs.a.ownership.owned).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(h.disk).toBe(nextOwner);
    tabs.dispose();
    h.controller.dispose();
  });

  it('refuses a pull fetched across a loss and regain before its first write', async () => {
    const h = harness();
    const tabs = await twoTabs(h);
    // Pinned where the poll read the document it compares against.
    const pinned = pinProjectStorageAcquisition(tabs.readA);
    const nextOwner = { ...h.before, name: 'Next owner edit' };
    await tabs.takeSaveAndHandBack(nextOwner);
    const save = vi.fn(async () => undefined);
    h.options.saveLocal.mockImplementation(ownedRefreshWrite(pinned, save));
    expect(await applyAccountProjectRefresh(h.options)).toBe('stale');
    expect(save).not.toHaveBeenCalled();
    expect(h.disk).toBe(nextOwner);
    expect(h.options.apply).not.toHaveBeenCalled();
    tabs.dispose();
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
