import { describe, expect, it } from 'vitest';
import {
  createTouchNavigation,
  strokeMayYield,
  type TouchNavigationHost
} from './touchNavigation';

/** A host that logs every call, with a manual clock and timer queue. */
function setup({ claim = false, canOrbit = true, stroke = false } = {}) {
  const calls: string[] = [];
  const tapCounts: (number | undefined)[] = [];
  let now = 0;
  let nextTimer = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  const log =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push(
        args.length && typeof args[0] !== 'object'
          ? `${name}(${args.map((value) => (typeof value === 'number' ? Math.round(value * 1000) / 1000 : value)).join(',')})`
          : name
      );
    };
  const host: TouchNavigationHost = {
    pressDown: log('pressDown'),
    pressClaimed: () => claim,
    pressMove: log('pressMove'),
    pressUp: (event, tapCount) => {
      calls.push('pressUp');
      tapCounts.push(tapCount);
    },
    pressCancel: log('pressCancel'),
    abandonPress: log('abandonPress'),
    // A drawing tool's stroke is given up; a handle's drag never is.
    yieldPress: (pointerId) => {
      if (stroke) calls.push(`yieldPress(${pointerId})`);
      return stroke;
    },
    canOrbit: () => canOrbit,
    beginOrbit: log('beginOrbit'),
    orbitBy: log('orbitBy'),
    beginPinch: log('beginPinch'),
    panBy: log('panBy'),
    zoomBy: log('zoomBy'),
    endNavigation: log('endNavigation'),
    longPress: log('longPress'),
    doubleTap: log('doubleTap'),
    history: log('history'),
    now: () => now,
    setTimer(run, delay) {
      const id = nextTimer++;
      timers.set(id, { at: now + delay, run });
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    }
  };
  const touch = createTouchNavigation(host);
  const event = (
    pointerId: number,
    clientX: number,
    clientY: number,
    pointerType = 'touch',
    isPrimary = false
  ) =>
    ({
      pointerId,
      clientX,
      clientY,
      pointerType,
      isPrimary,
      timeStamp: now
    }) as PointerEvent;
  return {
    calls,
    tapCounts,
    touch,
    advance(ms: number) {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now) {
          timers.delete(id);
          timer.run();
        }
      }
    },
    down: (id: number, x: number, y: number, type?: string) =>
      touch.down(event(id, x, y, type)),
    primaryDown: (id: number, x: number, y: number) =>
      touch.down(event(id, x, y, 'touch', true)),
    move: (id: number, x: number, y: number) => touch.move(event(id, x, y)),
    up: (id: number, x: number, y: number) => touch.up(event(id, x, y)),
    cancel: (id: number, x: number, y: number) => touch.cancel(event(id, x, y))
  };
}

