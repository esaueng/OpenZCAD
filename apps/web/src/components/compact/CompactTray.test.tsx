import { afterEach, describe, expect, it, vi } from 'vitest';
import { whenSheetSettles, whenWindowTurns } from './CompactTray';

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

describe('whenSheetSettles', () => {
  /** A tray row in a sheet whose height is (or is not) still changing. */
  function traySheet() {
    const sheet = document.createElement('div');
    sheet.className = 'compact-sheet';
    const row = sheet.appendChild(document.createElement('div'));
    document.body.append(sheet);
    let gliding = false;
    sheet.getAnimations = () =>
      gliding
        ? [
            {
              playState: 'running',
              transitionProperty: 'height'
            } as unknown as Animation
          ]
        : [];
    stops.push(() => sheet.remove());
    return { row, sheet, glide: (on: boolean) => (gliding = on) };
  }

  afterEach(() => vi.useRealTimers());

  it('runs once the wait is up when no transition comes', () => {
    vi.useFakeTimers();
    const { row } = traySheet();
    const run = vi.fn();
    stops.push(whenSheetSettles(row, run));
    vi.advanceTimersByTime(419);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  // A busy page starts the height's transition late: framed at the wait's
  // end, mid-glide, a plane's choice stood small and off centre.
  it('waits out a height still changing when the wait is up', () => {
    vi.useFakeTimers();
    const { row, sheet, glide } = traySheet();
    const run = vi.fn();
    glide(true);
    stops.push(whenSheetSettles(row, run));
    vi.advanceTimersByTime(900);
    expect(run).not.toHaveBeenCalled();
    glide(false);
    const ended = new Event('transitionend') as Event & {
      propertyName?: string;
    };
    ended.propertyName = 'height';
    sheet.dispatchEvent(ended);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('runs without its end event too, and never once cancelled', () => {
    vi.useFakeTimers();
    const { row, glide } = traySheet();
    const run = vi.fn();
    glide(true);
    stops.push(whenSheetSettles(row, run));
    vi.advanceTimersByTime(600);
    glide(false);
    vi.advanceTimersByTime(100);
    expect(run).toHaveBeenCalledTimes(1);
    const cancelled = vi.fn();
    whenSheetSettles(row, cancelled)();
    vi.advanceTimersByTime(1000);
    expect(cancelled).not.toHaveBeenCalled();
  });
});
