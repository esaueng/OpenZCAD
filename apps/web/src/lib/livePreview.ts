/**
 * Single-in-flight preview coalescing for direct-manipulation drags.
 *
 * A drag emits values far faster than the exact kernel can rebuild, so only
 * one rebuild is ever in flight and only the newest requested value survives
 * the wait. Progressive consumers can present completed work from the same
 * gesture while its next value is pending. Queued intermediate values are
 * dropped because they describe positions the pointer has already passed.
 *
 * When a rebuild is slow enough to feel bad, the previewer reports it once.
 * A consumer that opts out of `continueAfterSlow` then stops previewing for
 * the rest of the gesture; one that opts in keeps rebuilding at whatever rate
 * the kernel allows, and `lagging` says whether the geometry is behind the
 * hand. Dragging works either way; release commits the final value.
 *
 * Release is where a slow rebuild costs most. The geometry worker serialises
 * kernel work and cannot abandon a rebuild it has started, so a commit queued
 * behind a preview waits for that preview first. Two things keep that to one
 * rebuild: `running` hands a commit at the same value the rebuild already in
 * flight, and on a body whose earlier rebuilds were slow, or that is
 * predictably slow before any (`expectedFrameMs`), `slowSettleMs` holds
 * rebuilds until the hand rests, so a release mid-motion finds no stale
 * rebuild ahead of it.
 */

/** A rebuild slower than this ends live preview for the current gesture. */
const DEFAULT_SLOW_FRAME_MS = 400;

/**
 * A release owns this work. Let the preview yield its single in-flight slot
 * as soon as the hand moves, even if the release has yet to answer.
 */
export async function borrowPreviewResult<T>(
  result: Promise<T>,
  signal: AbortSignal
): Promise<T> {
  let cancel: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(new DOMException('Preview cancelled.', 'AbortError'));
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    return await Promise.race([cancelled, result]);
  } finally {
    signal.removeEventListener('abort', cancel!);
  }
}

export interface LivePreviewOptions<TDocument, TDerived> {
  /** Builds the document to preview, or null when the value cannot apply. */
  build(value: number): TDocument | null;
  /** Rebuilds derived geometry. Rejection just skips the frame. */
  derive(document: TDocument, signal: AbortSignal): Promise<TDerived>;
  /** Cancel obsolete worker frames instead of completing their analysis. */
  cancelSuperseded?: boolean;
  /** Publishes a rebuilt preview, or null to clear it. The pair travels
   * together because a document without its derived geometry is not a
   * preview anyone can render. */
  publish(preview: { document: TDocument; derived: TDerived } | null): void;
  /**
   * Reports a current build/derive failure to interaction UI. Superseded
   * failures stay silent because they do not describe the current request.
   */
  onFailure?(failure: { error: unknown; value: number }): void;
  /**
   * Fired once when a gesture's rebuilds turn out too slow to keep previewing.
   * The geometry stops following the handle at that point, so whoever is
   * showing the value gets a chance to say so rather than leaving it looking
   * stuck.
   */
  onDegrade?(): void;
  slowFrameMs?: number;
  /** Advance within a gesture even when the pointer has requested a newer value. */
  publishIntermediate?: boolean;
  isCurrent?(document: TDocument): boolean;
  /**
   * Minimum spacing between exact builds; zero preserves existing consumers.
   * A function is read after each build, so one previewer can slow down for
   * an edit that rebuilds more (a chained face set, M07).
   */
  minIntervalMs?: number | (() => number);
  /** Last measured viewport installation cost, without a React state update. */
  presentationTimeMs?(): number;
  /**
   * Keep consuming the latest coalesced value after a slow frame. Appropriate
   * for simple primitive edits whose visible dimension must catch up to the
   * pointer; expensive topology edits can retain the default fail-soft stop.
   */
  continueAfterSlow?: boolean;
  /**
   * Determines whether a requested scalar can produce a preview. Direct
   * dimensions default to positive-only; signed operations such as Extrude
   * can opt into accepting either direction while still rejecting zero.
   */
  acceptValue?(value: number): boolean;
  /**
   * While `expectedFrameMs` predicts a slow gesture, a rebuild starts only
   * after the newest value has been held this long. The first rebuild that
   * lands within `slowFrameMs` lifts the wait for the rest of the gesture.
   * A gesture that finds a slow frame on its own does not start waiting: one
   * slow frame is as often a cold kernel as a slow body.
   */
  slowSettleMs?: number;
  /**
   * Expected rebuild time for what the next request edits: measured in
   * earlier gestures, or estimated from the body before any was measured.
   * Above `slowFrameMs` the gesture degrades before its first rebuild
   * instead of learning it from a slow frame a release would then have to
   * wait behind.
   */
  expectedFrameMs?(): number | undefined;
  /** Injected so tests do not depend on wall-clock timing. */
  now?(): number;
}

