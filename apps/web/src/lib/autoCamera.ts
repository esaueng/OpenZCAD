/**
 * Camera moves the app makes on its own, as opposed to ones the user asked
 * for: keeping the model clear of a sheet that rose over it, say. They yield
 * to the user: one never runs while a hand holds the camera or a glide is
 * still under way, and one is dropped once the user has asked for a view of
 * their own (Fit, a standard view, normal-to) after it was wanted, since that
 * view is the one they meant to see (review of #2712).
 */

/** What an automatic camera move should do on this frame. */
export type AutoCameraVerdict = 'wait' | 'drop' | 'go';

export interface AutoCameraState {
  /** An orbit, pan or zoom (or a drag on the model) is held. */
  inputHeld: boolean;
  /** A glide is still running toward its pose. */
  tweenActive: boolean;
  /**
   * When the user last asked for a camera move (`performance.now()`), or
   * `-Infinity` if they have not.
   */
  cameraRequestedAt: number;
}

/**
 * Whether an automatic move wanted since `since` (`performance.now()`) may
 * run now. A user's request made after it drops it, even one whose glide
 * has already ended; input or a glide under way makes it wait, and it is
 * looked at again once they finish.
 */
export function autoCameraMove(
  state: AutoCameraState,
  since: number
): AutoCameraVerdict {
  if (state.cameraRequestedAt > since) return 'drop';
  if (state.inputHeld || state.tweenActive) return 'wait';
  return 'go';
}

/**
 * Something opened over the stage asks for the model to be kept clear of
 * it. Each request is its own record, so the one that asked can withdraw it
 * (its sheet closed or stopped covering the stage) without withdrawing
 * anyone else's.
 */
export interface ClearStageRequest {
  /** Increasing; the viewer handles every request up to an id at once. */
  readonly id: number;
  /** When it was wanted (`performance.now()`): what opened, opened. */
  readonly since: number;
}

/** Asks for the stage to be cleared; the returned call withdraws it. */
export type RequestClearStage = (options?: { since?: number }) => () => void;

/**
 * How many requests are kept: the viewer looks only at those newer than
 * the last it handled, and more than a few never stand unhandled at once.
 */
const KEPT_REQUESTS = 8;

export function addClearStageRequest(
  requests: readonly ClearStageRequest[],
  request: ClearStageRequest
): readonly ClearStageRequest[] {
  return [...requests, request].slice(-KEPT_REQUESTS);
}

export function withdrawClearStageRequest(
  requests: readonly ClearStageRequest[],
  id: number
): readonly ClearStageRequest[] {
  return requests.some((request) => request.id === id)
    ? requests.filter((request) => request.id !== id)
    : requests;
}

/** The newest request's id, or 0. */
export function latestClearStageId(
  requests: readonly ClearStageRequest[]
): number {
  return requests.reduce((latest, request) => Math.max(latest, request.id), 0);
}

/**
 * The requests the viewer still owes a reframe: newer than the last it
 * handled and not withdrawn. Null when there are none; otherwise the newest
 * moment any of them was wanted, which is what a user's own request must
 * come after to drop them all.
 */
export function pendingClearStage(
  requests: readonly ClearStageRequest[],
  handledId: number
): { since: number } | null {
  const owed = requests.filter((request) => request.id > handledId);
  if (owed.length === 0) return null;
  return { since: Math.max(...owed.map((request) => request.since)) };
}
