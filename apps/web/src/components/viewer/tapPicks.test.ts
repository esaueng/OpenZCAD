import { describe, expect, it } from 'vitest';
import {
  TAP_PAIR_MS,
  secondTapOfPair,
  tapPairSplitAcrossEdges,
  tapRestartsDepthCycle
} from './tapPicks';

const tap = {
  pointerType: 'touch',
  secondOfPair: false,
  blendArmed: true,
  measuring: false,
  nearestIsHeldEdge: true
};

describe('tapRestartsDepthCycle', () => {
  it('drops a held edge on a slow re-tap while a fillet is armed', () => {
    expect(tapRestartsDepthCycle(tap)).toBe(true);
    expect(tapRestartsDepthCycle({ ...tap, pointerType: 'pen' })).toBe(true);
  });

  it('keeps depth cycling with no fillet armed, while measuring, or off a held edge', () => {
    // Review: a selected edge with Direct manipulation off, or Measure's
    // second target, must still step to what is behind.
    expect(tapRestartsDepthCycle({ ...tap, blendArmed: false })).toBe(false);
    expect(tapRestartsDepthCycle({ ...tap, measuring: true })).toBe(false);
    expect(tapRestartsDepthCycle({ ...tap, nearestIsHeldEdge: false })).toBe(
      false
    );
  });

  it('never steps on the second tap of a quick pair', () => {
    // Review: a double tap on a held edge with another edge behind it in
    // X-ray stepped to that edge, and lost the run shortcut.
    expect(
      tapRestartsDepthCycle({
        ...tap,
        secondOfPair: true,
        blendArmed: false,
        nearestIsHeldEdge: false
      })
    ).toBe(true);
  });

  it('keeps Measure on the depth cycle even for a quick re-tap', () => {
    // Review: a pen re-tap 240 ms later on an edge with a face behind it
    // returned the edge again instead of stepping to the face.
    expect(
      tapRestartsDepthCycle({
        ...tap,
        pointerType: 'pen',
        secondOfPair: true,
        measuring: true
      })
    ).toBe(false);
  });

  it('leaves the mouse to the depth cycle', () => {
    expect(
      tapRestartsDepthCycle({
        ...tap,
        pointerType: 'mouse',
        secondOfPair: true
      })
    ).toBe(false);
    expect(tapRestartsDepthCycle({ ...tap, pointerType: undefined })).toBe(
      false
    );
  });
});

describe('secondTapOfPair', () => {
  it("takes a finger's double tap from the touch recognizer, not event times", () => {
    // Review: a first release that waited in the queue put the events more
    // than 300 ms apart while the recognizer still saw a double tap.
    const finger = { pointerType: 'touch', sinceLastTapMs: TAP_PAIR_MS + 80 };
    expect(secondTapOfPair({ ...finger, recognizerCount: 2 })).toBe(true);
    expect(
      secondTapOfPair({ ...finger, recognizerCount: 1, sinceLastTapMs: 50 })
    ).toBe(false);
  });

  it('times a pen by event time, and never pairs a mouse', () => {
    const pen = { pointerType: 'pen', recognizerCount: null };
    expect(secondTapOfPair({ ...pen, sinceLastTapMs: TAP_PAIR_MS })).toBe(true);
    expect(secondTapOfPair({ ...pen, sinceLastTapMs: TAP_PAIR_MS + 1 })).toBe(
      false
    );
    expect(
      secondTapOfPair({
        pointerType: 'mouse',
        recognizerCount: null,
        sinceLastTapMs: 0
      })
    ).toBe(false);
  });
});

describe('tapPairSplitAcrossEdges', () => {
  it('splits a quick pair of taps on two edges', () => {
    expect(tapPairSplitAcrossEdges(['a', 'b'], 100)).toBe(true);
    // A pen's native double click lands after its second release.
    expect(tapPairSplitAcrossEdges(['a', 'b'], TAP_PAIR_MS + 150)).toBe(true);
  });

  it('keeps a double tap on one edge, or off edges, or long after', () => {
    expect(tapPairSplitAcrossEdges(['a', 'a'], 100)).toBe(false);
    expect(tapPairSplitAcrossEdges([null, 'a'], 100)).toBe(false);
    expect(tapPairSplitAcrossEdges(['a', 'b'], 5000)).toBe(false);
  });

  it("leaves a mouse double click to the mouse, but not a finger's double tap", () => {
    // Review: two pen taps then a mouse double click lost its run shortcut.
    const afterMouse = {
      fromTouchRecognizer: false,
      mouseClickedSinceTap: true
    };
    expect(tapPairSplitAcrossEdges(['a', 'b'], 100, afterMouse)).toBe(false);
    // Review: a mouse click between two finger taps on two edges must not
    // let the recognizer's double tap promote the second edge to its body.
    expect(
      tapPairSplitAcrossEdges(['a', 'b'], 100, {
        fromTouchRecognizer: true,
        mouseClickedSinceTap: true
      })
    ).toBe(true);
  });
});