/**
 * Disposable exact geometry finishes before model analysis. Let one frame
 * complete during motion and retain only the newest pending value; canceling
 * every pointer position can starve the display. Release and cancel still
 * abort through stop()/clear(). A previous full rebuild's cost never makes
 * these frames wait for the pointer to rest. A 32 ms start floor coalesces
 * fast geometry without imposing a 100 ms wait on every subsequent frame;
 * slower builds remain single-in-flight and retain the presentation yield.
 */
export const GEOMETRY_PREVIEW_SCHEDULING = {
  publishIntermediate: true,
  cancelSuperseded: false,
  minIntervalMs: 32,
  continueAfterSlow: true,
  slowSettleMs: 0
} as const;

/** A rebuild that has started and not yet settled. */
export interface RunningPreview<TDocument, TDerived> {
  value: number;
  document: TDocument;
  /** The consumer's own `derive` promise for `document`. */
  result: Promise<TDerived>;
}

export class LivePreview<TDocument, TDerived> {
  private options: LivePreviewOptions<TDocument, TDerived>;
  /** Increments per request; a result from any older pointer value is stale. */
  private token = 0;
  private inFlight = false;
  private generation = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private nextStartAt = 0;
  private lastValue: number | null = null;
  private pending: {
    value: number;
    token: number;
    requestedAt: number;
  } | null = null;
  private runningPreview: RunningPreview<TDocument, TDerived> | null = null;
  private runningGeneration: number | null = null;
  /** One completed frame from this gesture, never a cross-document cache. */
  private completedPreview: {
    value: number;
    document: TDocument;
    derived: TDerived;
  } | null = null;
  private abort: AbortController | null = null;
  private releasedAbort: AbortController | null = null;
  private slow = false;
  /** Predicted slow: hold rebuilds until the hand rests (`slowSettleMs`). */
  private settle = false;
  /** True once something has been published and not yet cleared. */
  private active = false;
  /**
   * Set by `replace()` until its value publishes: the preview on screen
   * belongs to an older value, so a newest value that builds nothing must
   * take it down rather than leave it standing.
   */
  private replacing = false;
  /** Token of the newest value that has reached publish(). */
  private publishedToken = 0;

  constructor(options: LivePreviewOptions<TDocument, TDerived>) {
    this.options = options;
  }

  /** True once a rebuild was slow enough to give up previewing this gesture. */
  get degraded(): boolean {
    return this.slow;
  }

  /**
   * True while the newest requested value has not been published yet — the
   * hand is ahead of the geometry. Whoever shows the value can say so, and
   * stop saying so the moment the kernel catches up.
   */
  get lagging(): boolean {
    return this.active && this.token !== this.publishedToken;
  }

  /**
   * The rebuild in flight, until it settles — including one that `stop()` or
   * `clear()` already invalidated, which will never publish but whose result
   * still answers a commit of the same edit. A commit that awaits it pays for
   * one exact rebuild instead of queuing a second one behind it.
   */
  get running(): RunningPreview<TDocument, TDerived> | null {
    return this.runningPreview;
  }

  /** Includes a newest value still waiting for the presentation interval. */
  get busy(): boolean {
    return this.inFlight || this.pending !== null;
  }

  private get slowFrameMs(): number {
    return this.options.slowFrameMs ?? DEFAULT_SLOW_FRAME_MS;
  }

  private degrade() {
    if (!this.slow) this.options.onDegrade?.();
    this.slow = true;
  }

