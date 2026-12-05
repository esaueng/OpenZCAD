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
 *   scheduled, as closing the project does.
 * - **Offer**: the first sync of a project this worker's history kernel does
 *   not hold reads the stored session for that exact content and build, and
 *   hands it to the adapter, which restores it only if it matches and
 *   publishes it only once its projection does. A cancelled restore (the
 *   project switched, the job was superseded) leaves the record as it is.
 * - **Replacement**: a restore that failed for any other reason (damage,
 *   memory, the kernel, its code failing to load) replayed the history, and
 *   its record is not trusted as stored again: the replay's capture
 *   overwrites it, flagged `recaptured`, even though that content is
 *   stored. Only when such a replacement fails to restore too is the
 *   content and build rejected: a marker takes its place, so the same state
 *   is neither offered nor written again. A replacement that restores is
 *   trusted again (`touch` drops the flag).
 * - **Other tabs** share the store. The touch, the rejection and the
 *   replacement that follow an offer name the row it loaded (its `token`)
 *   and write nothing once another tab has restored, replaced or rejected
 *   it: a stale flag never rejects another tab's newer session, a restore
 *   of the original never trusts another tab's replacement, and a late
 *   replacement never overwrites a newer revision.
 * - **Capture**: off the critical path. After a live, complete result
 *   (never a draft display or a transient one) the worker waits until it
 *   has been idle for {@link KERNEL_SESSION_IDLE_MS}, at most once per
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
    identity: string
  ): Promise<{
    session: PersistedHistorySession;
    /** It replaced a session of this content and build that failed. */
    recaptured: boolean;
    /** Names the stored row as loaded, for the writes that follow. */
    token: string;
  } | null>;
  save(entry: {
    projectId: string;
    contentKey: string;
    identity: string;
    bytes: number;
    session: PersistedHistorySession;
    /**
     * The token of a loaded session that failed to restore: this capture
     * replaces exactly that row, flagged `recaptured`, or nothing.
     */
    replaces?: string;
  }): Promise<boolean>;
  /**
   * A replacement session of that content and build failed to restore as
   * well: never store it again, unless the row changed since it was loaded
   * (resolves false).
   */
  reject(
    projectId: string,
    contentKey: string,
    identity: string,
    expected: string
  ): Promise<boolean>;
  /**
   * The session loaded as `expected` restored: refreshes it and trusts it
   * again, unless the row changed since (resolves false).
   */
  touch(projectId: string, expected: string): Promise<boolean>;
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
}

export class KernelSessionPersistence {
  /** Content this worker knows the store holds, per project. */
  private readonly stored = new Map<string, string>();
  /** The session offered to a project's sync, until its outcome. */
  private readonly offered = new Map<
    string,
    { contentKey: string; recaptured: boolean; token: string }
  >();
  /**
   * Content whose stored session failed to restore, per project, and that
   * session's token: the next capture of it replaces exactly that row.
   */
  private readonly replacing = new Map<
    string,
    { contentKey: string; token: string }
  >();
  private readonly lastWriteAt = new Map<string, number>();
  private pending: PendingCapture | null = null;
  /**
   * The latest capture asked for, kept after it runs: a capture refused
   * because the kernel was worn is asked again once a warm-up has compacted
   * that kernel, so the revision is still stored before the project closes.
   */
  private lastRequested: PendingCapture | null = null;
  private timer: unknown;
  private capturing = false;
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
      const loaded = await Promise.race([
        this.deps.load(document.projectId, contentKey, identity),
        new Promise<null>((resolve) => {
          timer = this.deps.setTimer(
            () => resolve(null),
            KERNEL_SESSION_LOAD_BUDGET_MS
          );
        })
      ]);
      if (!loaded || !this.deps.isSession(loaded.session)) {
        // A miss: whatever this worker last knew it stored is gone (another
        // tab evicted or replaced it), so a replay is captured again.
        this.stored.delete(document.projectId);
        return undefined;
      }
      this.stored.set(document.projectId, contentKey);
      this.offered.set(document.projectId, {
        contentKey,
        recaptured: loaded.recaptured === true,
        token: loaded.token
      });
      return loaded.session;
    } catch {
      this.stored.delete(document.projectId);
      return undefined;
    } finally {
      this.deps.clearTimer(timer);
    }
  }

  /**
   * What the adapter made of the session offered for `contentKey`: a
   * restore refreshes it; a failure (the history replayed) has the replay
   * captured in its place, or rejects that content and build when the
   * session was itself such a replacement. A cancelled restore reports no
   * outcome and leaves the record as it is.
   */
  noteOutcome(
    projectId: string,
    contentKey: string,
    outcome: 'restored' | 'rejected' | undefined
  ): void {
    const offered = this.offered.get(projectId);
    this.offered.delete(projectId);
    // Only the session offered for this content has an outcome.
    if (!offered || offered.contentKey !== contentKey) return;
    if (outcome === 'restored') {
      void this.deps.touch(projectId, offered.token).catch(() => undefined);
    } else if (outcome === 'rejected') {
      if (offered.recaptured) {
        // The replacement failed as its predecessor did: the same content
        // would be captured, stored and fail again on every reopen. Mark
        // it instead, here and in the store.
        this.replacing.delete(projectId);
        this.stored.set(projectId, contentKey);
        if (this.pending?.document.projectId === projectId) this.cancel();
        const identity = this.deps.identity();
        if (identity !== null)
          void this.deps
            .reject(projectId, contentKey, identity, offered.token)
            .catch(() => undefined);
      } else {
        // The record is not trusted as stored: the replay's capture
        // overwrites it, though the store holds that content.
        this.stored.delete(projectId);
        this.replacing.set(projectId, { contentKey, token: offered.token });
      }
    }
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
    this.pending = null;
    if (!pending) return;
    const identity = this.deps.identity();
    if (identity === null) return;
    const { adapter, document, contentKey } = pending;
    // Stored since it was scheduled (an earlier capture of the same content
    // landed, or a refused replacement left another tab's row standing):
    // nothing to write, and nothing to write over.
    const alreadyStored = () =>
      this.stored.get(document.projectId) === contentKey;
    if (alreadyStored()) return;
    const generation = this.generation;
    this.capturing = true;
    try {
      let session = await adapter.captureHistorySession!(document);
      // Not the kernel's current state any more, or not snapshotable: the
      // next complete result schedules again. Forgotten meanwhile (closed,
      // or no longer a document to persist): nothing is stored.
      if (!session || generation !== this.generation || alreadyStored()) return;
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
      const replacing = this.replacing.get(document.projectId);
      const replaces =
        replacing?.contentKey === contentKey ? replacing.token : undefined;
      const saved = await this.deps.save({
        projectId: document.projectId,
        contentKey,
        identity,
        bytes,
        session,
        ...(replaces !== undefined ? { replaces } : {})
      });
      this.deps.report?.({
        kind: 'capture',
        stored: saved,
        bytes,
        ms: Math.round(this.deps.now() - started)
      });
      if (saved) {
        this.stored.set(document.projectId, contentKey);
        // The store's record is this capture now, whatever it replaced.
        this.replacing.delete(document.projectId);
      } else if (replaces !== undefined) {
        // The failed row changed meanwhile: another tab restored, replaced
        // or rejected it, or saved a newer revision. Its record stands; this
        // content is not written over it.
        this.replacing.delete(document.projectId);
        this.stored.set(document.projectId, contentKey);
      } else this.stored.delete(document.projectId);
    } catch {
      // Storage is best effort; a reopen without a session replays.
    } finally {
      this.capturing = false;
    }
  }
}
