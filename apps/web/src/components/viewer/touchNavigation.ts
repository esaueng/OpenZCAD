import {
  TouchGestureRecognizer,
  type TouchGesture,
  type TouchGestureOptions
} from '@openzcad/viewport';

/**
 * Touch input for the 3D viewport (L02 slice 3,
 * docs/plans/ipad-touch-plan-2026-11-05.md).
 *
 * A sequence's first finger still goes to the viewport's own press handling,
 * which decides whether it landed on something to drag: a handle, the move
 * gizmo, a footprint, a sketch tool's stroke. If it did, the press is the
 * viewport's ("claimed") and the finger behaves exactly as a mouse button
 * would. Otherwise the gesture recognizer owns it: a tap replays the release
 * to the viewport as the click it is, a drag orbits (or pans where rotation
 * is off), two fingers pan and pinch-zoom, a long press opens the context
 * menu, a double tap is a double click, and two- and three-finger taps step
 * history. Every finger after the first belongs to the recognizer, so a
 * second finger can never retarget the press the viewport is tracking. When
 * it lands as a drawing stroke is only beginning, the viewport gives that
 * stroke up (`yieldPress`) and the two navigate, drawing tool or not.
 */

/**
 * How far a stroke may have come and still be the first finger of a pair.
 * Two fingers rarely land together: either limit is enough, so a quick pinch
 * whose first finger already moved and a slow one that held still both
 * navigate, and a stroke well under way keeps drawing past a stray touch.
 */
const STROKE_YIELD_MS = 300;
const STROKE_YIELD_PX = 16;

/**
 * Whether a stroke pressed at `press` and now at `at` could still be given up
 * to a second finger landing at `time`. Until it could not, a stroke whose
 * every move changes the model only shows where it is going.
 */
export function strokeMayYield(
  press: { clientX: number; clientY: number; timeStamp: number },
  at: { clientX: number; clientY: number },
  time: number
): boolean {
  return (
    // When they landed, not when a busy page got round to them.
    time - press.timeStamp <= STROKE_YIELD_MS ||
    Math.hypot(at.clientX - press.clientX, at.clientY - press.clientY) <=
      STROKE_YIELD_PX
  );
}

export interface TouchNavigationHost {
  /** The viewport's own pointerdown handling. */
  pressDown(event: PointerEvent): void;
  /**
   * After `pressDown`: whether the press became the viewport's own drag,
   * rather than a selection click or band it can give up.
   */
  pressClaimed(event: PointerEvent): boolean;
  pressMove(event: PointerEvent): void;
  /**
   * `tapCount` is the recognizer's count when the release was a tap (2 for
   * the second of a double tap), so the viewport reads a double tap the same
   * way `doubleTap` does rather than from event timestamps.
   */
  pressUp(event: PointerEvent, tapCount?: 1 | 2): void;
  pressCancel(event: PointerEvent): void;
  /** Drops an unclaimed press without selecting anything. */
  abandonPress(pointerId: number): void;
  /**
   * A second finger landed as this claimed press began. True once the
   * viewport has let go of it with nothing drawn; false to keep it, as a
   * handle drag does.
   */
  yieldPress?(pointerId: number): boolean;
  /**
   * When true, a first finger only navigates: it never reaches the
   * viewport's press handling, so it cannot draw, pick or tap-select
   * (a sketch tool while a Pencil does the drawing).
   */
  navigationOnly?(): boolean;
  /** False where the view must not turn (a sketch faces its plane). */
  canOrbit(): boolean;
  /** Starts an orbit pivoting on the point under the press. */
  beginOrbit(press: PointerEvent): void;
  orbitBy(deltaX: number, deltaY: number): void;
  beginPinch(): void;
  panBy(deltaX: number, deltaY: number): void;
  zoomBy(scale: number, clientX: number, clientY: number): void;
  endNavigation(): void;
  /** The context menu (or pick list) for the point under a held finger. */
  longPress(event: PointerEvent): void;
  /** Runs after the second tap's own click. */
  doubleTap(event: PointerEvent): void;
  history(step: 'undo' | 'redo'): void;
  now(): number;
  setTimer(callback: () => void, delayMs: number): number;
  clearTimer(handle: number): void;
}

