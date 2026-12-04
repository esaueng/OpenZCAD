import type { SectionViewSettings } from './types';

/**
 * Where a section view's cutting plane sits, without three.js: the viewport
 * clips with it, the workspace sizes the slider from it, and the exact
 * section asks the kernel about it. One resolver, so the three can never
 * disagree about which plane is on screen.
 *
 * Imports nothing but types, so the workspace and the lazily loaded section
 * module can read it without bringing the viewport (and three) along.
 */

export type SectionVector3 = readonly [number, number, number];

/**
 * A section plane before its offset: the cut sits at
 * `origin + offset * normal`, and the viewport cuts away the side the normal
 * points to (the other side with `flipped`). `normal` is unit length.
 */
export interface SectionPlaneGeometry {
  origin: SectionVector3;
  normal: SectionVector3;
}

/** The parts of a section setting that choose the plane, not its position. */
export type SectionPlaneSelection = Omit<
  SectionViewSettings,
  'offset' | 'flipped'
>;

const AXIS_PLANES: Record<SectionViewSettings['plane'], SectionPlaneGeometry> =
  {
    XY: { origin: [0, 0, 0], normal: [0, 0, 1] },
    XZ: { origin: [0, 0, 0], normal: [0, 1, 0] },
    YZ: { origin: [0, 0, 0], normal: [1, 0, 0] }
  };

/** The plane a section setting cuts on, before its offset. */
export function sectionPlaneGeometry(
  section: SectionPlaneSelection
): SectionPlaneGeometry {
  const { origin, normal } = AXIS_PLANES[section.plane];
  // A copy, so a caller holding one cannot move the plane under another.
  return { origin: [...origin], normal: [...normal] };
}

/**
 * A plane through `origin` across `normal`, with the normal made unit length
 * so an offset is a distance in model units. Throws on a degenerate normal,
 * as the exact section does: there is no plane to cut on.
 */
export function sectionPlaneThrough(
  origin: SectionVector3,
  normal: SectionVector3
): SectionPlaneGeometry {
  const length = Math.hypot(normal[0], normal[1], normal[2]);
  if (!(length > 1e-12) || !Number.isFinite(length)) {
    throw new Error('Section plane normal is degenerate.');
  }
  return {
    origin,
    normal: [normal[0] / length, normal[1] / length, normal[2] / length]
  };
}

/**
 * The point the cut passes through at `offset`: `origin + offset * normal`.
 * An origin component of zero contributes nothing rather than adding `0`,
 * which keeps the axis planes bit-identical to the cuts they always made
 * (`0 * -2` is `-0`, and `0 + -0` is `0`).
 */
export function sectionCutPoint(
  geometry: SectionPlaneGeometry,
  offset: number
): SectionVector3 {
  const along = (axis: 0 | 1 | 2) =>
    geometry.origin[axis] === 0
      ? geometry.normal[axis] * offset
      : geometry.origin[axis] + geometry.normal[axis] * offset;
  return [along(0), along(1), along(2)];
}

/**
 * The plane's own coordinate for the cut at `offset` measured from the
 * world origin: `normal . origin + offset`. A three.js clipping plane takes
 * it as its constant. Zero for an origin on the world origin, so the axis
 * planes keep `offset` itself.
 */
export function sectionPlaneConstant(
  geometry: SectionPlaneGeometry,
  offset: number
): number {
  const { origin, normal } = geometry;
  const base =
    normal[0] * origin[0] + normal[1] * origin[1] + normal[2] * origin[2];
  return base === 0 ? offset : base + offset;
}

/**
 * The extent of `points` along the plane's normal, as offsets the slider can
 * take: each point's distance from `origin` along `normal`. Null for no
 * points or no thickness, as a body-less model has nothing to cut.
 */
export function sectionOffsetRange(
  geometry: SectionPlaneGeometry,
  points: Iterable<SectionVector3>
): { min: number; max: number } | null {
  const { origin, normal } = geometry;
  const base =
    normal[0] * origin[0] + normal[1] * origin[1] + normal[2] * origin[2];
  let min = Infinity;
  let max = -Infinity;
  for (const point of points) {
    // Only the normal's own components count: an axis plane reads its one
    // coordinate exactly, as it always did, and never multiplies another
    // axis's coordinate by zero.
    let along: number | undefined;
    for (const axis of [0, 1, 2] as const) {
      if (normal[axis] === 0) continue;
      const term = point[axis] * normal[axis];
      along = along === undefined ? term : along + term;
    }
    if (along === undefined) return null;
    min = Math.min(min, along);
    max = Math.max(max, along);
  }
  if (!(min < max)) return null;
  return base === 0 ? { min, max } : { min: min - base, max: max - base };
}
