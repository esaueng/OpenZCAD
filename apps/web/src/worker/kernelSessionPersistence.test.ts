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
/** The stored row's token as loaded. */
const ROW = 'row-1';

type Loaded = {
  session: PersistedHistorySession;
  recaptured: boolean;
  token: string;
} | null;

function harness(overrides: Partial<KernelSessionPersistenceDeps> = {}) {
  let serial = 0;
  const deps = {
    identity: vi.fn(() => 'identity'),
    load: vi.fn(
      async (
        _projectId: string,
        _contentKey: string,
        _identity: string
      ): Promise<Loaded> => ({
        session: SESSION,
        recaptured: false,
        token: ROW
      })
    ),
    save: vi.fn(async (_entry: unknown) => true),
    reject: vi.fn(
      async (
        _projectId: string,
        _contentKey: string,
        _identity: string,
        _expected: string
      ) => true
    ),
    touch: vi.fn(async (_projectId: string, _expected: string) => true),
    isSession: (value: unknown): value is PersistedHistorySession =>
      value === SESSION,
    estimateBytes: () => 10,
    workSerial: () => serial,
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
      async () => SESSION as PersistedHistorySession | null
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
      'identity'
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
      load: async () => ({
        session: {} as PersistedHistorySession,
        recaptured: false,
        token: ROW
      })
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

  it('refreshes a restored session', async () => {
    const { persistence, adapter, deps } = harness();
    await persistence.offer(adapter, document, 'key');
    persistence.noteOutcome(document.projectId, 'key', 'restored');
    // Only the row it loaded: another tab may have replaced it since.
    expect(deps.touch).toHaveBeenCalledWith(document.projectId, ROW);
    expect(deps.reject).not.toHaveBeenCalled();
  });

  it('writes nothing for an outcome of a session it did not offer', async () => {
    const { persistence, adapter, deps } = harness();
    persistence.noteOutcome(document.projectId, 'key', 'restored');
    persistence.noteOutcome(document.projectId, 'key', 'rejected');
    await persistence.offer(adapter, document, 'key');
    persistence.noteOutcome(document.projectId, 'other', 'rejected');
    expect(deps.touch).not.toHaveBeenCalled();
    expect(deps.reject).not.toHaveBeenCalled();
  });

  it('replaces a session that failed to restore with its replay', async () => {
    const { persistence, adapter, deps } = harness();
    expect(await persistence.offer(adapter, document, 'key')).toBe(SESSION);
    // Any failure but cancellation: the sync replayed and publishes the
    // same content, whose live result schedules a capture. The store holds
    // that content, but the record is not trusted as stored.
    persistence.noteOutcome(document.projectId, 'key', 'rejected');
    expect(deps.reject).not.toHaveBeenCalled();
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
    expect(adapter.captureHistorySession).toHaveBeenCalledWith(document);
    expect(deps.save).toHaveBeenCalledWith({
      projectId: document.projectId,
      contentKey: 'key',
      identity: 'identity',
      bytes: 10,
      session: SESSION,
      // Exactly the row that failed, or nothing.
      replaces: ROW
    });
    // Replaced: the same content is not written again.
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    expect(deps.save).toHaveBeenCalledOnce();
    // Nor does a later capture of other content carry the flag.
    persistence.schedule(adapter, document, 'edited');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    expect(deps.save).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ replaces: ROW })
    );
  });

  it('stops replacing once another tab changed the failed row', async () => {
    const { persistence, adapter, deps } = harness({
      // Another tab restored, replaced or rejected that row, or saved a
      // newer revision, before this replay's capture landed.
      save: vi.fn(async (_entry: unknown) => false)
    });
    await persistence.offer(adapter, document, 'key');
    persistence.noteOutcome(document.projectId, 'key', 'rejected');
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
    expect(deps.save).toHaveBeenCalledWith(
      expect.objectContaining({ replaces: ROW })
    );
    // Never retried against that row: a later capture of the content is an
    // ordinary one, as for any project two tabs hold.
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    expect(deps.save).toHaveBeenCalledTimes(2);
    expect(deps.save).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ replaces: ROW })
    );
  });

  it('keeps capturing when a replacement is refused after a reopen', async () => {
    let refuse!: (saved: boolean) => void;
    const save = vi.fn(
      (_entry: unknown) =>
        new Promise<boolean>((resolve) => {
          refuse = resolve;
        })
    );
    let loaded: Loaded = { session: SESSION, recaptured: false, token: ROW };
    const { persistence, adapter } = harness({
      load: async () => loaded,
      save
    });
    await persistence.offer(adapter, document, 'key');
    persistence.noteOutcome(document.projectId, 'key', 'rejected');
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
    expect(save).toHaveBeenCalledOnce();
    const replacement = refuse;
    // While that replacement is being saved, another tab evicts the row and
    // this worker reopens the project: a miss, a replay, a capture queued.
    loaded = null;
    expect(await persistence.offer(adapter, document, 'key')).toBeUndefined();
    persistence.schedule(adapter, document, 'key');
    // Only then is the replacement refused.
    replacement(false);
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    // The queued capture still stores the replay.
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ replaces: ROW })
    );
  });

  it('keeps a newer failure’s replacement when an older one is refused', async () => {
    let refuse!: (saved: boolean) => void;
    const save = vi.fn(
      (_entry: unknown) =>
        new Promise<boolean>((resolve) => {
          refuse = resolve;
        })
    );
    let loaded: Loaded = { session: SESSION, recaptured: false, token: ROW };
    const { persistence, adapter } = harness({
      load: async () => loaded,
      save
    });
    await persistence.offer(adapter, document, 'key');
    persistence.noteOutcome(document.projectId, 'key', 'rejected');
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
    const first = refuse;
    // Meanwhile another tab stored row-2, which this worker reopens and
    // also fails to restore.
    loaded = { session: SESSION, recaptured: false, token: 'row-2' };
    expect(await persistence.offer(adapter, document, 'key')).toBe(SESSION);
    persistence.noteOutcome(document.projectId, 'key', 'rejected');
    persistence.schedule(adapter, document, 'key');
    first(false);
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    // The replay still replaces row-2, flagged, so the loop guard holds.
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({ replaces: 'row-2' })
    );
  });

  it('never captures rejected content again after a reopen misses it', async () => {
    let loaded: Loaded = { session: SESSION, recaptured: true, token: ROW };
    const { persistence, adapter, deps } = harness({
      load: async () => loaded
    });
    await persistence.offer(adapter, document, 'key');
    persistence.noteOutcome(document.projectId, 'key', 'rejected');
    // The marker now stands in its place: a reopen in this worker misses.
    loaded = null;
    expect(await persistence.offer(adapter, document, 'key')).toBeUndefined();
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    expect(adapter.captureHistorySession).not.toHaveBeenCalled();
    expect(deps.save).not.toHaveBeenCalled();
  });

  it('never captures again the content whose replacement failed too', async () => {
    const { persistence, adapter, deps } = harness({
      load: vi.fn(async () => ({
        session: SESSION,
        recaptured: true,
        token: ROW
      }))
    });
    await persistence.offer(adapter, document, 'key');
    persistence.noteOutcome(document.projectId, 'key', 'rejected');
    expect(deps.reject).toHaveBeenCalledWith(
      document.projectId,
      'key',
      'identity',
      ROW
    );
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    expect(adapter.captureHistorySession).not.toHaveBeenCalled();
    expect(deps.save).not.toHaveBeenCalled();
    // An edit is other content, which may restore.
    persistence.schedule(adapter, document, 'edited');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS);
    expect(deps.save).toHaveBeenCalledOnce();
  });

  it('trusts a replacement that restores', async () => {
    const { persistence, adapter, deps } = harness({
      load: vi.fn(async () => ({
        session: SESSION,
        recaptured: true,
        token: ROW
      }))
    });
    await persistence.offer(adapter, document, 'key');
    persistence.noteOutcome(document.projectId, 'key', 'restored');
    expect(deps.touch).toHaveBeenCalledWith(document.projectId, ROW);
    expect(deps.reject).not.toHaveBeenCalled();
  });

  it('leaves the record of a cancelled restore as it is', async () => {
    const { persistence, adapter, deps } = harness();
    await persistence.offer(adapter, document, 'key');
    // A superseded or switched-away job reports no outcome.
    persistence.noteOutcome(document.projectId, 'key', undefined);
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_MIN_INTERVAL_MS * 2);
    expect(deps.reject).not.toHaveBeenCalled();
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
    expect(adapter.captureHistorySession).toHaveBeenCalledWith(other);
    expect(deps.save).toHaveBeenCalledOnce();
  });

  it('waits for idle, then stores the captured session once', async () => {
    const { persistence, adapter, deps } = harness();
    persistence.schedule(adapter, document, 'key');
    await vi.advanceTimersByTimeAsync(KERNEL_SESSION_IDLE_MS - 1);
    expect(adapter.captureHistorySession).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(adapter.captureHistorySession).toHaveBeenCalledWith(document);
    expect(deps.save).toHaveBeenCalledWith({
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
