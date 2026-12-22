import type { ViewportCameraState } from './workspaceSession';

/**
 * The view the compact stage had before the viewer moved the camera for
 * something standing over it (a sheet at half, the keypad), kept so it can
 * be given back once that has gone. Closing Section, Parameters or the
 * keypad left the model small in the top half of the screen (the UI review):
 * the camera made room and never took it back.
 */
export interface HeldView {
  readonly view: ViewportCameraState;
  readonly projection: 'perspective' | 'orthographic';
  /** When the automatic move ran (`performance.now()`). */
  readonly at: number;
  /** The canvas it was framed on, in CSS pixels. */
  readonly width: number;
  readonly height: number;
  /** What it framed (`boxKey`). */
  readonly model: string;
  /**
   * Whether it showed the whole model. One zoomed in on a corner is given
   * back as it was, whatever became of the model or the screen since.
   */
  readonly whole: boolean;
}

/** When the user last took the camera, and last asked for a view. */
export interface CameraUse {
  readonly inputAt: number;
  readonly requestedAt: number;
}

/** Whether the user has taken or asked for the camera since `at`. */
export function takenSince(at: number, use: CameraUse): boolean {
  return use.inputAt >= at || use.requestedAt >= at;
}

/**
 * The view to keep as the camera is about to move: the one already held, so
 * a second sheet over the first still gives back the view from before both,
 * unless the user has chosen another since.
 */
export function holdView(
  held: HeldView | null,
  next: HeldView,
  use: CameraUse
): HeldView {
  return held && !takenSince(held.at, use) ? held : next;
}

/**
 * How the room comes back: the held view itself where it still frames the
 * model, a fresh fit where the screen was turned or the model outgrew it (a
 * box typed wider), and nothing where the user has moved the camera
 * meanwhile or none was held. `framed` is whether the held view would show
 * the model, as it now is, clear of everything.
 */
export function givenBack(
  held: HeldView | null,
  now: {
    width: number;
    height: number;
    model: string;
    framed: (view: ViewportCameraState) => boolean;
  },
  use: CameraUse
): 'view' | 'fit' | null {
  if (!held || takenSince(held.at, use)) return null;
  if (!held.whole) return 'view';
  if (
    Math.abs(held.width - now.width) >= 1 ||
    Math.abs(held.height - now.height) >= 1
  )
    return 'fit';
  return held.model === now.model || now.framed(held.view) ? 'view' : 'fit';
}

/** A box's corners to a hundredth of a millimetre, for comparing two. */
export function boxKey(box: {
  min: { toArray(): number[] };
  max: { toArray(): number[] };
}): string {
  return [...box.min.toArray(), ...box.max.toArray()]
    .map((value) => value.toFixed(2))
    .join(',');
}
