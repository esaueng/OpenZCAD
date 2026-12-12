/**
 * When the geometry worker reads and writes persisted kernel sessions (see
 * `lib/kernelSessionStore.ts` and the adapter's
 * `exact-session-snapshot.ts`).
 *
 * - **Only the user's own local projects.** The worker calls into this
 *   class only for syncs the app marks `persistSession`: a document this
 *   device keeps as the current user's own project. A shared link's model,
 *   someone else's project and one-off rebuilds never offer or capture, and
 *   such a sync (or a `session-policy` turning it off for the live
 *   project) {@link KernelSessionPersistence.forget}s whatever was
 *   scheduled. Returning to the library after a save can instead finish
 *   the last eligible capture (see {@link KernelSessionPersistence.close}).
 * - **Offer**: the first sync of a project this worker's history kernel does
 *   not hold reads the stored session for that exact content and build, and
 *   hands it to the adapter, which restores it only if it matches and
 *   publishes it only once its projection does. A cancelled restore (the
 *   project switched, the job was superseded) leaves the record as it is.
 * - **Replacement**: a restore that failed for any other reason (damage,
 *   memory, the kernel, its code failing to load) replayed the history, and
 *   its record is not trusted as stored again: the replay's capture is an
 *   ordinary save that overwrites it, though that content is stored. The
 *   store counts the failures of the row's content and build
 *   (`noteRestoreFailure`): a second failure without a restore between them,
 *   whichever tab saved the row in between, replaces it with a rejection
 *   marker, so the same state is neither offered nor written again. A
 *   restore resets the count (`touch`).
 * - **Other tabs** share the store with one row per project: the last
 *   write stands, as for any capture.
 * - **Capture**: off the critical path. After a live, complete result
 *   (never a draft display or a transient one) the worker waits until it
 *   has been idle for {@link KERNEL_SESSION_IDLE_MS}, normally at most once per
 *   {@link KERNEL_SESSION_MIN_INTERVAL_MS} per project, then asks the
 *   adapter for its state. The adapter answers null unless the history
 *   kernel is still exactly that result. Content already stored is not
 *   written again.
 * - **Warm-up**: a restored kernel holds a single checkpoint, at the last
 *   feature. Once the worker has been idle for
 *   {@link KERNEL_SESSION_WARMUP_IDLE_MS}, the adapter replays the history in
 *   a second kernel and swaps it in when complete, so later edits of earlier
 *   features restore a nearby checkpoint. Any new work cancels it at the
 *   next feature boundary and it waits for the next idle moment. Every live
 *   result names the document it warms (a draft drops it until its
 *   refinement), so it never replays a superseded revision.
 * - **Compaction**: the same warm-up runs when the adapter reports a worn
 *   arena (`historyArenaWear` in the adapter: a long session's retired
 *   slots), which frees the old kernel. It stores nothing, so the worker
 *   schedules it for every live project, persisted or not; `forget` still
 *   drops it with a closed project.
 */
import type {
  ExactKernelAdapter,
  PersistedHistorySession
} from '@openzcad/kernel-adapter/exact';
import type { BodyId, ProjectDocument } from '@openzcad/shared';

export const KERNEL_SESSION_IDLE_MS = 1_500;
export const KERNEL_SESSION_WARMUP_IDLE_MS = 2_000;
export const KERNEL_SESSION_MIN_INTERVAL_MS = 10_000;
/** A stalled read never holds a reopen back longer than this. */
export const KERNEL_SESSION_LOAD_BUDGET_MS = 1_500;

type SessionAdapter = Pick<
  ExactKernelAdapter,
  | 'hasHistoryFor'
  | 'captureHistorySession'
  | 'needsHistoryWarmup'
  | 'warmHistory'
>;

