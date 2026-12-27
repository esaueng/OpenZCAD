import { describe, expect, it } from 'vitest';
import { modelingRefusalSummary } from './modelingRefusal';

describe('modeling refusal recovery', () => {
  it('explains an empty Intersect and how to recover', () => {
    expect(
      modelingRefusalSummary(
        'invalid input: solid has no vertices',
        'Intersect'
      )
    ).toBe(
      'Intersect would leave no solid. Move the bodies so they overlap, then try again.'
    );
  });

  it('does not diagnose an unrelated operation as disjoint', () => {
    expect(
      modelingRefusalSummary('invalid input: solid has no vertices', 'Shell')
    ).toBeNull();
    expect(
      modelingRefusalSummary('unrecognized kernel error', 'Intersect')
    ).toBeNull();
  });

  it('tells a hole that breaks through an edge where to go', () => {
    const reason =
      'Feature "Hole": Subtract refused: these bodies could not be cut exactly, and an approximate result was declined. Repositioning the overlap sometimes clears it.\nKernel refusal exact_only_unattainable (quality_refused): exact-only policy';
    expect(modelingRefusalSummary(reason, 'Hole')).toBe(
      "This hole can't be cut here, usually because it breaks through an edge. Move it further in or make it smaller."
    );
    expect(modelingRefusalSummary(reason, 'Subtract')).toBeNull();
    expect(
      modelingRefusalSummary('Hole refused: no face to start on', 'Hole')
    ).toBeNull();
  });

  it('says a through-all extrude points away from its body', () => {
    expect(
      modelingRefusalSummary(
        'Feature "Extrude": Through-all has no target in the selected direction (target Box 1, side backward).',
        'Extrude'
      )
    ).toBe(
      'There is no body to go through on this side of the sketch. Try the other direction.'
    );
    expect(
      modelingRefusalSummary('Through-all has no target on either side.')
    ).toBe('There is no body to go through on either side of the sketch.');
  });

  // QA 2026-11-14 finding #18: the identical-box cut read as an internal
  // failure; the kernel's two empty-cut wordings now read the same way.
  it.each([
    'empty result: Cut of identical solids',
    'empty result: Cut with target fully contained in tool'
  ])('says a cut that empties the body would remove it: %s', (reason) => {
    expect(modelingRefusalSummary(reason, 'Subtract')).toBe(
      'This cut would remove the entire target body. Reduce its size or move it.'
    );
  });
});
