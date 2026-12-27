/**
 * Keeps a tap on the canvas from also pressing whatever it brings up.
 *
 * A finger's `click` (and the `mousedown` and `mouseup` before it) is made up
 * by the browser after the `pointerup`, and goes to whatever stands under the
 * finger by then. The viewport picks on that `pointerup`, so a value chip, a
 * card or a sheet it opened there took the click as well: one tap on a face
 * selected it and opened the number keypad.
 *
 * Every real tap on such a control starts with a `pointerdown` of its own, so
 * no clock is needed: a click elsewhere while the last press was the canvas's
 * belongs to that press, and is dropped before anything reads it. A click
 * from the keyboard or from code (`detail` 0) always passes, and a mouse's
 * click already goes to what was pressed.
 */
export function guardTapThrough(canvas: HTMLElement): () => void {
  const view = canvas.ownerDocument.defaultView ?? window;
  let canvasPress = false;
  const press = (event: PointerEvent) => {
    canvasPress = event.pointerType !== 'mouse' && event.target === canvas;
  };
  const drop = (event: MouseEvent) => {
    if (!canvasPress || event.detail === 0 || event.target === canvas) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const types = ['mousedown', 'mouseup', 'click'] as const;
  view.addEventListener('pointerdown', press, true);
  for (const type of types) view.addEventListener(type, drop, true);
  return () => {
    view.removeEventListener('pointerdown', press, true);
    for (const type of types) view.removeEventListener(type, drop, true);
  };
}
