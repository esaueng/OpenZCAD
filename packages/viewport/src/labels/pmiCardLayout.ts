/**
 * Screen-space stacking for model PMI cards (#2376).
 *
 * Each datum symbol or feature control frame is a card standing a fixed
 * step up and right of a dot on its face. Two frames on one bore anchor a
 * few pixels apart — or at the same point — so their cards landed on top of
 * each other and the upper one hid the other's symbol, value and datums.
 * This lays the cards out against the current camera: a card that would
 * overlap one already placed rises just above it, so the cards on one
 * feature read as a column, each the caller ties back to its own dot with a
 * leader. Where rising would carry a card off the top of the view, it drops
 * below the cards in its way instead. A card with nothing in its way keeps
 * its usual place.
 *
 * Cards are placed in the order given (the document's), so which card sits
 * lowest never depends on the view and a camera move does not reshuffle the
 * column. Pure screen-space math with no three.js types.
 */

export interface PmiCardItem {
  /** Projected anchor (the dot on the face), CSS px, y down. */
  anchor: { x: number; y: number };
  /** Rendered card size, CSS px. */
  width: number;
  height: number;
}

export interface PmiCardPlacement {
  /** The card's box, CSS px, y down. */
  left: number;
  top: number;
  /**
   * How far the card moved from its usual place, CSS px, y down (negative:
   * raised up the screen; positive: dropped below).
   */
  offsetY: number;
  /** True when the card left its usual place and needs a leader. */
  leader: boolean;
  /**
   * Where the leader meets the card, relative to the dot, CSS px, y down:
   * on the card's left edge, at the corner nearest the dot.
   */
  leaderEnd: { x: number; y: number };
}

/** The usual step from the dot to the card's lower-left corner, CSS px. */
export const PMI_CARD_OFFSET = 10;
/** Clear space kept between two stacked cards, CSS px. */
export const PMI_CARD_GAP = 4;
/**
 * Rounding allowance: a card moved to just past another must not be found
 * touching it again because the arithmetic did not round-trip.
 */
const EPSILON = 1e-6;

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

function overlaps(
  left: number,
  top: number,
  item: PmiCardItem,
  other: Box
): boolean {
  return (
    left < other.left + other.width + PMI_CARD_GAP - EPSILON &&
    left + item.width + PMI_CARD_GAP > other.left + EPSILON &&
    top < other.top + other.height + PMI_CARD_GAP - EPSILON &&
    top + item.height + PMI_CARD_GAP > other.top + EPSILON
  );
}

/**
 * Slides a card from `start` up (or down) past every placed card it meets.
 * It only ever moves one way and each move clears the card it met for good,
 * so it moves at most once per placed card.
 */
function slide(
  left: number,
  start: number,
  item: PmiCardItem,
  placed: readonly Box[],
  direction: 'up' | 'down'
): number {
  let top = start;
  for (let moves = 0; moves <= placed.length; moves += 1) {
    const blocker = placed.find((other) => overlaps(left, top, item, other));
    if (!blocker) break;
    top =
      direction === 'up'
        ? blocker.top - PMI_CARD_GAP - item.height
        : blocker.top + blocker.height + PMI_CARD_GAP;
  }
  return top;
}

/**
 * Places every card so that no two overlap (with {@link PMI_CARD_GAP} between
 * them). Each card starts at its usual place and, while it meets a card
 * already placed, rises to just above it. Given the view's height, a card
 * that would rise past the top drops below the cards in its way instead,
 * when that keeps it in view (or out of view by less).
 */
export function stackPmiCards(
  items: readonly PmiCardItem[],
  viewportHeight?: number
): PmiCardPlacement[] {
  const placed: Box[] = [];
  return items.map((item) => {
    const left = item.anchor.x + PMI_CARD_OFFSET;
    const usual = item.anchor.y - PMI_CARD_OFFSET - item.height;
    let top = slide(left, usual, item, placed, 'up');
    if (top !== usual && top < 0 && viewportHeight !== undefined) {
      const below = slide(left, usual, item, placed, 'down');
      const overflowBelow = Math.max(below + item.height - viewportHeight, 0);
      if (overflowBelow < -top) top = below;
    }
    placed.push({ left, top, width: item.width, height: item.height });
    const offsetY = top - usual;
    // The leader meets the card's left edge at the point nearest the dot:
    // its lower corner above the dot, its upper corner below it.
    const reach = Math.min(Math.max(item.anchor.y, top), top + item.height);
    return {
      left,
      top,
      offsetY,
      leader: offsetY !== 0,
      leaderEnd: { x: PMI_CARD_OFFSET, y: reach - item.anchor.y }
    };
  });
}
