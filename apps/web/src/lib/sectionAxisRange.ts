import type { GeometryBodyRepresentation } from '@openzcad/shared';
import {
  sectionOffsetRangeOfBoxes,
  sectionPlaneGeometry,
  type SectionBox,
  type SectionPlaneGeometry,
  type SectionPlaneSelection
} from '@openzcad/viewport/section-plane';

/** A displayed body, as far as a section's range reads it. */
export type SectionRangeBody = Pick<
  GeometryBodyRepresentation,
  'bbox' | 'consumed'
>;
type RangeBody = SectionRangeBody;

/**
 * The section slider and initial plane follow the bodies displayed now: the
 * offsets along the plane's normal at which it still cuts one of them.
 */
export function sectionRangeForBodies(
  section: SectionPlaneSelection & { offset?: number },
  bodies: readonly RangeBody[]
): { min: number; max: number } | null {
  return sectionRangeForPlane(sectionPlaneGeometry(section), bodies);
}

/**
 * {@link sectionRangeForBodies} for a plane given as an origin and a unit
 * normal.
 *
 * Approximation: each body is taken as the eight corners of its axis-aligned
 * box, so on a normal oblique to the axes the range can run past the body
 * (the box's corners stick out beyond a rounded or rotated part). On an axis
 * normal the corners are exact and the range is the box's own extent.
 */
export function sectionRangeForPlane(
  geometry: SectionPlaneGeometry,
  bodies: readonly RangeBody[]
): { min: number; max: number } | null {
  return sectionOffsetRangeOfBoxes(geometry, displayedBoxes(bodies));
}

function* displayedBoxes(bodies: readonly RangeBody[]): Iterable<SectionBox> {
  for (const body of bodies) {
    if (body.consumed) continue;
    const { min, max } = body.bbox;
    yield { min: [min.x, min.y, min.z], max: [max.x, max.y, max.z] };
  }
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
