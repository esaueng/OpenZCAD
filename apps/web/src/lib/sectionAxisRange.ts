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
 * The slider's step: the smallest round value (1, 2, 2.5 or 5 times a power
 * of ten) giving at most about 200 positions across the model. A step of
 * "any" moved the plane by 1% of the range, to cuts like 17.775 mm (I54).
 */
export function sectionSliderStep(range: { min: number; max: number }): number {
  const span = range.max - range.min;
  if (!(span > 0)) return 1;
  const target = span / 200;
  const power = 10 ** Math.floor(Math.log10(target));
  for (const factor of [1, 2, 2.5, 5, 10]) {
    if (factor * power >= target) return factor * power;
  }
  return 10 * power;
}

/** `value` on the step's grid, clamped to the range, without float tails. */
export function snapSectionOffset(
  value: number,
  range: { min: number; max: number },
  step = sectionSliderStep(range)
): number {
  const snapped = Number((Math.round(value / step) * step).toPrecision(12));
  return Math.min(range.max, Math.max(range.min, snapped));
}

/**
 * Where a cut lands when it moves to another plane: as far along the new
 * plane's range as it was along the old one's, so switching planes keeps the
 * slider's thumb where it was instead of jumping to the middle. A carried
 * position lands on the slider's grid, as a drag would place it.
 * The first cut, and one carried from the middle, sits at the exact middle.
 */
export function carrySectionOffset(
  previous: { offset: number; range: AxisRange | null } | null,
  range: AxisRange
): number {
  const middle = (range.min + range.max) / 2;
  const span = previous?.range ? previous.range.max - previous.range.min : 0;
  if (!previous?.range || !(span > 0)) return middle;
  const fraction = Math.min(
    1,
    Math.max(0, (previous.offset - previous.range.min) / span)
  );
  // An end stays the end: snapping it would move it onto the grid inside
  // the model when the new range's ends are not on that grid. A cut within
  // float roundoff of an end or the middle (one kept in another unit and
  // converted back) is that end or the middle; a cut typed a hair inside
  // is not.
  const { min, max } = previous.range;
  // Never more than a quarter of the span, however far out a narrow range
  // sits, so one end's allowance cannot reach the other end.
  const roundoff = Math.min(
    1e-12 * Math.max(Math.abs(min), Math.abs(max), span),
    span / 4
  );
  if (fraction === 0 || previous.offset - min <= roundoff) return range.min;
  if (fraction === 1 || max - previous.offset <= roundoff) return range.max;
  if (Math.abs(previous.offset - (min + max) / 2) <= roundoff) return middle;
  return snapSectionOffset(
    range.min + fraction * (range.max - range.min),
    range
  );
}
