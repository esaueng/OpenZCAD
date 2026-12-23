import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';
import {
  appendRevision,
  assertStorableDocument,
  createProjectDocument,
  createSavedRevision,
  UnstorableDocumentError
} from '@openzcad/document-core';
import {
  JsonComplexityGuard,
  MAX_CLOUD_PROJECT_DOCUMENT_BYTES,
  MAX_CLOUD_PROJECT_WRITE_BYTES,
  MAX_DOCUMENT_VALUES,
  PROJECT_MIGRATING_CODE,
  documentStructureError,
  toUserId,
  type ProjectDocument,
  type SaveProjectDocumentResponse
} from '@openzcad/shared';
import {
  api,
  ApiError,
  retryWhileStorageCleanupPending
} from '../apps/web/src/lib/api';
import worker from '../apps/web/worker/index';
import {
  CloudProjectAutosave,
  PROJECT_AUTOSAVE_IDLE_MS,
  PROJECT_AUTOSAVE_IDLE_RETRY_MS,
  PROJECT_AUTOSAVE_MAX_WAIT_MS,
  PROJECT_TOO_LARGE_FOR_ACCOUNT,
  type CloudProjectAutosaveConnectivity,
  type CloudProjectAutosaveStatus
} from '../apps/web/src/lib/cloudProjectAutosave';
import {
  parseSaveProjectDocumentRequest,
  type HttpError
} from '../apps/web/worker/validation';
import {
  createEncrypted,
  device as encryptedDevice,
  makeAccount,
  newServer as newEncryptedServer,
  reload as encryptedReload,
  type Account,
  type Device as EncryptedDevice
} from './support/e2ee-documents';

const E2EE_OWNER = 'user_autosave';

const owner = toUserId('user_owner');

function documentAt(version: number, base?: ProjectDocument): ProjectDocument {
  const source = base ?? createProjectDocument('Bracket', owner);
  return { ...source, version };
}

/** A promise the test releases by hand, to hold a save in flight. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open = () => undefined as void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

/** A connectivity source the test drives, rather than the browser's. */
function testConnectivity(online = true) {
  const listeners = new Set<(online: boolean) => void>();
  let current = online;
  return {
    connectivity: {
      isOnline: () => current,
      subscribe(listener: (value: boolean) => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }
    } satisfies CloudProjectAutosaveConnectivity,
    set(next: boolean) {
      current = next;
      for (const listener of listeners) {
        listener(next);
      }
    }
  };
}

interface Harness {
  controller: CloudProjectAutosave;
  saves: Array<{ expectedVersion: number; version: number }>;
  statuses: CloudProjectAutosaveStatus[];
  conflicts: Array<{ projectId: string; accountVersion: number }>;
  sessionExpiries: number;
  inFlight(): number;
  setConnectivity(online: boolean): void;
}

function harness(
  options: {
    respond?: (input: {
      expectedVersion: number;
      document: ProjectDocument;
    }) => Promise<SaveProjectDocumentResponse>;
    online?: boolean;
  } = {}
): Harness {
  const saves: Harness['saves'] = [];
  const statuses: CloudProjectAutosaveStatus[] = [];
  const conflicts: Harness['conflicts'] = [];
  const connection = testConnectivity(options.online ?? true);
  let concurrent = 0;
  let peak = 0;
  let sessionExpiries = 0;

  const controller = new CloudProjectAutosave({
    connectivity: connection.connectivity,
    idleDelayMs: PROJECT_AUTOSAVE_IDLE_MS,
    maxWaitMs: PROJECT_AUTOSAVE_MAX_WAIT_MS,
    retryDelayMs: 1_000,
    now: () => Date.now(),
    api: {
      async saveProjectDocument(input) {
        concurrent += 1;
        peak = Math.max(peak, concurrent);
        try {
          const response = options.respond
            ? await options.respond(input)
            : {
                projectId: input.document.projectId,
                version: input.document.version,
                updatedAt: '2026-01-01T00:00:00.000Z'
              };
          saves.push({
            expectedVersion: input.expectedVersion,
            version: response.version
          });
          return response;
        } finally {
          concurrent -= 1;
        }
      }
    },
    onStatus: (status) => statuses.push(status),
    onConflict: ({ projectId, accountVersion }) =>
      conflicts.push({ projectId, accountVersion }),
    onSessionExpired: () => {
      sessionExpiries += 1;
    }
  });

  return {
    controller,
    saves,
    statuses,
    conflicts,
    get sessionExpiries() {
      return sessionExpiries;
    },
    inFlight: () => peak,
    setConnectivity: connection.set
  };
}

const lastState = (statuses: CloudProjectAutosaveStatus[]) =>
  statuses.at(-1)?.state;

