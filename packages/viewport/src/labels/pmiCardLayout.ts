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
 * leader. A card with nothing in its way keeps its usual place.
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
   * How far the card was raised from its usual place, CSS px (zero or
   * negative: up the screen).
   */
  offsetY: number;
  /** True when the card left its usual place and needs a leader. */
  leader: boolean;
}

/** The usual step from the dot to the card's lower-left corner, CSS px. */
export const PMI_CARD_OFFSET = 10;
/** Clear space kept between two stacked cards, CSS px. */
export const PMI_CARD_GAP = 4;
/**
 * Rounding allowance: a card raised to just above another must not be found
 * touching it again because the subtraction did not round-trip.
 */
const EPSILON = 1e-6;

/** Where a card stands with nothing in its way: up and right of its dot. */
function usualTop(item: PmiCardItem): number {
  return item.anchor.y - PMI_CARD_OFFSET - item.height;
}

function overlaps(
  left: number,
  top: number,
  item: PmiCardItem,
  other: { left: number; top: number; width: number; height: number }
): boolean {
  return (
    left < other.left + other.width + PMI_CARD_GAP - EPSILON &&
    left + item.width + PMI_CARD_GAP > other.left + EPSILON &&
    top < other.top + other.height + PMI_CARD_GAP - EPSILON &&
    top + item.height + PMI_CARD_GAP > other.top + EPSILON
  );
}

/**
 * Places every card so that no two overlap (with {@link PMI_CARD_GAP} between
 * them). Each card starts at its usual place and, while it meets a card
 * already placed, rises to just above that one. A card only ever moves up,
 * and each move clears the card it met for good, so it moves at most once
 * per earlier card.
 */
export function stackPmiCards(
  items: readonly PmiCardItem[]
): PmiCardPlacement[] {
  const placed: { left: number; top: number; width: number; height: number }[] =
    [];
  return items.map((item) => {
    const left = item.anchor.x + PMI_CARD_OFFSET;
    const usual = usualTop(item);
    let top = usual;
    // Each placed card blocks at most once; the bound only guards rounding.
    for (let moves = 0; moves <= placed.length; moves += 1) {
      const blocker = placed.find((other) => overlaps(left, top, item, other));
      if (!blocker) break;
      top = blocker.top - PMI_CARD_GAP - item.height;
    }
    placed.push({ left, top, width: item.width, height: item.height });
    const offsetY = top - usual;
    return { left, top, offsetY, leader: offsetY !== 0 };
  });
}
