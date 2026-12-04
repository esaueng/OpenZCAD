import type {
  SectionPlaneId,
  SectionVector3,
  SectionViewSettings
} from './types';

/**
 * Where a section view's cutting plane sits, without three.js: the viewport
 * clips with it, the workspace sizes the slider from it, and the exact
 * section asks the kernel about it. One resolver, so the three can never
 * disagree about which plane is on screen.
 *
 * Imports nothing but types, so the workspace and the lazily loaded section
 * module can read it without bringing the viewport (and three) along.
 */

export type { SectionVector3 };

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

/**
 * The plane a section setting cuts on, before its offset: the stored
 * `basis` of a cut on a face, datum or sketch, else the `plane` axis. A
 * basis that is not a plane (a non-finite origin, a degenerate or
 * non-finite normal, or one whose cut lands at a non-finite point or
 * clipping constant, at `offset` when given) falls back to the axis rather
 * than cutting on nothing.
 */
export function sectionPlaneGeometry(
  section: SectionPlaneSelection & { offset?: number }
): SectionPlaneGeometry {
  const stored = sectionBasisGeometry(section);
  if (stored) return stored;
  const { origin, normal } = AXIS_PLANES[section.plane];
  // A copy, so a caller holding one cannot move the plane under another.
  return { origin: [...origin], normal: [...normal] };
}

/**
 * The plane a non-axis section source's stored basis describes, with a unit
 * normal; null for an axis cut, a missing basis, or one that is not a plane.
 * With `offset`, also null when the cut there is not a finite plane (see
 * {@link isFiniteSectionPlane}). {@link sectionPlaneGeometry} cuts on it
 * whenever it is not null.
 */
export function sectionBasisGeometry(
  section: SectionPlaneSelection & { offset?: number }
): SectionPlaneGeometry | null {
  const { source, basis } = section;
  if (!source || source.kind === 'axis' || !basis) return null;
  const origin = basis.origin;
  if (
    !Array.isArray(origin) ||
    origin.length !== 3 ||
    !origin.every((value) => Number.isFinite(value)) ||
    !Array.isArray(basis.normal) ||
    basis.normal.length !== 3
  ) {
    return null;
  }
  let geometry: SectionPlaneGeometry;
  try {
    geometry = sectionPlaneThrough(
      [origin[0], origin[1], origin[2]],
      basis.normal
    );
  } catch {
    // The same refusal the exact section gives a degenerate normal.
    return null;
  }
  return isFiniteSectionPlane(geometry, section.offset) ? geometry : null;
}

/**
 * Whether `geometry` cuts at a finite place: its own constant
 * (`normal . origin`) is finite and, with a finite `offset`, so are the cut
 * point and the clipping constant there. Finite components can still
 * overflow (an origin near `Number.MAX_VALUE` moved further along the
 * normal), and a plane at infinity clips everything or nothing.
 */
export function isFiniteSectionPlane(
  geometry: SectionPlaneGeometry,
  offset?: number
): boolean {
  if (!Number.isFinite(sectionPlaneConstant(geometry, 0))) return false;
  if (offset === undefined || !Number.isFinite(offset)) return true;
  return (
    Number.isFinite(sectionPlaneConstant(geometry, offset)) &&
    sectionCutPoint(geometry, offset).every((value) => Number.isFinite(value))
  );
}

/**
 * The canonical plane whose axis lies nearest `normal`: what a cut on a
 * face, datum or sketch stores as its `plane`, so a client that reads only
 * the axis still cuts across the same direction. Ties keep the order
 * XY, XZ, YZ.
 */
export function nearestSectionAxis(normal: SectionVector3): SectionPlaneId {
  const size = (value: number) =>
    Number.isFinite(value) ? Math.abs(value) : 0;
  const x = size(normal[0]);
  const y = size(normal[1]);
  const z = size(normal[2]);
  if (z >= y && z >= x) return 'XY';
  return y >= x ? 'XZ' : 'YZ';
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
  let min = Infinity;
  let max = -Infinity;
  for (const point of points) {
    // Each point is taken relative to `origin` before it is projected, so a
    // plane far from the world origin keeps a thin body's thickness rather
    // than rounding both faces to the same large value. Only the normal's own
    // components count: an axis plane reads its one coordinate exactly, as it
    // always did, and never multiplies another axis's coordinate by zero.
    let along: number | undefined;
    for (const axis of [0, 1, 2] as const) {
      if (normal[axis] === 0) continue;
      const term = (point[axis] - origin[axis]) * normal[axis];
      along = along === undefined ? term : along + term;
    }
    if (along === undefined) return null;
    min = Math.min(min, along);
    max = Math.max(max, along);
  }
  return min < max ? { min, max } : null;
}

/** An axis-aligned box, as its two opposite corners. */
export interface SectionBox {
  min: SectionVector3;
  max: SectionVector3;
}

/**
 * {@link sectionOffsetRange} of boxes' eight corners, without listing them:
 * along a normal a box's extent is the sum over axes of each axis's nearer
 * and farther face, so one pass per box gives the same interval the corners
 * would. The slider asks this on every drag update, so it stays a plain loop.
 */
export function sectionOffsetRangeOfBoxes(
  geometry: SectionPlaneGeometry,
  boxes: Iterable<SectionBox>
): { min: number; max: number } | null {
  const { origin, normal } = geometry;
  let min = Infinity;
  let max = -Infinity;
  for (const box of boxes) {
    let low: number | undefined;
    let high = 0;
    for (const axis of [0, 1, 2] as const) {
      const n = normal[axis];
      if (n === 0) continue;
      // The face nearer along the normal is chosen by the normal's sign,
      // not by comparing the two: an empty box (min +Infinity, max
      // -Infinity) then still contributes nothing, and an axis plane reads
      // `min` and `max` exactly as the axis range always did.
      const near = (n > 0 ? box.min[axis] : box.max[axis]) - origin[axis];
      const far = (n > 0 ? box.max[axis] : box.min[axis]) - origin[axis];
      if (low === undefined) {
        low = near * n;
        high = far * n;
      } else {
        low += near * n;
        high += far * n;
      }
    }
    if (low === undefined) return null;
    min = Math.min(min, low);
    max = Math.max(max, high);
  }
  return min < max ? { min, max } : null;
}