export interface TouchNavigation {
  /** Every press on the page, before any of the canvas's own reach `down`. */
  notePress(event: PointerEvent): void;
  /** Each returns false for a pointer this layer does not own. */
  down(event: PointerEvent): boolean;
  move(event: PointerEvent): boolean;
  up(event: PointerEvent): boolean;
  cancel(event: PointerEvent): boolean;
  /** Whether a touch sequence is in progress (a native dblclick is not ours). */
  readonly active: boolean;
  /**
   * Drops the fingers in progress (a palm, once a Pencil lands), ending any
   * navigation and pending press, and returns their pointer ids so the
   * caller can keep ignoring them until they lift.
   */
  abandon(): number[];
  dispose(): void;
}

type Route = 'claimed' | 'gesture';

export function createTouchNavigation(
  host: TouchNavigationHost,
  options: Partial<TouchGestureOptions> = {}
): TouchNavigation {
  const recognizer = new TouchGestureRecognizer(options);
  const routes = new Map<number, Route>();
  /** Latest event per finger, for gestures reported away from an event. */
  const latest = new Map<number, PointerEvent>();
  /** The first finger's press the viewport is still tracking, unclaimed. */
  let pendingPress: number | null = null;
  /** The first finger's pointerdown: where an orbit pivots. */
  let pressEvent: PointerEvent | null = null;
  /** When the page's first finger landed, on the canvas or not. */
  let primaryAt = Number.NEGATIVE_INFINITY;
  let navigation: 'orbit' | 'pan' | 'pinch' | null = null;
  let timer: number | null = null;

  const sample = (event: PointerEvent) => ({
    pointerId: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    time: host.now(),
    happened: event.timeStamp
  });

  const giveUpPress = () => {
    if (pendingPress === null) return;
    host.abandonPress(pendingPress);
    pendingPress = null;
  };

  /** Before a second finger is counted: a stroke just begun joins it. */
  const yieldStroke = (second: PointerEvent) => {
    if (routes.size !== 1 || !pressEvent) return;
    const { pointerId } = pressEvent;
    const at = latest.get(pointerId);
    if (routes.get(pointerId) !== 'claimed' || !at) return;
    if (!strokeMayYield(pressEvent, at, second.timeStamp)) return;
    if (!host.yieldPress?.(pointerId)) return;
    routes.set(pointerId, 'gesture');
    recognizer.unclaim(pointerId);
  };

  const endNavigation = () => {
    if (navigation === null) return;
    navigation = null;
    host.endNavigation();
  };

  const apply = (gestures: TouchGesture[], event: PointerEvent | null) => {
    for (const gesture of gestures) {
      switch (gesture.type) {
        case 'tap':
          if (event && pendingPress === event.pointerId) {
            pendingPress = null;
            host.pressUp(event, gesture.count);
            if (gesture.count === 2) host.doubleTap(event);
          }
          break;
        case 'long-press': {
          giveUpPress();
          const held = pressEvent && latest.get(pressEvent.pointerId);
          if (held) host.longPress(held);
          break;
        }
        case 'drag':
          if (gesture.phase === 'start') {
            giveUpPress();
            if (host.canOrbit() && pressEvent) {
              navigation = 'orbit';
              host.beginOrbit(pressEvent);
            } else {
              navigation = 'pan';
              host.beginPinch();
            }
          } else if (gesture.phase === 'move') {
            if (navigation === 'orbit') host.orbitBy(gesture.dx, gesture.dy);
            if (navigation === 'pan') host.panBy(gesture.dx, gesture.dy);
          } else {
            endNavigation();
          }
          break;
        case 'pinch':
          if (gesture.phase === 'start') {
            endNavigation();
            navigation = 'pinch';
            host.beginPinch();
          } else if (gesture.phase === 'move' && navigation === 'pinch') {
            host.panBy(gesture.dx, gesture.dy);
            host.zoomBy(gesture.scale, gesture.x, gesture.y);
          } else {
            endNavigation();
          }
          break;
        case 'multi-tap':
          host.history(gesture.fingers === 2 ? 'undo' : 'redo');
          break;
      }
    }
  };

  const schedule = () => {
    if (timer !== null) host.clearTimer(timer);
    timer = null;
    const deadline = recognizer.nextDeadline();
    if (deadline === null) return;
    timer = host.setTimer(
      () => {
        timer = null;
        apply(recognizer.tick(host.now()), null);
        schedule();
      },
      Math.max(0, deadline - host.now())
    );
  };

  const finish = (pointerId: number) => {
    routes.delete(pointerId);
    latest.delete(pointerId);
    if (pendingPress === pointerId) giveUpPress();
    if (routes.size === 0) {
      endNavigation();
      pressEvent = null;
    }
    schedule();
  };

  const abandon = () => {
    const pointers = [...routes.keys()];
    // A finger the viewport was dragging with is cancelled there too.
    for (const [pointerId, route] of routes) {
      const event = latest.get(pointerId);
      if (route === 'claimed' && event) host.pressCancel(event);
    }
    if (timer !== null) host.clearTimer(timer);
    timer = null;
    apply(recognizer.reset(), null);
    giveUpPress();
    endNavigation();
    routes.clear();
    latest.clear();
    pressEvent = null;
    return pointers;
  };

  return {
    get active() {
      return routes.size > 0;
    },

    notePress(event) {
      if (event.isPrimary && event.pointerType === 'touch') {
        primaryAt = event.timeStamp;
      }
    },

    down(event) {
      if (event.pointerType !== 'touch') return false;
      // A new primary touch means the browser has no earlier active touches.
      // If we're still tracking any, their up/cancel never reached us.
      if (event.isPrimary && routes.size > 0) abandon();
      const first = routes.size === 0;
      if (!first) yieldStroke(event);
      // The other finger of a pair whose first landed on something else, a
      // value chip standing on the model: alone on the canvas, but no stroke.
      const paired =
        first &&
        !event.isPrimary &&
        event.timeStamp - primaryAt <= STROKE_YIELD_MS;
      latest.set(event.pointerId, event);
      const gestures = recognizer.down(sample(event));
      if (first && (paired || host.navigationOnly?.())) {
        pressEvent = event;
        routes.set(event.pointerId, 'gesture');
      } else if (first) {
        pressEvent = event;
        host.pressDown(event);
        if (host.pressClaimed(event)) {
          routes.set(event.pointerId, 'claimed');
          recognizer.claim(event.pointerId);
        } else {
          routes.set(event.pointerId, 'gesture');
          pendingPress = event.pointerId;
        }
      } else {
        routes.set(event.pointerId, 'gesture');
        // A second finger means this was never the first finger's click.
        giveUpPress();
      }
      apply(gestures, event);
      schedule();
      return true;
    },

    move(event) {
      const route = routes.get(event.pointerId);
      if (!route) return false;
      latest.set(event.pointerId, event);
      const gestures = recognizer.move(sample(event));
      if (route === 'claimed') host.pressMove(event);
      else apply(gestures, event);
      schedule();
      return true;
    },

    up(event) {
      const route = routes.get(event.pointerId);
      if (!route) return false;
      latest.set(event.pointerId, event);
      const gestures = recognizer.up(sample(event));
      if (route === 'claimed') host.pressUp(event);
      else apply(gestures, event);
      finish(event.pointerId);
      return true;
    },

    cancel(event) {
      const route = routes.get(event.pointerId);
      if (!route) return false;
      const gestures = recognizer.cancel(sample(event));
      if (route === 'claimed') host.pressCancel(event);
      else apply(gestures, event);
      finish(event.pointerId);
      return true;
    },

    abandon,

    dispose() {
      abandon();
    }
  };
}

/** Toggles on a touch screen that stand in for held modifier keys. */
export interface TouchModifiers {
  /** A pick on the model adds or removes, as with Shift held. */
  multiSelect: boolean;
  /** Drags and sketching ignore snaps and inference, as with Shift held. */
  freeValues: boolean;
}

export const NO_TOUCH_MODIFIERS: Readonly<TouchModifiers> = Object.freeze({
  multiSelect: false,
  freeValues: false
});
