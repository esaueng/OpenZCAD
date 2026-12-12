/**
 * Camera moves the app makes on its own, as opposed to ones the user asked
 * for: keeping the model clear of a sheet that rose over it, say. They yield
 * to the user: one never runs while a hand holds the camera or a glide is
 * still under way, and one is dropped once the user has taken the camera
 * (a wheel, a trackpad, an orbit, a pinch, the View Cube) or asked for a
 * view of their own (Fit, a standard view, normal-to, a projection) at or
 * after the moment it was wanted, since the view they chose is the one they
 * meant to see (review of #2712).
 */

/** What an automatic camera move should do on this frame. */
export type AutoCameraVerdict = 'wait' | 'drop' | 'go';

export interface AutoCameraState {
  /** An orbit, pan or zoom (or a drag on the model) is held. */
  inputHeld: boolean;
  /** A glide is still running toward its pose. */
  tweenActive: boolean;
  /**
   * When the user last asked for a camera move in the app (Fit, a view,
   * normal-to, the roll key), stamped as they asked (`performance.now()`),
   * or `-Infinity` if they have not.
   */
  cameraRequestedAt: number;
  /**
   * When the user last took the camera (`CameraController.inputAt`: the
   * moment its `inputSerial` last moved, for a wheel, a trackpad, a held
   * orbit or pinch, a projection switch, or a glide cut short), or
   * `-Infinity`.
   */
  cameraInputAt: number;
}

/**
 * Whether an automatic move wanted since `since` (`performance.now()`) may
 * run now. The user's own input or request made at or after that moment
 * drops it (a tie is theirs), even one whose glide has already ended;
 * input or a glide under way makes it wait, and it is looked at again once
 * they finish.
 */
export function autoCameraMove(
  state: AutoCameraState,
  since: number
): AutoCameraVerdict {
  if (state.cameraRequestedAt >= since || state.cameraInputAt >= since) {
    return 'drop';
  }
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
  /**
   * Set the moment it is taken back, before the list without it renders: a
   * frame the viewer already queued for it reads this as it runs, so a
   * sheet turned upright while an orbit held the request never reframes
   * once the orbit lets go (review of #2712). Only `withdraw` sets it.
   */
  readonly withdrawn: boolean;
  /**
   * Asked by a sheet that stopped covering the stage: the room the viewer
   * took for it, it gives back, but only if the viewer moved the camera for
   * it and the user has not taken the camera since. A phone's side sheet
   * slid the model left of it and left it there once closed, and turned
   * upright the narrower stage carried it off the screen (the iPhone 17 Pro
   * Max simulator review).
   */
  readonly giveBack?: true;
  /**
   * Even dropped (the user has taken the camera), the viewer looks once at
   * a model the change left wholly off the screen, and brings it back: no
   * view anyone chose shows none of it. A view that still shows part of
   * it (a zoom in) stands. A phone turned upright carried a model framed
   * beside its side sheet off the narrow stage, Fit pressed there or not
   * (the iPhone 17 Pro Max simulator review).
   */
  readonly rescue?: true;
}

/** A new, live request. */
export function clearStageRequest(
  id: number,
  since: number,
  giveBack = false,
  rescue = false
): ClearStageRequest {
  return {
    id,
    since,
    withdrawn: false,
    ...(giveBack ? { giveBack: true as const } : {}),
    ...(rescue ? { rescue: true as const } : {})
  };
}

/** Marks `request` taken back at once; drop it from the list as well. */
export function withdraw(request: ClearStageRequest): void {
  (request as { withdrawn: boolean }).withdrawn = true;
}

/** Asks for the stage to be cleared; the returned call withdraws it. */
export type RequestClearStage = (options?: {
  since?: number;
  /** The sheet stopped covering the stage (`ClearStageRequest.giveBack`). */
  giveBack?: boolean;
  /** Bring back a model left wholly off the screen (`ClearStageRequest.rescue`). */
  rescue?: boolean;
}) => () => void;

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
 * moment any of them was wanted, which is what a user's own input or
 * request must come at or after to drop them all, `giveBack` when every
 * one of them only gives room back (one that asks for room outranks them),
 * and `rescue` when any of them looks for a model left off the screen.
 */
export function pendingClearStage(
  requests: readonly ClearStageRequest[],
  handledId: number
): { since: number; giveBack?: true; rescue?: true } | null {
  const owed = requests.filter(
    (request) => request.id > handledId && !request.withdrawn
  );
  if (owed.length === 0) return null;
  const since = Math.max(...owed.map((request) => request.since));
  return {
    since,
    ...(owed.every((request) => request.giveBack)
      ? { giveBack: true as const }
      : {}),
    ...(owed.some((request) => request.rescue) ? { rescue: true as const } : {})
  };
}
