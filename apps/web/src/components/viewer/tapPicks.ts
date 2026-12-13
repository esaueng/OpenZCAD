/**
 * How touch and pen taps read against the viewer's depth cycle and double
 * tap, while a fillet or chamfer adds tapped edges (see `tapAddsEdge`).
 */

/**
 * The touch layer's double-tap window (`DEFAULT_TOUCH_GESTURE_OPTIONS
 * .doubleTapMs` in @openzcad/viewport), with room for a native `dblclick`
 * that a pen delivers after its second release.
 */
export const TAP_PAIR_MS = 300;
const DBLCLICK_LAG_MS = 200;

export function isTapPointer(pointerType: string | undefined): boolean {
  return pointerType === 'touch' || pointerType === 'pen';
}

/**
 * Whether a tap is the second of a double tap. A finger's tap asks the touch
 * recognizer, which also decides when to run the double tap: its clock is
 * when it handled each release, which can differ from the event times when
 * the first release waits in the queue. A pen has no recognizer, so its taps
 * are timed by event time, as its native double click is.
 */
export function secondTapOfPair(tap: {
  pointerType: string | undefined;
  /** The touch recognizer's count for this release, when it made one. */
  recognizerCount: 1 | 2 | null;
  sinceLastTapMs: number;
}): boolean {
  if (!isTapPointer(tap.pointerType)) return false;
  if (tap.pointerType === 'touch' && tap.recognizerCount !== null)
    return tap.recognizerCount === 2;
  return tap.sinceLastTapMs <= TAP_PAIR_MS;
}

/**
 * Whether a tap picks the nearest thing under it rather than stepping the
 * depth cycle to the next one behind, as a second click at the same spot
 * does. Measure always steps: its second target is often what is behind.
 * Otherwise:
 * - the second tap of a double tap never asks for what is behind (its run
 *   shortcut reads the nearest edge);
 * - and while a fillet or chamfer is armed, a tap on an edge it holds drops
 *   that edge.
 */
export function tapRestartsDepthCycle(tap: {
  pointerType: string | undefined;
  secondOfPair: boolean;
  blendArmed: boolean;
  measuring: boolean;
  nearestIsHeldEdge: boolean;
}): boolean {
  if (!isTapPointer(tap.pointerType) || tap.measuring) return false;
  if (tap.secondOfPair) return true;
  return tap.blendArmed && tap.nearestIsHeldEdge;
}

/**
 * Whether a double tap (or a pen's native double click, which may carry no
 * pointer type) was really two taps on two different edges: each added its
 * edge, and neither is a double tap on one. A native double click after a
 * mouse click is the mouse's own; the touch recognizer's double tap is
 * always the last two finger taps, whatever the mouse did between them.
 */
export function tapPairSplitAcrossEdges(
  edges: readonly [string | null, string | null],
  sinceLastTapMs: number,
  source: { fromTouchRecognizer: boolean; mouseClickedSinceTap: boolean } = {
    fromTouchRecognizer: false,
    mouseClickedSinceTap: false
  }
): boolean {
  if (!source.fromTouchRecognizer && source.mouseClickedSinceTap) return false;
  return (
    sinceLastTapMs <= TAP_PAIR_MS + DBLCLICK_LAG_MS &&
    edges[0] !== null &&
    edges[1] !== null &&
    edges[0] !== edges[1]
  );
}
