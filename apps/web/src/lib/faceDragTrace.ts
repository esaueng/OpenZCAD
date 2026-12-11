/**
 * Opt-in stage trace for a face-offset drag, from pointer input to the frame
 * that shows the resulting geometry. A probe enables it by assigning an array
 * to `window.__ozFaceDragTrace` before the app loads; otherwise every call is
 * a single property read. Timestamps are `performance.now()` on the main
 * thread; worker stages carry durations measured inside the worker.
 *
 * Stages, in order for one presented value:
 * - `pointer`: the viewport applied a drag value (`value`, `ms` = input delay).
 * - `request`: the live preview started building `value` (`ms` = candidate
 *   construction on the main thread).
 * - `reply`: the worker answered (`ms` = round trip; `detail` holds the
 *   worker's queue, kernel and posting durations).
 * - `publish`: the result for `value` was handed to React. A preview shown
 *   again from the live preview's completed frame, when the drag returns to
 *   it, has no worker reply of its own and is marked `detail.cached` = 1.
 * - `prepare-post`: main-thread structured-clone/post cost for viewport preparation.
 * - `prepare-fallback`: viewport worker lost; `message` records the reason.
 * - `install`: the viewer installed changed bodies (`ms` = installation).
 * - `frame`: a WebGL frame was rendered (`detail.presented` = 1 for the first
 *   frame after an installation).
 * - `refusal`: the preview for `value` was refused.
 *
 * Release stages, for a direct edit's commit after the hand lets go:
 * - `release`: the commit for `value` started (validation requested).
 * - `validated`: its exact rebuild answered (`ms` = wait since `release`).
 *   When the worker rebuilt it, `detail.restored` / `detail.replayed` /
 *   `detail.total` count the history features restored from a checkpoint,
 *   replayed and in all, and `message` names why nothing was restored
 *   (`HistoryReplayReason`) when the check replayed from the first feature.
 * - `committed`: the edit landed in the document (`ms` since `release`).
 * - `superseded`: the hand took the handle again before it landed; the
 *   release was set aside for the new gesture (`ms` since `release`).
 * - `settled`: the live document's result was accepted, from a broadcast
 *   rebuild (`detail.adopted` = 0) or by adopting the commit's validation
 *   (`detail.adopted` = 1).
 */
export type FaceDragTraceKind =
  | 'pointer'
  | 'request'
  | 'reply'
  | 'publish'
  | 'prepare-post'
  | 'prepare-fallback'
  | 'install'
  | 'frame'
  | 'refusal'
  | 'release'
  | 'queued'
  | 'dequeued'
  | 'validated'
  | 'committed'
  | 'superseded'
  | 'cancelled'
  | 'settled';

export interface FaceDragTraceEvent {
  kind: FaceDragTraceKind;
  t: number;
  value?: number;
  ms?: number;
  detail?: Record<string, number>;
  /** A refusal or preparation fallback reason, or a full replay's reason. */
  message?: string;
}

const MAX_EVENTS = 20_000;

function traceLog(): FaceDragTraceEvent[] | undefined {
  if (typeof window === 'undefined') return undefined;
  const log = (window as { __ozFaceDragTrace?: unknown }).__ozFaceDragTrace;
  return Array.isArray(log) ? (log as FaceDragTraceEvent[]) : undefined;
}

export function faceDragTraceEnabled(): boolean {
  return traceLog() !== undefined;
}

export function traceFaceDrag(
  kind: FaceDragTraceKind,
  fields: Omit<FaceDragTraceEvent, 'kind' | 't'> = {}
): void {
  const log = traceLog();
  if (!log || log.length >= MAX_EVENTS) return;
  log.push({ kind, t: performance.now(), ...fields });
  performance.mark(`oz.drag.${kind}`, { detail: fields });
}

const publishedPreviews = new WeakSet<object>();

/** Records a publish of `preview`, marking a repeat of an earlier one. */
export function traceFaceDragPublish(value: number, preview: object): void {
  if (!faceDragTraceEnabled()) return;
  const cached = publishedPreviews.has(preview);
  publishedPreviews.add(preview);
  traceFaceDrag('publish', { value, detail: { cached: cached ? 1 : 0 } });
}
