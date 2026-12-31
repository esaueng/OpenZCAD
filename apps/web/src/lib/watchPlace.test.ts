import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchPlace } from './watchPlace';

/** The observers made, each with what it watches and a way to report. */
const made: FakeObserver[] = [];

class FakeObserver {
  live = true;
  readonly rootMargin: string;
  readonly threshold: number;

  constructor(
    private readonly callback: IntersectionObserverCallback,
    options: IntersectionObserverInit = {}
  ) {
    this.rootMargin = options.rootMargin ?? '';
    this.threshold = options.threshold as number;
    made.push(this);
  }

  observe() {}

  disconnect() {
    this.live = false;
  }

  /** What the browser does: once as it starts, then as the ratio crosses. */
  report(intersectionRatio: number) {
    this.callback(
      [{ intersectionRatio } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver
    );
  }
}

const live = () => made.filter((observer) => observer.live);

describe('watchPlace', () => {
  let box: DOMRect;
  let element: HTMLElement;
  const onMove = vi.fn();

  beforeEach(() => {
    made.length = 0;
    onMove.mockClear();
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(
      390
    );
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(
      844
    );
    box = new DOMRect(230, 640, 88, 88);
    element = document.createElement('div');
    element.getBoundingClientRect = () => box;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('watches the element’s own box, and is quiet while it stands there', () => {
    watchPlace(element, onMove);
    expect(live()).toHaveLength(1);
    expect(live()[0]!.rootMargin).toBe('-640px -72px -116px -230px');
    live()[0]!.report(1);
    expect(onMove).not.toHaveBeenCalled();
    expect(made).toHaveLength(1);
  });

  it('says so each time the element has moved, and follows it', () => {
    watchPlace(element, onMove);
    live()[0]!.report(1);
    box = new DOMRect(230, 574, 88, 88);
    live()[0]!.report(0.25);
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(live()).toHaveLength(1);
    expect(live()[0]!.rootMargin).toBe('-574px -72px -182px -230px');
    live()[0]!.report(1);
    expect(onMove).toHaveBeenCalledTimes(1);
    box = new DOMRect(72, 574, 88, 88);
    live()[0]!.report(0);
    expect(onMove).toHaveBeenCalledTimes(2);
  });

  it('hears of a move made before the first report', () => {
    watchPlace(element, onMove);
    box = new DOMRect(230, 574, 88, 88);
    live()[0]!.report(0);
    expect(onMove).toHaveBeenCalledTimes(1);
  });

  it('settles on what shows of an element an ancestor cuts off', () => {
    watchPlace(element, onMove);
    live()[0]!.report(0.5);
    expect(live()).toHaveLength(1);
    expect(live()[0]!.threshold).toBeCloseTo(0.5, 2);
    live()[0]!.report(0.5);
    expect(made).toHaveLength(2);
    expect(onMove).not.toHaveBeenCalled();
  });

  it('waits for a box, and starts again when told there is one', () => {
    box = new DOMRect(0, 0, 0, 0);
    const place = watchPlace(element, onMove);
    expect(made).toHaveLength(0);
    box = new DOMRect(230, 640, 88, 88);
    place.rearm();
    expect(live()).toHaveLength(1);
    place.stop();
    expect(live()).toHaveLength(0);
  });

  it('does without where the browser has no such observer', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const place = watchPlace(element, onMove);
    place.rearm();
    place.stop();
    expect(onMove).not.toHaveBeenCalled();
  });
});
