import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { createProjectDocument } from '@openzcad/document-core';
import type { PersistedHistorySession } from '@openzcad/kernel-adapter/exact';
import { toProjectId, toUserId, type ProjectDocument } from '@openzcad/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  KERNEL_SESSION_DATABASE_NAME,
  KERNEL_SESSION_RETIRED_HOLD_MS,
  MAX_KERNEL_SESSION_BYTES,
  MAX_KERNEL_SESSION_MARKERS,
  MAX_KERNEL_SESSION_TOTAL_BYTES,
  MAX_KERNEL_SESSIONS,
  deleteKernelSession,
  kernelSessionIdentity,
  listKernelSessionRows,
  listKernelSessions,
  loadKernelSession,
  noteKernelSessionRestoreFailure,
  rejectKernelSession,
  retireKernelSession,
  saveKernelSession,
  touchKernelSession
} from './kernelSessionStore';
import {
  deleteLocalProject,
  saveLocalProject,
  visitLocalProjectData
} from './localProjectStore';
import {
  KernelSessionPersistence,
  type KernelSessionPersistenceDeps
} from '../worker/kernelSessionPersistence';

const IDENTITY = kernelSessionIdentity({
  workerPath: '/assets/geometryWorker-abcdefghijklmnopqrstu.js',
  remusVersion: '2026.1.134',
  remusCommit: 'remus-commit',
  kernelBuildId: 'remus-wasm 2026.1.0 / snapshot format 1'
})!;

/** Opaque to the store: it only keeps what it is given. */
function session(projectId: string, marker = 7): PersistedHistorySession {
  return {
    projectId,
    kernelBytes: new Uint8Array([1, 2, 3, marker]),
    build: { shapes: new Map([['body', { solids: [marker] }]]) }
  } as unknown as PersistedHistorySession;
}

