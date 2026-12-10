import { describe, expect, it } from 'vitest';
import {
  PMI_CARD_GAP,
  PMI_CARD_OFFSET,
  stackPmiCards,
  type PmiCardItem,
  type PmiCardPlacement
} from './pmiCardLayout';

// Roughly a Position and a Perpendicularity frame card, CSS px.
const POSITION: Omit<PmiCardItem, 'anchor'> = { width: 118, height: 30 };
const PERPENDICULARITY: Omit<PmiCardItem, 'anchor'> = { width: 96, height: 30 };
const PROFILE: Omit<PmiCardItem, 'anchor'> = { width: 74, height: 30.3 };

function box(item: PmiCardItem, placement: PmiCardPlacement) {
  return {
    left: placement.left,
    top: placement.top,
    right: placement.left + item.width,
    bottom: placement.top + item.height
  };
}

/** Area two cards share, CSS px². */
function sharedArea(
  a: PmiCardItem,
  pa: PmiCardPlacement,
  b: PmiCardItem,
  pb: PmiCardPlacement
): number {
  const ba = box(a, pa);
  const bb = box(b, pb);
  const width = Math.min(ba.right, bb.right) - Math.max(ba.left, bb.left);
  const height = Math.min(ba.bottom, bb.bottom) - Math.max(ba.top, bb.top);
  return Math.max(width, 0) * Math.max(height, 0);
}

function expectNoOverlap(
  items: readonly PmiCardItem[],
  placements: readonly PmiCardPlacement[]
) {
  expect(placements).toHaveLength(items.length);
  for (let i = 0; i < items.length; i += 1)
    for (let j = i + 1; j < items.length; j += 1)
      expect(
        sharedArea(items[i]!, placements[i]!, items[j]!, placements[j]!),
        `cards ${i} and ${j}`
      ).toBe(0);
}

