import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { createProjectDocument } from '@openzcad/document-core';
import type { PersistedHistorySession } from '@openzcad/kernel-adapter/exact';
import { toProjectId, toUserId } from '@openzcad/shared';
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
    expect(loaded).toEqual({
      session: session('proj-a'),
      recaptured: false,
      token: expect.any(String) as unknown
    });
    expect(loaded?.session.kernelBytes).toBeInstanceOf(Uint8Array);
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
    expect(await save('proj-a', MAX_KERNEL_SESSION_BYTES + 1)).toBe(false);
    // The older content is gone too: it no longer describes the project.
    expect(await listKernelSessions()).toEqual([]);
  });

  it('evicts the least recently used sessions over the count bound', async () => {
    for (let index = 0; index < MAX_KERNEL_SESSIONS; index += 1)
      await save(`proj-${index}`, 1024, 10 + index);
    // Used most recently, so it outlives a newer write.
    await touchKernelSession('proj-0', undefined, 100);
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
    await rejectKernelSession('proj-a', 'content-a', IDENTITY, undefined, 2);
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
    await rejectKernelSession('proj-a', 'content-a', IDENTITY, undefined, 5);
    // An edit is other content: it is stored, replacing the marker.
    expect(await save('proj-a', 1024, 6, 'content-b')).toBe(true);
    expect(await save('proj-a', 1024, 7, 'content-a')).toBe(true);
    // A rejection never shortens a deleted project's hold.
    await retireKernelSession('proj-b', 8);
    await rejectKernelSession('proj-b', 'content-a', IDENTITY, undefined, 9);
    expect(await save('proj-b', 1024, 10, 'content-c')).toBe(false);
  });

  /** What one tab's worker loaded for `proj-a` at `content-a`. */
  async function loadA() {
    return (await loadKernelSession('proj-a', 'content-a', IDENTITY))!;
  }

  /** The capture of a replay replacing the session `token` was loaded from. */
  function replace(token: string, now: number, marker = 8) {
    return saveKernelSession(
      {
        projectId: 'proj-a',
        contentKey: 'content-a',
        identity: IDENTITY,
        bytes: 1024,
        session: session('proj-a', marker),
        replaces: token
      },
      now
    );
  }

  it('flags a replacement of a failed session until it restores', async () => {
    await save('proj-a', 1024, 1);
    // The worker replays after a failed restore and overwrites the record
    // it loaded with that replay's capture of the same content and build.
    const failed = await loadA();
    expect(await replace(failed.token, 2)).toBe(true);
    const replacement = await loadA();
    expect(replacement).toMatchObject({
      session: session('proj-a', 8),
      recaptured: true
    });
    expect(replacement.token).not.toBe(failed.token);
    // Restored: trusted again, so a later failure is a first failure.
    expect(await touchKernelSession('proj-a', replacement.token, 3)).toBe(true);
    expect((await loadA()).recaptured).toBe(false);
    const [row] = await listKernelSessions();
    expect(row && 'recaptured' in row).toBe(false);
    // A plain capture never carries the flag over.
    expect(await replace((await loadA()).token, 4)).toBe(true);
    await save('proj-a', 1024, 5, 'content-b');
    expect(
      (await loadKernelSession('proj-a', 'content-b', IDENTITY))?.recaptured
    ).toBe(false);
  });

  it('rejects a failed replacement only while another tab has not changed it', async () => {
    await save('proj-a', 1024, 1);
    expect(await replace((await loadA()).token, 2)).toBe(true);
    // Tab A loads the flagged replacement; it fails there (transiently).
    const tabA = await loadA();
    expect(tabA.recaptured).toBe(true);
    // Meanwhile tab B restores the same row, which trusts it again.
    const tabB = await loadA();
    expect(await touchKernelSession('proj-a', tabB.token, 3)).toBe(true);
    // A's rejection on its stale flag is refused: B's valid session stays.
    expect(
      await rejectKernelSession('proj-a', 'content-a', IDENTITY, tabA.token, 4)
    ).toBe(false);
    expect(await loadA()).toMatchObject({
      session: session('proj-a', 8),
      recaptured: false
    });
    // So is it after B saved a newer revision.
    const stale = await loadA();
    await save('proj-a', 1024, 5, 'content-b');
    expect(
      await rejectKernelSession('proj-a', 'content-a', IDENTITY, stale.token, 6)
    ).toBe(false);
    expect(
      await loadKernelSession('proj-a', 'content-b', IDENTITY)
    ).not.toBeNull();
    expect((await listKernelSessionRows()).filter((row) => row.marker)).toEqual(
      []
    );
    // The row A loaded, unchanged, is rejected and never stored again.
    const current = (await loadKernelSession('proj-a', 'content-b', IDENTITY))!;
    expect(
      await rejectKernelSession(
        'proj-a',
        'content-b',
        IDENTITY,
        current.token,
        7
      )
    ).toBe(true);
    expect(await save('proj-a', 1024, 8, 'content-b')).toBe(false);
  });

  it('never trusts another tab’s replacement on a restore of the row it replaced', async () => {
    await save('proj-a', 1024, 1);
    // Tab A loads the original session; tab B fails it and replaces it.
    const tabA = await loadA();
    const tabB = await loadA();
    expect(await replace(tabB.token, 2)).toBe(true);
    // A restored the original: its touch must not clear the flag on B's
    // replacement, which has never restored.
    expect(await touchKernelSession('proj-a', tabA.token, 3)).toBe(false);
    expect(await loadA()).toMatchObject({
      session: session('proj-a', 8),
      recaptured: true
    });
    expect((await listKernelSessions())[0]?.usedAt).toBe(2);
  });

  it('refuses a replacement once another tab changed the failed row', async () => {
    await save('proj-a', 1024, 1);
    // Tab A's restore fails; before its replay's capture lands, tab B saves
    // a newer revision.
    const failed = await loadA();
    await save('proj-a', 1024, 2, 'content-b');
    expect(await replace(failed.token, 3)).toBe(false);
    expect(
      await loadKernelSession('proj-a', 'content-b', IDENTITY)
    ).not.toBeNull();
    // Or B replaced the same failed row first: its replacement stands.
    await save('proj-a', 1024, 4);
    const both = await loadA();
    expect(await replace(both.token, 5, 9)).toBe(true);
    expect(await replace(both.token, 6, 10)).toBe(false);
    expect((await loadA()).session).toEqual(session('proj-a', 9));
    // Or it was rejected, or the project deleted.
    await rejectKernelSession('proj-a', 'content-a', IDENTITY, undefined, 7);
    expect(await replace(both.token, 8)).toBe(false);
  });

  it('tells apart two saves of the same content in the same millisecond', async () => {
    await save('proj-a', 1024, 1);
    const failed = await loadA();
    // Another tab saves the same content and build again at the same time:
    // only the per-save id tells the rows apart.
    await save('proj-a', 1024, 1);
    expect((await loadA()).token).not.toBe(failed.token);
    expect(await replace(failed.token, 1)).toBe(false);
    expect(
      await rejectKernelSession(
        'proj-a',
        'content-a',
        IDENTITY,
        failed.token,
        1
      )
    ).toBe(false);
    expect((await loadA()).session).toEqual(session('proj-a'));
  });

  it('keeps markers out of the session bounds, and bounds them too', async () => {
    for (let index = 0; index < MAX_KERNEL_SESSIONS; index += 1)
      await save(`proj-${index}`, 1024, 10 + index);
    for (let index = 0; index < MAX_KERNEL_SESSION_MARKERS + 3; index += 1)
      await retireKernelSession(`gone-${index}`, 100 + index);
    await rejectKernelSession(
      'proj-rejected',
      'content-a',
      IDENTITY,
      undefined,
      500
    );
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
