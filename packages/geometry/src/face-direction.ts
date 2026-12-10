import type { Vector3 } from '@openzcad/shared';

/**
 * Smallest share of a normal's length its dominant component must carry for
 * a planar face to be named by that axis.
 */
const AXIS_FACE_TOLERANCE = 0.999;

/** The six names an axis-aligned planar face reads by, in the Z-up world. */
export type AxisFaceDirection =
  'Top' | 'Bottom' | 'Right' | 'Left' | 'Back' | 'Front';

/** The axis a normal points along, if it points along one. */
export function dominantNormalAxis(
  normal: Vector3
): { axis: 'x' | 'y' | 'z'; sign: 1 | -1 } | null {
  const magnitude = Math.hypot(normal.x, normal.y, normal.z);
  if (!Number.isFinite(magnitude) || magnitude < 1e-9) {
    return null;
  }
  const x = Math.abs(normal.x / magnitude);
  const y = Math.abs(normal.y / magnitude);
  const z = Math.abs(normal.z / magnitude);
  if (x >= AXIS_FACE_TOLERANCE) {
    return { axis: 'x', sign: normal.x >= 0 ? 1 : -1 };
  }
  if (y >= AXIS_FACE_TOLERANCE) {
    return { axis: 'y', sign: normal.y >= 0 ? 1 : -1 };
  }
  if (z >= AXIS_FACE_TOLERANCE) {
    return { axis: 'z', sign: normal.z >= 0 ? 1 : -1 };
  }
  return null;
}

const AXIS_FACE_DIRECTIONS: Record<string, AxisFaceDirection> = {
  'z:1': 'Top',
  'z:-1': 'Bottom',
  'x:1': 'Right',
  'x:-1': 'Left',
  'y:1': 'Back',
  'y:-1': 'Front'
};

/**
 * Which way an axis-aligned planar face with this outward normal points:
 * the word the UI names it by ("Back face"). Undefined for a tilted face.
 * The Inspector and the kernel adapter's refusals both read it from here, so
 * a refusal names a face exactly as the panel lists it.
 */
export function axisFaceDirection(
  normal: Vector3
): AxisFaceDirection | undefined {
  const axis = dominantNormalAxis(normal);
  return axis ? AXIS_FACE_DIRECTIONS[`${axis.axis}:${axis.sign}`] : undefined;
}