  /**
   * Queues a scalar when it satisfies this previewer's value policy. False
   * when the value was turned away (by the policy or the slow-path guard).
   */
  request(value: number): boolean {
    const accepted = this.options.acceptValue?.(value) ?? value > 0;
    if (!accepted) {
      return false;
    }
    if (!this.slow) {
      const expected = this.options.expectedFrameMs?.();
      if (expected !== undefined && expected > this.slowFrameMs) {
        this.degrade();
        this.settle = true;
      }
    }
    if (this.slow && !this.options.continueAfterSlow) {
      return false;
    }
    const running =
      this.runningGeneration === this.generation &&
      this.abort?.signal.aborted === false &&
      this.runningPreview?.value === value &&
      (this.options.isCurrent?.(this.runningPreview.document) ?? true);
    const completed =
      this.completedPreview?.value === value &&
      (this.options.isCurrent?.(this.completedPreview.document) ?? true);
    if (
      this.options.publishIntermediate &&
      this.active &&
      this.lastValue === value &&
      (this.pending !== null || running || completed)
    ) {
      return true;
    }
    this.lastValue = value;
    const token = ++this.token;
    this.active = true;
    if (this.options.publishIntermediate && (running || completed)) {
      // Returning to an exact frame needs no second rebuild. An aborted
      // frame cannot be revived: only a still-live running frame qualifies.
      this.pending = null;
      if (this.timer !== null) clearTimeout(this.timer);
      this.timer = null;
      if (completed && this.completedPreview) {
        if (this.options.cancelSuperseded) this.abort?.abort();
        this.publishedToken = token;
        this.replacing = false;
        this.options.publish(this.completedPreview);
      }
      return true;
    }
    this.pending = { value, token, requestedAt: this.now() };
    if (this.options.cancelSuperseded) this.abort?.abort();
    if (!this.inFlight) {
      this.schedule();
    }
    return true;
  }

  /**
   * Moves an open preview to a new value, keeping the one on screen until the
   * new one is ready. `clear()` then `request()` blanked the preview for a
   * whole rebuild on every keystroke or stepper click. A new value with no
   * preview of its own (turned away, or one that builds nothing) still takes
   * the old one down.
   */
  replace(value: number): void {
    const shown = this.active;
    this.stop();
    // Before the request: it may build (and find nothing) synchronously.
    this.replacing = shown;
    if (!this.request(value)) this.clear();
  }

  /**
   * True while a preview is published for this gesture (and not cleared).
   */
  get showing(): boolean {
    return this.active;
  }

  /**
   * Shows a frame the caller already holds for `value` — the committed model
   * when a drag passes back through its starting size, which the kernel is
   * never asked to rebuild — without a rebuild and without an empty frame
   * between. Work for any other value is superseded; the gesture stays
   * open, so the next `request()` rebuilds as usual and this frame stays on
   * screen until that result replaces it.
   *
   * `clear()` there published null: the viewport fell back to the committed
   * mesh in its selected style for a whole rebuild every time a drag crossed
   * its start, while the handle and label had already moved on.
   */
  present(value: number, document: TDocument, derived: TDerived): void {
    this.token += 1;
    // The frame in flight is for a value the hand has left; its result
    // could only be dropped (its token is now older than the one shown).
    this.abort?.abort();
    this.pending = null;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.lastValue = value;
    this.active = true;
    this.replacing = false;
    this.completedPreview = { value, document, derived };
    this.publishedToken = this.token;
    this.options.publish({ document, derived });
  }

  private now() {
    return this.options.now?.() ?? performance.now();
  }