describe('touch navigation', () => {
  it('leaves mouse and pen pointers to the viewport', () => {
    const t = setup();
    expect(t.down(1, 10, 10, 'mouse')).toBe(false);
    expect(t.down(2, 10, 10, 'pen')).toBe(false);
    expect(t.move(1, 20, 20)).toBe(false);
    expect(t.calls).toEqual([]);
  });

  it('replays a tap to the viewport as the click it is', () => {
    const t = setup();
    t.down(1, 100, 100);
    t.advance(60);
    t.up(1, 102, 101);
    expect(t.calls).toEqual(['pressDown', 'pressUp']);
    expect(t.touch.active).toBe(false);
  });

  it('runs a double click after the second tap’s own click', () => {
    const t = setup();
    t.primaryDown(1, 100, 100);
    t.advance(40);
    t.up(1, 100, 100);
    t.advance(80);
    t.primaryDown(2, 104, 100);
    t.advance(40);
    t.up(2, 104, 100);
    expect(t.calls).toEqual([
      'pressDown',
      'pressUp',
      'pressDown',
      'pressUp',
      'doubleTap'
    ]);
    // The second release says it is a double tap's, whatever its timestamp.
    expect(t.tapCounts).toEqual([1, 2]);
  });

  it('orbits a drag from empty space instead of selecting', () => {
    const t = setup();
    t.down(1, 100, 100);
    t.move(1, 130, 110);
    t.move(1, 140, 110);
    t.up(1, 140, 110);
    expect(t.calls).toEqual([
      'pressDown',
      'abandonPress(1)',
      'beginOrbit',
      'orbitBy(30,10)',
      'orbitBy(10,0)',
      'endNavigation'
    ]);
  });

  it('pans a one-finger drag where the view cannot turn', () => {
    const t = setup({ canOrbit: false });
    t.down(1, 100, 100);
    t.move(1, 100, 140);
    t.up(1, 100, 140);
    expect(t.calls).toEqual([
      'pressDown',
      'abandonPress(1)',
      'beginPinch',
      'panBy(0,40)',
      'endNavigation'
    ]);
  });

  it('pans and zooms two fingers, and drops the first finger’s click', () => {
    const t = setup();
    t.primaryDown(1, 100, 100);
    t.down(2, 200, 100);
    t.move(2, 300, 100);
    t.up(2, 300, 100);
    t.move(1, 0, 0);
    t.up(1, 0, 0);
    expect(t.calls).toEqual([
      'pressDown',
      'abandonPress(1)',
      'beginPinch',
      'panBy(50,0)',
      'zoomBy(2,200,100)',
      'endNavigation'
    ]);
  });

  it('restarts a pinch missing its last release when a new primary finger lands', () => {
    const t = setup();
    t.primaryDown(1, 100, 100);
    t.down(2, 200, 100);
    t.move(2, 250, 100);
    t.up(2, 250, 100);
    expect(t.touch.active).toBe(true);
    t.calls.length = 0;

    t.primaryDown(3, 150, 100);
    t.up(3, 150, 100);
    expect(t.calls).toEqual(['pressDown', 'pressUp']);
    expect(t.touch.active).toBe(false);
  });

  it('cancels an orphaned claimed drag before a new primary press reuses its ID', () => {
    const t = setup({ claim: true });
    t.primaryDown(1, 100, 100);
    t.move(1, 150, 100);

    t.primaryDown(1, 100, 200);
    t.up(1, 100, 200);
    expect(t.calls).toEqual([
      'pressDown',
      'pressMove',
      'pressCancel',
      'pressDown',
      'pressUp'
    ]);
    expect(t.touch.active).toBe(false);
  });

  it('opens the context menu for a held finger, and never clicks it', () => {
    const t = setup();
    t.down(1, 100, 100);
    t.advance(499);
    expect(t.calls).toEqual(['pressDown']);
    t.advance(1);
    t.up(1, 100, 100);
    expect(t.calls).toEqual(['pressDown', 'abandonPress(1)', 'longPress']);
  });

  it('steps history for two- and three-finger taps', () => {
    const t = setup();
    t.primaryDown(1, 100, 100);
    t.down(2, 200, 100);
    t.advance(80);
    t.up(1, 100, 100);
    t.up(2, 200, 100);
    t.advance(500);
    t.primaryDown(3, 100, 100);
    t.down(4, 150, 100);
    t.down(5, 200, 100);
    t.advance(80);
    t.up(3, 100, 100);
    t.up(4, 150, 100);
    t.up(5, 200, 100);
    expect(t.calls.filter((call) => call.startsWith('history'))).toEqual([
      'history(undo)',
      'history(redo)'
    ]);
  });

  it('hands a claimed press to the viewport and ignores other fingers', () => {
    const t = setup({ claim: true });
    t.down(1, 100, 100);
    t.move(1, 160, 100);
    t.down(2, 300, 100);
    t.move(2, 400, 100);
    t.up(2, 400, 100);
    t.advance(1000);
    t.up(1, 160, 100);
    expect(t.calls).toEqual(['pressDown', 'pressMove', 'pressUp']);
  });

  it.each([
    ['together', 0, 100],
    ['40 ms apart', 40, 100],
    ['after the first one ran on', 60, 130],
    ['after the first one held still', 900, 104]
  ])(
    'pans and pinches with a drawing tool armed, fingers %s',
    (_, gap, reached) => {
      const t = setup({ claim: true, canOrbit: false, stroke: true });
      t.down(1, 100, 100);
      t.advance(gap);
      if (reached !== 100) t.move(1, reached, 100);
      t.calls.length = 0;
      t.down(2, reached + 100, 100);
      expect(t.calls).toEqual(['yieldPress(1)']);
      t.move(1, reached, 160);
      t.move(2, reached + 200, 160);
      expect(t.calls.slice(1, 3)).toEqual(['beginPinch', 'panBy(0,30)']);
      expect(t.calls.some((call) => call.startsWith('zoomBy(1.'))).toBe(true);
      t.up(1, reached, 160);
      t.up(2, reached + 200, 160);
      // The stroke never reached the viewport again: nothing was drawn.
      expect(t.calls).not.toContain('pressUp');
      expect(t.calls).not.toContain('pressMove');
      expect(t.calls.at(-1)).toBe('endNavigation');
    }
  );

  it('reads a two-finger tap as undo with a drawing tool armed', () => {
    const t = setup({ claim: true, canOrbit: false, stroke: true });
    t.down(1, 100, 100);
    t.advance(30);
    t.down(2, 200, 100);
    t.advance(80);
    t.up(1, 100, 100);
    t.up(2, 200, 100);
    expect(t.calls).toEqual(['pressDown', 'yieldPress(1)', 'history(undo)']);
  });

  it('draws nothing with the finger of a pair whose other one is on a control', () => {
    const t = setup({ claim: true, canOrbit: false, stroke: true });
    const elsewhere = { isPrimary: true, pointerType: 'touch' };
    const land = (timeStamp: number) =>
      t.touch.notePress({ ...elsewhere, timeStamp } as PointerEvent);
    land(0);
    t.advance(40);
    t.down(2, 200, 100);
    t.move(2, 260, 100);
    t.up(2, 260, 100);
    expect(t.calls).toEqual(['beginPinch', 'panBy(60,0)', 'endNavigation']);
    // A palm that has long rested there leaves the drawing to the finger.
    t.calls.length = 0;
    t.advance(600);
    t.down(3, 200, 100);
    expect(t.calls).toEqual(['pressDown']);
  });

  it('keeps a stroke well under way past a stray second touch', () => {
    const t = setup({ claim: true, canOrbit: false, stroke: true });
    t.down(1, 100, 100);
    t.advance(400);
    t.move(1, 180, 100);
    t.down(2, 300, 100);
    t.move(2, 400, 100);
    t.up(2, 400, 100);
    t.up(1, 180, 100);
    expect(t.calls).toEqual(['pressDown', 'pressMove', 'pressUp']);
  });

  it('cancels a claimed press through the viewport', () => {
    const t = setup({ claim: true });
    t.down(1, 100, 100);
    t.cancel(1, 100, 100);
    expect(t.calls).toEqual(['pressDown', 'pressCancel']);
    expect(t.touch.active).toBe(false);
  });

  it('ends navigation and the pending press when the browser cancels', () => {
    const t = setup();
    t.down(1, 100, 100);
    t.move(1, 150, 100);
    t.cancel(1, 150, 100);
    expect(t.calls.slice(-1)).toEqual(['endNavigation']);
  });

  it('gives up a pending press and stops its timer on dispose', () => {
    const t = setup();
    t.down(1, 100, 100);
    t.touch.dispose();
    t.advance(1000);
    expect(t.calls).toEqual(['pressDown', 'abandonPress(1)']);
  });
});

