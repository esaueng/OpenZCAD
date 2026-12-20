import { describe, expect, it } from 'vitest';
import { historyMoveSteps } from './historyMoveSteps';

const list = (...ids: string[]) => ids.map((featureId) => ({ featureId }));

describe('historyMoveSteps', () => {
  it('offers only the moves a step has where it stands', () => {
    expect(historyMoveSteps(list('a', 'b', 'c'), 'a')).toEqual({
      up: false,
      down: true
    });
    expect(historyMoveSteps(list('a', 'b', 'c'), 'b')).toEqual({
      up: true,
      down: true
    });
    expect(historyMoveSteps(list('a', 'b', 'c'), 'c')).toEqual({
      up: true,
      down: false
    });
  });

  it('follows the step when the list changes under it', () => {
    // An undo moved the first step to the end with its menu open.
    expect(historyMoveSteps(list('b', 'c', 'a'), 'a')).toEqual({
      up: true,
      down: false
    });
  });

  it('offers nothing for a lone step or one that is gone', () => {
    expect(historyMoveSteps(list('a'), 'a')).toEqual({
      up: false,
      down: false
    });
    expect(historyMoveSteps(list('a', 'b'), 'z')).toEqual({
      up: false,
      down: false
    });
  });
});