export interface KernelSessionPersistenceDeps {
  /** Null disables persistence (an unidentified build or no snapshots). */
  identity(): string | null;
  load(
    projectId: string,
    contentKey: string,
    identity: string,
    observe: (writeId: string | undefined) => void
  ): Promise<PersistedHistorySession | null>;
  save(entry: {
    projectId: string;
    contentKey: string;
    identity: string;
    bytes: number;
    session: PersistedHistorySession;
    writeId: string;
    expectedWriteId?: string | null;
  }): Promise<boolean>;
  /**
   * The stored session of that content and build failed to restore: counts
   * it, and rejects that content and build (never stored again) at the
   * second failure without a restore between them.
   */
  noteRestoreFailure(
    projectId: string,
    contentKey: string,
    identity: string
  ): Promise<'rejected' | 'retry'>;
  /** The stored session of that content and build restored. */
  touch(projectId: string, contentKey: string, identity: string): Promise<void>;
  isSession(value: unknown): value is PersistedHistorySession;
  estimateBytes(session: PersistedHistorySession): number;
  /**
   * The store's bound on one session. A session its stored measurements
   * would push past it is saved without them: a restore then measures,
   * which beats replaying.
   */
  maxBytes?: number;
  /** Counts work requests; idle work stops when it changes. */
  workSerial(): number;
  /** Resolves behind messages already posted by the foreground. */
  readBarrier(): Promise<void>;
  /** Lets the worker receive messages between a warm-up's features. */
  yieldControl(): () => Promise<void> | void;
  now(): number;
  setTimer(callback: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
  /** Session-local diagnostics: identifiers and sizes, never contents. */
  report?(event: KernelSessionEvent): void;
}

export type KernelSessionEvent =
  | { kind: 'capture'; stored: boolean; bytes: number; ms: number }
  | { kind: 'warmup'; warmed: boolean; ms: number };

interface PendingCapture {
  adapter: SessionAdapter;
  document: ProjectDocument;
  contentKey: string;
  /** On close, any further foreground request preempts the snapshot. */
  closeSerial?: number;
}

export class KernelSessionPersistence {
  /** Content this worker knows the store holds, per project. */
  // A failed restore invalidates reuse, but its row can still be replaced.
  private readonly observedWrites = new Map<string, string>();
  private readonly stored = new Map<string, string>();
  /**
   * Content the store rejected, per project: a capture of it refused after
   * the verdict still leaves it marked stored, so it is not taken again.
   */
  private readonly rejected = new Map<string, string>();
  /** The content whose session was offered to a project's sync. */
  private readonly offered = new Map<string, string>();
  private readonly lastWriteAt = new Map<string, number>();
  private pending: PendingCapture | null = null;
  /**
   * The latest capture asked for, kept after it runs: a capture refused
   * because the kernel was worn is asked again once a warm-up has compacted
   * that kernel, so the revision is still stored before the project closes.
   */
  private lastRequested: PendingCapture | null = null;
  private timer: unknown;
  private capturing: (PendingCapture & { generation: number }) | null = null;
  private warmup: {
    adapter: SessionAdapter;
    document: ProjectDocument;
    lineageDemand: readonly BodyId[] | undefined;
  } | null = null;
  private warmupTimer: unknown;
  private warming = false;
  /** Bumped by {@link forget}: a capture in flight then stores nothing. */
  private generation = 0;

  constructor(private readonly deps: KernelSessionPersistenceDeps) {}

  /**
   * The stored session to offer this sync, if the adapter does not already
   * hold this project and one is stored for exactly this content and build.
   * Any failure is a miss: the sync replays.
   */
  async offer(
    adapter: SessionAdapter,
    document: ProjectDocument,
    contentKey: string
  ): Promise<PersistedHistorySession | undefined> {
    if (!adapter.hasHistoryFor || adapter.hasHistoryFor(document.projectId))
      return undefined;
    const identity = this.deps.identity();
    if (identity === null) return undefined;
    let timer: unknown;
    try {
      let observed: string | undefined;
      const session = await Promise.race([
        this.deps.load(document.projectId, contentKey, identity, (id) => {
          observed = id;
        }),
        new Promise<null>((resolve) => {
          timer = this.deps.setTimer(
            () => resolve(null),
            KERNEL_SESSION_LOAD_BUDGET_MS
          );
        })
      ]);
      // A late read after the load deadline must not authorize a write.
      if (observed) this.observedWrites.set(document.projectId, observed);
      else this.observedWrites.delete(document.projectId);
      if (!session || !this.deps.isSession(session)) return undefined;
      this.stored.set(document.projectId, contentKey);
      // A stored session, not a rejection marker, is the project's row.
      this.rejected.delete(document.projectId);
      this.offered.set(document.projectId, contentKey);
      return session;
    } catch {
      return undefined;
    } finally {
      this.deps.clearTimer(timer);
    }
  }

  /**
   * What the adapter made of the session offered for `contentKey`: a
   * restore refreshes it; a failure (the history replayed) has the replay
   * captured over it, until the store rejects that content and build at its
   * second failure. A cancelled restore reports no outcome and leaves the
   * record as it is.
   */
  noteOutcome(
    projectId: string,
    contentKey: string,
    outcome: 'restored' | 'rejected' | undefined
  ): void {
    const offered = this.offered.get(projectId);
    this.offered.delete(projectId);
    // Only the session offered for this content has an outcome.
    if (offered !== contentKey || !outcome) return;
    const identity = this.deps.identity();
    if (identity === null) return;
    if (outcome === 'restored') {
      void this.deps
        .touch(projectId, contentKey, identity)
        .catch(() => undefined);
      return;
    }
    // Not trusted as stored: the replay's capture overwrites it.
    this.stored.delete(projectId);
    void this.deps
      .noteRestoreFailure(projectId, contentKey, identity)
      .then((verdict) => {
        if (verdict !== 'rejected') return;
        this.rejected.set(projectId, contentKey);
        // The same content would be captured, stored and fail again on
        // every reopen: the store marked it, and refuses any save of it
        // already in flight. Nothing of it is scheduled here either.
        this.stored.set(projectId, contentKey);
        if (
          this.pending?.document.projectId === projectId &&
          this.pending.contentKey === contentKey
        )
          this.cancel();
      })
      .catch(() => undefined);
  }