async function save(
  projectId: string,
  bytes = 1024,
  now = 1,
  contentKey = 'content-a'
) {
  return saveKernelSession(
    {
      projectId,
      contentKey,
      identity: IDENTITY,
      bytes,
      session: session(projectId)
    },
    now
  );
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

describe('kernelSessionIdentity', () => {
  it('invalidates a changed worker even when Remus is unchanged', () => {
    const parts = {
      remusVersion: '2026.1.134',
      remusCommit: 'remus-commit',
      kernelBuildId: 'remus-wasm 2026.1.0 / snapshot format 1'
    };
    expect(
      kernelSessionIdentity({
        ...parts,
        workerPath: '/assets/geometryWorker-abcdefghijklmnopqrstV.js'
      })
    ).not.toEqual(IDENTITY);
    expect(
      kernelSessionIdentity({
        ...parts,
        workerPath: '/desktop/assets/geometryWorker-abcdefghijklmnopqrstu.js'
      })
    ).toEqual(IDENTITY);
  });

  it('names every part of the build, or nothing', () => {
    expect(IDENTITY).toContain('2026.1.134');
    for (const missing of [
      { workerPath: undefined },
      { workerPath: '/src/geometryWorker.ts' },
      { workerPath: '/assets/geometryWorker.js' },
      { remusVersion: 'unknown' },
      { remusCommit: '' },
      { kernelBuildId: null }
    ])
      expect(
        kernelSessionIdentity({
          workerPath: '/assets/geometryWorker-abcdefghijklmnopqrstu.js',
          remusVersion: 'b',
          remusCommit: 'c',
          kernelBuildId: 'd',
          ...missing
        })
      ).toBeNull();
  });
});

describe('kernel session store', () => {
  it('returns a session only for its exact content and build', async () => {
    expect(await save('proj-a')).toBe(true);
    const loaded = await loadKernelSession('proj-a', 'content-a', IDENTITY);
    expect(loaded).toEqual(session('proj-a'));
    expect(loaded?.kernelBytes).toBeInstanceOf(Uint8Array);
    expect(await loadKernelSession('proj-a', 'content-b', IDENTITY)).toBeNull();
    expect(
      await loadKernelSession('proj-a', 'content-a', `${IDENTITY}+next`)
    ).toBeNull();
    expect(await loadKernelSession('proj-b', 'content-a', IDENTITY)).toBeNull();
  });

  it('keeps one session per project, replacing the older content', async () => {
    await save('proj-a', 1024, 1, 'content-a');
    await save('proj-a', 2048, 2, 'content-b');
    expect(await listKernelSessions()).toEqual([
      expect.objectContaining({
        projectId: 'proj-a',
        contentKey: 'content-b',
        bytes: 2048
      })
    ]);
    expect(await loadKernelSession('proj-a', 'content-a', IDENTITY)).toBeNull();
  });

  it('refuses a session over its own bound', async () => {
    await save('proj-a');
    expect(
      await save('proj-a', MAX_KERNEL_SESSION_BYTES + 1, 2, 'content-b')
    ).toBe(false);
    // The older content is gone too: it no longer describes the project.
    expect(await listKernelSessions()).toEqual([]);
  });

  it('keeps the session of the same content when its capture is too large', async () => {
    await save('proj-a');
    // A replay after a failed restore captures the same content and build
    // from a kernel too large to store: the stored session still holds.
    expect(await save('proj-a', MAX_KERNEL_SESSION_BYTES + 1, 2)).toBe(false);
    expect(
      await loadKernelSession('proj-a', 'content-a', IDENTITY)
    ).not.toBeNull();
  });

  it('evicts the least recently used sessions over the count bound', async () => {
    for (let index = 0; index < MAX_KERNEL_SESSIONS; index += 1)
      await save(`proj-${index}`, 1024, 10 + index);
    // Used most recently, so it outlives a newer write.
    await touchKernelSession('proj-0', 'content-a', IDENTITY, 100);
    await save('proj-new', 1024, 200);
    const kept = (await listKernelSessions()).map((row) => row.projectId);
    expect(kept).toHaveLength(MAX_KERNEL_SESSIONS);
    expect(kept).toContain('proj-0');
    expect(kept).toContain('proj-new');
    expect(kept).not.toContain('proj-1');
    expect(await loadKernelSession('proj-1', 'content-a', IDENTITY)).toBeNull();
  });

  it('evicts the least recently used sessions over the byte bound', async () => {
    // Three fit under the total, four do not; each fits its own bound.
    const third = Math.floor(MAX_KERNEL_SESSION_TOTAL_BYTES / 3.5);
    expect(third).toBeLessThanOrEqual(MAX_KERNEL_SESSION_BYTES);
    await save('proj-a', third, 1);
    await save('proj-b', third, 2);
    await save('proj-c', third, 3);
    await save('proj-d', third, 4);
    const rows = await listKernelSessions();
    expect(rows.map((row) => row.projectId).sort()).toEqual([
      'proj-b',
      'proj-c',
      'proj-d'
    ]);
    expect(rows.reduce((total, row) => total + row.bytes, 0)).toBeLessThan(
      MAX_KERNEL_SESSION_TOTAL_BYTES
    );
  });

  it('forgets a session on request', async () => {
    await save('proj-a');
    await deleteKernelSession('proj-a');
    expect(await listKernelSessions()).toEqual([]);
  });

  it('is deleted with its project', async () => {
    const document = {
      ...createProjectDocument('Bracket', toUserId('user-1')),
      projectId: toProjectId('proj-a')
    };
    await saveLocalProject(document);
    await save('proj-a');
    await save('proj-b');
    await deleteLocalProject('proj-a');
    await vi.waitFor(async () =>
      expect((await listKernelSessions()).map((row) => row.projectId)).toEqual([
        'proj-b'
      ])
    );
  });

  it('refuses a capture that lands after its project was deleted', async () => {
    const document = {
      ...createProjectDocument('Bracket', toUserId('user-1')),
      projectId: toProjectId('proj-a')
    };
    await saveLocalProject(document);
    await save('proj-a', 1024, Date.now());
    // Edit, trash and empty the trash within the capture's idle wait and
    // throttle: the capture already running writes after the deletion.
    const capture = vi.fn(() => save('proj-a', 1024, Date.now(), 'content-b'));
    await deleteLocalProject('proj-a');
    await vi.waitFor(async () =>
      expect(
        (await listKernelSessionRows()).find(
          (row) => row.projectId === 'proj-a'
        )?.marker
      ).toBe('retired')
    );
    expect(await capture()).toBe(false);
    expect(await listKernelSessions()).toEqual([]);
    expect(await loadKernelSession('proj-a', 'content-b', IDENTITY)).toBeNull();
  });

  it('orders a racing capture and the deletion either way', async () => {
    // Started together: whichever transaction runs second sees the first.
    const [saved] = await Promise.all([
      save('proj-a', 1024, 5),
      retireKernelSession('proj-a', 5)
    ]);
    expect(saved).toBe(true);
    expect(await listKernelSessions()).toEqual([]);
    const [, late] = await Promise.all([
      retireKernelSession('proj-b', 5),
      save('proj-b', 1024, 6)
    ]);
    expect(late).toBe(false);
    expect(await listKernelSessions()).toEqual([]);
  });

  it('stores again once a deleted project id has been away long enough', async () => {
    await retireKernelSession('proj-a', 1_000);
    expect(
      await save('proj-a', 1024, 1_000 + KERNEL_SESSION_RETIRED_HOLD_MS - 1)
    ).toBe(false);
    expect(
      await save('proj-a', 1024, 1_000 + KERNEL_SESSION_RETIRED_HOLD_MS)
    ).toBe(true);
    expect(
      await loadKernelSession('proj-a', 'content-a', IDENTITY)
    ).not.toBeNull();
  });

  it('never stores a rejected content and build again', async () => {
    await save('proj-a', 1024, 1, 'content-a');
    await rejectKernelSession('proj-a', 'content-a', IDENTITY, 2);
    expect(await loadKernelSession('proj-a', 'content-a', IDENTITY)).toBeNull();
    expect(await listKernelSessions()).toEqual([]);
    // The same state would be rejected on every reopen.
    expect(await save('proj-a', 1024, 3, 'content-a')).toBe(false);
    expect(
      await saveKernelSession(
        {
          projectId: 'proj-a',
          contentKey: 'content-a',
          identity: `${IDENTITY}+next`,
          bytes: 1024,
          session: session('proj-a')
        },
        4
      )
    ).toBe(true);
    await rejectKernelSession('proj-a', 'content-a', IDENTITY, 5);
    // An edit is other content: it is stored, replacing the marker.
    expect(await save('proj-a', 1024, 6, 'content-b')).toBe(true);
    expect(await save('proj-a', 1024, 7, 'content-a')).toBe(true);
    // A rejection never shortens a deleted project's hold.
    await retireKernelSession('proj-b', 8);
    await rejectKernelSession('proj-b', 'content-a', IDENTITY, 9);
    expect(await save('proj-b', 1024, 10, 'content-c')).toBe(false);
  });

  /** A failed restore of `proj-a`'s session of `contentKey`. */
  function fail(contentKey = 'content-a', now = 50) {
    return noteKernelSessionRestoreFailure('proj-a', contentKey, IDENTITY, now);
  }

  async function rowA() {
    return (await listKernelSessionRows()).find(
      (row) => row.projectId === 'proj-a'
    );
  }

  it('rejects a content and build at its second failed restore', async () => {
    await save('proj-a', 1024, 1);
    expect(await fail()).toBe('retry');
    expect(await rowA()).toMatchObject({ failedRestores: 1 });
    // Still offered: the first failure may have been transient.
    expect(
      await loadKernelSession('proj-a', 'content-a', IDENTITY)
    ).not.toBeNull();
    // The replay's capture of the same content and build keeps the count.
    expect(await save('proj-a', 1024, 2)).toBe(true);
    expect(await rowA()).toMatchObject({ failedRestores: 1 });
    expect(await fail()).toBe('rejected');
    expect(await rowA()).toMatchObject({
      marker: 'rejected',
      contentKey: 'content-a'
    });
    expect(await loadKernelSession('proj-a', 'content-a', IDENTITY)).toBeNull();
    // Any later capture of it, in flight or not, is refused.
    expect(await save('proj-a', 1024, 3)).toBe(false);
  });

  it('counts the failures of a content and build whichever tab saved it', async () => {
    // Two tabs open the same session and both fail it: the second failure
    // rejects it, though one tab's replacement landed in between.
    await save('proj-a', 1024, 1);
    expect(await fail()).toBe('retry');
    expect(await save('proj-a', 1024, 2)).toBe(true);
    expect(await fail()).toBe('rejected');
    // The other tab's replacement is refused.
    expect(await save('proj-a', 1024, 3)).toBe(false);

    // Or one tab's replacement is overwritten by an ordinary save of the
    // same content (a sync queued behind the other tab): the count stays,
    // and the next failure still rejects.
    await deleteKernelSession('proj-a');
    await save('proj-a', 1024, 4);
    expect(await fail()).toBe('retry');
    expect(await save('proj-a', 1024, 5)).toBe(true);
    expect(await save('proj-a', 1024, 6)).toBe(true);
    expect(await fail()).toBe('rejected');
  });

  it('clears the count when a restore succeeds between failures', async () => {
    await save('proj-a', 1024, 1);
    expect(await fail()).toBe('retry');
    await touchKernelSession('proj-a', 'content-a', IDENTITY, 2);
    const row = await rowA();
    expect(row && 'failedRestores' in row).toBe(false);
    expect(row?.usedAt).toBe(2);
    expect(await fail()).toBe('retry');
    expect(
      await loadKernelSession('proj-a', 'content-a', IDENTITY)
    ).not.toBeNull();
  });

  it('starts the count again for other content or another build', async () => {
    await save('proj-a', 1024, 1);
    expect(await fail()).toBe('retry');
    // An edit stored meanwhile: other content starts with no failures.
    await save('proj-a', 1024, 2, 'content-b');
    expect(await rowA()).not.toHaveProperty('failedRestores');
    await save('proj-a', 1024, 3);
    expect(await rowA()).not.toHaveProperty('failedRestores');
    expect(await fail()).toBe('retry');
    await saveKernelSession(
      {
        projectId: 'proj-a',
        contentKey: 'content-a',
        identity: `${IDENTITY}+next`,
        bytes: 1024,
        session: session('proj-a')
      },
      4
    );
    expect(await rowA()).not.toHaveProperty('failedRestores');
  });

  it('leaves another tab’s row alone on a failure or restore of other content', async () => {
    await save('proj-a', 1024, 1, 'content-a');
    // Another tab saved revision Y while this one failed, or restored, X.
    await save('proj-a', 1024, 2, 'content-b');
    const before = await rowA();
    expect(await fail('content-a', 3)).toBe('retry');
    expect(await fail('content-a', 4)).toBe('retry');
    await touchKernelSession('proj-a', 'content-a', IDENTITY, 5);
    expect(await rowA()).toEqual(before);
    expect(
      await loadKernelSession('proj-a', 'content-b', IDENTITY)
    ).not.toBeNull();
    // Nothing to count on a marker, or without a row.
    await rejectKernelSession('proj-a', 'content-b', IDENTITY, 6);
    expect(await fail('content-b', 7)).toBe('retry');
    expect(await rowA()).toMatchObject({ marker: 'rejected', savedAt: 6 });
    expect(
      await noteKernelSessionRestoreFailure('proj-z', 'content-a', IDENTITY)
    ).toBe('retry');
    expect(
      (await listKernelSessionRows()).some((row) => row.projectId === 'proj-z')
    ).toBe(false);
  });

  it('counts from none on a row stored before failures were counted', async () => {
    await save('proj-a', 1024, 1);
    // A row an earlier build wrote has no count: none failed yet.
    expect(await rowA()).not.toHaveProperty('failedRestores');
    expect(await fail()).toBe('retry');
    expect(await fail()).toBe('rejected');
  });

  it('keeps markers out of the session bounds, and bounds them too', async () => {
    for (let index = 0; index < MAX_KERNEL_SESSIONS; index += 1)
      await save(`proj-${index}`, 1024, 10 + index);
    for (let index = 0; index < MAX_KERNEL_SESSION_MARKERS + 3; index += 1)
      await retireKernelSession(`gone-${index}`, 100 + index);
    await rejectKernelSession('proj-rejected', 'content-a', IDENTITY, 500);
    expect(await listKernelSessions()).toHaveLength(MAX_KERNEL_SESSIONS);
    const markers = (await listKernelSessionRows()).filter((row) => row.marker);
    expect(markers).toHaveLength(MAX_KERNEL_SESSION_MARKERS);
    expect(markers.map((row) => row.projectId)).toContain('proj-rejected');
    expect(markers.map((row) => row.projectId)).not.toContain('gone-0');
    await save('proj-new', 1024, 600);
    expect(await listKernelSessions()).toHaveLength(MAX_KERNEL_SESSIONS);
    expect(
      (await listKernelSessionRows()).filter((row) => row.marker)
    ).toHaveLength(MAX_KERNEL_SESSION_MARKERS);
  });

  it('never reaches project data readers (backups, downloads, sync)', async () => {
    await saveLocalProject({
      ...createProjectDocument('Bracket', toUserId('user-1')),
      projectId: toProjectId('proj-a')
    });
    await save('proj-a');
    const visited: { store: string; value: unknown }[] = [];
    // Every store of the project database: what the device snapshot of a
    // data download, backups and the sync paths read from.
    await visitLocalProjectData((store, _key, value) =>
      visited.push({ store, value })
    );
    expect(visited.length).toBeGreaterThan(0);
    expect(
      visited.some(({ value }) =>
        JSON.stringify(value, (_key, entry: unknown) =>
          entry instanceof Map ? [...entry] : entry
        ).includes('kernelBytes')
      )
    ).toBe(false);
    const names = (await indexedDB.databases()).map(
      (database) => database.name
    );
    expect(names).toContain(KERNEL_SESSION_DATABASE_NAME);
    expect(KERNEL_SESSION_DATABASE_NAME).not.toBe('openzcad-v2');
  });
});

/**
 * The worker's persistence over the real store, one instance per tab: the
 * offer, outcome and capture each tab's worker makes, in the orders tabs
 * interleave them. A capture's idle wait passes at once; nothing else is
 * faked.
 */
describe('kernel sessions across tabs', () => {
  const document = (): ProjectDocument => ({
    ...createProjectDocument('Bracket', toUserId('user-1')),
    projectId: toProjectId('proj-a')
  });

  function tab(marker = 7) {
    // An offer's read keeps its real budget; every other wait is idle time.
    let idle = true;
    const deps: KernelSessionPersistenceDeps = {
      identity: () => IDENTITY,
      load: loadKernelSession,
      save: vi.fn(saveKernelSession),
      noteRestoreFailure: vi.fn(noteKernelSessionRestoreFailure),
      touch: vi.fn(touchKernelSession),
      isSession: (value): value is PersistedHistorySession => !!value,
      estimateBytes: () => 1024,
      workSerial: () => 0,
      readBarrier: async () => undefined,
      yieldControl: () => () => undefined,
      now: () => Date.now(),
      setTimer: (callback, ms) => setTimeout(callback, idle ? 0 : ms),
      clearTimer: (timer) =>
        clearTimeout(timer as ReturnType<typeof setTimeout>)
    };
    const adapter = {
      hasHistoryFor: () => false,
      captureHistorySession: vi.fn(async (_document: ProjectDocument) =>
        session('proj-a', marker)
      )
    };
    const persistence = new KernelSessionPersistence(deps);
    return {
      adapter,
      offer: async (contentKey = 'content-a') => {
        idle = false;
        try {
          return await persistence.offer(adapter, document(), contentKey);
        } finally {
          idle = true;
        }
      },
      outcome: (
        outcome: 'restored' | 'rejected' | undefined,
        contentKey = 'content-a'
      ) => persistence.noteOutcome('proj-a', contentKey, outcome),
      /** A live result of `contentKey`, captured once idle and saved. */
      capture: async (contentKey = 'content-a', close = false) => {
        const save = vi.mocked(deps.save);
        const calls = save.mock.calls.length;
        persistence.schedule(adapter, document(), contentKey);
        if (close) persistence.close('proj-a', contentKey);
        await vi.waitFor(() => expect(save.mock.calls.length).toBe(calls + 1));
        return save.mock.results.at(-1)!.value as Promise<boolean>;
      },
      /** The store's verdict on this tab's last failed restore. */
      failure: async () => {
        const note = vi.mocked(deps.noteRestoreFailure);
        await vi.waitFor(() => expect(note).toHaveBeenCalled());
        return note.mock.results.at(-1)!.value as Promise<'rejected' | 'retry'>;
      },
      /** This tab's last touch of a restored session, once written. */
      touched: async () => {
        const touch = vi.mocked(deps.touch);
        await vi.waitFor(() => expect(touch).toHaveBeenCalled());
        await touch.mock.results.at(-1)!.value;
      },
      schedule: (contentKey = 'content-a') =>
        persistence.schedule(adapter, document(), contentKey)
    };
  }

  async function row() {
    return (await listKernelSessionRows()).find(
      (entry) => entry.projectId === 'proj-a'
    );
  }

  it('does not replace a new owner’s session when an older close finally writes', async () => {
    await save('proj-a', 1024, 1, 'previous');
    const closing = {
      projectId: 'proj-a',
      contentKey: 'closing',
      identity: IDENTITY,
      bytes: 1024,
      session: session('proj-a', 8),
      expectedWriteId: (await row())!.writeId!
    };
    expect(await saveKernelSession(closing, 2)).toBe(true);
    await save('proj-a', 1024, 3, 'new-owner');
    for (const expectedWriteId of [null, closing.expectedWriteId]) {
      expect(await saveKernelSession({ ...closing, expectedWriteId }, 4)).toBe(
        false
      );
    }
    expect(await loadKernelSession('proj-a', 'new-owner', IDENTITY)).toEqual(
      session('proj-a')
    );
  });

  it('protects a new owner returning to the same content in the same millisecond', async () => {
    await save('proj-a', 1024, 1);
    const old = tab(8);
    await old.offer();
    await save('proj-a', 1024, 1, 'content-b');
    await save('proj-a', 1024, 1);
    expect(await old.capture('content-b', true)).toBe(false);
    expect(await loadKernelSession('proj-a', 'content-a', IDENTITY)).toEqual(
      session('proj-a')
    );
  });

  it.each([false, true])(
    'replaces a session that failed once; the replacement restores (close %s)',
    async (close) => {
      await save('proj-a', 1024, 1);
      const a = tab(8);
      expect(await a.offer()).toEqual(session('proj-a'));
      a.outcome('rejected');
      expect(await a.failure()).toBe('retry');
      expect(await row()).toMatchObject({ failedRestores: 1 });
      // The replay's capture is written over the stored content.
      expect(await a.capture('content-a', close)).toBe(true);
      expect(await loadKernelSession('proj-a', 'content-a', IDENTITY)).toEqual(
        session('proj-a', 8)
      );
      // The next reopen restores it, which clears the count.
      const b = tab();
      expect(await b.offer()).toEqual(session('proj-a', 8));
      b.outcome('restored');
      await b.touched();
      expect(await row()).not.toHaveProperty('failedRestores');
    }
  );

  it('can close on an edit after the offered snapshot is rejected twice', async () => {
    await save('proj-a', 1024, 1);
    const first = tab();
    await first.offer();
    first.outcome('rejected');
    expect(await first.failure()).toBe('retry');
    const second = tab(8);
    await second.offer();
    second.outcome('rejected');
    expect(await second.failure()).toBe('rejected');
    expect(await tab().capture()).toBe(false);
    expect(await second.capture('content-b', true)).toBe(true);
    expect(await tab().offer('content-b')).toEqual(session('proj-a', 8));
  });

  it('rejects after two tabs fail the same session, whichever replaced it', async () => {
    await save('proj-a', 1024, 1);
    const a = tab(8);
    const b = tab(9);
    const c = tab(10);
    await a.offer();
    await b.offer();
    a.outcome('rejected');
    expect(await a.failure()).toBe('retry');
    expect(await a.capture()).toBe(true);
    // A sync of the same content queued behind B saves an ordinary row
    // over A's replacement.
    expect(await c.capture()).toBe(true);
    expect(await loadKernelSession('proj-a', 'content-a', IDENTITY)).toEqual(
      session('proj-a', 10)
    );
    b.outcome('rejected');
    expect(await b.failure()).toBe('rejected');
    expect(await row()).toMatchObject({ marker: 'rejected' });
    // B schedules no replacement; another tab's capture of it reaches the
    // store, which refuses it.
    b.schedule();
    expect(await tab(11).capture()).toBe(false);
    expect(b.adapter.captureHistorySession).not.toHaveBeenCalled();
    expect(await loadKernelSession('proj-a', 'content-a', IDENTITY)).toBeNull();
    expect(await row()).toMatchObject({ marker: 'rejected' });
  });

  it('captures a content again after an edit was stored in between', async () => {
    await save('proj-a', 1024, 1);
    const a = tab(8);
    await a.offer();
    a.outcome('rejected');
    expect(await a.failure()).toBe('retry');
    // An edit Y supersedes the replay's capture and is stored; then the
    // user returns to X, which is captured and stored again.
    expect(await a.capture('content-b')).toBe(true);
    expect(await row()).toMatchObject({ contentKey: 'content-b' });
    expect(await a.capture('content-a')).toBe(true);
    expect(await loadKernelSession('proj-a', 'content-a', IDENTITY)).toEqual(
      session('proj-a', 8)
    );
    expect(await row()).not.toHaveProperty('failedRestores');
  });

  it('never touches another tab’s newer revision on a failure of X', async () => {
    await save('proj-a', 1024, 1);
    const a = tab();
    await a.offer();
    // Tab B stores revision Y before A's failure is noted.
    await save('proj-a', 1024, 2, 'content-b');
    const before = await row();
    a.outcome('rejected');
    expect(await a.failure()).toBe('retry');
    expect(await row()).toEqual(before);
  });

  it('leaves the record of a cancelled restore untouched', async () => {
    await save('proj-a', 1024, 1);
    const before = await row();
    const a = tab();
    await a.offer();
    a.outcome(undefined);
    // Still known stored: the replay's live result captures nothing.
    a.schedule();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(a.adapter.captureHistorySession).not.toHaveBeenCalled();
    expect(await row()).toEqual(before);
  });
});