describe('stackPmiCards (#2376)', () => {
  it('keeps a single card in its usual place, up and right of its dot', () => {
    const item = { anchor: { x: 400, y: 300 }, ...POSITION };
    expect(stackPmiCards([item])).toEqual([
      {
        left: 400 + PMI_CARD_OFFSET,
        top: 300 - PMI_CARD_OFFSET - POSITION.height,
        offsetY: 0,
        leader: false,
        leaderEnd: { x: PMI_CARD_OFFSET, y: -PMI_CARD_OFFSET }
      }
    ]);
  });

  it('separates two frames anchored at the same point on one bore', () => {
    const items = [
      { anchor: { x: 400, y: 300 }, ...POSITION },
      { anchor: { x: 400, y: 300 }, ...PERPENDICULARITY }
    ];
    const placements = stackPmiCards(items);
    expectNoOverlap(items, placements);
    // The first keeps its place; the second rises just above it.
    expect(placements[0]).toMatchObject({ offsetY: 0, leader: false });
    expect(placements[1]!.leader).toBe(true);
    expect(placements[1]!.top + PERPENDICULARITY.height + PMI_CARD_GAP).toBe(
      placements[0]!.top
    );
    // Its leader reaches the raised card's lower-left corner.
    expect(placements[1]!.leaderEnd).toEqual({
      x: PMI_CARD_OFFSET,
      y: placements[1]!.top + PERPENDICULARITY.height - 300
    });
  });

  it('separates two frames picked a few pixels apart on one bore', () => {
    // The issue's case: two picks on the same cylindrical face, whose cards
    // overlapped across most of the smaller one.
    const items = [
      { anchor: { x: 412, y: 296 }, ...POSITION },
      { anchor: { x: 405, y: 309 }, ...PERPENDICULARITY }
    ];
    expectNoOverlap(items, stackPmiCards(items));
  });

  it('stacks three frames on one face into a column without overlap', () => {
    const items = [
      { anchor: { x: 400, y: 300 }, ...POSITION },
      { anchor: { x: 403, y: 298 }, ...PERPENDICULARITY },
      { anchor: { x: 398, y: 304 }, ...PROFILE }
    ];
    const placements = stackPmiCards(items);
    expectNoOverlap(items, placements);
    expect(placements.map((placement) => placement.leader)).toEqual([
      false,
      true,
      true
    ]);
    // Each raised card sits above the one before it.
    expect(placements[1]!.top).toBeLessThan(placements[0]!.top);
    expect(placements[2]!.top).toBeLessThan(placements[1]!.top);
  });

  it('leaves cards that do not meet where they were', () => {
    const items = [
      { anchor: { x: 100, y: 300 }, ...POSITION },
      { anchor: { x: 600, y: 300 }, ...PERPENDICULARITY }
    ];
    expect(stackPmiCards(items)).toEqual(
      items.map((item) => ({
        left: item.anchor.x + PMI_CARD_OFFSET,
        top: item.anchor.y - PMI_CARD_OFFSET - item.height,
        offsetY: 0,
        leader: false,
        leaderEnd: { x: PMI_CARD_OFFSET, y: -PMI_CARD_OFFSET }
      }))
    );
  });

  it('keeps the document order of the column whichever card is lower on screen', () => {
    // A camera move that lifts the second dot above the first must not swap
    // which card keeps its place: the first in the document always does.
    for (const dy of [-6, 0, 6]) {
      const items = [
        { anchor: { x: 400, y: 300 }, ...POSITION },
        { anchor: { x: 404, y: 300 + dy }, ...PERPENDICULARITY }
      ];
      const placements = stackPmiCards(items);
      expectNoOverlap(items, placements);
      expect(placements[0]!.leader).toBe(false);
    }
  });

  it('clears a card whose stacked place would land on a third', () => {
    // The second card rises off the first and into a card anchored higher
    // up; it rises again rather than settling on it.
    const items = [
      { anchor: { x: 400, y: 300 }, ...POSITION },
      { anchor: { x: 420, y: 262 }, ...PROFILE },
      { anchor: { x: 400, y: 300 }, ...PERPENDICULARITY }
    ];
    expectNoOverlap(items, stackPmiCards(items));
  });

  it('drops a card below instead of raising it off the top of the view', () => {
    // Near the top edge, rising would carry the second card out of view.
    const items = [
      { anchor: { x: 400, y: 43 }, ...POSITION },
      { anchor: { x: 400, y: 43 }, ...PERPENDICULARITY }
    ];
    const placements = stackPmiCards(items, 800);
    expectNoOverlap(items, placements);
    for (const [index, placement] of placements.entries()) {
      expect(placement.top).toBeGreaterThanOrEqual(0);
      expect(placement.top + items[index]!.height).toBeLessThanOrEqual(800);
    }
    expect(placements[0]).toMatchObject({ offsetY: 0, leader: false });
    expect(placements[1]!.offsetY).toBeGreaterThan(0);
    expect(placements[1]!.leader).toBe(true);
    // The dropped card spans the dot's height, so its leader runs straight
    // across to the card's left edge.
    expect(placements[1]!.top).toBeLessThan(43);
    expect(placements[1]!.leaderEnd).toEqual({ x: PMI_CARD_OFFSET, y: 0 });
  });

  it('still raises a card near the top when there is room above', () => {
    const items = [
      { anchor: { x: 400, y: 120 }, ...POSITION },
      { anchor: { x: 400, y: 120 }, ...PERPENDICULARITY }
    ];
    const placements = stackPmiCards(items, 800);
    expect(placements[1]!.offsetY).toBeLessThan(0);
    expect(placements[1]!.top).toBeGreaterThanOrEqual(0);
  });

  it('keeps a lone card at its usual place even past the top edge', () => {
    const item = { anchor: { x: 400, y: 20 }, ...POSITION };
    expect(stackPmiCards([item], 800)[0]).toMatchObject({
      top: 20 - PMI_CARD_OFFSET - POSITION.height,
      offsetY: 0,
      leader: false
    });
  });
});
