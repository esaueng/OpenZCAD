/**
 * How taps and clicks read against the viewer's depth cycle and double
 * click, while a fillet or chamfer adds picked edges (see `pickAddsEdge`).
 */

/**
 * The touch layer's double-tap window (`DEFAULT_TOUCH_GESTURE_OPTIONS
 * .doubleTapMs` in @openzcad/viewport), with room for a native `dblclick`
 * that a pen or mouse delivers after its second release.
 */
export const TAP_PAIR_MS = 300;
const DBLCLICK_LAG_MS = 200;

export function isTapPointer(pointerType: string | undefined): boolean {
  return pointerType === 'touch' || pointerType === 'pen';
}

/** A pointer whose pick on another edge adds it to a held fillet. */
export function isPickPointer(pointerType: string | undefined): boolean {
  return isTapPointer(pointerType) || pointerType === 'mouse';
}

/** One selection pick: who made it, the edge it took (if any), and when. */
export interface ViewerPick {
  pointerType: string;
  edgeId: string | null;
  at: number;
  /** A mouse's repeat click at one spot: "select other", which replaces. */
  selectsOther?: boolean;
}

/** The last two picks of one double-click source, oldest first. */
export type PickPair = readonly [ViewerPick | null, ViewerPick | null];

export const NO_PICKS: PickPair = [null, null];

export function recordPick(pair: PickPair, pick: ViewerPick): PickPair {
  return [pair[1], pick];
}

/**
 * Whether a pick is "select other", which replaces the selection rather than
 * adding to a held fillet: a mouse's repeat click at one spot (`repeat` from
 * the depth cycle, the wrap back to the front included) over more than one
 * candidate. With one candidate there is nothing other to select, so a
 * repeat click on a held edge drops it. Touch and pen keep adding what
 * their cycle reaches.
 */
export function pickSelectsOther(
  pointerType: string | undefined,
  repeat: boolean,
  candidates: number
): boolean {
  return pointerType === 'mouse' && repeat && candidates > 1;
}

/**
 * Whether a tap is the second of a double tap. A finger's tap asks the touch
 * recognizer, which also decides when to run the double tap: its clock is
 * when it handled each release, which can differ from the event times when
 * the first release waits in the queue. A pen has no recognizer, so its taps
 * are timed by event time, as its native double click is. A mouse's second
 * click keeps stepping the depth cycle, as it always has.
 */
export function secondTapOfPair(tap: {
  pointerType: string | undefined;
  /** The touch recognizer's count for this release, when it made one. */
  recognizerCount: 1 | 2 | null;
  /** The same pointer's previous pick. */
  previous: ViewerPick | null;
  at: number;
}): boolean {
  if (!isTapPointer(tap.pointerType)) return false;
  if (tap.pointerType === 'touch' && tap.recognizerCount !== null)
    return tap.recognizerCount === 2;
  const previous = tap.previous;
  return (
    previous !== null &&
    previous.pointerType === tap.pointerType &&
    tap.at - previous.at <= TAP_PAIR_MS
  );
}

/**
 * Whether a tap takes the nearest thing under it rather than stepping the
 * depth cycle to the next one behind, as a second pick at the same spot
 * does. Measure always steps: its second target is often what is behind.
 * Otherwise:
 * - the second tap of a double tap never asks for what is behind (its run
 *   shortcut reads the nearest edge);
 * - and while a fillet or chamfer is armed, a tap on an edge it holds drops
 *   that edge (a fingertip rarely lands anywhere else on it).
 * A mouse keeps "select other": a repeat click within the cycle's few pixels
 * steps to the next one behind and replaces, and a click on a held edge
 * anywhere else (a fresh cycle) drops it.
 */
export function pickRestartsDepthCycle(pick: {
  pointerType: string | undefined;
  secondOfPair: boolean;
  blendArmed: boolean;
  measuring: boolean;
  nearestIsHeldEdge: boolean;
}): boolean {
  if (!isTapPointer(pick.pointerType) || pick.measuring) return false;
  if (pick.secondOfPair) return true;
  return pick.blendArmed && pick.nearestIsHeldEdge;
}

/**
 * Whether a double click was really two picks on two different edges: each
 * added its edge, and neither is a double click on one. Each source keeps its
 * own pair: the touch recognizer's double tap is its last two finger taps,
 * and a native double click (mouse, or a pen, which may carry no pointer
 * type) is the last two mouse or pen clicks, made by the same pointer. A
 * second click that stepped the select-other cycle landed on the first
 * one's spot: that is a double click there (X-ray: the edge behind), not a
 * second edge added.
 */
export function pickPairSplitAcrossEdges(pair: PickPair, at: number): boolean {
  const [first, second] = pair;
  return (
    first !== null &&
    second !== null &&
    first.pointerType === second.pointerType &&
    !second.selectsOther &&
    at - second.at <= TAP_PAIR_MS + DBLCLICK_LAG_MS &&
    first.edgeId !== null &&
    second.edgeId !== null &&
    first.edgeId !== second.edgeId
  );
}
