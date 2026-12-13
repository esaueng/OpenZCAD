import { describe, expect, it } from 'vitest';
import {
  TAP_PAIR_MS,
  tapPairSplitAcrossEdges,
  tapRestartsDepthCycle
} from './tapPicks';

const tap = {
  pointerType: 'touch',
  sinceLastTapMs: 1000,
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
        sinceLastTapMs: TAP_PAIR_MS - 1,
        blendArmed: false,
        nearestIsHeldEdge: false
      })
    ).toBe(true);
  });

  it('leaves the mouse to the depth cycle', () => {
    expect(
      tapRestartsDepthCycle({ ...tap, pointerType: 'mouse', sinceLastTapMs: 0 })
    ).toBe(false);
    expect(tapRestartsDepthCycle({ ...tap, pointerType: undefined })).toBe(
      false
    );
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
});
