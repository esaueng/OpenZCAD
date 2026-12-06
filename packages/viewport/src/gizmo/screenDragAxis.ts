import type * as THREE from 'three';
import { closestAxisT } from './move';

/**
 * A world direction as a drag follows it on screen.
 *
 * `directionX`/`directionY` are a unit vector in CSS pixels with +Y pointing
 * DOWN the screen, the frame pointer events report `clientY` in. A drag of
 * (dx, dy) pixels therefore moves the value by
 * `(dx * directionX + dy * directionY) / pixelsPerUnit` — positive along the
 * world direction, whichever way that direction happens to point on screen.
 */
export interface ScreenDragAxis {
  directionX: number;
  directionY: number;
  pixelsPerUnit: number;
  /** The head-on scale: pixels one world unit spans facing the camera. */
  fallbackPixelsPerUnit: number;
}

/**
 * The least screen scale a drag axis reads at, as a share of the head-on
 * scale. Below it a pixel would be worth too much of the value.
 */
const FORESHORTENED_FLOOR = 0.6;

/**
 * Pure. Projects `direction` at `point` through `camera` into a viewport of
 * `width` × `height` CSS pixels. Falls back to screen-vertical (a drag UP the
 * screen reads positive) when the direction is nearly head-on, and never lets
 * a foreshortened direction drop below 60% of the head-on scale, so tiny
 * pixel motions cannot turn into huge values.
 *
 * The camera's world matrices must be current.
 */
export function screenDragAxis(
  point: THREE.Vector3,
  direction: THREE.Vector3,
  camera: THREE.Camera,
  viewport: { width: number; height: number },
  fallbackPixelsPerUnit: number
): ScreenDragAxis {
  const projectedStart = point.clone().project(camera);
  const projectedEnd = point.clone().add(direction).project(camera);
  const projectedX = ((projectedEnd.x - projectedStart.x) * viewport.width) / 2;
  // NDC +Y is up; client +Y is down.
  const projectedY =
    (-(projectedEnd.y - projectedStart.y) * viewport.height) / 2;
  const projectedLength = Math.hypot(projectedX, projectedY);
  const usable = projectedLength >= fallbackPixelsPerUnit * 0.15;
  return {
    directionX: usable ? projectedX / projectedLength : 0,
    directionY: usable ? projectedY / projectedLength : -1,
    pixelsPerUnit: Math.max(
      usable ? projectedLength : fallbackPixelsPerUnit,
      fallbackPixelsPerUnit * FORESHORTENED_FLOOR,
      0.1
    ),
    fallbackPixelsPerUnit
  };
}

/** Pure. The signed world distance a pointer drag of (dx, dy) px reads. */
export function screenDragValue(
  axis: Pick<ScreenDragAxis, 'directionX' | 'directionY' | 'pixelsPerUnit'>,
  dx: number,
  dy: number
): number {
  return (dx * axis.directionX + dy * axis.directionY) / axis.pixelsPerUnit;
}

/**
 * Pure. The travel along a world line that the pointer names now: where its
 * ray passes closest to the line, less `grabTravel` (where the press's ray
 * passed, less the value the handle stood at), so the hand keeps the offset
 * it grabbed the handle at. Exact under perspective: a handle travelling
 * toward or away from the camera stays under the hand, where the press-time
 * screen linearisation (`screenDragValue`) left it drifting further off the
 * pointer the further it went.
 *
 * Null where the line is too foreshortened to read from a ray (`axis` was
 * floored) or runs along it: the caller keeps the linear mapping, whose floor
 * bounds how much a pixel is worth.
 */
export function rayAxisTravel(
  ray: THREE.Ray,
  origin: THREE.Vector3,
  direction: THREE.Vector3,
  axis: Pick<ScreenDragAxis, 'pixelsPerUnit' | 'fallbackPixelsPerUnit'>,
  grabTravel: number
): number | null {
  if (
    !(axis.pixelsPerUnit > axis.fallbackPixelsPerUnit * FORESHORTENED_FLOOR)
  ) {
    return null;
  }
  const along = closestAxisT(ray, origin, direction);
  return along === null || !Number.isFinite(along) ? null : along - grabTravel;
}
