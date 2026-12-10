import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeometryWorkerQueue, MessageBarrier } from './geometryWorkerQueue';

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

/**
 * The worker's message port, driven by the test (#2974). The main thread's
 * messages wait in `inbox` in the order they were posted until `deliver`
 * dispatches them, one task each. A barrier the worker posts is echoed by
 * the main thread as it reads it: behind whatever it posted before.
 */
function workerPort() {
  const inbox: (() => void)[] = [];
  const barriers: number[] = [];
  const barrier = new MessageBarrier((message) => {
    barriers.push(message.id);
    inbox.push(() => barrier.settle(message.id));
  });
  return {
    barriers,
    wait: () => barrier.wait(),
    /** The main thread posts a message the worker reads as `read`. */
    post(read: () => void) {
      inbox.push(read);
    },
    /** The worker reads its waiting messages, in order, to the last. */
    async deliver() {
      while (inbox.length > 0) {
        inbox.shift()!();
        await settled();
      }
    }
  };
}

/** Lets every promise continuation already due run. */
async function settled() {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

/** A port whose main thread has posted nothing: every read is immediate. */
function idlePort() {
  return () => Promise.resolve();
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
    }, idlePort());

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
    }, idlePort());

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
    const port = workerPort();
    const first = deferred();
    const cancelled = new Set<string>();
    const started: string[] = [];
    const queue = new GeometryWorkerQueue<Job>(async (job) => {
      // As `execute` does: a job cancelled while queued is skipped.
      if (job.requestId && cancelled.delete(job.requestId)) return;
      started.push(job.requestId ?? 'broadcast');
      if (job.value === 1) await first.promise;
    }, port.wait);
    queue.enqueue({ value: 1, requestId: 'running' });
    queue.enqueue({ value: 2, requestId: 'row-solve', background: true });
    await settled();
    expect(started).toEqual(['running']);
    // The worker's next messages, in the order the main thread posted them,
    // dispatched once the running job yields the thread.
    port.post(() => cancelled.add('row-solve'));
    port.post(() => queue.enqueue({ value: 3, requestId: 'user-solve' }));
    first.resolve();
    const idle = queue.whenIdle();
    await settled();
    expect(started).toEqual(['running']);
    await port.deliver();
    await idle;
    expect(started).toEqual(['running', 'user-solve']);
  });

  describe('when the browser serves its timers before the waiting messages (#2974)', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('starts a background job only once the cancel and the user’s solve posted before it are read', async () => {
      // The race: the zero-delay timer the queue used to wait on could
      // fire before the worker's waiting messages, since the HTML event
      // loop picks which task queue it serves next. Here every timer fires
      // first; the row's solve must still not start before its cancel.
      vi.useFakeTimers();
      const port = workerPort();
      const first = deferred();
      const cancelled = new Set<string>();
      const started: string[] = [];
      const queue = new GeometryWorkerQueue<Job>(async (job) => {
        if (job.requestId && cancelled.delete(job.requestId)) return;
        started.push(job.requestId ?? 'broadcast');
        if (job.value === 1) await first.promise;
      }, port.wait);
      queue.enqueue({ value: 1, requestId: 'running' });
      queue.enqueue({ value: 2, requestId: 'row-solve', background: true });
      port.post(() => cancelled.add('row-solve'));
      port.post(() => queue.enqueue({ value: 3, requestId: 'user-solve' }));
      first.resolve();
      const idle = queue.whenIdle();
      await vi.runAllTimersAsync();
      expect(started).toEqual(['running']);
      expect(port.barriers).toHaveLength(1);
      await port.deliver();
      await idle;
      expect(started).toEqual(['running', 'user-solve']);
    });

    it('runs foreground work that arrives during the read without waiting for it', async () => {
      // The user's request must not wait for the main thread's echo: it
      // runs at once, and the row's solve reads again behind it.
      const port = workerPort();
      const started: string[] = [];
      const queue = new GeometryWorkerQueue<Job>(async (job) => {
        started.push(job.requestId ?? 'broadcast');
      }, port.wait);
      queue.enqueue({ value: 1, requestId: 'row-solve', background: true });
      await settled();
      expect(port.barriers).toEqual([1]);
      // Read by the worker on its own, before the echo of the first read.
      queue.enqueue({ value: 2, requestId: 'user-solve' });
      queue.enqueue({ value: 3 });
      await settled();
      expect(started).toEqual(['user-solve', 'broadcast']);
      // The first read was spent by the work that ran; a second is taken.
      expect(port.barriers).toEqual([1, 2]);
      await port.deliver();
      await queue.whenIdle();
      expect(started).toEqual(['user-solve', 'broadcast', 'row-solve']);
    });

    it('does not count a read as taken when another background job arrives during it', async () => {
      const port = workerPort();
      const started: string[] = [];
      const queue = new GeometryWorkerQueue<Job>(async (job) => {
        started.push(job.requestId ?? 'broadcast');
      }, port.wait);
      queue.enqueue({ value: 1, requestId: 'row-a', background: true });
      await settled();
      queue.enqueue({ value: 2, requestId: 'row-b', background: true });
      await settled();
      expect(started).toEqual([]);
      expect(port.barriers).toEqual([1]);
      await port.deliver();
      await queue.whenIdle();
      expect(started).toEqual(['row-a', 'row-b']);
    });

    it('fails open when the read cannot be taken', async () => {
      const started: string[] = [];
      const queue = new GeometryWorkerQueue<Job>(
        async (job) => {
          started.push(job.requestId ?? 'broadcast');
        },
        () => {
          throw new Error('The port is closed.');
        }
      );
      queue.enqueue({ value: 1, requestId: 'row-solve', background: true });
      await queue.whenIdle();
      expect(started).toEqual(['row-solve']);
    });
  });

  describe('after a long foreground job (#2550)', () => {
    it('reads a cancel and the user’s solve posted during the job before starting a background job that already waited once', async () => {
      // The race: the row's background solve spends its one wait before an
      // export arrives; the export then runs first, and while its
      // synchronous kernel work holds the thread the main thread posts a
      // cancel of the row's solve and then the user's own solve. The queue
      // used to start the row's solve as the export finished, its wait
      // already spent, before the worker read either message.
      const port = workerPort();
      const exporting = deferred();
      const cancelled = new Set<string>();
      const started: string[] = [];
      const queue = new GeometryWorkerQueue<Job>(async (job) => {
        if (job.requestId && cancelled.delete(job.requestId)) return;
        started.push(job.requestId ?? 'broadcast');
        if (job.requestId === 'export') await exporting.promise;
      }, port.wait);
      queue.enqueue({ value: 1, requestId: 'row-solve', background: true });
      // The export's message, posted before the main thread saw the row's
      // read, so read ahead of its echo.
      port.post(() => queue.enqueue({ value: 2, requestId: 'export' }));
      await port.deliver();
      expect(started).toEqual(['export']);
      // Posted while the export runs; dispatched once it yields the thread.
      port.post(() => cancelled.add('row-solve'));
      port.post(() => queue.enqueue({ value: 3, requestId: 'user-solve' }));
      exporting.resolve();
      const idle = queue.whenIdle();
      await settled();
      expect(started).toEqual(['export']);
      await port.deliver();
      await idle;
      expect(started).toEqual(['export', 'user-solve']);
    });

    it('still runs a background job nobody cancelled once the jobs ahead of it are done', async () => {
      const port = workerPort();
      const exporting = deferred();
      const started: string[] = [];
      const queue = new GeometryWorkerQueue<Job>(async (job) => {
        started.push(job.requestId ?? 'broadcast');
        if (job.requestId === 'export') await exporting.promise;
      }, port.wait);
      queue.enqueue({ value: 1, requestId: 'row-solve', background: true });
      port.post(() => queue.enqueue({ value: 2, requestId: 'export' }));
      await port.deliver();
      port.post(() => queue.enqueue({ value: 3, requestId: 'user-solve' }));
      exporting.resolve();
      const idle = queue.whenIdle();
      await port.deliver();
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
    }, idlePort());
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
    }, idlePort());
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

describe('MessageBarrier', () => {
  it('settles each read only on its own echo', async () => {
    const posted: number[] = [];
    const barrier = new MessageBarrier((message) => posted.push(message.id));
    const read: number[] = [];
    void barrier.wait().then(() => read.push(1));
    void barrier.wait().then(() => read.push(2));
    expect(posted).toEqual([1, 2]);
    barrier.settle(2);
    // An echo of a barrier never posted, or one already settled, is ignored.
    barrier.settle(7);
    barrier.settle(2);
    await settled();
    expect(read).toEqual([2]);
    barrier.settle(1);
    await settled();
    expect(read).toEqual([2, 1]);
  });
});