describe('touch navigation beside a Pencil', () => {
  it('lets a navigation-only finger orbit but never press, tap or draw', () => {
    const calls: string[] = [];
    const host = {
      pressDown: () => calls.push('pressDown'),
      pressClaimed: () => true,
      pressMove: () => calls.push('pressMove'),
      pressUp: () => calls.push('pressUp'),
      pressCancel: () => calls.push('pressCancel'),
      abandonPress: () => calls.push('abandonPress'),
      navigationOnly: () => true,
      canOrbit: () => false,
      beginOrbit: () => calls.push('beginOrbit'),
      orbitBy: () => calls.push('orbitBy'),
      beginPinch: () => calls.push('beginPinch'),
      panBy: () => calls.push('panBy'),
      zoomBy: () => calls.push('zoomBy'),
      endNavigation: () => calls.push('endNavigation'),
      longPress: () => calls.push('longPress'),
      doubleTap: () => calls.push('doubleTap'),
      history: () => calls.push('history'),
      now: () => 0,
      setTimer: () => 1,
      clearTimer: () => undefined
    };
    const touch = createTouchNavigation(host);
    const event = (pointerId: number, clientX: number) =>
      ({
        pointerId,
        clientX,
        clientY: 100,
        pointerType: 'touch'
      }) as PointerEvent;
    touch.down(event(1, 100));
    touch.up(event(1, 100));
    touch.down(event(2, 100));
    touch.move(event(2, 160));
    touch.up(event(2, 160));
    expect(calls).toEqual(['beginPinch', 'panBy', 'endNavigation']);
  });

  it('hands back the fingers it drops when a Pencil lands', () => {
    const t = setup();
    t.down(1, 100, 100);
    t.down(2, 200, 100);
    t.move(2, 260, 100);
    expect(t.touch.abandon().sort()).toEqual([1, 2]);
    expect(t.touch.active).toBe(false);
    expect(t.calls.slice(-1)).toEqual(['endNavigation']);
    // Their later samples are no longer this layer's.
    expect(t.move(2, 300, 100)).toBe(false);
    expect(t.up(1, 100, 100)).toBe(false);
  });
});

describe('strokeMayYield', () => {
  it('holds until a stroke is both old and long enough', () => {
    const press = { clientX: 100, clientY: 100, timeStamp: 1000 };
    const at = (travel: number) => ({ clientX: 100 + travel, clientY: 100 });
    expect(strokeMayYield(press, at(90), 1200)).toBe(true);
    expect(strokeMayYield(press, at(10), 2000)).toBe(true);
    expect(strokeMayYield(press, at(90), 1400)).toBe(false);
  });
});
