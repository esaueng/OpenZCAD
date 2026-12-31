/**
 * Calls `onMove` once `element` stands somewhere else in the window, whatever
 * moved it. A `ResizeObserver` hears only of a new size, and a
 * `MutationObserver` only of the nodes it watches: a stylesheet's `:has()`
 * moves an element when some other part of the page comes or goes, and tells
 * neither.
 *
 * An `IntersectionObserver` whose root is cut down to the element's own box
 * does hear of it: the element leaves that box as it moves. It is set on the
 * new box then. Nothing runs while the element stands still.
 *
 * The root is the window less a margin on each side, so it grows with the
 * window, and a move inside what it gained went unheard: it is set again as
 * the window changes size.
 *
 * An element with no box is not watched. `rearm` starts again once it has one.
 */
export function watchPlace(
  element: Element,
  onMove: () => void
): { rearm(): void; stop(): void } {
  const { documentElement, defaultView } = element.ownerDocument;
  let observer: IntersectionObserver | null = null;
  let place: DOMRect | null = null;
  const watch = (threshold: number) => {
    observer?.disconnect();
    observer = null;
    place = null;
    if (typeof IntersectionObserver === 'undefined') return;
    const box = element.getBoundingClientRect();
    if (!(box.width > 0) || !(box.height > 0)) return;
    place = box;
    const { clientWidth, clientHeight } = documentElement;
    const inset = (distance: number) => `${-Math.floor(distance)}px`;
    let first = true;
    const current = new IntersectionObserver(
      (entries) => {
        // A report already on its way when this one was replaced or stopped.
        if (observer !== current) return;
        const seen = entries.at(-1)?.intersectionRatio ?? 0;
        const moved = hasMoved();
        if (moved) onMove();
        // Stopped by what it told.
        if (observer !== current) return;
        // The first report only says how much of it shows: all of it, or less
        // where an ancestor cuts it off, which is then what a move changes.
        if (moved || !first) watch(1);
        else if (seen > 0 && seen < threshold) watch(seen * 0.999);
        first = false;
      },
      {
        rootMargin: [
          inset(box.top),
          inset(clientWidth - box.right),
          inset(clientHeight - box.bottom),
          inset(box.left)
        ].join(' '),
        threshold
      }
    );
    observer = current;
    current.observe(element);
  };
  const hasMoved = () => {
    if (!place) return false;
    const now = element.getBoundingClientRect();
    return now.left !== place.left || now.top !== place.top;
  };
  const resized = () => {
    const moved = hasMoved();
    watch(1);
    if (moved) onMove();
  };
  defaultView?.addEventListener('resize', resized);
  watch(1);
  return {
    rearm: () => watch(1),
    stop() {
      defaultView?.removeEventListener('resize', resized);
      observer?.disconnect();
      observer = null;
      place = null;
    }
  };
}
