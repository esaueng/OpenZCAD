import { createProjectDocument } from '@openzcad/document-core';
import type { PersistedHistorySession } from '@openzcad/kernel-adapter/exact';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  KERNEL_SESSION_IDLE_MS,
  KERNEL_SESSION_LOAD_BUDGET_MS,
  KERNEL_SESSION_MIN_INTERVAL_MS,
  KERNEL_SESSION_WARMUP_IDLE_MS,
  KernelSessionPersistence,
  type KernelSessionPersistenceDeps
} from './kernelSessionPersistence';

const SESSION = { format: 1 } as unknown as PersistedHistorySession;
function harness(overrides: Partial<KernelSessionPersistenceDeps> = {}) {
  let serial = 0;
  const deps = {
    identity: vi.fn(() => 'identity'),
    load: vi.fn(
      async (
        _projectId: string,
        _contentKey: string,
        _identity: string
      ): Promise<PersistedHistorySession | null> => SESSION
    ),
    save: vi.fn(async (_entry: unknown) => true),
    noteRestoreFailure: vi.fn(
      async (
        _projectId: string,
        _contentKey: string,
        _identity: string
      ): Promise<'rejected' | 'retry'> => 'retry'
    ),
    touch: vi.fn(
      async (_projectId: string, _contentKey: string, _identity: string) =>
        undefined
    ),
    isSession: (value: unknown): value is PersistedHistorySession =>
      value === SESSION,
    estimateBytes: () => 10,
    workSerial: () => serial,
    readBarrier: async () => undefined,
    yieldControl: () => () => undefined,
    now: () => Date.now(),
    setTimer: (callback: () => void, ms: number) => setTimeout(callback, ms),
    clearTimer: (timer: unknown) =>
      clearTimeout(timer as ReturnType<typeof setTimeout>),
    ...overrides
  } satisfies KernelSessionPersistenceDeps;
  const adapter = {
    hasHistoryFor: vi.fn(() => false),
    captureHistorySession: vi.fn(
      async (
        _document: ProjectDocument,
        _beforeSnapshot?: () => Promise<boolean>
      ) => SESSION as PersistedHistorySession | null
    ),
    needsHistoryWarmup: vi.fn(() => true),
    warmHistory: vi.fn(
      async (
        _document: ProjectDocument,
        _options?: { cancellation?: { isCancelled(): boolean } }
      ) => true
    )
  };
  return {
    deps,
    adapter,
    persistence: new KernelSessionPersistence(deps),
    work: () => {
      serial += 1;
    }
  };
}

