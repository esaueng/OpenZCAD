import type { GeometryBodyRepresentation } from '@openzcad/shared';
import type { SectionPlaneId } from '@openzcad/viewport';

/** The section slider and initial plane follow the bodies displayed now. */
export function sectionAxisRangeForBodies(
  plane: SectionPlaneId,
  bodies: readonly Pick<GeometryBodyRepresentation, 'bbox' | 'consumed'>[]
): { min: number; max: number } | null {
  const axis = plane === 'XY' ? 'z' : plane === 'XZ' ? 'y' : 'x';
  let min = Infinity;
  let max = -Infinity;
  for (const body of bodies) {
    if (body.consumed) continue;
    min = Math.min(min, body.bbox.min[axis]);
    max = Math.max(max, body.bbox.max[axis]);
  }
  return min < max ? { min, max } : null;
}

type AxisRange = { min: number; max: number };

/**
 * Where a cut lands when it moves to another plane: as far along the new
 * plane's range as it was along the old one's, so switching planes keeps the
 * slider's thumb where it was instead of jumping to the middle. A carried
 * position lands on the slider's grid (`snap`), as a drag would place it.
 * The first cut, and one carried from the middle, sits at the exact middle.
 */
export function carrySectionOffset(
  previous: { offset: number; range: AxisRange | null } | null,
  range: AxisRange,
  snap: (value: number, range: AxisRange) => number
): number {
  const middle = (range.min + range.max) / 2;
  const span = previous?.range ? previous.range.max - previous.range.min : 0;
  if (!previous?.range || !(span > 0)) return middle;
  const fraction = Math.min(
    1,
    Math.max(0, (previous.offset - previous.range.min) / span)
  );
  if (Math.abs(fraction - 0.5) <= 1e-6) return middle;
  return snap(range.min + fraction * (range.max - range.min), range);
}
