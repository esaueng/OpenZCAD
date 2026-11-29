/**
 * Reports the displacement a viewer-drawn mesh proxy shows, only when it
 * changes: the drag value its deformed mesh is drawn at, or null once it
 * shows the part as it is (restored, discarded, or replaced by an exact
 * frame). A rejected deformation that keeps the last drawable mesh keeps
 * its value, since that mesh is still what is on screen.
 */
export function drawnOffsetReporter(
  report: (offset: number | null) => void
): (offset: number | null) => void {
  let last: number | null = null;
  return (offset) => {
    const next =
      offset !== null && Number.isFinite(offset) && Math.abs(offset) > 1e-9
        ? offset
        : null;
    if (next === last) return;
    last = next;
    report(next);
  };
}

/** A box as the viewer draws it: world-space corners. */
export interface DrawnBounds {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
}

/**
 * Reports the box a viewer-drawn proxy has moved geometry into, only when
 * it changes: where the proxy draws what it moved, or null once it draws
 * the part as it is. A box that is not finite counts as nothing moved.
 */
export function drawnBoundsReporter(
  report: (bounds: DrawnBounds | null) => void
): (bounds: DrawnBounds | null) => void {
  let last: DrawnBounds | null = null;
  return (bounds) => {
    const next =
      bounds &&
      [
        bounds.min.x,
        bounds.min.y,
        bounds.min.z,
        bounds.max.x,
        bounds.max.y,
        bounds.max.z
      ].every(Number.isFinite)
        ? {
            min: { ...bounds.min },
            max: { ...bounds.max }
          }
        : null;
    if (
      next === last ||
      (next &&
        last &&
        next.min.x === last.min.x &&
        next.min.y === last.min.y &&
        next.min.z === last.min.z &&
        next.max.x === last.max.x &&
        next.max.y === last.max.y &&
        next.max.z === last.max.z)
    ) {
      return;
    }
    last = next;
    report(next);
  };
}
