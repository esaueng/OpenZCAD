import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeometryWorkerQueue } from './geometryWorkerQueue';

interface Job {
  value: number;
  requestId?: string;
  background?: boolean;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('GeometryWorkerQueue', () => {
  it('serializes kernel work and coalesces superseded broadcasts', async () => {
    const first = deferred();
    const started: number[] = [];
    let active = 0;
    let maxActive = 0;
    const queue = new GeometryWorkerQueue<Job>(async (job) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      started.push(job.value);
      if (job.value === 1) {
        await first.promise;
      }
      active -= 1;
    });

    queue.enqueue({ value: 1 });
    queue.enqueue({ value: 2 });
    queue.enqueue({ value: 3 });
    first.resolve();
    await queue.whenIdle();

    expect(started).toEqual([1, 3]);
    expect(maxActive).toBe(1);
  });

  it('never coalesces explicit sync and export requests', async () => {
    const first = deferred();
    const completed: number[] = [];
    const queue = new GeometryWorkerQueue<Job>(async (job) => {
      if (job.value === 1) {
        await first.promise;
      }
      completed.push(job.value);
    });

    queue.enqueue({ value: 1 });
    queue.enqueue({ value: 2, requestId: 'sync-once' });
    queue.enqueue({ value: 3 });
    queue.enqueue({ value: 4, requestId: 'export' });
    queue.enqueue({ value: 5 });
    first.resolve();
    await queue.whenIdle();

    expect(completed).toEqual([1, 2, 4, 5]);
  });

  it('reads a cancel posted while the job before ran before it starts a queued background job (#2463)', async () => {
    // The race: a row's background solve is queued behind a running job;
    // the user's solve starts, so the main thread posts a cancel of it and
    // then the user's solve. Both messages wait while the running job
    // finishes. The queue used to start the background job in the same
    // promise continuation, before the worker read the cancel.
    const first = deferred();
    const cancelled = new Set<string>();
    const started: string[] = [];
    const queue = new GeometryWorkerQueue<Job>(async (job) => {
      // As `execute` does: a job cancelled while queued is skipped.
      if (job.requestId && cancelled.delete(job.requestId)) return;
      started.push(job.requestId ?? 'broadcast');
      if (job.value === 1) await first.promise;
    });
    queue.enqueue({ value: 1, requestId: 'running' });
    queue.enqueue({ value: 2, requestId: 'row-solve', background: true });
    await Promise.resolve();
    expect(started).toEqual(['running']);
    // The worker's next messages, in the order the main thread posted them,
    // dispatched as tasks once the running job yields the thread.
    setTimeout(() => {
      cancelled.add('row-solve');
      queue.enqueue({ value: 3, requestId: 'user-solve' });
    }, 0);
    first.resolve();
    await queue.whenIdle();
    expect(started).toEqual(['running', 'user-solve']);
  });

  describe('after a long foreground job (#2550)', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('reads a cancel and the user’s solve posted during the job before starting a background job that already waited once', async () => {
      // The race: the row's background solve spends its one wait before an
      // export arrives; the export then runs first, and while its
      // synchronous kernel work holds the thread the main thread posts a
      // cancel of the row's solve and then the user's own solve. The queue
      // used to start the row's solve as the export finished, its wait
      // already spent, before the worker read either message.
      vi.useFakeTimers();
      const exporting = deferred();
      const cancelled = new Set<string>();
      const started: string[] = [];
      const queue = new GeometryWorkerQueue<Job>(async (job) => {
        if (job.requestId && cancelled.delete(job.requestId)) return;
        started.push(job.requestId ?? 'broadcast');
        if (job.requestId === 'export') await exporting.promise;
      });
      queue.enqueue({ value: 1, requestId: 'row-solve', background: true });
      // The export's message, read during the row's wait.
      queue.enqueue({ value: 2, requestId: 'export' });
      await vi.advanceTimersByTimeAsync(0);
      expect(started).toEqual(['export']);
      // Posted while the export runs; dispatched once it yields the thread.
      setTimeout(() => {
        cancelled.add('row-solve');
        queue.enqueue({ value: 3, requestId: 'user-solve' });
      }, 0);
      exporting.resolve();
      const idle = queue.whenIdle();
      await vi.runAllTimersAsync();
      await idle;
      expect(started).toEqual(['export', 'user-solve']);
    });

    it('still runs a background job nobody cancelled once the jobs ahead of it are done', async () => {
      vi.useFakeTimers();
      const exporting = deferred();
      const started: string[] = [];
      const queue = new GeometryWorkerQueue<Job>(async (job) => {
        started.push(job.requestId ?? 'broadcast');
        if (job.requestId === 'export') await exporting.promise;
      });
      queue.enqueue({ value: 1, requestId: 'row-solve', background: true });
      queue.enqueue({ value: 2, requestId: 'export' });
      await vi.advanceTimersByTimeAsync(0);
      setTimeout(() => {
        queue.enqueue({ value: 3, requestId: 'user-solve' });
      }, 0);
      exporting.resolve();
      const idle = queue.whenIdle();
      await vi.runAllTimersAsync();
      await idle;
      expect(started).toEqual(['export', 'user-solve', 'row-solve']);
    });
  });

  it('runs background work behind the user’s requests and the live broadcast', async () => {
    const first = deferred();
    const started: number[] = [];
    const queue = new GeometryWorkerQueue<Job>(async (job) => {
      started.push(job.value);
      if (job.value === 1) await first.promise;
    });
    queue.enqueue({ value: 1, requestId: 'running' });
    queue.enqueue({ value: 2, requestId: 'row', background: true });
    queue.enqueue({ value: 3 });
    queue.enqueue({ value: 4, requestId: 'user' });
    first.resolve();
    await queue.whenIdle();
    expect(started).toEqual([1, 4, 3, 2]);
  });

  it('holds a request only while it is queued or running', async () => {
    const first = deferred();
    const queue = new GeometryWorkerQueue<Job>(async (job) => {
      if (job.value === 1) await first.promise;
    });
    queue.enqueue({ value: 1, requestId: 'a' });
    queue.enqueue({ value: 2, requestId: 'b' });
    expect(queue.holds('a')).toBe(true);
    expect(queue.holds('b')).toBe(true);
    first.resolve();
    await queue.whenIdle();
    // A cancel of either now would be late: nothing is left to cancel.
    expect(queue.holds('a')).toBe(false);
    expect(queue.holds('b')).toBe(false);
  });
});
