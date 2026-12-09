import { describe, expect, it } from 'vitest';
import { kernelRefusedMovingFace } from './exact-offset-set-refusal';

describe('the face a Remus face-move refusal blames (#2377)', () => {
  it('reads the moving face a collision names', () => {
    // Captured on the pin: the back wall behind a pocket, in a step that
    // also moves the wall beyond a notch on the same plane
    // (test/offset-faces-direct-edit.test.ts).
    expect(
      kernelRefusedMovingFace(
        'offset: move-face would change topology at face Some(Id(200)), edge None: swept face reaches nonadjacent face 207 before completing the move'
      )
    ).toBe(200);
    expect(
      kernelRefusedMovingFace(
        'Feature "Offset faces": offset: move-face would change topology at face Some(Id(31)), edge Some(Id(4)): re-limited face reaches nonadjacent face 9 before completing the move'
      )
    ).toBe(31);
    // A companion that moves with the selection is a face, too; the caller
    // names it only if it is one of the step's faces.
    expect(
      kernelRefusedMovingFace(
        'offset: move-face would change topology at face Some(Id(44)), edge None: swept face reaches nonadjacent face 12 before completing the move (it moves with the selection)'
      )
    ).toBe(44);
  });

  it('blames no face for a whole-solid check, which prints the first face', () => {
    for (const message of [
      'offset: move-face would change topology at face Some(Id(7)), edge None: strict validation failed with 1 error(s): face 61: inner loop 1 leaves the outer loop (the loops cross, or the inner loop lies outside)',
      'offset: move-face would change topology at face Some(Id(7)), edge None: strict validation failed with 2 error(s): the outer shell is inside out: it encloses a signed volume of -3770.14',
      'offset: move-face would change topology at face Some(Id(12)), edge None: volume is 40.5, expected 41',
      'offset: move-face would change topology at face Some(Id(12)), edge None: move-face construction map is not total and one-to-one',
      'offset: move-face would change topology at face None, edge None: swept face reaches nonadjacent face 3 before completing the move',
      ''
    ]) {
      expect(kernelRefusedMovingFace(message)).toBeUndefined();
    }
  });
});
