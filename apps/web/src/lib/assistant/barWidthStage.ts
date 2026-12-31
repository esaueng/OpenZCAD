/**
 * A stage whose assistant is as wide as the bar it stands on, and whose view
 * cube steps clear of it: a tablet's, landscape or upright (touch, wider than
 * the compact size class and taller than a phone on its side,
 * `COMPACT_SIZE_CLASS_QUERY`), and a desktop window's from where docked
 * panels can narrow the bar. assistant.css states the same range.
 */
export const ASSISTANT_BAR_WIDTH_QUERY =
  '(pointer: coarse) and (min-width: 601px) and (min-height: 501px), (min-width: 1012px) and (min-height: 501px)';

/** The view cube's box over the stage; the compact shell places its own. */
const VIEW_CUBE_SELECTOR =
  ".app-shell:not([data-shell='compact']) .viewer-rail-stack";

/**
 * Whether a press lands on the view cube of such a stage. The cube stands
 * clear of the stream to be used beside it: a press that tucked the stream
 * away sent the cube back to its corner from under the pointer, and the tap
 * turned nothing.
 */
export function pressesSteppedCube(target: Element): boolean {
  return (
    target.closest(VIEW_CUBE_SELECTOR) !== null &&
    window.matchMedia?.(ASSISTANT_BAR_WIDTH_QUERY).matches === true
  );
}