describe('explicit checkpoints', () => {
  it('reads the latest document after draining edits made during autosave', async () => {
    const held = gate();
    const started = gate();
    const { controller, saves } = harness({
      respond: async ({ document }) => {
        if (document.version === 2) {
          started.open();
          await held.wait;
        }
        return {
          projectId: document.projectId,
          version: document.version,
          updatedAt: ''
        };
      }
    });
    let live = documentAt(2);
    controller.openProject(live.projectId, 1);
    controller.schedule(live);
    const checkpoint = vi.fn(
      async ({ document }: { document: ProjectDocument }) => document
    );
    const saving = controller.saveCheckpoint(
      live.projectId,
      () => live,
      checkpoint
    );
    await started.wait;
    live = documentAt(3, live);
    controller.schedule(live);
    held.open();
    await saving;
    expect(saves).toEqual([
      { expectedVersion: 1, version: 2 },
      { expectedVersion: 2, version: 3 }
    ]);
    expect(checkpoint).toHaveBeenCalledWith({
      projectId: live.projectId,
      expectedVersion: 3,
      document: live
    });
    controller.dispose();
  });

  it.each([
    [409, 'REVISION_CONFLICT', 'conflict'],
    [413, 'PROJECT_STORAGE_QUOTA', 'refused'],
    [503, 'PROJECT_DOCUMENT_UNAVAILABLE', 'repair']
  ] as const)(
    'announces again a halt by a %s/%s drain that stopped a checkpoint',
    async (status, code, state) => {
      const refusal = new ApiError(status, 'Account write refused.', code, {
        currentVersion: 5
      });
      const respond = vi.fn().mockRejectedValue(refusal);
      const { controller, statuses } = harness({ respond });
      const base = documentAt(2);
      controller.openProject(base.projectId, 2);
      controller.schedule(documentAt(3, base));
      const write = vi.fn(
        async ({ document }: { document: ProjectDocument }) => document
      );
      await expect(
        controller.saveCheckpoint(base.projectId, () => base, write)
      ).resolves.toBeNull();
      expect(write).not.toHaveBeenCalled();
      expect(lastState(statuses)).toBe(state);
      // The App showed "Saving" meanwhile; the controller puts its state back.
      const before = statuses.length;
      expect(controller.reannounceHalt()).toBe(true);
      expect(statuses.length).toBe(before + 1);
      expect(statuses.at(-1)?.state).toBe(state);
      controller.dispose();
    }
  );

  it('announces again a refusal that predates the explicit save, with its error', async () => {
    const refusal = new ApiError(
      413,
      'Account storage limit reached.',
      'PROJECT_STORAGE_QUOTA',
      { limitBytes: 1_000 }
    );
    const respond = vi.fn().mockRejectedValue(refusal);
    const { controller, statuses } = harness({ respond });
    const base = documentAt(2);
    controller.openProject(base.projectId, 2);
    const edited = documentAt(3, base);
    controller.schedule(edited);
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();
    expect(lastState(statuses)).toBe('refused');
    // The user presses Save without editing: the halted controller writes
    // nothing and answers null; re-scheduling the same document is silent.
    const write = vi.fn(
      async ({ document }: { document: ProjectDocument }) => document
    );
    await expect(
      controller.saveCheckpoint(base.projectId, () => edited, write)
    ).resolves.toBeNull();
    expect(write).not.toHaveBeenCalled();
    controller.schedule(edited);
    expect(controller.reannounceHalt()).toBe(true);
    expect(statuses.at(-1)).toMatchObject({ state: 'refused', error: refusal });
    controller.dispose();
  });

  it('keeps the halting failure through later pause and connectivity announcements', async () => {
    const refusal = new ApiError(
      413,
      'Account storage limit reached.',
      'PROJECT_STORAGE_QUOTA',
      { limitBytes: 1_000 }
    );
    const respond = vi.fn().mockRejectedValue(refusal);
    const { controller, statuses, setConnectivity } = harness({ respond });
    const base = documentAt(2);
    controller.openProject(base.projectId, 2);
    controller.schedule(documentAt(3, base));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();
    expect(lastState(statuses)).toBe('refused');
    // Later announcements replace what is shown, not why autosave halted.
    controller.configure({ enabled: false });
    setConnectivity(false);
    setConnectivity(true);
    expect(controller.reannounceHalt()).toBe(true);
    expect(statuses.at(-1)).toMatchObject({ state: 'refused', error: refusal });
    controller.dispose();
  });

  it('keeps the halting failure when a later edit re-announces the halt', async () => {
    const refusal = new ApiError(
      413,
      'Account storage limit reached.',
      'PROJECT_STORAGE_QUOTA',
      { limitBytes: 1_000 }
    );
    const respond = vi.fn().mockRejectedValue(refusal);
    const { controller, statuses } = harness({ respond });
    const base = documentAt(2);
    controller.openProject(base.projectId, 2);
    controller.schedule(documentAt(3, base));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();
    expect(lastState(statuses)).toBe('refused');
    // Another edit while halted announces the halt without its failure...
    controller.schedule(documentAt(4, base));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    // ...but re-announcing it still explains it.
    expect(controller.reannounceHalt()).toBe(true);
    expect(statuses.at(-1)).toMatchObject({ state: 'refused', error: refusal });
    controller.dispose();
  });

  it('never replays a cleared halt’s failure for a later, silent halt', async () => {
    const refusal = new ApiError(
      413,
      'Account storage limit reached.',
      'PROJECT_STORAGE_QUOTA',
      { limitBytes: 1_000 }
    );
    const respond = vi
      .fn()
      .mockRejectedValueOnce(refusal)
      .mockImplementation(async (input: { document: ProjectDocument }) => ({
        projectId: input.document.projectId,
        version: input.document.version,
        updatedAt: '2026-01-01T00:00:00.000Z'
      }));
    const { controller, statuses } = harness({ respond });
    const base = documentAt(2);
    controller.openProject(base.projectId, 2);
    controller.schedule(documentAt(3, base));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();
    expect(lastState(statuses)).toBe('refused');
    // Reopened and saved: the refusal is cleared.
    controller.openProject(base.projectId, 2);
    controller.schedule(documentAt(3, base));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();
    expect(controller.isHalted).toBe(false);
    // A move to encrypted storage halts with nothing pending: no notice now,
    // and a re-announce names the migration, not the old quota refusal.
    controller.haltForMigration(base.projectId);
    expect(controller.reannounceHalt()).toBe(true);
    expect(statuses.at(-1)).toMatchObject({
      state: 'refused',
      error: { code: PROJECT_MIGRATING_CODE }
    });
    controller.dispose();
  });

  it('announces nothing for a checkpoint whose project moved on', async () => {
    const { controller, statuses } = harness();
    const base = documentAt(2);
    controller.openProject(base.projectId, 2);
    await expect(
      controller.saveCheckpoint(
        base.projectId,
        () => null,
        async ({ document }) => document
      )
    ).resolves.toBeNull();
    const before = statuses.length;
    expect(controller.reannounceHalt()).toBe(false);
    expect(statuses.length).toBe(before);
    controller.dispose();
  });

  it('drops a queued autosave an explicit checkpoint already carried', async () => {
    const pending = () =>
      new ApiError(
        503,
        'Freeing space from earlier saves. Try again in a moment.',
        'PROJECT_STORAGE_CLEANUP_PENDING'
      );
    const respond = vi
      .fn<
        (input: {
          expectedVersion: number;
          document: ProjectDocument;
        }) => Promise<SaveProjectDocumentResponse>
      >()
      .mockRejectedValueOnce(pending())
      .mockRejectedValueOnce(pending())
      .mockImplementation(async (input) => ({
        projectId: input.document.projectId,
        version: input.document.version,
        updatedAt: '2026-01-01T00:00:00.000Z'
      }));
    const { controller, statuses } = harness({ respond });
    const base = documentAt(2);
    controller.openProject(base.projectId, 2);
    const live = documentAt(3, base);
    controller.schedule(live);
    // The autosave is held back and waits to retry.
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();
    expect(respond).toHaveBeenCalledTimes(1);
    const held = gate();
    const saving = controller.saveCheckpoint(
      live.projectId,
      () => live,
      async ({ document }) => {
        await held.wait;
        return document;
      }
    );
    // The autosave's retry comes due while the checkpoint is in flight and
    // queues behind it with the very snapshot the checkpoint carries.
    await vi.advanceTimersByTimeAsync(10_000);
    held.open();
    await expect(saving).resolves.toBe(live);
    // The snapshot still queued behind it is the checkpoint's own, so the
    // checkpoint alone settles the account copy.
    expect(controller.hasPendingChanges).toBe(false);
    expect(lastState(statuses)).toBe('synced');
    await vi.advanceTimersByTimeAsync(10_000);
    await controller.whenIdle();
    // It is not uploaded again (which a pinned save point could refuse).
    expect(respond).toHaveBeenCalledTimes(2);
    expect(statuses.map((status) => status.state)).not.toContain('refused');
    expect(controller.hasPendingChanges).toBe(false);
    controller.dispose();
  });

  it('serializes a newer autosave behind a checkpoint without dropping the edit', async () => {
    const { controller, saves } = harness();
    let live = documentAt(2);
    controller.openProject(live.projectId, 1);
    const held = gate();
    const started = gate();
    const saving = controller.saveCheckpoint(
      live.projectId,
      () => live,
      async ({ document, expectedVersion }) => {
        expect(expectedVersion).toBe(1);
        started.open();
        await held.wait;
        expect(saves).toEqual([]);
        return document;
      }
    );
    await started.wait;
    live = documentAt(3, live);
    controller.schedule(live);
    const autosave = controller.flush();
    held.open();
    await saving;
    await autosave;
    expect(saves).toEqual([{ expectedVersion: 2, version: 3 }]);
    expect(controller.syncedVersion).toBe(3);
    controller.dispose();
  });

  it('keeps a debounced edit made during a checkpoint queued', async () => {
    const { controller, saves } = harness();
    let live = documentAt(2);
    controller.openProject(live.projectId, 1);
    const held = gate();
    const started = gate();
    const saving = controller.saveCheckpoint(
      live.projectId,
      () => live,
      async ({ document }) => {
        started.open();
        await held.wait;
        return document;
      }
    );
    await started.wait;
    live = documentAt(3, live);
    controller.schedule(live);
    held.open();
    await saving;
    expect(controller.hasPendingChanges).toBe(true);
    await controller.flushPending();
    expect(saves).toEqual([{ expectedVersion: 2, version: 3 }]);
    controller.dispose();
  });

  it('carries the save point a checkpoint minted into edits queued behind it', async () => {
    const sent: ProjectDocument[] = [];
    const { controller } = harness({
      respond: async ({ document }) => {
        sent.push(document);
        return {
          projectId: document.projectId,
          version: document.version,
          updatedAt: ''
        };
      }
    });
    let live = documentAt(2);
    controller.openProject(live.projectId, 1);
    const held = gate();
    const started = gate();
    const saving = controller.saveCheckpoint(
      live.projectId,
      () => live,
      async ({ document }) => {
        started.open();
        await held.wait;
        // The account checkpoints the document it was sent.
        return createSavedRevision(document, 'Client review');
      }
    );
    await started.wait;
    // Two edits land while the request is in flight: the first one's
    // debounce expires, queueing its write behind the checkpoint; the
    // second is still debouncing when the echo arrives.
    live = appendRevision(live, 'Edit 1');
    controller.schedule(live);
    const queued = controller.flush();
    live = appendRevision(live, 'Edit 2');
    controller.schedule(live);
    held.open();
    const echo = await saving;
    await queued;
    await controller.flushPending();

    expect(sent.map((document) => document.version)).toEqual([3, 4]);
    const savePoint = echo!.checkpoints.at(-1)!;
    expect(savePoint.reason).toBe('Client review');
    for (const [index, document] of sent.entries()) {
      // Neither write may replace the account copy without the save point.
      expect(document.checkpoints.at(-1)).toEqual(savePoint);
      expect(document.revisions.map((revision) => revision.reason)).toEqual([
        ...echo!.revisions.map((revision) => revision.reason),
        ...['Edit 1', 'Edit 2'].slice(0, index + 1)
      ]);
    }
    controller.dispose();
  });

  it('allows an explicit checkpoint while automatic saves are disabled', async () => {
    const { controller, saves } = harness();
    const live = documentAt(2);
    controller.openProject(live.projectId, 1);
    controller.configure({ enabled: false });
    controller.schedule(live);
    const write = vi.fn(
      async ({ document }: { document: ProjectDocument }) => document
    );
    await controller.saveCheckpoint(live.projectId, () => live, write);
    expect(write).toHaveBeenCalledOnce();
    expect(saves).toEqual([]);
    expect(controller.hasPendingChanges).toBe(false);
    controller.dispose();
  });

  it('skips a checkpoint after navigation and recovers its queue after rejection', async () => {
    const { controller, saves } = harness();
    const live = documentAt(2);
    controller.openProject(live.projectId, 1);
    const write = vi.fn();
    expect(
      await controller.saveCheckpoint(live.projectId, () => null, write)
    ).toBeNull();
    expect(write).not.toHaveBeenCalled();
    await expect(
      controller.saveCheckpoint(
        live.projectId,
        () => live,
        async () => {
          throw new Error('offline');
        }
      )
    ).rejects.toThrow('offline');
    controller.schedule(live);
    await controller.flushPending();
    expect(saves).toEqual([{ expectedVersion: 1, version: 2 }]);
    controller.dispose();
  });
});

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('cloud project autosave — cadence', () => {
  it('waits out the idle delay before writing', async () => {
    const { controller, saves } = harness();
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);

    controller.schedule(documentAt(3, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS - 1);
    expect(saves).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    await controller.whenIdle();
    expect(saves).toHaveLength(1);
    controller.dispose();
  });

  it('coalesces a burst of edits into one write of the newest document', async () => {
    const { controller, saves } = harness();
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);

    for (const version of [3, 4, 5, 6]) {
      controller.schedule(documentAt(version, document));
      await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS / 2);
    }
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();

    expect(saves).toHaveLength(1);
    expect(saves[0]?.version).toBe(6);
    controller.dispose();
  });

  it('writes anyway once the max wait elapses under continuous editing', async () => {
    // A two-minute drag never goes idle. Without the ceiling it would also
    // never sync, which is the failure this exists to prevent.
    const { controller, saves } = harness();
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);

    // Edits arrive twice per idle window, so the idle timer alone would never
    // fire. Over 1.5 max-wait windows exactly one write should be forced out.
    let version = 2;
    for (let elapsed = 0; elapsed < PROJECT_AUTOSAVE_MAX_WAIT_MS * 1.5;) {
      controller.schedule(documentAt(++version, document));
      await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS / 2);
      elapsed += PROJECT_AUTOSAVE_IDLE_MS / 2;
    }
    await controller.whenIdle();

    expect(saves).toHaveLength(1);
    expect(saves[0]?.expectedVersion).toBe(2);
    controller.dispose();
  });

  it('never runs two writes at once', async () => {
    const held = gate();
    const { controller, inFlight } = harness({
      respond: async (input) => {
        await held.wait;
        return {
          projectId: input.document.projectId,
          version: input.document.version,
          updatedAt: '2026-01-01T00:00:00.000Z'
        };
      }
    });
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);

    controller.schedule(documentAt(3, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    controller.schedule(documentAt(4, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    held.open();
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();

    expect(inFlight()).toBe(1);
    controller.dispose();
  });

  it('fences each write against the version the account last acknowledged', async () => {
    const { controller, saves } = harness();
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);

    controller.schedule(documentAt(3, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();
    controller.schedule(documentAt(4, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();

    expect(saves.map((save) => save.expectedVersion)).toEqual([2, 3]);
    controller.dispose();
  });
});

describe('cloud project autosave — what it declines to do', () => {
  it('does not write a project the account does not hold', async () => {
    const { controller, saves, statuses } = harness();
    controller.schedule(documentAt(3));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS * 2);

    expect(saves).toHaveLength(0);
    expect(lastState(statuses)).toBe('local');
    controller.dispose();
  });

  it('drops a queued edit belonging to a project that was closed', async () => {
    const { controller, saves } = harness();
    const first = documentAt(2);
    const second = createProjectDocument('Other', owner);
    controller.openProject(first.projectId, 2);
    controller.schedule(documentAt(3, first));

    controller.openProject(second.projectId, 1);
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS * 2);
    await controller.whenIdle();

    expect(saves).toHaveLength(0);
    controller.dispose();
  });

  it('resumes a failed departure without losing a later durable edit', async () => {
    const { controller, saves } = harness();
    const baseline = documentAt(2);
    controller.openProject(baseline.projectId, baseline.version);
    controller.schedule(documentAt(3, baseline));
    controller.closeProject();
    // A local save can finish while session revocation is in flight.
    controller.schedule(documentAt(4, baseline));
    controller.openProject(baseline.projectId, baseline.version);
    await controller.flushPending();
    expect(saves).toEqual([{ expectedVersion: 2, version: 4 }]);
    controller.dispose();
  });

  it('recognises the document the account already holds', () => {
    const { controller } = harness();
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);

    expect(controller.holdsDocument(document)).toBe(true);
    expect(controller.holdsDocument(documentAt(3, document))).toBe(false);
    // Same version number, different project: two documents that have both
    // been edited twice are not the same document.
    expect(
      controller.holdsDocument(
        Object.assign(createProjectDocument('Other', owner), { version: 2 })
      )
    ).toBe(false);
    controller.dispose();
  });

  it('holds edits while offline and sends them on reconnect', async () => {
    const { controller, saves, statuses, setConnectivity } = harness({
      online: false
    });
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.schedule(documentAt(3, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS * 2);
    expect(saves).toHaveLength(0);
    expect(lastState(statuses)).toBe('offline');

    setConnectivity(true);
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();

    expect(saves).toHaveLength(1);
    expect(lastState(statuses)).toBe('synced');
    controller.dispose();
  });
});

describe('cloud project autosave — refusals', () => {
  it.each([
    [409, 'REVISION_CONFLICT', 'conflict'],
    [413, 'PROJECT_STORAGE_QUOTA', 'refused'],
    [503, 'PROJECT_DOCUMENT_UNAVAILABLE', 'repair']
  ] as const)(
    'keeps a %s/%s halt across a connection drop and return',
    async (status, code, state) => {
      const refusal = new ApiError(status, 'Account write refused.', code, {
        currentVersion: 5
      });
      const respond = vi.fn().mockRejectedValue(refusal);
      const { controller, statuses, setConnectivity } = harness({ respond });
      const base = documentAt(2);
      controller.openProject(base.projectId, 2);
      controller.schedule(documentAt(3, base));
      await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
      await controller.whenIdle();
      expect(lastState(statuses)).toBe(state);
      expect(controller.hasPendingChanges).toBe(true);
      const before = statuses.length;

      setConnectivity(false);
      setConnectivity(true);
      await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_MAX_WAIT_MS * 2);

      // Neither "offline" nor "syncing" replaces the halt, and nothing is
      // written behind it.
      expect(statuses.slice(before)).toEqual([]);
      expect(respond).toHaveBeenCalledTimes(1);
      expect(controller.isHalted).toBe(true);
      expect(controller.reannounceHalt()).toBe(true);
      expect(statuses.at(-1)).toEqual({
        state,
        projectId: base.projectId,
        ...(state === 'conflict' ? {} : { error: refusal })
      });
      controller.dispose();
    }
  );

  it('keeps a pause across a connection drop and return', async () => {
    const { controller, saves, statuses, setConnectivity } = harness();
    const base = documentAt(2);
    controller.openProject(base.projectId, 2);
    controller.configure({ enabled: false });
    controller.schedule(documentAt(3, base));
    expect(lastState(statuses)).toBe('paused');
    const before = statuses.length;

    setConnectivity(false);
    setConnectivity(true);
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_MAX_WAIT_MS * 2);

    expect(statuses.slice(before)).toEqual([]);
    expect(saves).toHaveLength(0);
    // Switching autosave back on still sends the held edit.
    controller.configure({ enabled: true });
    await vi.advanceTimersByTimeAsync(0);
    await controller.whenIdle();
    expect(saves).toHaveLength(1);
    expect(lastState(statuses)).toBe('synced');
    controller.dispose();
  });

  it('stops on a fenced write and reports the account version', async () => {
    const { controller, saves, statuses, conflicts } = harness({
      respond: () =>
        Promise.reject(
          new ApiError(409, 'Newer remote revision.', 'REVISION_CONFLICT', {
            currentVersion: 9
          })
        )
    });
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.schedule(documentAt(3, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();

    expect(saves).toHaveLength(0);
    expect(lastState(statuses)).toBe('conflict');
    expect(conflicts).toEqual([
      { projectId: document.projectId, accountVersion: 9 }
    ]);
    expect(controller.isHalted).toBe(true);
    controller.dispose();
  });

  it('halts as refused, not as a conflict, while the project is being encrypted', async () => {
    // ADR-024 Phase 7: a plaintext project being moved to encrypted storage
    // takes no writes. Nothing diverged, so no conflict dialog: the edit
    // stays queued on the device and the workspace locks editing.
    let attempts = 0;
    const migrating = new ApiError(
      409,
      'This project is being moved to encrypted storage. It opens read-only until that finishes.',
      PROJECT_MIGRATING_CODE
    );
    const { controller, saves, statuses, conflicts } = harness({
      respond: () => {
        attempts += 1;
        return Promise.reject(migrating);
      }
    });
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.schedule(documentAt(3, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();

    expect(saves).toHaveLength(0);
    expect(conflicts).toEqual([]);
    expect(statuses.at(-1)).toMatchObject({
      state: 'refused',
      projectId: document.projectId,
      error: migrating
    });
    expect(controller.isHalted).toBe(true);
    expect(controller.hasPendingChanges).toBe(true);
    // Not retried behind the user's back.
    controller.schedule(documentAt(4, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS * 10);
    await controller.whenIdle();
    expect(attempts).toBe(1);
    controller.dispose();
  });

  it('keeps a queued edit unsent while the project is encrypted elsewhere, and sends it once that is abandoned', async () => {
    // ADR-024 Phase 7: another tab or device began staging the project.
    // The workspace learns of it before any write (its room closed, or its
    // migration status said so): nothing queued is sent meanwhile, and the
    // edit is shown as not saved rather than saving.
    const { controller, saves, statuses, conflicts } = harness();
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.schedule(documentAt(3, document));
    controller.haltForMigration(document.projectId);
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_MAX_WAIT_MS * 2);
    await controller.flushPending();
    await controller.whenIdle();
    expect(saves).toHaveLength(0);
    expect(conflicts).toEqual([]);
    expect(controller.isHalted).toBe(true);
    expect(controller.hasPendingChanges).toBe(true);
    expect(statuses.at(-1)).toMatchObject({
      state: 'refused',
      projectId: document.projectId,
      error: { code: PROJECT_MIGRATING_CODE }
    });
    // Another project's lift changes nothing.
    controller.resumeAfterMigration('proj_other');
    expect(controller.isHalted).toBe(true);

    // The staging was abandoned: the plaintext takes writes again.
    controller.resumeAfterMigration(document.projectId);
    await vi.advanceTimersByTimeAsync(0);
    await controller.whenIdle();
    expect(saves).toEqual([{ expectedVersion: 2, version: 3 }]);
    expect(controller.isHalted).toBe(false);
    expect(statuses.at(-1)?.state).toBe('synced');
    controller.dispose();
  });

  it('resumes after an abandon from a save refused while it was encrypted', async () => {
    let refuse = true;
    const { controller, saves, statuses } = harness({
      respond: (input) =>
        refuse
          ? Promise.reject(
              new ApiError(409, 'Being encrypted.', PROJECT_MIGRATING_CODE)
            )
          : Promise.resolve({
              projectId: input.document.projectId,
              version: input.document.version,
              updatedAt: '2026-01-01T00:00:00.000Z'
            })
    });
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.schedule(documentAt(3, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();
    expect(statuses.at(-1)?.state).toBe('refused');
    // Learned again from the room or the status: no second report.
    const reported = statuses.length;
    controller.haltForMigration(document.projectId);
    expect(statuses).toHaveLength(reported);
    refuse = false;
    controller.resumeAfterMigration(document.projectId);
    await vi.advanceTimersByTimeAsync(0);
    await controller.whenIdle();
    expect(saves).toEqual([{ expectedVersion: 2, version: 3 }]);
    controller.dispose();
  });

  it('leaves a conflict halt alone when the project is then found being encrypted', async () => {
    const { controller, statuses } = harness();
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.haltForConflict(document.projectId);
    controller.schedule(documentAt(3, document));
    controller.haltForMigration(document.projectId);
    controller.resumeAfterMigration(document.projectId);
    expect(controller.isHalted).toBe(true);
    expect(statuses.at(-1)?.state).toBe('conflict');
    controller.dispose();
  });

  it('halts a queued edit when a poll finds the account copy needs repair', async () => {
    // ADR-024 Phase 1: a freshness poll that meets an account version this
    // browser cannot open must stop the edit already queued from writing.
    const { controller, saves, statuses } = harness();
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.schedule(documentAt(3, document));
    controller.haltForRepair('some-other-project');
    expect(controller.isHalted).toBe(false);
    const refusal = new Error('The account copy cannot be opened here.');
    controller.haltForRepair(document.projectId, refusal);
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS * 10);
    await controller.whenIdle();
    expect(saves).toHaveLength(0);
    expect(lastState(statuses)).toBe('repair');
    expect(controller.isHalted).toBe(true);
    expect(controller.hasPendingChanges).toBe(true);
    controller.dispose();
  });

  it('does not keep retrying after a conflict', async () => {
    // A blind retry either fails identically or, worse, succeeds against a
    // version the user never saw.
    let attempts = 0;
    const { controller } = harness({
      respond: () => {
        attempts += 1;
        return Promise.reject(
          new ApiError(409, 'Newer remote revision.', 'REVISION_CONFLICT', {
            currentVersion: 9
          })
        );
      }
    });
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.schedule(documentAt(3, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();

    controller.schedule(documentAt(4, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS * 10);
    await controller.whenIdle();

    expect(attempts).toBe(1);
    controller.dispose();
  });

  it('halts on an unreadable account document instead of retrying writes', async () => {
    let attempts = 0;
    const { controller, statuses } = harness({
      respond: () => {
        attempts += 1;
        return Promise.reject(
          new ApiError(
            503,
            'The account copy is unavailable.',
            'PROJECT_DOCUMENT_UNAVAILABLE'
          )
        );
      }
    });
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.schedule(documentAt(3, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS * 20);
    await controller.whenIdle();

    expect(attempts).toBe(1);
    expect(lastState(statuses)).toBe('repair');
    expect(controller.hasPendingChanges).toBe(true);
    expect(controller.isHalted).toBe(true);
    controller.dispose();
  });

  it('resumes once a resolution re-establishes a baseline', async () => {
    let failNext = true;
    const { controller, saves } = harness({
      respond: (input) => {
        if (failNext) {
          failNext = false;
          return Promise.reject(
            new ApiError(409, 'Newer remote revision.', 'REVISION_CONFLICT', {
              currentVersion: 9
            })
          );
        }
        return Promise.resolve({
          projectId: input.document.projectId,
          version: input.document.version,
          updatedAt: '2026-01-01T00:00:00.000Z'
        });
      }
    });
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.schedule(documentAt(3, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();
    expect(controller.isHalted).toBe(true);

    controller.adoptAccountVersion(document.projectId, 9);
    expect(controller.isHalted).toBe(false);
    controller.schedule(documentAt(10, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();

    expect(saves).toHaveLength(1);
    expect(saves[0]?.expectedVersion).toBe(9);
    controller.dispose();
  });

  it('ignores an adoption for a project that is no longer open', async () => {
    // Adoption is called from async work — a pull, a conflict resolution, the
    // freshness poll — so it can land after the user opened another project.
    // It used to re-point the controller unconditionally, leaving it
    // mirroring a document no longer on screen and fencing the open project's
    // next push against a version it never held.
    const saves: { projectId: string; expectedVersion: number }[] = [];
    const { controller } = harness({
      respond: (input) => {
        saves.push({
          projectId: input.document.projectId,
          expectedVersion: input.expectedVersion
        });
        return Promise.resolve({
          projectId: input.document.projectId,
          version: input.document.version,
          updatedAt: '2026-01-01T00:00:00.000Z'
        });
      }
    });
    const stale = documentAt(2);
    const open = documentAt(2, createProjectDocument('Open', owner));
    controller.openProject(open.projectId, 2);

    // The stale project's pull answers late.
    controller.adoptAccountVersion(stale.projectId, 9);

    controller.schedule(documentAt(3, open));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();

    expect(saves).toHaveLength(1);
    expect(saves[0]?.projectId).toBe(open.projectId);
    // Based on the version the OPEN project holds, not the stale adoption's.
    expect(saves[0]?.expectedVersion).toBe(2);
    controller.dispose();
  });

  it('stops permanently on a document the account will not store', async () => {
    let attempts = 0;
    const { controller, statuses } = harness({
      respond: () => {
        attempts += 1;
        return Promise.reject(
          new ApiError(413, 'Document is too large.', 'DOCUMENT_TOO_LARGE', {
            limitBytes: 1_500_000
          })
        );
      }
    });
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.schedule(documentAt(3, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS * 20);
    await controller.whenIdle();

    expect(attempts).toBe(1);
    expect(lastState(statuses)).toBe('refused');
    controller.dispose();
  });

  it('stops on a document over the value ceiling instead of retrying it as offline', async () => {
    // The save edge refuses a document over MAX_DOCUMENT_VALUES — an imported
    // mesh of ~21k triangles is enough — with a 400, not a 413. No retry can
    // store it, and "offline" promised one would, for as long as the tab ran.
    const document = documentAt(2);
    let refusal: HttpError | null = null;
    try {
      parseSaveProjectDocumentRequest(
        {
          projectId: document.projectId,
          expectedVersion: 2,
          document: { ...document, padding: new Array(500_001).fill(0) }
        },
        document.projectId
      );
    } catch (error) {
      refusal = error as HttpError;
    }
    expect(refusal?.status).toBe(400);
    let attempts = 0;
    const { controller, statuses } = harness({
      respond: () => {
        attempts += 1;
        return Promise.reject(new ApiError(400, refusal!.message));
      }
    });
    controller.openProject(document.projectId, 2);
    controller.schedule(documentAt(3, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_RETRY_MS * 3);
    await controller.whenIdle();

    expect(attempts).toBe(1);
    expect(lastState(statuses)).toBe('refused');
    expect((statuses.at(-1)?.error as Error | undefined)?.message).toBe(
      PROJECT_TOO_LARGE_FOR_ACCOUNT
    );
    // Refused, not dropped: the edit stays queued against an explicit retry.
    expect(controller.hasPendingChanges).toBe(true);
    controller.dispose();
  });

  it('resumes the same open project after reducing a value-limit refusal', async () => {
    const document = documentAt(2);
    const oversized = {
      ...document,
      version: 3,
      padding: new Array(500_001).fill(0)
    };
    const attempts: number[] = [];
    const { controller, statuses } = harness({
      respond: async (input) => {
        attempts.push(input.document.version);
        try {
          parseSaveProjectDocumentRequest(
            { ...input, projectId: input.document.projectId },
            input.document.projectId
          );
        } catch (error) {
          throw new ApiError(
            (error as HttpError).status,
            (error as Error).message
          );
        }
        return {
          projectId: input.document.projectId,
          version: input.document.version,
          updatedAt: '2026-01-01T00:00:00.000Z'
        };
      }
    });
    controller.openProject(document.projectId, 2);
    controller.schedule(oversized);
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();
    expect(lastState(statuses)).toBe('refused');

    // Neither unchanged content nor another oversized edit can retry.
    controller.schedule(oversized);
    controller.schedule({ ...oversized, version: 4 });
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_RETRY_MS * 2);
    expect(attempts).toEqual([3]);
    controller.schedule(documentAt(5, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();
    expect(attempts).toEqual([3, 5]);
    expect(controller.syncedVersion).toBe(5);
    expect(controller.hasPendingChanges).toBe(false);
    expect(lastState(statuses)).toBe('synced');
    controller.dispose();
  });

  it('halts on an edit the browser refuses to upload and resumes with one it accepts', async () => {
    // ADR-024 Phase 1: the browser runs the account's content checks itself
    // before uploading. A refusal is permanent for that edit, not an outage.
    const document = documentAt(2);
    const unopenable = {
      ...document,
      version: 3,
      objectFolders: 'folders'
    } as unknown as ProjectDocument;
    const attempts: number[] = [];
    const { controller, statuses } = harness({
      respond: async (input) => {
        attempts.push(input.document.version);
        assertStorableDocument(input.document);
        return {
          projectId: input.document.projectId,
          version: input.document.version,
          updatedAt: '2026-01-01T00:00:00.000Z'
        };
      }
    });
    controller.openProject(document.projectId, 2);
    controller.schedule(unopenable);
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();
    expect(lastState(statuses)).toBe('refused');
    expect(statuses).not.toContain('offline');
    expect(controller.isHalted).toBe(true);

    // Another edit that is still unopenable does not retry.
    controller.schedule({ ...unopenable, version: 4 });
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_RETRY_MS * 2);
    expect(attempts).toEqual([3]);
    controller.schedule(documentAt(5, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();
    expect(attempts).toEqual([3, 5]);
    expect(controller.syncedVersion).toBe(5);
    expect(lastState(statuses)).toBe('synced');
    controller.dispose();
  });

  it('resumes only below the byte limit reported for a document-size refusal', async () => {
    const document = documentAt(2);
    const oversized = { ...document, version: 3, padding: 'x'.repeat(5_000) };
    const respond = vi
      .fn<
        (input: {
          expectedVersion: number;
          document: ProjectDocument;
        }) => Promise<SaveProjectDocumentResponse>
      >()
      .mockRejectedValueOnce(
        new ApiError(413, 'Document is too large.', 'DOCUMENT_TOO_LARGE', {
          limitBytes: 4_000
        })
      )
      .mockImplementation(async (input) => ({
        projectId: input.document.projectId,
        version: input.document.version,
        updatedAt: '2026-01-01T00:00:00.000Z'
      }));
    const { controller, statuses } = harness({ respond });
    controller.openProject(document.projectId, 2);
    controller.schedule(oversized);
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();
    controller.schedule({ ...oversized, version: 4 });
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS * 2);
    expect(respond).toHaveBeenCalledTimes(1);
    expect(lastState(statuses)).toBe('refused');
    controller.schedule(documentAt(5, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();
    expect(respond).toHaveBeenCalledTimes(2);
    expect(respond.mock.calls[1]![0].expectedVersion).toBe(2);
    expect(controller.syncedVersion).toBe(5);
    controller.dispose();
  });

  it('keeps the reduced edit scheduled before the oversized response arrives', async () => {
    const held = gate();
    const document = documentAt(2);
    const respond = vi
      .fn<
        (input: {
          expectedVersion: number;
          document: ProjectDocument;
        }) => Promise<SaveProjectDocumentResponse>
      >()
      .mockImplementationOnce(async () => {
        await held.wait;
        throw new ApiError(
          400,
          'Project document holds more than 500000 values.'
        );
      })
      .mockImplementation(async (input) => ({
        projectId: input.document.projectId,
        version: input.document.version,
        updatedAt: '2026-01-01T00:00:00.000Z'
      }));
    const { controller } = harness({ respond });
    controller.openProject(document.projectId, 2);
    controller.schedule({
      ...document,
      version: 3,
      padding: new Array(500_001).fill(0)
    } as ProjectDocument);
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    controller.schedule(documentAt(4, document));
    held.open();
    await controller.whenIdle();
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();
    expect(respond).toHaveBeenCalledTimes(2);
    expect(respond.mock.calls[1]![0]).toMatchObject({
      expectedVersion: 2,
      document: { version: 4 }
    });
    expect(controller.hasPendingChanges).toBe(false);
    controller.dispose();
  });

  it('retries a save held back while earlier saves free space, then saves', async () => {
    const document = documentAt(2);
    const respond = vi
      .fn<
        (input: {
          expectedVersion: number;
          document: ProjectDocument;
        }) => Promise<SaveProjectDocumentResponse>
      >()
      .mockRejectedValueOnce(
        new ApiError(
          503,
          'Freeing space from earlier saves. Try again in a moment.',
          'PROJECT_STORAGE_CLEANUP_PENDING'
        )
      )
      .mockImplementation(async (input) => ({
        projectId: input.document.projectId,
        version: input.document.version,
        updatedAt: '2026-01-01T00:00:00.000Z'
      }));
    const { controller, statuses } = harness({ respond });
    controller.openProject(document.projectId, 2);
    controller.schedule(documentAt(3, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();
    expect(lastState(statuses)).not.toBe('refused');
    // No further edit: the controller retries on its own.
    await vi.advanceTimersByTimeAsync(60_000);
    await controller.whenIdle();
    expect(respond).toHaveBeenCalledTimes(2);
    expect(controller.hasPendingChanges).toBe(false);
    controller.dispose();
  });

  it.each([
    [403, 'FORBIDDEN'],
    [403, 'PROJECT_UPDATE_REQUIRED'],
    [403, 'DOCUMENT_TOO_LARGE'],
    [403, 'DOCUMENT_TOO_COMPLEX'],
    [409, 'DOCUMENT_TOO_COMPLEX'],
    [409, 'LEASE_REQUIRED'],
    [413, 'PROJECT_STORAGE_QUOTA'],
    [413, 'PROJECT_COUNT_QUOTA'],
    [413, undefined],
    [401, 'SESSION_EXPIRED']
  ] as const)(
    'does not resume a %s/%s refusal when another edit fits',
    async (status, code) => {
      const respond = vi.fn().mockRejectedValue(
        new ApiError(status, 'Account write refused.', code, {
          limitBytes: 4_000
        })
      );
      const { controller } = harness({ respond });
      const document = documentAt(2);
      controller.openProject(document.projectId, 2);
      controller.schedule(documentAt(3, document));
      await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
      await controller.whenIdle();
      controller.schedule(documentAt(4, document));
      await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_RETRY_MS * 2);
      await controller.whenIdle();
      expect(respond).toHaveBeenCalledTimes(1);
      expect(controller.hasPendingChanges).toBe(true);
      controller.dispose();
    }
  );

  it.each([
    {
      path: 'canonical document',
      limitBytes: MAX_CLOUD_PROJECT_DOCUMENT_BYTES,
      contentLength: false
    },
    {
      path: 'declared request length',
      limitBytes: MAX_CLOUD_PROJECT_WRITE_BYTES,
      contentLength: true
    },
    {
      path: 'streamed request bytes',
      limitBytes: MAX_CLOUD_PROJECT_WRITE_BYTES,
      contentLength: false
    }
  ])(
    'resumes after the actual Worker $path size refusal',
    async ({ limitBytes, contentLength }) => {
      const user = toUserId(`user_wire_${crypto.randomUUID()}`);
      vi.stubGlobal(
        'fetch',
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(
            new URL(
              typeof input === 'string'
                ? input
                : input instanceof URL
                  ? input.href
                  : input.url,
              'https://example.com'
            ),
            init
          );
          request.headers.set('x-openzcad-development-user', user);
          if (contentLength && typeof init?.body === 'string') {
            request.headers.set(
              'content-length',
              String(new TextEncoder().encode(init.body).byteLength)
            );
          }
          return worker.fetch(request, {
            ENVIRONMENT: 'development',
            AUTH_MODE: 'development'
          });
        }
      );
      const created = await api.createProject({ name: 'Wire size recovery' });
      const document = created.document;
      const errors: unknown[] = [];
      const respond = vi.fn(
        async (input: {
          expectedVersion: number;
          document: ProjectDocument;
        }) => {
          try {
            return await api.saveProjectDocument({
              ...input,
              projectId: document.projectId
            });
          } catch (error) {
            errors.push(error);
            throw error;
          }
        }
      );
      const { controller, statuses } = harness({ respond });
      try {
        controller.openProject(document.projectId, document.version);
        controller.schedule({
          ...document,
          version: document.version + 1,
          padding: 'x'.repeat(limitBytes + 8_192)
        } as ProjectDocument);
        await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
        await controller.whenIdle();
        expect(errors[0]).toBeInstanceOf(ApiError);
        expect((errors[0] as ApiError).status).toBe(413);
        expect(lastState(statuses)).toBe('refused');
        if (limitBytes > MAX_CLOUD_PROJECT_DOCUMENT_BYTES) {
          // A request that fits may still exceed the canonical 24 MiB cap.
          controller.schedule({
            ...document,
            version: document.version + 2,
            padding: 'x'.repeat(MAX_CLOUD_PROJECT_DOCUMENT_BYTES + 8_192)
          } as ProjectDocument);
          await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
          await controller.whenIdle();
          expect(respond).toHaveBeenCalledTimes(1);
        }
        const reduced = documentAt(document.version + 3, document);
        controller.schedule(reduced);
        await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
        await controller.whenIdle();
        expect(respond).toHaveBeenCalledTimes(2);
        expect(errors[0]).toMatchObject({
          code: 'DOCUMENT_TOO_LARGE',
          details: { limitBytes }
        });
        expect(lastState(statuses)).toBe('synced');
        expect(await api.loadProject(document.projectId)).toMatchObject({
          version: reduced.version
        });
      } finally {
        controller.dispose();
      }
    },
    15_000
  );

  it.each(['separators', 'depth'] as const)(
    'resumes after an actual Worker lexical %s refusal only when all structure limits fit',
    async (constraint) => {
      const user = toUserId(`user_complexity_${crypto.randomUUID()}`);
      vi.stubGlobal(
        'fetch',
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(
            new URL(
              typeof input === 'string'
                ? input
                : input instanceof URL
                  ? input.href
                  : input.url,
              'https://example.com'
            ),
            init
          );
          request.headers.set('x-openzcad-development-user', user);
          return worker.fetch(request, {
            ENVIRONMENT: 'development',
            AUTH_MODE: 'development'
          });
        }
      );
      const { document } = await api.createProject({
        name: 'Complexity recovery'
      });
      const nested = (levels: number): unknown => {
        let value: unknown = 0;
        for (let i = 0; i < levels; i++) value = { child: value };
        return value;
      };
      const fields = (count: number): Record<string, object> => {
        const value: Record<string, object> = {};
        for (let i = 0; i < count; i++) value[String(i)] = {};
        return value;
      };
      let padding: unknown;
      let stillComplex: unknown;
      if (constraint === 'separators') {
        const base = {
          ...document,
          version: document.version + 1,
          padding: {}
        };
        const text = JSON.stringify(base);
        // Derive the existing guard's count without duplicating its lexer.
        let lower = 0;
        let upper = MAX_DOCUMENT_VALUES * 2;
        while (lower < upper) {
          const middle = Math.floor((lower + upper) / 2);
          try {
            new JsonComplexityGuard(undefined, middle).consume(text);
            upper = middle;
          } catch {
            lower = middle + 1;
          }
        }
        // Empty-object fields add three separators each (two for the first).
        const count = Math.floor((MAX_DOCUMENT_VALUES * 2 - lower + 1) / 3);
        padding = fields(count);
        stillComplex = fields(count - 1);
        const canonical = { ...base, padding };
        expect(documentStructureError(canonical)).toBeNull();
        expect(() =>
          new JsonComplexityGuard().consume(JSON.stringify(canonical))
        ).not.toThrow();
        // Only the complete request envelope exceeds the lexical ceiling.
        expect(() =>
          new JsonComplexityGuard().consume(
            JSON.stringify({
              projectId: document.projectId,
              expectedVersion: document.version,
              document: canonical
            })
          )
        ).toThrow();
      } else {
        padding = nested(72);
        stillComplex = nested(64);
      }
      const errors: unknown[] = [];
      const respond = vi.fn(
        async (input: {
          expectedVersion: number;
          document: ProjectDocument;
        }) => {
          try {
            return await api.saveProjectDocument({
              ...input,
              projectId: document.projectId
            });
          } catch (error) {
            errors.push(error);
            throw error;
          }
        }
      );
      const { controller, statuses } = harness({ respond });
      try {
        controller.openProject(document.projectId, document.version);
        controller.schedule({
          ...document,
          version: document.version + 1,
          padding
        } as ProjectDocument);
        await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
        await controller.whenIdle();
        if (constraint === 'depth') {
          // The browser runs the structure guards itself before uploading
          // (ADR-024 Phase 1), so an over-deep document never reaches the
          // Worker; the refusal halts the same way.
          expect(errors[0]).toBeInstanceOf(UnstorableDocumentError);
          expect((errors[0] as Error).message).toMatch(/deeper than/);
        } else {
          expect(errors[0]).toBeInstanceOf(ApiError);
          expect(errors[0]).toMatchObject({
            status: 413,
            message: 'Request JSON is too complex.',
            code: 'DOCUMENT_TOO_COMPLEX'
          });
          expect((errors[0] as ApiError).details).not.toHaveProperty(
            'limitBytes'
          );
        }
        expect(lastState(statuses)).toBe('refused');
        for (const refusedPadding of [
          padding,
          stillComplex,
          new Array(MAX_DOCUMENT_VALUES + 1).fill(0)
        ]) {
          controller.schedule({
            ...document,
            version: document.version + 2,
            padding: refusedPadding
          } as ProjectDocument);
          await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
          await controller.whenIdle();
          expect(respond).toHaveBeenCalledTimes(1);
        }
        controller.schedule(documentAt(document.version + 3, document));
        await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
        await controller.whenIdle();
        expect(respond).toHaveBeenCalledTimes(2);
        expect(lastState(statuses)).toBe('synced');
        expect(await api.loadProject(document.projectId)).toMatchObject({
          version: document.version + 3
        });
      } finally {
        controller.dispose();
      }
    },
    15_000
  );

  it('leaves generic request-complexity refusals unclassified', async () => {
    let padding: unknown = 0;
    for (let i = 0; i < 72; i++) padding = { child: padding };
    const response = await worker.fetch(
      new Request('https://example.com/api/projects', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-openzcad-development-user': toUserId(
            `user_generic_${crypto.randomUUID()}`
          )
        },
        body: JSON.stringify({ name: 'Generic complexity', padding })
      }),
      { ENVIRONMENT: 'development', AUTH_MODE: 'development' }
    );
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({
      error: 'Request JSON is too complex.'
    });
  });

  it('retries a transient failure quickly, then slows down rather than spinning', async () => {
    let attempts = 0;
    const { controller } = harness({
      respond: () => {
        attempts += 1;
        return Promise.reject(new Error('network down'));
      }
    });
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.schedule(documentAt(3, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();
    await vi.advanceTimersByTimeAsync(10_000);
    await controller.whenIdle();

    const quickAttempts = attempts;
    expect(quickAttempts).toBeGreaterThan(1);
    expect(quickAttempts).toBeLessThanOrEqual(5);

    // The connection never dropped, so no `online` event is coming to restart
    // this. Without a slow heartbeat the edit would simply stop being offered
    // to the account for the rest of the session.
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_RETRY_MS + 1_000);
    await controller.whenIdle();
    expect(attempts).toBeGreaterThan(quickAttempts);
    controller.dispose();
  });

  it('keeps an edit refused while its project is being deleted, and saves it once saving works again (#3159)', async () => {
    let deleting = true;
    const state = harness({
      respond: ({ document }) =>
        deleting
          ? Promise.reject(
              new ApiError(404, 'Project not found.', 'PROJECT_NOT_FOUND')
            )
          : Promise.resolve({
              projectId: document.projectId,
              version: document.version,
              updatedAt: ''
            })
    });
    const document = documentAt(2);
    state.controller.openProject(document.projectId, 2);
    state.controller.schedule(documentAt(3, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await state.controller.whenIdle();
    expect(state.controller.hasPendingChanges).toBe(true);
    expect(lastState(state.statuses)).toBe('offline');
    expect(state.sessionExpiries).toBe(0);

    deleting = false;
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_RETRY_MS + 1_000);
    await state.controller.whenIdle();
    expect(state.saves).toEqual([{ expectedVersion: 2, version: 3 }]);
    expect(state.controller.hasPendingChanges).toBe(false);
    expect(lastState(state.statuses)).toBe('synced');
    state.controller.dispose();
  });

  it('reports an expired session once and stops writing', async () => {
    const state = harness({
      respond: () =>
        Promise.reject(new ApiError(401, 'Sign in again.', 'AUTH_REQUIRED'))
    });
    const document = documentAt(2);
    state.controller.openProject(document.projectId, 2);
    state.controller.schedule(documentAt(3, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS * 5);
    await state.controller.whenIdle();

    expect(state.sessionExpiries).toBe(1);
    expect(lastState(state.statuses)).toBe('local');
    state.controller.dispose();
  });
});

describe('cloud project autosave — canonical deduplication', () => {
  it('keeps the original debounce deadline for pending derived-only replacements', async () => {
    const { controller, saves, statuses } = harness();
    const document = documentAt(2);
    controller.openProject(document.projectId, 1);
    controller.schedule(document);
    const count = statuses.length;
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS - 1);
    controller.schedule({
      ...document,
      derived: { ...document.derived, updatedAt: 'later' }
    });
    expect(statuses).toHaveLength(count);
    await vi.advanceTimersByTimeAsync(1);
    await controller.whenIdle();
    expect(saves).toEqual([{ expectedVersion: 1, version: 2 }]);
    controller.dispose();
  });

  it('deduplicates queued, in-flight and acknowledged content without replacing a newer edit', async () => {
    const held = gate();
    const started = gate();
    const { controller, saves, statuses } = harness({
      respond: async ({ document }) => {
        if (document.version === 2) {
          started.open();
          await held.wait;
        }
        return {
          projectId: document.projectId,
          version: document.version,
          updatedAt: ''
        };
      }
    });
    const document = documentAt(2);
    const derived = {
      ...document,
      derived: { ...document.derived, updatedAt: 'later' }
    };
    controller.openProject(document.projectId, 1);
    controller.schedule(document);
    const first = controller.flush();
    // The first request is chained but has not started yet. It is unsent,
    // but a derived-only copy of it is no new edit: nothing is debounced.
    const queuedCount = statuses.length;
    controller.schedule(derived);
    expect(statuses).toHaveLength(queuedCount);
    expect(controller.hasPendingChanges).toBe(true);
    await started.wait;
    controller.schedule(derived);
    expect(statuses).toHaveLength(queuedCount);
    expect(controller.hasPendingChanges).toBe(true);
    const newer = documentAt(3, document);
    controller.schedule(newer);
    const count = statuses.length;
    controller.schedule(derived);
    expect(statuses).toHaveLength(count);
    held.open();
    await first;
    await controller.flushPending();
    expect(saves).toEqual([
      { expectedVersion: 1, version: 2 },
      { expectedVersion: 2, version: 3 }
    ]);
    controller.schedule({ ...newer, derived: derived.derived });
    expect(controller.hasPendingChanges).toBe(false);
    await controller.flushPending();
    expect(saves).toHaveLength(2);
    // Same-version metadata edits are still canonical work.
    controller.schedule({ ...newer, name: 'Renamed' });
    await controller.flushPending();
    expect(saves).toHaveLength(3);
    controller.dispose();
  });
});

describe('cloud project autosave — flushing', () => {
  it('rechecks edits when a drain begins with a write already in flight', async () => {
    const held = gate();
    const started = gate();
    const { controller, saves } = harness({
      respond: async (input) => {
        if (input.document.version === 3) {
          started.open();
          await held.wait;
        }
        return {
          projectId: input.document.projectId,
          version: input.document.version,
          updatedAt: '2026-01-01T00:00:00.000Z'
        };
      }
    });
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.schedule(documentAt(3, document));
    const first = controller.flush();
    await started.wait;
    // Taken off the debounce but not acknowledged: still unsent.
    expect(controller.hasPendingChanges).toBe(true);
    const draining = controller.flushPending();
    controller.schedule(documentAt(4, document));
    held.open();
    await Promise.all([first, draining]);

    expect(saves.map((save) => save.version)).toEqual([3, 4]);
    expect(controller.hasPendingChanges).toBe(false);
    controller.dispose();
  });

  it.each(['paused', 'offline', 'conflict'] as const)(
    'rechecks %s eligibility before a queued write starts',
    async (state) => {
      const held = gate();
      const h = harness({
        respond: async (input) => {
          if (input.document.version === 3) await held.wait;
          return {
            projectId: input.document.projectId,
            version: input.document.version,
            updatedAt: '2026-01-01T00:00:00.000Z'
          };
        }
      });
      const document = documentAt(2);
      h.controller.openProject(document.projectId, 2);
      h.controller.schedule(documentAt(3, document));
      const first = h.controller.flush();
      await vi.advanceTimersByTimeAsync(0);
      h.controller.schedule(documentAt(4, document));
      const queued = h.controller.flush();
      if (state === 'paused') h.controller.configure({ enabled: false });
      else if (state === 'offline') h.setConnectivity(false);
      else h.controller.haltForConflict(document.projectId);
      held.open();
      await Promise.all([first, queued]);

      expect(h.saves.map((save) => save.version)).toEqual([3]);
      expect(h.controller.hasPendingChanges).toBe(true);
      expect(lastState(h.statuses)).toBe(state);
      await h.controller.flushPending();
      await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_MAX_WAIT_MS * 2);
      expect(h.saves).toHaveLength(1);
      h.controller.dispose();
    }
  );

  it('preserves a newer edit over an ineligible queued snapshot and resumes with the acknowledged fence', async () => {
    const held = gate();
    const { controller, saves } = harness({
      respond: async (input) => {
        if (input.document.version === 3) await held.wait;
        return {
          projectId: input.document.projectId,
          version: input.document.version,
          updatedAt: '2026-01-01T00:00:00.000Z'
        };
      }
    });
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.schedule(documentAt(3, document));
    const first = controller.flush();
    await vi.advanceTimersByTimeAsync(0);
    controller.schedule(documentAt(4, document));
    const queued = controller.flush();
    controller.configure({ enabled: false });
    controller.schedule(documentAt(5, document));
    held.open();
    await Promise.all([first, queued]);
    expect(saves.map((save) => save.version)).toEqual([3]);
    controller.configure({ enabled: true });
    await vi.advanceTimersByTimeAsync(0);
    await controller.whenIdle();
    expect(saves).toEqual([
      { version: 3, expectedVersion: 2 },
      { version: 5, expectedVersion: 3 }
    ]);
    expect(controller.hasPendingChanges).toBe(false);
    controller.dispose();
  });

  it('reports synced only once a snapshot queued behind the finished write lands', async () => {
    const firstHeld = gate();
    const secondHeld = gate();
    const secondStarted = gate();
    const { controller, saves, statuses } = harness({
      respond: async (input) => {
        if (input.document.version === 3) await firstHeld.wait;
        if (input.document.version === 4) {
          secondStarted.open();
          await secondHeld.wait;
        }
        return {
          projectId: input.document.projectId,
          version: input.document.version,
          updatedAt: '2026-01-01T00:00:00.000Z'
        };
      }
    });
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.schedule(documentAt(3, document));
    const first = controller.flush();
    await vi.advanceTimersByTimeAsync(0);
    controller.schedule(documentAt(4, document));
    const second = controller.flush();
    expect(controller.hasPendingChanges).toBe(true);
    const before = statuses.length;
    firstHeld.open();
    await first;
    await secondStarted.wait;
    // The account holds v3, not the v4 already on its way.
    expect(saves.map((save) => save.version)).toEqual([3]);
    expect(controller.hasPendingChanges).toBe(true);
    expect(statuses.slice(before).map((status) => status.state)).not.toContain(
      'synced'
    );
    secondHeld.open();
    await second;
    expect(saves.map((save) => save.version)).toEqual([3, 4]);
    expect(controller.hasPendingChanges).toBe(false);
    expect(lastState(statuses)).toBe('synced');
    controller.dispose();
  });

  it('does not count a write queued for an earlier opening as unsent', async () => {
    const held = gate();
    const { controller } = harness({
      respond: async (input) => {
        if (input.document.version === 3) await held.wait;
        return {
          projectId: input.document.projectId,
          version: input.document.version,
          updatedAt: '2026-01-01T00:00:00.000Z'
        };
      }
    });
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.schedule(documentAt(3, document));
    const first = controller.flush();
    await vi.advanceTimersByTimeAsync(0);
    controller.schedule(documentAt(4, document));
    const second = controller.flush();
    expect(controller.hasPendingChanges).toBe(true);
    // A new baseline makes both in-flight and queued snapshots stale.
    controller.adoptAccountVersion(document.projectId, 7);
    expect(controller.hasPendingChanges).toBe(false);
    held.open();
    await Promise.all([first, second]);
    expect(controller.hasPendingChanges).toBe(false);
    expect(controller.syncedVersion).toBe(7);
    controller.dispose();
  });

  it('writes immediately on flush rather than waiting out the delay', async () => {
    const { controller, saves } = harness();
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.schedule(documentAt(3, document));

    await controller.flushPending();
    expect(saves).toHaveLength(1);
    controller.dispose();
  });

  it('drains an edit that lands while a write is in flight', async () => {
    const held = gate();
    const { controller, saves } = harness({
      respond: async (input) => {
        if (input.document.version === 3) {
          await held.wait;
        }
        return {
          projectId: input.document.projectId,
          version: input.document.version,
          updatedAt: '2026-01-01T00:00:00.000Z'
        };
      }
    });
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.schedule(documentAt(3, document));

    const flushing = controller.flushPending();
    await vi.advanceTimersByTimeAsync(0);
    controller.schedule(documentAt(4, document));
    held.open();
    await vi.advanceTimersByTimeAsync(0);
    await flushing;

    expect(saves.map((save) => save.version)).toEqual([3, 4]);
    controller.dispose();
  });

  it('asks for keepalive only during a page-teardown drain', async () => {
    // The pagehide flush must survive the page; ordinary saves must not pay
    // the keepalive body-size budget.
    const keepaliveFlags: Array<boolean | undefined> = [];
    const controller = new CloudProjectAutosave({
      connectivity: testConnectivity(true).connectivity,
      api: {
        async saveProjectDocument(input, options) {
          keepaliveFlags.push(options?.keepalive);
          return {
            projectId: input.document.projectId,
            version: input.document.version,
            updatedAt: '2026-01-01T00:00:00.000Z'
          };
        }
      }
    });
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.schedule(documentAt(3, document));
    await controller.flushPending({ keepalive: true });

    controller.schedule(documentAt(4, document));
    await controller.flushPending();

    expect(keepaliveFlags).toEqual([true, false]);
    controller.dispose();
  });

  it('resolves rather than throwing when it cannot reach the account', async () => {
    // Logout and page-hide both call this. A document that cannot be uploaded
    // is not a lost document, and neither caller can be blocked by one.
    const { controller } = harness({ online: false });
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.schedule(documentAt(3, document));
    await expect(controller.flushPending()).resolves.toBeUndefined();
    controller.dispose();
  });

  it('does not write while cloud autosave is switched off', async () => {
    const { controller, saves, statuses } = harness();
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.configure({ enabled: false });

    controller.schedule(documentAt(3, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_MAX_WAIT_MS * 2);
    await controller.whenIdle();

    expect(saves).toHaveLength(0);
    expect(lastState(statuses)).toBe('paused');
    controller.dispose();
  });

  it('does not sneak a write out on a flush while switched off', async () => {
    // "Off" has to mean off. A page-hide drain is still this controller
    // deciding to write, not the user asking it to.
    const { controller, saves } = harness();
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.configure({ enabled: false });
    controller.schedule(documentAt(3, document));

    await controller.flushPending();
    expect(saves).toHaveLength(0);
    controller.dispose();
  });

  it('sends the held edit as soon as autosave is switched back on', async () => {
    const { controller, saves } = harness();
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.configure({ enabled: false });
    controller.schedule(documentAt(3, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    expect(saves).toHaveLength(0);

    controller.configure({ enabled: true });
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();

    expect(saves).toHaveLength(1);
    expect(saves[0]?.version).toBe(3);
    controller.dispose();
  });

  it('takes a new idle delay without losing the queued edit', async () => {
    const { controller, saves } = harness();
    const document = documentAt(2);
    controller.openProject(document.projectId, 2);
    controller.configure({ idleDelayMs: 10_000 });

    controller.schedule(documentAt(3, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS * 2);
    expect(saves).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(10_000);
    await controller.whenIdle();
    expect(saves).toHaveLength(1);
    controller.dispose();
  });

  it('refuses to be used after disposal', () => {
    const { controller } = harness();
    controller.dispose();
    expect(() => controller.schedule(documentAt(3))).toThrow(/disposed/);
  });
});

describe('a divergence the reconciler found rather than the account', () => {
  const conflictedProject = () => documentAt(12);

  it('does not write the local copy while the user is being asked', async () => {
    // The regression. A fenced 409 halts the writer on its own, but a
    // divergence detected while opening the project did not — and the
    // `openProject` effect runs on its own schedule, clearing any halt. The
    // debounced writer then sent the local copy up, so the account version
    // regressed to the losing side before the dialog was answered.
    const { controller, saves, statuses } = harness();
    const document = conflictedProject();

    controller.haltForConflict(document.projectId);
    controller.openProject(document.projectId, 14);
    controller.schedule(document);
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_MAX_WAIT_MS * 4);

    expect(saves).toEqual([]);
    expect(lastState(statuses)).toBe('conflict');
  });

  it('holds the halt across a repeated openProject for the same project', async () => {
    const { controller, saves } = harness();
    const document = conflictedProject();

    controller.openProject(document.projectId, 14);
    controller.haltForConflict(document.projectId);
    controller.schedule(document);
    // The effect re-runs — a re-render is all it takes.
    controller.openProject(document.projectId, 14);
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_MAX_WAIT_MS * 4);

    expect(saves).toEqual([]);
  });

  it('writes again once the conflict is resolved', async () => {
    const { controller, saves } = harness();
    const document = conflictedProject();

    controller.openProject(document.projectId, 14);
    controller.haltForConflict(document.projectId);
    controller.schedule(document);
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_MAX_WAIT_MS * 2);
    expect(saves).toEqual([]);

    // Resolution re-establishes a baseline both copies agree on.
    controller.adoptAccountVersion(document.projectId, 14);
    controller.openProject(document.projectId, 14);
    controller.schedule(documentAt(15, document));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_MAX_WAIT_MS * 2);

    expect(saves).toHaveLength(1);
  });

  it('leaves a different project free to keep syncing', async () => {
    const { controller, saves } = harness();
    const diverged = conflictedProject();
    const other = documentAt(3, createProjectDocument('Other', owner));

    controller.haltForConflict(diverged.projectId);
    controller.openProject(other.projectId, 3);
    controller.schedule(other);
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_MAX_WAIT_MS * 2);

    expect(saves).toHaveLength(1);
  });
});

describe('a halt raised while a write is in flight', () => {
  /** A harness whose writes wait for the test to settle them. */
  function heldHarness() {
    const started = gate();
    let settle: {
      resolve: (response: SaveProjectDocumentResponse) => void;
      reject: (error: unknown) => void;
    } | null = null;
    const respond = vi.fn(
      () =>
        new Promise<SaveProjectDocumentResponse>((resolve, reject) => {
          settle = { resolve, reject };
          started.open();
        })
    );
    const h = harness({ respond });
    return {
      ...h,
      respond,
      started: started.wait,
      succeed(document: ProjectDocument) {
        settle!.resolve({
          projectId: document.projectId,
          version: document.version,
          updatedAt: '2026-01-01T00:00:00.000Z'
        });
      },
      fail(error: unknown) {
        settle!.reject(error);
      }
    };
  }

  it('keeps a repair halt and its failure through a late acknowledgement and a reconnect', async () => {
    const h = heldHarness();
    const base = documentAt(2);
    const edited = documentAt(3, base);
    h.controller.openProject(base.projectId, 2);
    h.controller.schedule(edited);
    const write = h.controller.flush();
    await h.started;
    const refusal = new Error('The account copy cannot be opened here.');
    h.controller.haltForRepair(base.projectId, refusal);
    const sinceHalt = h.statuses.length - 1;
    h.setConnectivity(false);
    h.succeed(edited);
    await write;
    h.setConnectivity(true);
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_MAX_WAIT_MS * 2);

    expect(h.controller.isHalted).toBe(true);
    expect(
      h.statuses.slice(sinceHalt).map((status) => status.state)
    ).not.toContain('synced');
    expect(h.statuses.at(-1)).toMatchObject({
      state: 'repair',
      error: refusal
    });
    // The acknowledgement still moved the fence.
    expect(h.controller.syncedVersion).toBe(3);
    expect(h.respond).toHaveBeenCalledTimes(1);
    expect(h.controller.reannounceHalt()).toBe(true);
    expect(h.statuses.at(-1)).toMatchObject({
      state: 'repair',
      error: refusal
    });
    h.controller.dispose();
  });

  it('keeps a repair halt through a late transient failure instead of reporting offline', async () => {
    const h = heldHarness();
    const base = documentAt(2);
    h.controller.openProject(base.projectId, 2);
    h.controller.schedule(documentAt(3, base));
    const write = h.controller.flush();
    await h.started;
    const refusal = new Error('The account copy cannot be opened here.');
    h.controller.haltForRepair(base.projectId, refusal);
    const sinceHalt = h.statuses.length - 1;
    h.setConnectivity(false);
    h.fail(new TypeError('Failed to fetch'));
    await write;
    h.setConnectivity(true);
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_RETRY_MS * 2);

    expect(h.controller.isHalted).toBe(true);
    expect(h.statuses.at(-1)).toMatchObject({
      state: 'repair',
      error: refusal
    });
    expect(
      h.statuses.slice(sinceHalt).map((status) => status.state)
    ).not.toContain('offline');
    // The edit stays queued for the explicit retry, and is not retried.
    expect(h.controller.hasPendingChanges).toBe(true);
    expect(h.respond).toHaveBeenCalledTimes(1);
    h.controller.dispose();
  });

  it('keeps a reconciler conflict when a late size refusal arrives, so a smaller edit does not lift it', async () => {
    const h = heldHarness();
    const base = documentAt(2);
    h.controller.openProject(base.projectId, 2);
    h.controller.schedule(documentAt(3, base));
    const write = h.controller.flush();
    await h.started;
    h.controller.haltForConflict(base.projectId);
    h.fail(
      new ApiError(413, 'Too large.', 'DOCUMENT_TOO_LARGE', {
        limitBytes: MAX_CLOUD_PROJECT_DOCUMENT_BYTES
      })
    );
    await write;
    expect(lastState(h.statuses)).toBe('conflict');

    h.controller.schedule(documentAt(4, base));
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_MAX_WAIT_MS * 2);

    expect(h.controller.isHalted).toBe(true);
    expect(lastState(h.statuses)).toBe('conflict');
    expect(h.respond).toHaveBeenCalledTimes(1);
    h.controller.dispose();
  });

  it('keeps a migration halt when a late transient failure leaves the edit queued', async () => {
    const h = heldHarness();
    const base = documentAt(2);
    h.controller.openProject(base.projectId, 2);
    h.controller.schedule(documentAt(3, base));
    const write = h.controller.flush();
    await h.started;
    h.controller.haltForMigration(base.projectId);
    h.fail(new TypeError('Failed to fetch'));
    await write;

    expect(h.statuses.at(-1)).toMatchObject({
      state: 'refused',
      error: { code: PROJECT_MIGRATING_CODE }
    });
    expect(h.controller.hasPendingChanges).toBe(true);
    h.controller.resumeAfterMigration(base.projectId);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.respond).toHaveBeenCalledTimes(2);
    h.controller.dispose();
  });

  it('reports synced after a late acknowledgement when a migration halt holds nothing back', async () => {
    const h = heldHarness();
    const base = documentAt(2);
    const edited = documentAt(3, base);
    h.controller.openProject(base.projectId, 2);
    h.controller.schedule(edited);
    const write = h.controller.flush();
    await h.started;
    // Nothing is pending, so the halt is not announced (as `haltForMigration`
    // decides), and the acknowledged write leaves nothing held back.
    h.controller.haltForMigration(base.projectId);
    h.succeed(edited);
    await write;

    expect(lastState(h.statuses)).toBe('synced');
    expect(h.controller.isHalted).toBe(true);
    expect(h.controller.reannounceHaltAfterSave()).toBe(false);
    expect(h.controller.reannounceHalt()).toBe(true);
    expect(h.statuses.at(-1)).toMatchObject({
      state: 'refused',
      error: { code: PROJECT_MIGRATING_CODE }
    });
    h.controller.dispose();
  });

  it('announces the halt with its failure to a write queued behind the acknowledged one', async () => {
    const h = heldHarness();
    const base = documentAt(2);
    const edited = documentAt(3, base);
    h.controller.openProject(base.projectId, 2);
    h.controller.schedule(edited);
    const first = h.controller.flush();
    await h.started;
    h.controller.schedule(documentAt(4, base));
    const queued = h.controller.flush();
    const refusal = new Error('The account copy cannot be opened here.');
    h.controller.haltForRepair(base.projectId, refusal);
    const sinceHalt = h.statuses.length - 1;
    h.succeed(edited);
    await Promise.all([first, queued]);

    expect(h.respond).toHaveBeenCalledTimes(1);
    expect(
      h.statuses.slice(sinceHalt).map((status) => status.state)
    ).not.toContain('synced');
    expect(h.statuses.at(-1)).toMatchObject({
      state: 'repair',
      error: refusal
    });
    expect(h.controller.hasPendingChanges).toBe(true);
    h.controller.dispose();
  });

  it('keeps a repair halt raised during an explicit checkpoint', async () => {
    const { controller, statuses } = harness();
    const base = documentAt(2);
    controller.openProject(base.projectId, 2);
    const started = gate();
    const held = gate();
    const refusal = new Error('The account copy cannot be opened here.');
    const checkpoint = controller.saveCheckpoint(
      base.projectId,
      () => documentAt(3, base),
      async ({ document }) => {
        started.open();
        await held.wait;
        return document;
      }
    );
    await started.wait;
    controller.haltForRepair(base.projectId, refusal);
    const sinceHalt = statuses.length - 1;
    held.open();
    await expect(checkpoint).resolves.toMatchObject({ version: 3 });

    // The workspace checks again after writing the checkpoint echo locally.
    expect(controller.reannounceHaltAfterSave()).toBe(true);
    expect(controller.isHalted).toBe(true);
    expect(
      statuses.slice(sinceHalt).map((status) => status.state)
    ).not.toContain('synced');
    expect(statuses.at(-1)).toMatchObject({ state: 'repair', error: refusal });
    controller.dispose();
  });
});
/**
 * ADR-024 Phase 4, slice 4-5: autosave of an end-to-end encrypted project
 * goes through the encrypted store (`encryptedProjectStore.ts`), against
 * the real Worker routes over SQLite. Its refusals read like the plaintext
 * route's, so the controller needs no second code path.
 */
describe('cloud project autosave — the encrypted transport', () => {
  let account: Account;

  beforeAll(async () => {
    account = await makeAccount(E2EE_OWNER, ['laptop', 'desktop'], ['tablet']);
  });

  function encryptedHarness(d: EncryptedDevice) {
    const statuses: CloudProjectAutosaveStatus[] = [];
    const conflicts: { projectId: string; accountVersion: number }[] = [];
    const synced: number[] = [];
    const controller = new CloudProjectAutosave({
      connectivity: testConnectivity().connectivity,
      idleDelayMs: PROJECT_AUTOSAVE_IDLE_MS,
      maxWaitMs: PROJECT_AUTOSAVE_MAX_WAIT_MS,
      retryDelayMs: 1_000,
      now: () => Date.now(),
      api: d.store,
      onStatus: (status) => statuses.push(status),
      onConflict: ({ projectId, accountVersion }) =>
        conflicts.push({ projectId, accountVersion }),
      onSynced: ({ version }) => synced.push(version)
    });
    return { controller, statuses, conflicts, synced };
  }

  async function settle(controller: CloudProjectAutosave) {
    await vi.advanceTimersByTimeAsync(PROJECT_AUTOSAVE_IDLE_MS);
    await controller.whenIdle();
  }

  it('writes signed ciphertext versions fenced on the acknowledged one', async () => {
    const srv = newEncryptedServer([account]);
    const laptop = encryptedDevice(srv, account, 'laptop');
    const { document } = await createEncrypted(laptop, 'Bracket');
    const { controller, statuses, synced } = encryptedHarness(laptop);
    controller.openProject(document.projectId, document.version);
    const next = {
      ...document,
      name: 'Autosaved',
      version: document.version + 1
    };
    controller.schedule(next);
    await settle(controller);
    expect(lastState(statuses)).toBe('synced');
    expect(synced).toEqual([next.version]);
    controller.schedule({ ...next, version: next.version + 1 });
    await settle(controller);
    expect(synced).toEqual([next.version, next.version + 1]);
    const stored = srv.db
      .prepare(
        'SELECT document_version, key_epoch FROM e2ee_project_versions WHERE project_id = ? ORDER BY document_version'
      )
      .all(document.projectId);
    expect(stored).toEqual([
      { document_version: document.version, key_epoch: 0 },
      { document_version: next.version, key_epoch: 0 },
      { document_version: next.version + 1, key_epoch: 0 }
    ]);
    expect(JSON.stringify(stored)).not.toContain('Autosaved');
    await expect(
      encryptedDevice(srv, account, 'desktop').store.loadProject(
        document.projectId
      )
    ).resolves.toMatchObject({ name: 'Autosaved', version: next.version + 1 });
    controller.dispose();
  });

  it('stops on a newer head another device wrote and reports its version', async () => {
    const srv = newEncryptedServer([account]);
    const laptop = encryptedDevice(srv, account, 'laptop');
    const { document } = await createEncrypted(laptop, 'Bracket');
    const desktop = encryptedDevice(srv, account, 'desktop');
    const theirs = await desktop.store.loadProject(document.projectId);
    await desktop.store.saveProjectDocument({
      projectId: document.projectId,
      expectedVersion: theirs.version,
      document: { ...theirs, version: theirs.version + 5 }
    });
    const { controller, statuses, conflicts } = encryptedHarness(laptop);
    controller.openProject(document.projectId, document.version);
    controller.schedule({ ...document, version: document.version + 1 });
    await settle(controller);
    expect(lastState(statuses)).toBe('conflict');
    expect(conflicts).toEqual([
      { projectId: document.projectId, accountVersion: theirs.version + 5 }
    ]);
    controller.dispose();
  });

  it('halts for repair when the account rolls back the head it builds on', async () => {
    const srv = newEncryptedServer([account]);
    const laptop = encryptedDevice(srv, account, 'laptop');
    const { document } = await createEncrypted(laptop, 'Bracket');
    const projectId = document.projectId;
    const v1 = srv.db
      .prepare('SELECT * FROM e2ee_project_versions WHERE project_id = ?')
      .all(projectId) as Record<string, string | number | null>[];
    await laptop.store.saveProjectDocument({
      projectId,
      expectedVersion: document.version,
      document: { ...document, version: document.version + 1 }
    });
    // The account forgets version 2 and serves version 1 again.
    srv.db.exec('DROP TRIGGER e2ee_project_version_immutable');
    srv.db
      .prepare('DELETE FROM e2ee_project_versions WHERE project_id = ?')
      .run(projectId);
    const columns = Object.keys(v1[0]!);
    srv.db
      .prepare(
        `INSERT INTO e2ee_project_versions (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
      )
      .run(...Object.values(v1[0]!));
    srv.db
      .prepare('UPDATE projects SET document_version = ? WHERE id = ?')
      .run(document.version, projectId);
    // A reloaded page, its pin at version 2, is told the account holds 1.
    const page = encryptedReload(srv, laptop);
    const { controller, statuses } = encryptedHarness(page);
    controller.openProject(projectId, document.version);
    controller.schedule({ ...document, version: document.version + 2 });
    await settle(controller);
    expect(lastState(statuses)).toBe('repair');
    expect(controller.hasPendingChanges).toBe(true);
    expect(
      srv.db
        .prepare(
          'SELECT COUNT(*) AS n FROM e2ee_project_versions WHERE project_id = ?'
        )
        .get(projectId)
    ).toEqual({ n: 1 });
    controller.dispose();
  });

  it('refuses an edit the encrypted format cannot hold yet, and a read-only device', async () => {
    const srv = newEncryptedServer([account]);
    const laptop = encryptedDevice(srv, account, 'laptop');
    const { document } = await createEncrypted(laptop, 'Bracket');
    const imported = {
      ...document,
      version: document.version + 1,
      nodes: {
        ...document.nodes,
        imported: { kind: 'feature', featureKind: 'imported-mesh' }
      }
    } as unknown as ProjectDocument;
    const first = encryptedHarness(laptop);
    first.controller.openProject(document.projectId, document.version);
    first.controller.schedule(imported);
    await settle(first.controller);
    expect(lastState(first.statuses)).toBe('refused');
    expect(first.statuses.at(-1)?.error).toBeInstanceOf(
      UnstorableDocumentError
    );
    first.controller.dispose();

    const tablet = encryptedDevice(srv, account, null);
    const second = encryptedHarness(tablet);
    second.controller.openProject(document.projectId, document.version);
    second.controller.schedule({ ...document, version: document.version + 1 });
    await settle(second.controller);
    expect(lastState(second.statuses)).toBe('refused');
    expect(second.statuses.at(-1)?.error).toMatchObject({
      code: 'E2EE_READ_ONLY_DEVICE'
    });
    second.controller.dispose();
  });
});

describe('retryWhileStorageCleanupPending', () => {
  const pending = () =>
    new ApiError(
      503,
      'Freeing space from earlier saves. Try again in a moment.',
      'PROJECT_STORAGE_CLEANUP_PENDING'
    );

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('retries only the write while space is being freed, then answers', async () => {
    const write = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(pending())
      .mockRejectedValueOnce(pending())
      .mockResolvedValue('saved');
    const result = retryWhileStorageCleanupPending(write, () => true);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(result).resolves.toBe('saved');
    expect(write).toHaveBeenCalledTimes(3);
  });

  it('retries an encrypted write held back while failed writes are cleaned up (STORAGE_CLEANUP_BUSY) the same way', async () => {
    const write = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(
        new ApiError(
          503,
          'Earlier failed saves of this project are still being cleaned up. Try again later.',
          'STORAGE_CLEANUP_BUSY'
        )
      )
      .mockResolvedValue('saved');
    const result = retryWhileStorageCleanupPending(write, () => true);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(result).resolves.toBe('saved');
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('stops without writing again once the save no longer applies', async () => {
    const write = vi.fn<() => Promise<string>>().mockRejectedValue(pending());
    let wanted = true;
    const result = retryWhileStorageCleanupPending(write, () => wanted);
    await vi.advanceTimersByTimeAsync(0);
    wanted = false;
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(result).resolves.toBeNull();
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('gives up after its attempts, and does not retry other failures', async () => {
    const stuck = vi.fn<() => Promise<string>>().mockRejectedValue(pending());
    const outcome = expect(
      retryWhileStorageCleanupPending(stuck, () => true)
    ).rejects.toMatchObject({ code: 'PROJECT_STORAGE_CLEANUP_PENDING' });
    await vi.advanceTimersByTimeAsync(60_000);
    await outcome;
    expect(stuck).toHaveBeenCalledTimes(8);

    const refused = vi
      .fn<() => Promise<string>>()
      .mockRejectedValue(
        new ApiError(
          413,
          'Account storage limit reached.',
          'PROJECT_STORAGE_QUOTA'
        )
      );
    await expect(
      retryWhileStorageCleanupPending(refused, () => true)
    ).rejects.toMatchObject({ code: 'PROJECT_STORAGE_QUOTA' });
    expect(refused).toHaveBeenCalledTimes(1);
  });
});
