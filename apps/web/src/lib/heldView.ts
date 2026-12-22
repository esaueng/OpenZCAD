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
  /**
   * The stage's last fit as it was then. The sheet's own move is a fit too:
   * left standing for the view given back, it had the next turn refit a view
   * the user had placed.
   */
  readonly fit: StageFit | null;
}

/** A fit, whoever asked for it, and the canvas it was made for. */
export interface StageFit {
  readonly at: number;
  readonly width: number;
  readonly height: number;
}

/**
 * What a sheet is owed when the camera was fitted beside it for a reason of
 * its own, and the view from before that will not do: a turned screen, a box
 * typed wider than that view, or Fit or a named view asked for there. The room comes back as another fit. Owed
 * only to the sheet up as it was made (`stillOwed`): with none up, the next
 * to close has nothing to give back for it.
 */
export interface OwedFit {
  readonly view: null;
  readonly at: number;
  /** The bodies to fit, where only some were: the ones being made. */
  readonly bodies?: readonly string[];
}

/**
 * What the compact stage remembers between the camera moves the app makes
 * there: what it owes a sheet standing over it, the last fit, and whether a
 * turned screen had shown the whole model.
 */
export interface StageCamera {
  readonly held: HeldView | OwedFit | null;
  readonly fit: StageFit | null;
  /**
   * The canvas changed size, showing the whole model until then or not. Kept
   * until the camera is moved or taken, so a zoom made upright is still one
   * after a turn that showed the whole model and one back.
   */
  readonly resized: { readonly at: number; readonly whole: boolean } | null;
}

/** Nothing owed, fitted or resized: the start of a stage, or of a sketch. */
export const CLEAR_STAGE_CAMERA: StageCamera = {
  held: null,
  fit: null,
  resized: null
};

/** When the user last took the camera, and last asked for a view. */
export interface CameraUse {
  readonly inputAt: number;
  readonly requestedAt: number;
}

/** Whether the user has taken or asked for the camera since `at`. */
export function takenSince(at: number, use: CameraUse): boolean {
  return use.inputAt >= at || use.requestedAt >= at;
}

/** Whether the view is still the one `fit` made: nobody has moved it since. */
export function fitStands(
  fit: StageFit | null,
  use: CameraUse
): fit is StageFit {
  // Fit itself is asked for, then made.
  return fit !== null && use.inputAt < fit.at && use.requestedAt <= fit.at;
}

/** Whether a view framed on one canvas is on another of the same size. */
export function sameCanvas(
  one: { readonly width: number; readonly height: number },
  other: { readonly width: number; readonly height: number }
): boolean {
  return (
    Math.abs(one.width - other.width) < 1 &&
    Math.abs(one.height - other.height) < 1
  );
}

/**
 * Whether the user has taken the camera from what is owed. A fit they asked
 * for beside a sheet is asked for, then made: that asking is not another.
 */
function superseded(held: HeldView | OwedFit, use: CameraUse): boolean {
  return held.view
    ? takenSince(held.at, use)
    : use.inputAt >= held.at || use.requestedAt > held.at;
}

/**
 * The view to keep as the camera is about to move for a sheet: the one
 * already held, so a second sheet over the first still gives back the view
 * from before both, unless the user has chosen another since. A fit owed is
 * no view, and gives way.
 */
export function holdView<Next extends HeldView | OwedFit>(
  held: HeldView | OwedFit | null,
  next: Next,
  use: CameraUse
): HeldView | OwedFit | Next {
  return held?.view && !takenSince(held.at, use) ? held : next;
}

/**
 * What of `held` is owed to a sheet closing now that rose at `since`:
 * nothing the user has moved the camera from meanwhile, nor a fit made
 * before that sheet was up.
 */
export function stillOwed(
  held: HeldView | OwedFit | null,
  since: number,
  use: CameraUse
): HeldView | OwedFit | null {
  if (!held || superseded(held, use)) return null;
  return held.view || held.at >= since ? held : null;
}

/**
 * What is owed after a turned screen is fitted again (`at`). Never the view
 * from before the turn, measured as if it were this screen's: the next
 * sheet to close gave a landscape phone its upright view back, the model
 * tiny in the middle. Only a sheet standing through the turn is owed
 * anything: what it already held, given back as a fit on this screen
 * (`givenBack`), or another fit.
 */
export function heldThroughTurn(
  held: HeldView | OwedFit | null,
  { at, sheetStands }: { at: number; sheetStands: boolean },
  use: CameraUse
): HeldView | OwedFit | null {
  return sheetStands ? holdView(held, { view: null, at }, use) : null;
}

/**
 * How the room comes back: the held view itself where it still frames the
 * model, a fresh fit where one is owed, the screen was turned or the model
 * outgrew it, and nothing where the user has moved the camera
 * meanwhile or none was held. `framed` is whether the held view would show
 * the model, as it now is, clear of everything. A model `lost`, wholly off
 * the screen, is fitted whoever placed the camera: no view anyone chose
 * shows none of it.
 *
 * Except in a sketch (`sketching`), whose view is of its drawing: zoomed in
 * on that, the bodies are often off the screen, and a fit over them threw
 * the drawing off it as each keypad closed.
 */
export function givenBack(
  held: HeldView | OwedFit | null,
  now: {
    /** When the sheet now gone rose. */
    since: number;
    width: number;
    height: number;
    model: string;
    framed: (view: ViewportCameraState) => boolean;
    lost: boolean;
    sketching: boolean;
  },
  use: CameraUse
): 'view' | 'fit' | null {
  const owed = stillOwed(held, now.since, use);
  if (now.sketching) return owed?.view ? 'view' : null;
  if (!owed) return now.lost ? 'fit' : null;
  if (owed.view === null) return 'fit';
  if (!owed.whole) return 'view';
  if (!sameCanvas(owed, now)) return 'fit';
  return owed.model === now.model || now.framed(owed.view) ? 'view' : 'fit';
}

/**
 * The view a sketch comes back to when it is started from a sheet that had
 * moved the camera (the plane prompt at half): the one from before the
 * sheet, which has gone by then. Null for the view on screen, where nothing
 * was held, the user has moved the camera since, or the screen has turned
 * and the held view would crop the model or leave it small.
 */
export function viewBeforeSheet(
  held: HeldView | OwedFit | null,
  now: { width: number; height: number },
  use: CameraUse
): HeldView | null {
  if (!held || held.view === null || takenSince(held.at, use)) return null;
  return !held.whole || sameCanvas(held, now) ? held : null;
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
