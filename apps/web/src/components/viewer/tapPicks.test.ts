import { describe, expect, it } from 'vitest';
import {
  NO_PICKS,
  TAP_PAIR_MS,
  pickPairSplitAcrossEdges,
  pickRestartsDepthCycle,
  pickSelectsOther,
  recordPick,
  secondTapOfPair,
  type ViewerPick
} from './tapPicks';

const tap = {
  pointerType: 'touch',
  secondOfPair: false,
  blendArmed: true,
  measuring: false,
  nearestIsHeldEdge: true
};

const pick = (
  edgeId: string | null,
  at: number,
  pointerType = 'mouse'
): ViewerPick => ({ pointerType, edgeId, at });
const pair = (...picks: ViewerPick[]) => picks.reduce(recordPick, NO_PICKS);

describe('pickRestartsDepthCycle', () => {
  it('drops a held edge on a slow re-tap while a fillet is armed', () => {
    expect(pickRestartsDepthCycle(tap)).toBe(true);
    expect(pickRestartsDepthCycle({ ...tap, pointerType: 'pen' })).toBe(true);
  });

  it("keeps a mouse's repeat click on the select-other cycle", () => {
    // E2E: clicking the same spot again steps to the one behind, even on a
    // held edge; a click elsewhere on it starts a fresh cycle and drops it.
    expect(pickRestartsDepthCycle({ ...tap, pointerType: 'mouse' })).toBe(
      false
    );
  });

  it('keeps depth cycling with no fillet armed, while measuring, or off a held edge', () => {
    // Review: a selected edge with Direct manipulation off, or Measure's
    // second target, must still step to what is behind.
    for (const pointerType of ['touch', 'pen']) {
      const base = { ...tap, pointerType };
      expect(pickRestartsDepthCycle({ ...base, blendArmed: false })).toBe(
        false
      );
      expect(pickRestartsDepthCycle({ ...base, measuring: true })).toBe(false);
      expect(
        pickRestartsDepthCycle({ ...base, nearestIsHeldEdge: false })
      ).toBe(false);
    }
  });

  it('never steps on the second tap of a quick pair', () => {
    // Review: a double tap on a held edge with another edge behind it in
    // X-ray stepped to that edge, and lost the run shortcut.
    expect(
      pickRestartsDepthCycle({
        ...tap,
        secondOfPair: true,
        blendArmed: false,
        nearestIsHeldEdge: false
      })
    ).toBe(true);
  });

  it("keeps a mouse's second click on the depth cycle off a held edge", () => {
    expect(
      pickRestartsDepthCycle({
        ...tap,
        pointerType: 'mouse',
        secondOfPair: true,
        blendArmed: false,
        nearestIsHeldEdge: false
      })
    ).toBe(false);
  });

  it('keeps Measure on the depth cycle even for a quick re-tap', () => {
    // Review: a pen re-tap 240 ms later on an edge with a face behind it
    // returned the edge again instead of stepping to the face.
    expect(
      pickRestartsDepthCycle({
        ...tap,
        pointerType: 'pen',
        secondOfPair: true,
        measuring: true
      })
    ).toBe(false);
  });

  it('leaves picks with no pointer to the depth cycle', () => {
    expect(pickRestartsDepthCycle({ ...tap, pointerType: undefined })).toBe(
      false
    );
  });
});

describe('pickSelectsOther', () => {
  it("treats a mouse's repeat click, the wrap included, as select other", () => {
    // Review: a third click that wrapped to the front edge added it to the
    // rear edge the second click had taken.
    expect(pickSelectsOther('mouse', true, 2)).toBe(true);
    expect(pickSelectsOther('mouse', false, 2)).toBe(false);
  });

  it('drops a held edge on a repeat click with nothing behind it', () => {
    // Review: with A and B held, a slow repeat click on isolated B replaced
    // the selection with B instead of dropping it.
    expect(pickSelectsOther('mouse', true, 1)).toBe(false);
  });

  it('lets touch and pen add what their cycle reaches', () => {
    // Review: face, then edge A, then edge B by slow taps holds A and B.
    expect(pickSelectsOther('touch', true, 3)).toBe(false);
    expect(pickSelectsOther('pen', true, 3)).toBe(false);
  });
});

describe('secondTapOfPair', () => {
  it("takes a finger's double tap from the touch recognizer, not event times", () => {
    // Review: a first release that waited in the queue put the events more
    // than 300 ms apart while the recognizer still saw a double tap.
    const finger = {
      pointerType: 'touch',
      previous: pick('a', 0, 'touch'),
      at: TAP_PAIR_MS + 80
    };
    expect(secondTapOfPair({ ...finger, recognizerCount: 2 })).toBe(true);
    expect(secondTapOfPair({ ...finger, recognizerCount: 1, at: 50 })).toBe(
      false
    );
  });

  it('times a pen by event time after a pen pick, and never pairs a mouse', () => {
    const pen = {
      pointerType: 'pen',
      recognizerCount: null,
      previous: pick('a', 0, 'pen')
    };
    expect(secondTapOfPair({ ...pen, at: TAP_PAIR_MS })).toBe(true);
    expect(secondTapOfPair({ ...pen, at: TAP_PAIR_MS + 1 })).toBe(false);
    expect(
      secondTapOfPair({ ...pen, previous: pick('a', 0, 'mouse'), at: 10 })
    ).toBe(false);
    expect(
      secondTapOfPair({
        pointerType: 'mouse',
        recognizerCount: null,
        previous: pick('a', 0),
        at: 10
      })
    ).toBe(false);
  });
});

describe('pickPairSplitAcrossEdges', () => {
  it('splits a quick pair of picks on two edges', () => {
    expect(
      pickPairSplitAcrossEdges(pair(pick('a', 0), pick('b', 80)), 90)
    ).toBe(true);
    // A native double click lands after its second release.
    expect(
      pickPairSplitAcrossEdges(
        pair(pick('a', 0, 'pen'), pick('b', 80, 'pen')),
        80 + TAP_PAIR_MS + 150
      )
    ).toBe(true);
  });

  it('keeps a double click on one edge, or off edges, or long after', () => {
    expect(
      pickPairSplitAcrossEdges(pair(pick('a', 0), pick('a', 80)), 90)
    ).toBe(false);
    expect(
      pickPairSplitAcrossEdges(pair(pick(null, 0), pick('a', 80)), 90)
    ).toBe(false);
    expect(
      pickPairSplitAcrossEdges(pair(pick('a', 0), pick('b', 80)), 5000)
    ).toBe(false);
    expect(pickPairSplitAcrossEdges(pair(pick('a', 0)), 10)).toBe(false);
  });

  it('keeps a double click whose second click stepped to the edge behind', () => {
    // Review: in X-ray, a double click on one pixel steps its second click
    // to the rear edge; it is still a double click on the front edge.
    expect(
      pickPairSplitAcrossEdges(
        pair(pick('front', 0), { ...pick('rear', 80), selectsOther: true }),
        90
      )
    ).toBe(false);
  });

  it('reads only picks by the same pointer', () => {
    // Review: two pen taps then a mouse double click lost its run shortcut.
    // The mouse's own two clicks are the pair it reads.
    const afterPen = pair(
      pick('a', 0, 'pen'),
      pick('b', 50, 'pen'),
      pick('c', 120),
      pick('c', 200)
    );
    expect(pickPairSplitAcrossEdges(afterPen, 210)).toBe(false);
    // A pen tap and a mouse click are never one double click.
    expect(
      pickPairSplitAcrossEdges(pair(pick('a', 0, 'pen'), pick('b', 50)), 60)
    ).toBe(false);
  });
});
