/**
 * Transient notices: the answer to "did that work?" for actions whose only
 * other trace is a line in the status log. One is visible at a time; a new one
 * replaces the current one rather than queueing behind it, because the newest
 * action is the one the user is looking at.
 */

export const TOAST_LIFETIME_MS = 8000;
/** Long enough for the closing fade; the stylesheet keeps it at --dur-fast. */
export const TOAST_EXIT_MS = 120;

export interface ToastAction {
  label: string;
  run(): void;
  /** The offer has left the screen, pressed or not. */
  gone?(): void;
}

export interface ToastModel {
  id: number;
  message: string;
  action?: ToastAction;
  /**
   * `warning` for a failure: the library has no status bar in view, so a
   * failed import or move there is a toast, and it must not read as a
   * success.
   */
  tone?: 'warning';
  /**
   * The status entry (its `at` stamp) this toast restates, captured when that
   * outcome status was set (a delete, a duplicate). Only that status steps
   * aside for it, for good; any other status, set before or after, is left
   * alone, and so is every status under a toast that restates none (a reload
   * offer, a failure).
   */
  repeatsStatusAt?: number;
  /** Raised about the library: it goes when a project opens. */
  library?: true;
}

/**
 * The toast that stands once `next` is raised over `current`. An
 * action-bearing one (the delete Undo above all) is never silently replaced
 * by a text-only notice: its action moves into the slot the new message would
 * have taken, so Undo stays one click away no matter how fast notices arrive.
 * A library notice names a project of its own, so an older one's Undo beside
 * it would read as its own; there the older notice stays as it is instead,
 * and the new text is left to the shelf, which shows what changed, and to the
 * activity log. A warning always shows.
 */
export function nextToast(
  current: ToastModel | null,
  next: ToastModel
): ToastModel {
  if (!current?.action || next.action) return next;
  if (!next.library) return { ...next, action: current.action };
  return next.tone === 'warning' ? next : current;
}

/** Which status entry the status readout should treat the toast as repeating. */
export function statusRepeatedByToast(
  toast: ToastModel | null
): { toastId: number; statusAt: number } | null {
  return toast?.repeatsStatusAt === undefined
    ? null
    : { toastId: toast.id, statusAt: toast.repeatsStatusAt };
}

export function countLabel(
  count: number,
  singular: string,
  plural: string
): string {
  return `${count.toLocaleString()} ${count === 1 ? singular : plural}`;
}

/**
 * Deleting a feature is instant and unguarded; the toast is what makes it
 * reversible without knowing the shortcut, and it says how much was resting
 * on the feature so a wide blast radius is visible before the model is.
 */
export function deleteFeatureToastMessage(
  name: string,
  dependentCount: number
): string {
  return dependentCount === 0
    ? `Deleted ${name}`
    : `Deleted ${name} · ${countLabel(dependentCount, 'feature', 'features')} depended on it`;
}

/** The History selection's batch delete, worded for the steps as a group. */
export function deleteFeaturesToastMessage(
  count: number,
  dependentCount: number
): string {
  const deleted = `Deleted ${countLabel(count, 'feature', 'features')}`;
  return dependentCount === 0
    ? deleted
    : `${deleted} · ${countLabel(dependentCount, 'feature', 'features')} depended on them`;
}

/**
 * Suppressing a feature rebuilds everything after it, and a later feature
 * that referenced its faces or body quietly drops to "needs repair". The
 * toast says how many did — only those the toggle broke, not ones already
 * broken — so the cascade is read here rather than discovered in the tree.
 */
export function suppressFeatureToastMessage(
  name: string,
  resumed: boolean,
  newlyNeedingRepair: number
): string {
  const verb = resumed ? 'Resumed' : 'Suppressed';
  return newlyNeedingRepair === 0
    ? `${verb} ${name}`
    : `${verb} ${name} · ${countLabel(newlyNeedingRepair, 'later feature', 'later features')} now ${newlyNeedingRepair === 1 ? 'needs' : 'need'} repair`;
}

/**
 * Why Undo is spent when older steps were dropped to keep the history within
 * its limits. "Nothing to undo" would be untrue: there was more, it was just
 * not kept. The Undo button's help and the palette's disabled reason share it.
 */
export const UNDO_FLOOR_TRIMMED_REASON = 'No older undo steps kept';

/**
 * Raised by the undo that reaches that floor — the one moment a dropped step
 * matters — with Revisions as the action, since save points are how to go
 * back further.
 */
export const UNDO_FLOOR_TRIMMED_NOTICE =
  'Oldest undo step kept · save points go further back';

/**
 * The toast left on screen when a viewport drag starts: an action-bearing
 * one (Undo) stays in reach, a text-only notice goes. A notice about the
 * last edit is not about the drag now under way, and it stood over the
 * drag's own value bar for the whole of the next drag (beta recording,
 * 2026-12). It stays in the activity log, where `announce` put it.
 */
export function toastOnDragStart(
  current: ToastModel | null
): ToastModel | null {
  return current?.action ? current : null;
}

/** How far a finger moves before a press on the toast counts as a swipe. */
export const TOAST_SWIPE_SLOP_PX = 8;
/** A sideways swipe past this dismisses the toast. */
export const TOAST_SWIPE_DISMISS_X_PX = 56;
/** An upward swipe past this dismisses it (it stands at a phone's top). */
export const TOAST_SWIPE_DISMISS_UP_PX = 24;

export type ToastSwipeAxis = 'x' | 'up';

/**
 * Which way a touch on the toast is swiping, once it has moved past the
 * slop: sideways, or up toward the top of the screen it stands at. A pull
 * downward is no swipe, so the card stays put under it.
 */
export function toastSwipeAxis(dx: number, dy: number): ToastSwipeAxis | null {
  if (Math.hypot(dx, dy) < TOAST_SWIPE_SLOP_PX) return null;
  if (Math.abs(dx) >= Math.abs(dy)) return 'x';
  return dy < 0 ? 'up' : null;
}

/** The card's offset while a swipe along `axis` is under way. */
export function toastSwipeOffset(
  axis: ToastSwipeAxis,
  dx: number,
  dy: number
): { x: number; y: number } {
  return axis === 'x' ? { x: dx, y: 0 } : { x: 0, y: Math.min(0, dy) };
}

/** Whether letting go after this swipe dismisses the toast. */
export function toastSwipeDismisses(
  axis: ToastSwipeAxis,
  dx: number,
  dy: number
): boolean {
  return axis === 'x'
    ? Math.abs(dx) >= TOAST_SWIPE_DISMISS_X_PX
    : -dy >= TOAST_SWIPE_DISMISS_UP_PX;
}