let document: ProjectDocument;
beforeEach(() => {
  vi.useFakeTimers();
  document = createProjectDocument('Session', toUserId('user-1'));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('offer', () => {
  it('offers the stored session only to a kernel without the project', async () => {
    const { persistence, adapter, deps } = harness();
    expect(await persistence.offer(adapter, document, 'key')).toBe(SESSION);
    expect(deps.load).toHaveBeenCalledWith(
      document.projectId,
      'key',
      'identity',
      expect.any(Function)
    );
    adapter.hasHistoryFor.mockReturnValue(true);
    expect(await persistence.offer(adapter, document, 'key')).toBeUndefined();
    expect(deps.load).toHaveBeenCalledTimes(1);
  });

  it('offers nothing for an unidentified build, a failed or invalid read', async () => {
    const unidentified = harness({ identity: () => null });
    expect(
      await unidentified.persistence.offer(unidentified.adapter, document, 'k')
    ).toBeUndefined();
    expect(unidentified.deps.load).not.toHaveBeenCalled();
    const failing = harness({
      load: async () => Promise.reject(new Error('x'))
    });
    expect(
      await failing.persistence.offer(failing.adapter, document, 'k')
    ).toBeUndefined();
    const invalid = harness({
      load: async () => ({}) as PersistedHistorySession
    });
    expect(
      await invalid.persistence.offer(invalid.adapter, document, 'k')
    ).toBeUndefined();
  });

  it('never holds a reopen behind a stalled read', async () => {
    const { persistence, adapter } = harness({
      load: () => new Promise<never>(() => undefined)
    });
    const offered = persistence.offer(adapter, document, 'k');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_LOAD_BUDGET_MS);
    expect(await offered).toBeUndefined();
  });

  it('refreshes a restored session of exactly that content and build', async () => {
    const { persistence, adapter, deps } = harness();
    await persistence.offer(adapter, document, 'key');
    persistence.noteOutcome(document.projectId, 'key', 'restored');
    expect(deps.touch).toHaveBeenCalledWith(
      document.projectId,
      'key',
      'identity'
    );
    expect(deps.noteRestoreFailure).not.toHaveBeenCalled();
  });

  it('writes nothing for an outcome of a session it did not offer', async () => {
    const { persistence, adapter, deps } = harness();
    persistence.noteOutcome(document.projectId, 'key', 'restored');
    persistence.noteOutcome(document.projectId, 'key', 'rejected');
    await persistence.offer(adapter, document, 'key');
    persistence.noteOutcome(document.projectId, 'other', 'rejected');
    expect(deps.touch).not.toHaveBeenCalled();
    expect(deps.noteRestoreFailure).not.toHaveBeenCalled();
  });

  it('captures the replay over a session that failed once', async () => {
    const { persistence, adapter, deps } = harness();
    expect(await persistence.offer(adapter, document, 'key')).toBe(SESSION);
    // Any failure but cancellation: the sync replayed and publishes the
    // same content, whose live result schedules a capture. The store holds
    // that content, but the record is not trusted as stored.
    persistence.noteOutcome(document.projectId, 'key', 'rejected');
    expect(deps.noteRestoreFailure).toHaveBeenCalledWith(
      document.projectId,
      'key',
      'identity'
    );
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
    // An ordinary save: the store keeps the count with the content.
    expect(deps.save).toHaveBeenCalledWith({
      writeId: expect.any(String) as unknown,
      projectId: document.projectId,
      contentKey: 'key',
      identity: 'identity',
      bytes: 10,
      session: SESSION
    });
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    expect(deps.save).toHaveBeenCalledOnce();
  });

  it('never captures again the content the store rejected', async () => {
    const { persistence, adapter, deps } = harness({
      noteRestoreFailure: vi.fn(
        async (): Promise<'rejected' | 'retry'> => 'rejected'
      )
    });
    await persistence.offer(adapter, document, 'key');
    persistence.noteOutcome(document.projectId, 'key', 'rejected');
    await vi.advanceTimersByTimeAsync(0);
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    expect(adapter.captureHistorySession).not.toHaveBeenCalled();
    expect(deps.save).not.toHaveBeenCalled();
    // An edit is other content, which may restore.
    persistence.schedule(adapter, document, 'edited');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
    expect(deps.save).toHaveBeenCalledOnce();
  });

  it('drops a capture of rejected content scheduled before the verdict', async () => {
    let verdict!: (value: 'rejected' | 'retry') => void;
    const { persistence, adapter, deps } = harness({
      noteRestoreFailure: vi.fn(
        () =>
          new Promise<'rejected' | 'retry'>((resolve) => {
            verdict = resolve;
          })
      )
    });
    await persistence.offer(adapter, document, 'key');
    persistence.noteOutcome(document.projectId, 'key', 'rejected');
    persistence.schedule(adapter, document, 'key');
    verdict('rejected');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    expect(adapter.captureHistorySession).not.toHaveBeenCalled();
    expect(deps.save).not.toHaveBeenCalled();
  });

  it('keeps rejected content marked when a capture in flight is refused', async () => {
    let verdict!: (value: 'rejected' | 'retry') => void;
    let refuse!: (saved: boolean) => void;
    const { persistence, adapter, deps } = harness({
      noteRestoreFailure: vi.fn(
        () =>
          new Promise<'rejected' | 'retry'>((resolve) => {
            verdict = resolve;
          })
      ),
      save: vi.fn(
        (_entry: unknown) =>
          new Promise<boolean>((resolve) => {
            refuse = resolve;
          })
      )
    });
    await persistence.offer(adapter, document, 'key');
    persistence.noteOutcome(document.projectId, 'key', 'rejected');
    persistence.schedule(adapter, document, 'key');
    // The replay's capture is saving when the store's verdict arrives.
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
    expect(deps.save).toHaveBeenCalledOnce();
    verdict('rejected');
    await vi.advanceTimersByTimeAsync(0);
    refuse(false);
    await vi.advanceTimersByTimeAsync(0);
    // A later complete result of the same content takes no snapshot.
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    expect(adapter.captureHistorySession).toHaveBeenCalledOnce();
    expect(deps.save).toHaveBeenCalledOnce();
  });

  it('captures content again after an edit was stored in between', async () => {
    const { persistence, adapter, deps } = harness();
    await persistence.offer(adapter, document, 'key');
    persistence.noteOutcome(document.projectId, 'key', 'rejected');
    // An edit supersedes the replay's capture and is stored; returning to
    // the first content captures it again, as an ordinary save.
    persistence.schedule(adapter, document, 'edited');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    expect(deps.save).toHaveBeenCalledTimes(2);
    expect(deps.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ contentKey: 'key' })
    );
  });

  it('forgets a rejection once another revision is stored over it', async () => {
    const { persistence, adapter, deps } = harness({
      noteRestoreFailure: vi.fn(async () => 'rejected' as const),
      // The first content's capture is too large to store; the store then
      // deletes the edit's older row.
      save: vi.fn(
        async (entry: unknown) =>
          (entry as { contentKey: string }).contentKey !== 'key'
      )
    });
    await persistence.offer(adapter, document, 'key');
    persistence.noteOutcome(document.projectId, 'key', 'rejected');
    await vi.advanceTimersByTimeAsync(0);
    // An edit is stored over the rejection marker; undoing it captures the
    // first content again, which the store refuses.
    persistence.schedule(adapter, document, 'edited');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    expect(deps.save).toHaveBeenCalledTimes(2);
    // Redoing the edit stores it again: its row is gone.
    persistence.schedule(adapter, document, 'edited');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    expect(deps.save).toHaveBeenCalledTimes(3);
    expect(deps.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ contentKey: 'edited' })
    );
  });

  it('forgets a rejection once another revision’s session is loaded', async () => {
    const { persistence, adapter, deps } = harness({
      noteRestoreFailure: vi.fn(async () => 'rejected' as const),
      save: vi.fn(
        async (entry: unknown) =>
          (entry as { contentKey: string }).contentKey !== 'key'
      )
    });
    await persistence.offer(adapter, document, 'key');
    persistence.noteOutcome(document.projectId, 'key', 'rejected');
    await vi.advanceTimersByTimeAsync(0);
    // Another tab stored an edit over the marker, and this worker reopens it.
    await persistence.offer(adapter, document, 'edited');
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    expect(deps.save).toHaveBeenCalledOnce();
    // The refused capture deleted the edit's row: it is stored again.
    persistence.schedule(adapter, document, 'edited');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    expect(deps.save).toHaveBeenCalledTimes(2);
    expect(deps.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ contentKey: 'edited' })
    );
  });

  it('leaves the record of a cancelled restore as it is', async () => {
    const { persistence, adapter, deps } = harness();
    await persistence.offer(adapter, document, 'key');
    // A superseded or switched-away job reports no outcome.
    persistence.noteOutcome(document.projectId, 'key', undefined);
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    expect(deps.noteRestoreFailure).not.toHaveBeenCalled();
    expect(deps.touch).not.toHaveBeenCalled();
    expect(deps.save).not.toHaveBeenCalled();
  });
});

