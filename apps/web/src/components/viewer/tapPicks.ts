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
 * Whether a tap picks the nearest thing under it rather than stepping the
 * depth cycle to the next one behind, as a second click at the same spot
 * does:
 * - the second tap of a quick pair is a double tap, never a request for
 *   what is behind (its run shortcut reads the nearest edge);
 * - and while a fillet or chamfer is armed (not measuring), a tap on an
 *   edge it holds drops that edge.
 */
export function tapRestartsDepthCycle(tap: {
  pointerType: string | undefined;
  sinceLastTapMs: number;
  blendArmed: boolean;
  measuring: boolean;
  nearestIsHeldEdge: boolean;
}): boolean {
  if (!isTapPointer(tap.pointerType)) return false;
  if (tap.sinceLastTapMs <= TAP_PAIR_MS) return true;
  return tap.blendArmed && !tap.measuring && tap.nearestIsHeldEdge;
}

/**
 * Whether a double tap (or a pen's native double click, which may carry no
 * pointer type) was really two taps on two different edges: each added its
 * edge, and neither is a double tap on one.
 */
export function tapPairSplitAcrossEdges(
  edges: readonly [string | null, string | null],
  sinceLastTapMs: number
): boolean {
  return (
    sinceLastTapMs <= TAP_PAIR_MS + DBLCLICK_LAG_MS &&
    edges[0] !== null &&
    edges[1] !== null &&
    edges[0] !== edges[1]
  );
}
