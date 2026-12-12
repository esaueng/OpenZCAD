import { afterEach, describe, expect, it, vi } from 'vitest';
import { PHONE_TURN_FIT, whenWindowTurns } from './CompactTray';

/** A window of `width` × `height` that can be resized, as a turn does. */
function sized(width: number, height: number) {
  let size = { width, height };
  return {
    measure: () => size,
    resize(next: { width: number; height: number }) {
      size = next;
      window.dispatchEvent(new Event('resize'));
    }
  };
}

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

// The iPhone 17 Pro Max simulator review: framed held landscape, the model
// ran off both sides of the stage once the phone was turned upright.
describe('whenWindowTurns', () => {
  it('runs on each turn between upright and landscape, not other resizes', () => {
    const screen = sized(440, 956);
    const run = vi.fn();
    stops.push(whenWindowTurns(run, screen.measure));
    // The keyboard or a folding toolbar: still upright.
    screen.resize({ width: 440, height: 600 });
    expect(run).not.toHaveBeenCalled();
    screen.resize({ width: 956, height: 440 });
    expect(run).toHaveBeenCalledTimes(1);
    screen.resize({ width: 956, height: 400 });
    expect(run).toHaveBeenCalledTimes(1);
    screen.resize({ width: 440, height: 956 });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('stops listening once cancelled', () => {
    const screen = sized(956, 440);
    const run = vi.fn();
    whenWindowTurns(run, screen.measure)();
    screen.resize({ width: 440, height: 956 });
    expect(run).not.toHaveBeenCalled();
  });
});

describe('PHONE_TURN_FIT', () => {
  // Any gesture or view the user asked for outranks it, as the tablet's
  // opening fit; it still looks for a model the turn left off the screen.
  it('continues the opening fit and looks for a model left off screen', () => {
    expect(PHONE_TURN_FIT).toEqual({ since: 0, rescue: true });
  });
});
