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
 * An element with no box is not watched. `rearm` starts again once it has one.
 */
export function watchPlace(
  element: Element,
  onMove: () => void
): { rearm(): void; stop(): void } {
  let observer: IntersectionObserver | null = null;
  const stop = () => {
    observer?.disconnect();
    observer = null;
  };
  const watch = (threshold: number) => {
    stop();
    if (typeof IntersectionObserver === 'undefined') return;
    const box = element.getBoundingClientRect();
    if (!(box.width > 0) || !(box.height > 0)) return;
    const { clientWidth, clientHeight } = element.ownerDocument.documentElement;
    const inset = (distance: number) => `${-Math.floor(distance)}px`;
    let first = true;
    observer = new IntersectionObserver(
      (entries) => {
        const seen = entries.at(-1)?.intersectionRatio ?? 0;
        const now = element.getBoundingClientRect();
        const moved = now.left !== box.left || now.top !== box.top;
        if (moved) onMove();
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
    observer.observe(element);
  };
  watch(1);
  return { rearm: () => watch(1), stop };
}
