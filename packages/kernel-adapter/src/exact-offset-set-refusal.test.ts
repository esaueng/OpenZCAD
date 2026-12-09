import { describe, expect, it } from 'vitest';
import { kernelRefusedMovingFace } from './exact-offset-set-refusal';

describe('the face a Remus face-move refusal blames (#2377)', () => {
  it("reads the cap a widening cap's own sweep check names", () => {
    expect(
      kernelRefusedMovingFace(
        'offset: move-face would change topology at face Some(Id(31)), edge None: re-limited face reaches nonadjacent face 9 before completing the move'
      )
    ).toBe(31);
    expect(
      kernelRefusedMovingFace(
        'Feature "Offset faces": offset: move-face would change topology at face Some(Id(31)), edge Some(Id(4)): re-limited face reaches nonadjacent face 9 before completing the move'
      )
    ).toBe(31);
  });

  it('blames no face where the printed face need not be the one that failed', () => {
    for (const message of [
      // Whole-solid checks print the first face of the move.
      'offset: move-face would change topology at face Some(Id(7)), edge None: strict validation failed with 1 error(s): face 61: inner loop 1 leaves the outer loop (the loops cross, or the inner loop lies outside)',
      'offset: move-face would change topology at face Some(Id(7)), edge None: strict validation failed with 2 error(s): the outer shell is inside out: it encloses a signed volume of -3770.14',
      'offset: move-face would change topology at face Some(Id(12)), edge None: volume is 40.5, expected 41',
      'offset: move-face would change topology at face Some(Id(12)), edge None: move-face construction map is not total and one-to-one',
      // A rigid translation's sweep check fails on a blend another selected
      // face carries and still prints the face it was checking: an L-shaped
      // pad that moves cleanly alone, beside an annular cap whose chamfer
      // meets a collar. Captured on the pin for a notch case
      // (test/offset-faces-direct-edit.test.ts).
      'offset: move-face would change topology at face Some(Id(200)), edge None: swept face reaches nonadjacent face 207 before completing the move',
      'offset: move-face would change topology at face Some(Id(44)), edge None: swept face reaches nonadjacent face 12 before completing the move (it moves with the selection)',
      'offset: move-face would change topology at face None, edge None: re-limited face reaches nonadjacent face 3 before completing the move',
      ''
    ]) {
      expect(kernelRefusedMovingFace(message)).toBeUndefined();
    }
  });
});