  /**
   * The project closed, or the live document is not one to persist (a
   * shared link's model, someone else's project): drops the scheduled
   * capture and warm-up, and a capture already running stores nothing.
   */
  forget(): void {
    this.generation += 1;
    this.lastRequested = null;
    this.cancel();
    this.dropWarmup();
  }

  /**
   * Returning to the library after saving: take the last complete result
   * now, outside the idle throttle. A different write may already be in
   * storage: keep just this target until it settles, without racing writes.
   */
  close(projectId: string, contentKey: string): void {
    const active = this.capturing;
    const pending = this.pending;
    this.lastRequested = null;
    this.dropWarmup();
    if (
      active?.generation === this.generation &&
      active.document.projectId === projectId &&
      active.contentKey === contentKey
    ) {
      active.closeSerial = this.deps.workSerial();
      this.cancel();
      return;
    }
    if (
      pending?.document.projectId !== projectId ||
      pending.contentKey !== contentKey
    ) {
      this.forget();
      return;
    }
    this.cancel();
    this.pending = { ...pending, closeSerial: this.deps.workSerial() };
    if (!active) void this.capture();
  }

  /**
   * `projectId` is the live project now (a broadcast of it): a capture or
   * warm-up still scheduled for another project is dropped, so it neither
   * runs after the switch nor writes that project's session later. A
   * capture already running finishes; it holds that project's own state.
   */
  retain(projectId: string): void {
    if (this.pending && this.pending.document.projectId !== projectId)
      this.cancel();
    if (this.lastRequested?.document.projectId !== projectId)
      this.lastRequested = null;
    if (this.warmup && this.warmup.document.projectId !== projectId)
      this.dropWarmup();
  }

  /** A live, complete result of this content: capture it once idle. */
  schedule(
    adapter: SessionAdapter,
    document: ProjectDocument,
    contentKey: string
  ): void {
    if (!adapter.captureHistorySession) return;
    if (this.stored.get(document.projectId) === contentKey) {
      if (this.pending?.document.projectId === document.projectId)
        this.cancel();
      return;
    }
    this.pending = { adapter, document, contentKey };
    this.lastRequested = this.pending;
    this.arm();
  }

  /**
   * After a live result whose history kernel came from a stored session:
   * rebuild its checkpoint table once idle. A newer result replaces it.
   */
  scheduleWarmup(
    adapter: SessionAdapter,
    document: ProjectDocument,
    lineageDemand: readonly BodyId[] | undefined
  ): void {
    if (
      !adapter.warmHistory ||
      !adapter.needsHistoryWarmup?.(document.projectId)
    ) {
      this.dropWarmup();
      return;
    }
    this.warmup = { adapter, document, lineageDemand };
    this.armWarmup();
  }

  /**
   * Forgets the warm-up target: a live result that is not the one to warm
   * (a draft, whose refinement schedules again; a transient result) must not
   * leave an older revision to be replayed and swapped in.
   */
  dropWarmup(): void {
    this.warmup = null;
    if (this.warmupTimer !== undefined) this.deps.clearTimer(this.warmupTimer);
    this.warmupTimer = undefined;
  }

  private armWarmup(): void {
    if (!this.warmup) return;
    if (this.warmupTimer !== undefined) this.deps.clearTimer(this.warmupTimer);
    const serial = this.deps.workSerial();
    this.warmupTimer = this.deps.setTimer(() => {
      this.warmupTimer = undefined;
      if (serial !== this.deps.workSerial() || this.capturing || this.warming) {
        this.armWarmup();
        return;
      }
      void this.warm(serial);
    }, KERNEL_SESSION_WARMUP_IDLE_MS);
  }

