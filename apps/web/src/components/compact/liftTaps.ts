import { useState, type PointerEvent as ReactPointerEvent } from 'react';
import { SwipeActionTaps } from './swipeActionTap';

/** What a lift-tap button spreads onto itself. */
export interface LiftTapHandlers {
  onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onClick: () => void;
}

/** The buttons of one `useLiftTaps`, by key. */
export interface LiftTaps<K extends string> {
  (key: K, action: () => void): LiftTapHandlers;
  /**
   * A gesture around the buttons took over the press of `pointerId` (an
   * edge swipe begun on one): its lift runs nothing.
   */
  cancel(pointerId: number): void;
}

/**
 * Buttons a finger or pen runs as it lifts, not on the click the browser
 * may make of the tap. The press before such a tap is often a drag that
 * flings: on the sheet (a section line, a detail circle, a pan), or on the
 * panel's grabber, flicked up to full. Chromium on Linux and ChromeOS
 * drops the tap that stops a fling, as it does after a row's swipe
 * (`SwipeActionTaps`): pointer events arrive, no click does. A click that
 * does follow a run on the lift is swallowed, so nothing runs twice. A
 * mouse, the keyboard and a screen reader click.
 *
 * Only one finger or a pen's tip runs a button, and only as it lifts over
 * that button, never having left the slop: the button holds the pointer it
 * pressed, so a lift past its edge, still within the slop, comes to it too.
 *
 * Not disposed as the button goes: an action that removes its row (Done,
 * Delete) or its page (the sheet's Back) runs on the lift, and the click
 * that may follow must still be swallowed then, not land on what is drawn
 * in its place. The swallow ends itself on that click, the next press or a
 * key.
 */
export function useLiftTaps<K extends string>(): LiftTaps<K> {
  const [taps] = useState(() => {
    const held = new SwipeActionTaps<K>();
    const bind = (key: K, action: () => void): LiftTapHandlers => ({
      onPointerDown: (event) => {
        held.press();
        // A press held for its lift makes no mousedown either: the action
        // runs on the lift, and the tap's mousedown after it would take the
        // focus it gave (Rename's field). Its click still comes, swallowed.
        if (held.pressAction(event, key)) event.preventDefault();
      },
      // A press that drags past the slop is no tap, even back at its start.
      onPointerMove: (event) => held.move(event),
      onPointerUp: (event) => {
        if (held.release(event) !== key) return;
        // A disabled button is lifted on too: it runs nothing, and
        // swallows no click after.
        if (event.currentTarget.disabled) return;
        const box = event.currentTarget.getBoundingClientRect();
        const over =
          event.clientX >= box.left &&
          event.clientX <= box.right &&
          event.clientY >= box.top &&
          event.clientY <= box.bottom;
        if (!over) return;
        held.ran(event);
        action();
      },
      onPointerCancel: (event) => held.cancel(event),
      onClick: action
    });
    return Object.assign(bind, {
      cancel: (pointerId: number) => held.cancel({ pointerId })
    });
  });
  return taps;
}
