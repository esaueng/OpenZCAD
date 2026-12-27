/**
 * D01 (schema v171): custom drawing views, looking along any direction.
 * The frame maths lives with the document model in `@openzcad/shared`;
 * this reads what the user types and what the 3D camera shows.
 */

import {
  drawingCustomFrameFromCamera,
  type DrawingCustomFrame
} from '@openzcad/shared';
import { readTypedNumber } from '../typedNumber';

/**
 * D01 (v171): typed custom-view angles in degrees, or why they are refused.
 * Elevation runs from −90 (looking up) to 90 (looking down).
 */
export function parseCustomViewAngles(input: {
  azimuth: string | number;
  elevation: string | number;
  roll?: string | number;
}): { azimuth: number; elevation: number; roll: number } | string {
  const read = (value: string | number) => {
    if (typeof value === 'number') return value;
    const typed = readTypedNumber(value);
    return typed.ok ? typed.value : Number.NaN;
  };
  const azimuth = read(input.azimuth);
  const elevation = read(input.elevation);
  const roll = input.roll === undefined ? 0 : read(input.roll);
  if (![azimuth, elevation, roll].every(Number.isFinite))
    return 'Type the custom view angles as numbers of degrees.';
  if (Math.abs(azimuth) > 3600 || Math.abs(roll) > 3600)
    return 'Type azimuth and roll between −3600° and 3600°.';
  if (elevation < -90 || elevation > 90)
    return 'Elevation runs from −90° (looking up) to 90° (looking down).';
  return { azimuth, elevation, roll };
}

/**
 * D01 (v171): the custom frame a 3D camera pose sees: looking from
 * `position` to `target`, with screen-up `up` (world +Z when the pose
 * records none, as the viewport restores it). Null for a degenerate pose.
 */
export function customFrameFromCameraPose(pose: {
  position: readonly [number, number, number];
  target: readonly [number, number, number];
  up?: readonly [number, number, number] | undefined;
}): DrawingCustomFrame | null {
  const [px, py, pz] = pose.position;
  const [tx, ty, tz] = pose.target;
  const [ux, uy, uz] = pose.up ?? [0, 0, 1];
  return drawingCustomFrameFromCamera(
    { x: tx - px, y: ty - py, z: tz - pz },
    { x: ux, y: uy, z: uz }
  );
}
