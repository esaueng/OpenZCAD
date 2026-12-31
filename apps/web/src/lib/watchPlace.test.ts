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
  const started: ReturnType<typeof watchPlace>[] = [];
  const start = (told: () => void = onMove) => {
    const place = watchPlace(element, told);
    started.push(place);
    return place;
  };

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
    for (const place of started.splice(0)) place.stop();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('watches the element’s own box, and is quiet while it stands there', () => {
    start();
    expect(live()).toHaveLength(1);
    expect(live()[0]!.rootMargin).toBe('-640px -72px -116px -230px');
    live()[0]!.report(1);
    expect(onMove).not.toHaveBeenCalled();
    expect(made).toHaveLength(1);
  });

  it('says so each time the element has moved, and follows it', () => {
    start();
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
    start();
    box = new DOMRect(230, 574, 88, 88);
    live()[0]!.report(0);
    expect(onMove).toHaveBeenCalledTimes(1);
  });

  it('settles on what shows of an element an ancestor cuts off', () => {
    start();
    live()[0]!.report(0.5);
    expect(live()).toHaveLength(1);
    expect(live()[0]!.threshold).toBeCloseTo(0.5, 2);
    live()[0]!.report(0.5);
    expect(made).toHaveLength(2);
    expect(onMove).not.toHaveBeenCalled();
  });

  it('waits for a box, and starts again when told there is one', () => {
    box = new DOMRect(0, 0, 0, 0);
    const place = start();
    expect(made).toHaveLength(0);
    box = new DOMRect(230, 640, 88, 88);
    place.rearm();
    expect(live()).toHaveLength(1);
    place.stop();
    expect(live()).toHaveLength(0);
  });

  it('is set on the new window as it changes size, until it is stopped', () => {
    const place = start();
    live()[0]!.report(1);
    // 100px taller, and the element keeps its distance from the foot. With the
    // old margins the root would hold both this place and a lift from it.
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(
      944
    );
    box = new DOMRect(230, 740, 88, 88);
    window.dispatchEvent(new Event('resize'));
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(live()).toHaveLength(1);
    expect(live()[0]!.rootMargin).toBe('-740px -72px -116px -230px');
    place.stop();
    window.dispatchEvent(new Event('resize'));
    expect(live()).toHaveLength(0);
    expect(onMove).toHaveBeenCalledTimes(1);
  });

  it('takes no late report from one it has stopped or replaced', () => {
    const place = start();
    const [replaced] = made;
    place.rearm();
    box = new DOMRect(230, 574, 88, 88);
    replaced!.report(0);
    expect(onMove).not.toHaveBeenCalled();
    expect(live()).toHaveLength(1);
    expect(live()[0]).not.toBe(replaced);
    const [stopped] = live();
    place.stop();
    stopped!.report(0);
    expect(onMove).not.toHaveBeenCalled();
    expect(live()).toHaveLength(0);
  });

  it('starts no other when it is stopped by what it told', () => {
    const place = start(() => place.stop());
    box = new DOMRect(230, 574, 88, 88);
    live()[0]!.report(0);
    expect(live()).toHaveLength(0);
  });

  it('does without where the browser has no such observer', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const place = start();
    place.rearm();
    place.stop();
    expect(onMove).not.toHaveBeenCalled();
  });
});
