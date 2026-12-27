import { describe, expect, it } from 'vitest';
import {
  boxKey,
  fitStands,
  givenBack,
  heldThroughTurn,
  holdView,
  stillOwed,
  takenSince,
  viewBeforeSheet,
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
    fit: null,
    ...overrides
  };
}

const untouched = { inputAt: 50, requestedAt: 50 };
const now = {
  since: 100,
  width: 393,
  height: 852,
  model: 'bracket',
  framed: () => false,
  lost: false,
  sketching: false
};
const turned = { width: 852, height: 393 };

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

  it('takes it over a fit owed, which is no view', () => {
    const view = held({ at: 200 });
    expect(holdView({ view: null, at: 100 }, view, untouched)).toBe(view);
  });
});

describe('stillOwed', () => {
  // Left armed by a pattern started with no sheet up, it undid the framing
  // as the next sheet closed.
  it('owes a fit only to the sheet up as it was made', () => {
    const fit = { view: null, at: 100 } as const;
    expect(stillOwed(fit, 90, untouched)).toBe(fit);
    expect(stillOwed(fit, 120, untouched)).toBeNull();
    expect(givenBack(fit, { ...now, since: 120 }, untouched)).toBeNull();
  });

  it('owes a view held for one sheet to the next over it', () => {
    const view = held();
    expect(stillOwed(view, 120, untouched)).toBe(view);
    expect(stillOwed(view, 90, { inputAt: 110, requestedAt: 0 })).toBeNull();
  });
});

describe('fitStands', () => {
  const fit = { at: 100, width: 393, height: 852 };

  it('is over once the user moves the camera or asks for a view', () => {
    expect(fitStands(null, untouched)).toBe(false);
    expect(fitStands(fit, untouched)).toBe(true);
    expect(fitStands(fit, { inputAt: 100, requestedAt: 0 })).toBe(false);
    expect(fitStands(fit, { inputAt: 0, requestedAt: 120 })).toBe(false);
  });

  it('counts Fit itself, asked for as it is made', () => {
    expect(fitStands(fit, { inputAt: 0, requestedAt: 100 })).toBe(true);
  });
});

// A phone turned and fitted again, then History opened and closed: the view
// from before the turn came back, the model tiny in the middle.
describe('heldThroughTurn', () => {
  it('holds nothing with no sheet to give it back', () => {
    const at = { at: 200, sheetStands: false };
    expect(heldThroughTurn(null, at, untouched)).toBeNull();
    expect(heldThroughTurn(held(), at, untouched)).toBeNull();
  });

  it('owes a sheet standing through it a fit on the new screen', () => {
    const at = { at: 200, sheetStands: true };
    const owed = heldThroughTurn(null, at, untouched);
    expect(givenBack(owed, { ...now, ...turned }, untouched)).toBe('fit');
    const kept = heldThroughTurn(held(), at, untouched);
    expect(givenBack(kept, { ...now, ...turned }, untouched)).toBe('fit');
    // Turned back before the sheet went, the first view is this screen's.
    expect(givenBack(kept, now, untouched)).toBe('view');
  });

  it('owes a fit in place of a view the user has moved on from', () => {
    const use = { inputAt: 150, requestedAt: 0 };
    const owed = heldThroughTurn(held(), { at: 200, sheetStands: true }, use);
    expect(givenBack(owed, now, use)).toBe('fit');
  });
});

describe('viewBeforeSheet', () => {
  it('is the view held for the sheet a sketch was started from', () => {
    const view = held();
    expect(viewBeforeSheet(view, now, untouched)).toBe(view);
  });

  it('is the one on screen where none is held or the user chose another', () => {
    expect(viewBeforeSheet(null, now, untouched)).toBeNull();
    expect(viewBeforeSheet({ view: null, at: 100 }, now, untouched)).toBeNull();
    expect(
      viewBeforeSheet(held(), now, { inputAt: 120, requestedAt: 0 })
    ).toBeNull();
  });

  it('is not one framed whole on a screen since turned', () => {
    expect(viewBeforeSheet(held(), turned, untouched)).toBeNull();
    const close = held({ whole: false });
    expect(viewBeforeSheet(close, turned, untouched)).toBe(close);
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

  it('fits a model lost off the screen, whoever placed the camera', () => {
    const lost = { ...now, lost: true };
    expect(givenBack(null, lost, untouched)).toBe('fit');
    expect(givenBack(held(), lost, { inputAt: 120, requestedAt: 0 })).toBe(
      'fit'
    );
  });

  // Zoomed in on a sketch beside the body, each keypad that closed threw the
  // camera back to the body.
  it('never fits over the bodies in a sketch', () => {
    const sketch = { ...now, sketching: true, lost: true };
    expect(givenBack(null, sketch, untouched)).toBeNull();
    expect(givenBack({ view: null, at: 100 }, sketch, untouched)).toBeNull();
    expect(givenBack(held(), { ...sketch, ...turned }, untouched)).toBe('view');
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
