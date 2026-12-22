import { describe, expect, it } from 'vitest';
import {
  boxKey,
  givenBack,
  holdView,
  takenSince,
  type HeldView
} from './heldView';

const view = (x: number) => ({
  position: [x, 0, 0] as [number, number, number],
  target: [0, 0, 0] as [number, number, number],
  orthographicZoom: 1
});

function held(overrides: Partial<HeldView> = {}): HeldView {
  return {
    view: view(1),
    projection: 'perspective',
    at: 100,
    width: 393,
    height: 852,
    model: 'bracket',
    whole: true,
    ...overrides
  };
}

const untouched = { inputAt: 50, requestedAt: 50 };
const now = {
  width: 393,
  height: 852,
  model: 'bracket',
  framed: () => false
};

describe('takenSince', () => {
  it('counts a gesture or a view asked for, then or later', () => {
    expect(takenSince(100, untouched)).toBe(false);
    expect(takenSince(100, { inputAt: 100, requestedAt: 0 })).toBe(true);
    expect(takenSince(100, { inputAt: 0, requestedAt: 140 })).toBe(true);
  });
});

describe('holdView', () => {
  it('keeps the view from before the first of several moves', () => {
    const first = held();
    const second = held({ at: 200, view: view(2) });
    expect(holdView(null, first, untouched)).toBe(first);
    expect(holdView(first, second, untouched)).toBe(first);
  });

  it('takes the new one once the user has chosen another view', () => {
    const second = held({ at: 200, view: view(2) });
    expect(holdView(held(), second, { inputAt: 150, requestedAt: 0 })).toBe(
      second
    );
  });
});

describe('givenBack', () => {
  // The UI review: after Section, Parameters or the keypad closed, the model
  // stayed small in the top half of the stage.
  it('gives back the view the camera was moved from', () => {
    expect(givenBack(held(), now, untouched)).toBe('view');
  });

  it('gives nothing back to a user who has moved the camera since', () => {
    expect(givenBack(null, now, untouched)).toBeNull();
    expect(givenBack(held(), now, { inputAt: 120, requestedAt: 0 })).toBeNull();
    expect(givenBack(held(), now, { inputAt: 0, requestedAt: 120 })).toBeNull();
  });

  it('fits again on a turned screen, or a model that outgrew the view', () => {
    expect(
      givenBack(held(), { ...now, width: 852, height: 393 }, untouched)
    ).toBe('fit');
    const wider = { ...now, model: 'a wider bracket' };
    expect(givenBack(held(), wider, untouched)).toBe('fit');
    expect(givenBack(held(), { ...wider, framed: () => true }, untouched)).toBe(
      'view'
    );
  });

  // A close look at one corner is not to be backed out of by a sheet.
  it('gives a zoomed-in view back as it was, whatever changed', () => {
    const turned = { ...now, width: 852, height: 393, model: 'wider' };
    expect(givenBack(held({ whole: false }), turned, untouched)).toBe('view');
  });
});

describe('boxKey', () => {
  it('tells a changed box from rounding', () => {
    const box = (x: number) => ({
      min: { toArray: () => [0, 0, 0] },
      max: { toArray: () => [x, 1, 1] }
    });
    expect(boxKey(box(10))).toBe(boxKey(box(10.000001)));
    expect(boxKey(box(10))).not.toBe(boxKey(box(10.1)));
  });
});
