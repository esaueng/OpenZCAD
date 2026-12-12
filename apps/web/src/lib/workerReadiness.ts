/**
 * The geometry worker's first readiness, split where the main thread cannot
 * see it. `oz:worker.firstReady` runs from the request for a worker to the
 * main thread's receipt of its first `ready`; on a reopen that one interval
 * holds the worker's own start, the exact kernel's load, the stored
 * session's read, the build, and the wait for a busy main thread to read
 * the message. The worker stamps each of its own steps and hands them over
 * with that first `ready`; the main thread records them as User Timing
 * measures beside its own, plus the delivery interval only it can close.
 *
 * Times cross the thread boundary as epoch milliseconds
 * (`performance.timeOrigin + performance.now()` on each side), the one
 * clock both share. Each side's origin is rounded by the browser, so a
 * cross-thread interval (`boot`, `delivery`) is good to about a
 * millisecond; the worker's own spans are exact to its clock. Session-local
 * timing only: no document contents, nothing leaves the page.
 */

/**
 * - `boot`: the worker's realm created to its script running, which
 *   covers fetching and evaluating its static module graph.
 * - `waiting`: its script running to the first work it received.
 * - `kernel`: the latest exact kernel load, module and WASM included, that
 *   completed. Within it, from the worker's Resource Timing:
 *   `kernelScripts`, the first to the last JavaScript chunk it fetched, and
 *   `kernelWasm`, the core Remus binary's fetch (a streaming compile runs
 *   alongside it). What `kernel` holds beyond them is evaluation and
 *   instantiation.
 * - `session`: reading a stored kernel session for the live project.
 * - `build`: the live rebuild (restore or replay) the first `ready` reports.
 * - `geometry`: that build's start to its first display geometry.
 */
export type WorkerReadinessSpanName =
  | 'boot'
  | 'waiting'
  | 'kernel'
  | 'kernelScripts'
  | 'kernelWasm'
  | 'session'
  | 'build'
  | 'geometry';

export interface WorkerReadinessSpan {
  name: WorkerReadinessSpanName;
  /** Epoch milliseconds. */
  start: number;
  end: number;
}

export interface WorkerReadiness {
  spans: WorkerReadinessSpan[];
  /** Epoch milliseconds at which the worker posted its first `ready`. */
  postedAt: number;
}

const ORDER: readonly WorkerReadinessSpanName[] = [
  'boot',
  'waiting',
  'kernel',
  'kernelScripts',
  'kernelWasm',
  'session',
  'build',
  'geometry'
];

/** Epoch milliseconds on this thread's clock. */
export function epochNow(): number {
  return performance.timeOrigin + performance.now();
}

/**
 * Collects one worker's spans until its first `ready` takes them. A span
 * begun again (a superseded build, a kernel load retried) starts over, so
 * what is taken describes the work that produced that `ready`. A span still
 * open when taken is left out rather than guessed at.
 */
export class WorkerReadinessTimeline {
  private readonly starts = new Map<WorkerReadinessSpanName, number>();
  private readonly ends = new Map<WorkerReadinessSpanName, number>();
  private taken = false;

  constructor(
    private readonly now: () => number = epochNow,
    boot?: { start: number; end: number }
  ) {
    if (boot) {
      this.starts.set('boot', boot.start);
      this.ends.set('boot', boot.end);
      this.starts.set('waiting', boot.end);
    }
  }

  /** Whether the first `ready` already took the spans. */
  get done(): boolean {
    return this.taken;
  }

  begin(name: WorkerReadinessSpanName): void {
    if (this.taken) return;
    this.starts.set(name, this.now());
    this.ends.delete(name);
  }

  /** A span timed elsewhere (Resource Timing), in epoch milliseconds. */
  record(name: WorkerReadinessSpanName, start: number, end: number): void {
    if (this.taken || !(end >= start)) return;
    this.starts.set(name, start);
    this.ends.set(name, end);
  }

  /** Closes `name` if it is open; a closed span keeps its first end. */
  end(name: WorkerReadinessSpanName): void {
    if (this.taken || !this.starts.has(name) || this.ends.has(name)) return;
    this.ends.set(name, this.now());
  }

  /** The spans for the first `ready`, once; undefined afterwards. */
  take(): WorkerReadiness | undefined {
    if (this.taken) return undefined;
    this.taken = true;
    const spans: WorkerReadinessSpan[] = [];
    for (const name of ORDER) {
      const start = this.starts.get(name);
      const end = this.ends.get(name);
      if (start !== undefined && end !== undefined && end >= start)
        spans.push({ name, start, end });
    }
    return { spans, postedAt: this.now() };
  }
}

/**
 * Records `readiness` as `oz:worker.<span>` measures on this thread's
 * timeline, and `oz:worker.delivery` from the worker's post to
 * `receivedAt`. Malformed input is skipped, never thrown: instrumentation
 * cannot change the path it measures.
 */
export function measureWorkerReadiness(
  readiness: WorkerReadiness | undefined,
  receivedAt: number = epochNow(),
  origin: number = performance.timeOrigin,
  record: (name: string, start: number, end: number) => void = recordMeasure
): void {
  if (!readiness || !Array.isArray(readiness.spans)) return;
  const spans: { name: string; start: number; end: number }[] = [
    ...readiness.spans.filter((span) => ORDER.includes(span.name)),
    { name: 'delivery', start: readiness.postedAt, end: receivedAt }
  ];
  for (const span of spans) {
    if (!Number.isFinite(span.start) || !Number.isFinite(span.end)) continue;
    // Rounded origins can put a cross-thread end a hair before its start.
    const start = Math.max(0, span.start - origin);
    const end = Math.max(start, span.end - origin);
    record(`oz:worker.${span.name}`, start, end);
  }
}

function recordMeasure(name: string, start: number, end: number): void {
  if (
    typeof performance === 'undefined' ||
    typeof performance.measure !== 'function'
  )
    return;
  try {
    performance.measure(name, { start, end });
  } catch {
    // Hosts without measure options: the timing is lost, nothing else.
  }
}

/** What Resource Timing says of one fetched resource. */
export interface ResourceSpan {
  name: string;
  startTime: number;
  responseEnd: number;
}

/**
 * The kernel load's fetches, from this thread's Resource Timing entries
 * that began at or after `since` (both on this thread's `performance.now()`
 * clock): its JavaScript chunks, first start to last response, and the
 * core Remus binary. The file-format translators' binary is not part of it.
 */
export function kernelFetchSpans(
  entries: readonly ResourceSpan[],
  since: number
): {
  scripts?: { start: number; end: number };
  wasm?: { start: number; end: number };
} {
  let scripts: { start: number; end: number } | undefined;
  let wasm: { start: number; end: number } | undefined;
  for (const entry of entries) {
    if (!(entry.startTime >= since) || !(entry.responseEnd >= entry.startTime))
      continue;
    const path = entry.name.split(/[?#]/, 1)[0] ?? '';
    if (/\/remus_wasm_bg[^/]*\.wasm$/.test(path)) {
      wasm ??= { start: entry.startTime, end: entry.responseEnd };
    } else if (path.endsWith('.js')) {
      scripts = scripts
        ? {
            start: Math.min(scripts.start, entry.startTime),
            end: Math.max(scripts.end, entry.responseEnd)
          }
        : { start: entry.startTime, end: entry.responseEnd };
    }
  }
  return { ...(scripts ? { scripts } : {}), ...(wasm ? { wasm } : {}) };
}