describe('capture', () => {
  it('drops another project’s capture and warm-up when a project goes live', async () => {
    const { persistence, adapter, deps } = harness();
    const other = createProjectDocument('Other', toUserId('user-1'));
    // A's replay finished; before its idle capture runs, B goes live.
    persistence.schedule(adapter, document, 'key');
    persistence.scheduleWarmup(adapter, document, undefined);
    persistence.retain(other.projectId);
    await vi.advanceTimersByTimeAsync(
      KERNEL_SESSION_MIN_INTERVAL_MS + KERNEL_SESSION_WARMUP_IDLE_MS
    );
    expect(adapter.captureHistorySession).not.toHaveBeenCalled();
    expect(adapter.warmHistory).not.toHaveBeenCalled();
    expect(deps.save).not.toHaveBeenCalled();
    // The live project's own capture is kept.
    persistence.schedule(adapter, other, 'other-key');
    persistence.retain(other.projectId);
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
    expect(adapter.captureHistorySession).toHaveBeenCalledWith(
      other,
      expect.any(Function)
    );
    expect(deps.save).toHaveBeenCalledOnce();
  });

  it('waits for idle, then stores the captured session once', async () => {
    const { persistence, adapter, deps } = harness();
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS - 1);
    expect(adapter.captureHistorySession).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(adapter.captureHistorySession).toHaveBeenCalledWith(
      document,
      expect.any(Function)
    );
    expect(deps.save).toHaveBeenCalledWith({
      writeId: expect.any(String) as unknown,
      projectId: document.projectId,
      contentKey: 'key',
      identity: 'identity',
      bytes: 10,
      session: SESSION
    });
    // The same content is not written again.
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    expect(deps.save).toHaveBeenCalledTimes(1);
  });

  it('stores a session without its measurements when they would exceed the bound', async () => {
    const measured = {
      ...SESSION,
      measurements: [],
      measurementsDigest: 'digest'
    } as unknown as PersistedHistorySession;
    const estimate = (session: PersistedHistorySession) =>
      session.measurements ? 120 : 90;
    const over = harness({ estimateBytes: estimate, maxBytes: 100 });
    over.adapter.captureHistorySession.mockResolvedValue(measured);
    over.persistence.schedule(over.adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
    expect(over.deps.save).toHaveBeenCalledWith(
      expect.objectContaining({ bytes: 90, session: SESSION })
    );
    // Within the bound, or the session alone over it: stored as captured,
    // and the store refuses the latter.
    const within = harness({ estimateBytes: estimate, maxBytes: 120 });
    within.adapter.captureHistorySession.mockResolvedValue(measured);
    within.persistence.schedule(within.adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
    expect(within.deps.save).toHaveBeenCalledWith(
      expect.objectContaining({ bytes: 120, session: measured })
    );
    const alone = harness({ estimateBytes: () => 200, maxBytes: 100 });
    alone.persistence.schedule(alone.adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
    expect(alone.deps.save).toHaveBeenCalledWith(
      expect.objectContaining({ bytes: 200, session: SESSION })
    );
  });

  it('yields to new work and throttles writes per project', async () => {
    const { persistence, adapter, deps, work } = harness();
    persistence.schedule(adapter, document, 'key-1');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS - 1);
    work();
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
    expect(adapter.captureHistorySession).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
    expect(deps.save).toHaveBeenCalledTimes(1);

    // Idle again, but the last write was moments ago.
    persistence.schedule(adapter, document, 'key-2');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS * 2);
    expect(deps.save).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS);
    expect(deps.save).toHaveBeenCalledTimes(2);
  });

  it.each(['save', 'forget', 'new work'])(
    'keeps the closing edit behind a previous write, unless superseded (%s)',
    async (outcome) => {
      let finish!: (saved: boolean) => void;
      const save = vi
        .fn(async (_entry: unknown) => true)
        .mockImplementationOnce(
          () => new Promise<boolean>((resolve) => (finish = resolve))
        );
      const { persistence, adapter, work } = harness({ save });
      persistence.schedule(adapter, document, 'previous');
      await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
      expect(save).toHaveBeenCalledOnce();
      const edit = { ...document, version: document.version + 1 };
      persistence.schedule(adapter, edit, 'edited');
      work();
      persistence.close(edit.projectId, 'edited');
      if (outcome === 'forget') persistence.forget();
      if (outcome === 'new work') work();
      expect(adapter.captureHistorySession).toHaveBeenCalledOnce();
      finish(true);
      await vi.advanceTimersByTimeAsync(0);
      if (outcome === 'save') {
        expect(save).toHaveBeenLastCalledWith(
          expect.objectContaining({
            projectId: edit.projectId,
            contentKey: 'edited',
            expectedWriteId: (save.mock.calls[0]![0] as { writeId: string })
              .writeId
          })
        );
      }
      await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
      expect(save).toHaveBeenCalledTimes(outcome === 'save' ? 2 : 1);
    }
  );

  it.each([false, true])(
    'waits for posted work even when the snapshot started at idle (%s)',
    async (idle) => {
      let echo!: () => void;
      const readBarrier = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            echo = resolve;
          })
      );
      const { persistence, adapter, deps, work } = harness({ readBarrier });
      let loaded!: () => void;
      const moduleReady = new Promise<void>((resolve) => {
        loaded = resolve;
      });
      const serialize = vi.fn(() => SESSION);
      adapter.captureHistorySession.mockImplementationOnce(
        async (_, before) => {
          await moduleReady;
          return before && !(await before()) ? null : serialize();
        }
      );
      persistence.schedule(adapter, document, 'edit');
      if (idle) await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
      persistence.close(document.projectId, 'edit');
      loaded();
      await vi.advanceTimersByTimeAsync(100);
      expect(readBarrier).toHaveBeenCalledOnce();
      expect(serialize).not.toHaveBeenCalled();
      work();
      echo();
      await vi.advanceTimersByTimeAsync(0);
      expect(serialize).not.toHaveBeenCalled();
      expect(deps.save).not.toHaveBeenCalled();
    }
  );

  it('gives queued foreground input a turn before serializing on close', async () => {
    const { persistence, adapter, deps, work } = harness();
    const serialize = vi.fn(() => SESSION);
    adapter.captureHistorySession.mockImplementationOnce(
      async (_document, beforeSnapshot) =>
        beforeSnapshot && !(await beforeSnapshot()) ? null : serialize()
    );
    persistence.schedule(adapter, document, 'edit');
    persistence.close(document.projectId, 'edit');
    work();
    await vi.advanceTimersByTimeAsync(0);
    expect(serialize).not.toHaveBeenCalled();
    expect(deps.save).not.toHaveBeenCalled();
  });

  it('abandons a waiting close snapshot when foreground work arrives', async () => {
    const { persistence, adapter, deps, work } = harness();
    let finish!: (session: PersistedHistorySession) => void;
    adapter.captureHistorySession.mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve))
    );
    persistence.schedule(adapter, document, 'edit');
    persistence.close(document.projectId, 'edit');
    work();
    finish(SESSION);
    await vi.advanceTimersByTimeAsync(0);
    expect(deps.save).not.toHaveBeenCalled();
  });

  it('flushes only the final eligible edit on close, even inside the idle write throttle', async () => {
    const { persistence, adapter, deps } = harness();
    persistence.schedule(adapter, document, 'previous');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
    persistence.schedule(adapter, document, 'edited');
    persistence.close(document.projectId, 'edited');
    await vi.advanceTimersByTimeAsync(0);
    expect(deps.save).toHaveBeenCalledTimes(2);
    expect(deps.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ contentKey: 'edited' })
    );
    persistence.schedule(adapter, document, 'stale');
    persistence.close(document.projectId, 'other');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    expect(adapter.captureHistorySession).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])(
    'finishes a matching in-flight snapshot once unless policy is revoked (revoked=%s)',
    async (revoked) => {
      const { persistence, adapter, deps } = harness();
      let finish!: (session: PersistedHistorySession) => void;
      adapter.captureHistorySession.mockImplementationOnce(
        () => new Promise((resolve) => (finish = resolve))
      );
      persistence.schedule(adapter, document, 'edit');
      await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
      persistence.close(document.projectId, 'edit');
      if (revoked) persistence.forget();
      finish(SESSION);
      await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
      expect(adapter.captureHistorySession).toHaveBeenCalledOnce();
      expect(deps.save).toHaveBeenCalledTimes(revoked ? 0 : 1);
    }
  );

  it('drops a scheduled capture when forgotten (closed, not persistable)', async () => {
    const { persistence, adapter, deps } = harness();
    persistence.schedule(adapter, document, 'key');
    persistence.forget();
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    expect(adapter.captureHistorySession).not.toHaveBeenCalled();
    expect(deps.save).not.toHaveBeenCalled();
  });

  it('stores nothing from a capture forgotten while it ran', async () => {
    const { persistence, adapter, deps } = harness();
    let finish!: (session: PersistedHistorySession) => void;
    adapter.captureHistorySession.mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve))
    );
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
    expect(adapter.captureHistorySession).toHaveBeenCalledOnce();
    persistence.forget();
    finish(SESSION);
    await vi.advanceTimersByTimeAsync(0);
    expect(deps.save).not.toHaveBeenCalled();
  });

  it('stores nothing the adapter does not vouch for', async () => {
    const { persistence, adapter, deps } = harness();
    adapter.captureHistorySession.mockResolvedValue(null);
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
    expect(deps.save).not.toHaveBeenCalled();
  });
});