  private schedule() {
    if (this.inFlight || this.timer !== null || !this.pending) return;
    const rest = this.settle ? (this.options.slowSettleMs ?? 0) : 0;
    // A newer request re-runs this when the timer fires, so the wait always
    // measures from the newest value: the hand has to rest, not just pause.
    const startAt =
      rest > 0
        ? Math.max(this.nextStartAt, this.pending.requestedAt + rest)
        : this.nextStartAt;
    const delay = startAt - this.now();
    if (delay > 0) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.schedule();
      }, delay);
    } else {
      void this.run();
    }
  }

  private async run() {
    const request = this.pending;
    if (!request) return;
    this.pending = null;
    this.inFlight = true;
    const generation = this.generation;
    const started = this.now();
    let document: TDocument | null = null;
    // Only a completed rebuild measures the body; a null build does not.
    let rebuilt = false;
    const current = () =>
      this.active &&
      generation === this.generation &&
      (!document || (this.options.isCurrent?.(document) ?? true));
    const completionToken = () =>
      this.options.publishIntermediate && this.lastValue === request.value
        ? this.token
        : request.token;
    try {
      document = this.options.build(request.value);
      if (!document) {
        if (this.replacing && current() && request.token === this.token) {
          this.replacing = false;
          this.active = false;
          this.options.publish(null);
        }
        return;
      }
      const abort = new AbortController();
      this.abort = abort;
      const result = this.options.derive(document, abort.signal);
      this.runningPreview = { value: request.value, document, result };
      this.runningGeneration = generation;
      const derived = await result;
      rebuilt = true;
      if (
        !abort.signal.aborted &&
        current() &&
        (this.options.publishIntermediate
          ? completionToken() >= this.publishedToken
          : request.token === this.token)
      ) {
        this.publishedToken = completionToken();
        this.completedPreview = { value: request.value, document, derived };
        this.replacing = false;
        this.options.publish({ document, derived });
      }
    } catch (error) {
      // An older failure must not reject the value now under the pointer.
      if (
        !this.abort?.signal.aborted &&
        current() &&
        completionToken() === this.token
      ) {
        this.options.onFailure?.({ error, value: request.value });
      }
    } finally {
      const aborted = this.abort?.signal.aborted ?? false;
      this.runningPreview = null;
      this.runningGeneration = null;
      this.abort = null;
      if (current()) {
        const spacing = this.options.minIntervalMs ?? 0;
        const interval = typeof spacing === 'function' ? spacing() : spacing;
        // Leave a bounded presentation/input yield, not another rebuild-sized
        // pause. Exact work runs in a worker: doubling its elapsed time made
        // a 150 ms edit with a 45 ms installation advance only every 390 ms.
        const presentationYield = Math.min(
          32,
          Math.max(8, this.options.presentationTimeMs?.() ?? 0)
        );
        this.nextStartAt =
          interval > 0
            ? Math.max(started + interval, this.now() + presentationYield)
            : 0;
        // An abort may reject before synchronous worker work finishes. Keep
        // the start interval so pointer events still coalesce, but do not
        // mistake cancellation latency for the cost of a completed frame.
        if (!aborted) {
          const elapsed = this.now() - started;
          if (elapsed > this.slowFrameMs) {
            this.degrade();
            if (!this.options.continueAfterSlow) this.pending = null;
          } else if (rebuilt) {
            // The prediction was stale (the body got faster, or the earlier
            // frames were cold): stop making the hand rest.
            this.settle = false;
          }
        }
      }
      this.inFlight = false;
      this.schedule();
    }
  }

  /**
   * Release owns the display for the last requested value. If that value
   * is queued behind an older one, retire the older work and submit the
   * final display before the caller queues its authoritative history check.
   */
  takeRequested(
    value: number
  ): (RunningPreview<TDocument, TDerived> & { cancel: () => void }) | null {
    let running = this.runningPreview;
    let controller = this.abort;
    if (
      running?.value === value &&
      this.runningGeneration === this.generation &&
      controller &&
      !controller.signal.aborted &&
      this.options.isCurrent?.(running.document) !== false
    ) {
      this.abort = null;
      this.stop();
    } else {
      if (this.pending?.value !== value) return null;
      this.stop();
      try {
        const document = this.options.build(value);
        if (!document || this.options.isCurrent?.(document) === false)
          return null;
        controller = new AbortController();
        running = {
          value,
          document,
          result: this.options.derive(document, controller.signal)
        };
      } catch {
        // Release still owns the normal checked rebuild when a preview fails.
        return null;
      }
    }
    const owner = controller;
    this.releasedAbort = owner;
    const retire = () => {
      if (this.releasedAbort === owner) this.releasedAbort = null;
    };
    void running.result.then(retire, retire);
    return { ...running, cancel: () => owner.abort() };
  }

  /** Invalidate work while retaining the displayed result during final validation. */
  stop() {
    this.generation += 1;
    this.token += 1;
    this.abort?.abort();
    this.pending = null;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.nextStartAt = 0;
    this.lastValue = null;
    this.completedPreview = null;
    this.slow = false;
    this.settle = false;
    this.publishedToken = this.token;
    this.replacing = false;
  }

  /**
   * Ends the gesture: invalidates anything in flight, clears the published
   * preview, and re-arms the slow-path guard for the next gesture.
   */
  clear() {
    this.releasedAbort?.abort();
    this.releasedAbort = null;
    this.stop();
    if (this.active) {
      this.active = false;
      this.options.publish(null);
    }
  }
}