  private async warm(serial: number): Promise<void> {
    const warmup = this.warmup;
    if (!warmup) return;
    const { adapter, document, lineageDemand } = warmup;
    if (!adapter.needsHistoryWarmup?.(document.projectId)) {
      this.warmup = null;
      return;
    }
    this.warming = true;
    const started = this.deps.now();
    try {
      const warmed = await adapter.warmHistory!(document, {
        cancellation: { isCancelled: () => serial !== this.deps.workSerial() },
        yieldControl: this.deps.yieldControl(),
        ...(lineageDemand ? { lineageDemand } : {})
      });
      this.deps.report?.({
        kind: 'warmup',
        warmed,
        ms: Math.round(this.deps.now() - started)
      });
      // Done, or refused without new work (the kernel no longer holds this
      // document, a failure): nothing left to retry for this target.
      if (
        this.warmup === warmup &&
        (warmed || serial === this.deps.workSerial())
      )
        this.warmup = null;
      // A capture of this document may have been refused while the kernel
      // was worn; the compacted kernel holds the same state, so ask again
      // (a no-op when that content is already stored).
      const requested = this.lastRequested;
      if (
        warmed &&
        requested?.document === document &&
        serial === this.deps.workSerial()
      )
        this.schedule(requested.adapter, document, requested.contentKey);
    } catch {
      // Idle work: a failure leaves the restored kernel as it was.
      if (this.warmup === warmup) this.warmup = null;
    } finally {
      this.warming = false;
    }
    // Cancelled or superseded: try again at the next idle moment.
    if (this.warmup) this.armWarmup();
  }

  /** Drops a scheduled capture (another project, a disposed kernel). */
  cancel(): void {
    this.pending = null;
    if (this.timer !== undefined) this.deps.clearTimer(this.timer);
    this.timer = undefined;
  }

  private arm(): void {
    const pending = this.pending;
    if (!pending) return;
    if (this.timer !== undefined) this.deps.clearTimer(this.timer);
    const lastWrite = this.lastWriteAt.get(pending.document.projectId);
    const delay = Math.max(
      KERNEL_SESSION_IDLE_MS,
      lastWrite === undefined
        ? 0
        : lastWrite + KERNEL_SESSION_MIN_INTERVAL_MS - this.deps.now()
    );
    const serial = this.deps.workSerial();
    this.timer = this.deps.setTimer(() => {
      this.timer = undefined;
      // Overtaken by new work: wait for the next idle moment. A newer
      // result replaces `pending` through `schedule`.
      if (serial !== this.deps.workSerial() || this.capturing) {
        this.arm();
        return;
      }
      void this.capture();
    }, delay);
  }

  private async capture(): Promise<void> {
    const pending = this.pending;
    this.cancel();
    if (!pending) return;
    const identity = this.deps.identity();
    if (identity === null) return;
    const { adapter, document, contentKey } = pending;
    const active = { ...pending, generation: this.generation };
    const current = () =>
      active.generation === this.generation &&
      (active.closeSerial === undefined ||
        active.closeSerial === this.deps.workSerial());
    if (!current()) return;
    this.capturing = active;
    try {
      // Even a capture started at idle can become a close capture while
      // the adapter awaits its module. Read queued input before serializing.
      let session = await adapter.captureHistorySession!(document, async () => {
        if (!current()) return false;
        if (active.closeSerial !== undefined) await this.deps.readBarrier();
        return current();
      });
      // Not the kernel's current state any more, or not snapshotable: the
      // next complete result schedules again. Forgotten meanwhile (closed,
      // or no longer a document to persist): nothing is stored.
      if (!session || !current()) return;
      this.lastWriteAt.set(document.projectId, this.deps.now());
      let bytes = this.deps.estimateBytes(session);
      if (
        this.deps.maxBytes !== undefined &&
        bytes > this.deps.maxBytes &&
        session.measurements
      ) {
        const {
          measurements: _measurements,
          measurementsDigest: _digest,
          ...rest
        } = session;
        session = rest;
        bytes = this.deps.estimateBytes(session);
      }
      const started = this.deps.now();
      const writeId = crypto.randomUUID();
      const saved = await this.deps.save({
        writeId,
        projectId: document.projectId,
        contentKey,
        identity,
        bytes,
        session,
        // Once the tab releases its claim, only replace the row this
        // worker restored or wrote, including a just-settled older write.
        ...(active.closeSerial === undefined
          ? {}
          : {
              expectedWriteId:
                this.observedWrites.get(document.projectId) ?? null
            })
      });
      this.deps.report?.({
        kind: 'capture',
        stored: saved,
        bytes,
        ms: Math.round(this.deps.now() - started)
      });
      if (saved) {
        this.observedWrites.set(document.projectId, writeId);
        this.stored.set(document.projectId, contentKey);
        // The saved row replaced any rejection marker: content rejected
        // before is an ordinary capture again.
        this.rejected.delete(document.projectId);
      } else if (this.rejected.get(document.projectId) !== contentKey)
        this.stored.delete(document.projectId);
    } catch {
      // Storage is best effort; a reopen without a session replays.
    } finally {
      this.capturing = null;
      if (this.pending?.closeSerial !== undefined) void this.capture();
    }
  }
}
