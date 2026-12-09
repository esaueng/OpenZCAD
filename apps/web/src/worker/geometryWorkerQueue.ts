/** A worker job with caller-owned requests distinguished from broadcasts. */
export interface QueuedGeometryJob {
  requestId?: string;
  /**
   * F06 (#2463): work nobody waits on (a configuration row's background
   * check). It runs behind every other job, and only once the messages
   * already sent to the worker have been read, so a cancel of it, or the
   * user's own request, posted while the job before it ran, comes first.
   * The read is taken again right before it starts whenever another job
   * ran since its last one (#2550): a long export's synchronous work holds
   * back every message posted meanwhile.
   */
  background?: boolean;
}

/** A macrotask: the worker reads its waiting messages before it runs. */
function afterWaitingMessages(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Serializes kernel work while retaining only the newest queued broadcast.
 * Caller-owned jobs are never coalesced: every syncOnce/export promise must
 * receive exactly one terminal result even during a live rebuild storm.
 */
export class GeometryWorkerQueue<TJob extends QueuedGeometryJob> {
  private readonly explicitJobs: TJob[] = [];
  private pendingBroadcast: TJob | null = null;
  private running = false;
  private current: TJob | null = null;
  /** Jobs started so far: a background job's wait is good until the next. */
  private started = 0;
  /**
   * Each background job's last wait for the messages before it, as the
   * count of jobs started then. It may start only while that is current.
   */
  private readonly yieldedAt = new WeakMap<TJob, number>();
  private readonly idleWaiters = new Set<() => void>();

  constructor(
    private readonly run: (job: TJob) => Promise<void>,
    private readonly waitForMessages: () => Promise<void> = afterWaitingMessages
  ) {}

  enqueue(job: TJob): void {
    if (job.requestId) {
      this.explicitJobs.push(job);
    } else {
      this.pendingBroadcast = job;
    }
    void this.drain();
  }

  /**
   * Whether the job of `requestId` is queued or running: a cancel of any
   * other one is late and has nothing left to cancel.
   */
  holds(requestId: string): boolean {
    return (
      this.current?.requestId === requestId ||
      this.explicitJobs.some((job) => job.requestId === requestId)
    );
  }

  whenIdle(): Promise<void> {
    if (!this.running && !this.hasQueuedJob()) {
      return Promise.resolve();
    }
    return new Promise((resolve) => this.idleWaiters.add(resolve));
  }

  private hasQueuedJob(): boolean {
    return this.explicitJobs.length > 0 || this.pendingBroadcast !== null;
  }

  /** Caller-owned work first, then the live broadcast, then background. */
  private nextJob(): TJob | null {
    const index = this.explicitJobs.findIndex((job) => !job.background);
    if (index >= 0) return this.explicitJobs.splice(index, 1)[0]!;
    const broadcast = this.pendingBroadcast;
    if (broadcast) {
      this.pendingBroadcast = null;
      return broadcast;
    }
    return this.explicitJobs.shift() ?? null;
  }

  private async drain(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    try {
      while (this.hasQueuedJob()) {
        const job = this.nextJob();
        if (!job) continue;
        if (job.background && this.yieldedAt.get(job) !== this.started) {
          // Back at the head of the background jobs while the worker reads
          // what was posted meanwhile; anything else that arrived goes
          // first, and a cancelled job is skipped when it surfaces. A wait
          // taken before another job ran is spent (#2550): that job's
          // synchronous kernel work kept the messages posted during it
          // unread, so the worker reads again.
          this.yieldedAt.set(job, this.started);
          this.explicitJobs.unshift(job);
          await this.waitForMessages();
          continue;
        }
        this.current = job;
        this.started += 1;
        try {
          await this.run(job);
        } finally {
          this.current = null;
        }
      }
    } finally {
      this.running = false;
      if (this.hasQueuedJob()) {
        void this.drain();
      } else {
        for (const resolve of this.idleWaiters) {
          resolve();
        }
        this.idleWaiters.clear();
      }
    }
  }
}