describe('warm-up', () => {
  it('rebuilds a restored kernel once idle, and retries when cancelled', async () => {
    const { persistence, adapter, work } = harness();
    adapter.warmHistory.mockImplementationOnce(async (_document, options) => {
      work();
      return !options?.cancellation?.isCancelled();
    });
    persistence.scheduleWarmup(adapter, document, []);
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_WARMUP_IDLE_MS);
    expect(adapter.warmHistory).toHaveBeenCalledTimes(1);
    expect(adapter.warmHistory.mock.calls[0]![1]).toMatchObject({
      lineageDemand: []
    });
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_WARMUP_IDLE_MS);
    expect(adapter.warmHistory).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_WARMUP_IDLE_MS * 3);
    expect(adapter.warmHistory).toHaveBeenCalledTimes(2);
  });

  it('captures again once a warm-up compacts a kernel that was too worn to store', async () => {
    const { persistence, adapter, deps } = harness();
    // Worn: the adapter refuses the capture until the arena is compacted.
    adapter.captureHistorySession.mockResolvedValueOnce(null);
    persistence.schedule(adapter, document, 'key');
    persistence.scheduleWarmup(adapter, document, []);
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
    expect(adapter.captureHistorySession).toHaveBeenCalledTimes(1);
    expect(deps.save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(
      KERNEL_SESSION_WARMUP_IDLE_MS - KERNEL_SESSION_IDLE_MS
    );
    expect(adapter.warmHistory).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
    expect(adapter.captureHistorySession).toHaveBeenCalledTimes(2);
    expect(deps.save).toHaveBeenCalledWith(
      expect.objectContaining({ contentKey: 'key' })
    );
  });

  it('does not re-capture a closed project after its warm-up', async () => {
    const { persistence, adapter, deps } = harness();
    adapter.captureHistorySession.mockResolvedValueOnce(null);
    persistence.schedule(adapter, document, 'key');
    persistence.scheduleWarmup(adapter, document, []);
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
    persistence.forget();
    persistence.scheduleWarmup(adapter, document, []);
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_WARMUP_IDLE_MS * 3);
    expect(adapter.captureHistorySession).toHaveBeenCalledTimes(1);
    expect(deps.save).not.toHaveBeenCalled();
  });

  it('warms only the latest live document, and drops a draft target', async () => {
    const { persistence, adapter, work } = harness();
    const later = { ...document, version: document.version + 1 };
    persistence.scheduleWarmup(adapter, document, []);
    work();
    // A drafted release: its result drops the reopen-time target, and the
    // refinement names the current document.
    persistence.dropWarmup();
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_WARMUP_IDLE_MS * 3);
    expect(adapter.warmHistory).not.toHaveBeenCalled();
    persistence.scheduleWarmup(adapter, later, []);
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_WARMUP_IDLE_MS);
    expect(adapter.warmHistory).toHaveBeenCalledOnce();
    expect(adapter.warmHistory.mock.calls[0]![0]).toBe(later);
  });

  it('drops a target the adapter refuses without new work', async () => {
    const { persistence, adapter } = harness();
    adapter.warmHistory.mockResolvedValue(false);
    persistence.scheduleWarmup(adapter, document, []);
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_WARMUP_IDLE_MS * 4);
    expect(adapter.warmHistory).toHaveBeenCalledOnce();
  });

  it('forgets the target once the kernel needs no warm-up', async () => {
    const { persistence, adapter } = harness();
    persistence.scheduleWarmup(adapter, document, []);
    adapter.needsHistoryWarmup.mockReturnValue(false);
    persistence.scheduleWarmup(adapter, document, []);
    adapter.needsHistoryWarmup.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_WARMUP_IDLE_MS * 2);
    expect(adapter.warmHistory).not.toHaveBeenCalled();
  });

  it('does nothing for a kernel that needs no warm-up', async () => {
    const { persistence, adapter } = harness();
    adapter.needsHistoryWarmup.mockReturnValue(false);
    persistence.scheduleWarmup(adapter, document, undefined);
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_WARMUP_IDLE_MS * 2);
    expect(adapter.warmHistory).not.toHaveBeenCalled();
  });
});
