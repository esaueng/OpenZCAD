import * as THREE from 'three';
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
  /**
   * The direction projects long enough to read a pointer position along it
   * (`pointerAxisTravel`): neither the screen-vertical fallback nor floored.
   */
  readsFromPointer: boolean;
}

/**
 * The least screen scale a drag axis reads at, as a share of the head-on
 * scale. Below it a pixel would be worth too much of the value.
 */
const FORESHORTENED_FLOOR = 0.6;

/**
 * The share of the head-on scale a direction must project to for a drag to
 * follow it; below it the drag reads screen-vertical instead.
 */
export const HEAD_ON_SHARE = 0.15;

/**
 * Pure. The head-on scale at `point`: how many CSS pixels one world unit
 * facing `camera` spans in a viewport `viewportHeight` pixels tall. The
 * `fallbackPixelsPerUnit` every drag axis is read against.
 */
export function headOnPixelsPerUnit(
  camera: THREE.Camera,
  point: THREE.Vector3,
  viewportHeight: number
): number {
  if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
    const orthographic = camera as THREE.OrthographicCamera;
    return (
      (viewportHeight * orthographic.zoom) /
      Math.max(orthographic.top - orthographic.bottom, 0.0001)
    );
  }
  const perspective = camera as THREE.PerspectiveCamera;
  const distance = Math.max(perspective.position.distanceTo(point), 1);
  return (
    viewportHeight /
    (2 * Math.tan(THREE.MathUtils.degToRad(perspective.fov / 2)) * distance)
  );
}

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
  const usable = projectedLength >= fallbackPixelsPerUnit * HEAD_ON_SHARE;
  return {
    directionX: usable ? projectedX / projectedLength : 0,
    directionY: usable ? projectedY / projectedLength : -1,
    pixelsPerUnit: Math.max(
      usable ? projectedLength : fallbackPixelsPerUnit,
      fallbackPixelsPerUnit * FORESHORTENED_FLOOR,
      0.1
    ),
    fallbackPixelsPerUnit,
    readsFromPointer:
      usable && projectedLength > fallbackPixelsPerUnit * FORESHORTENED_FLOOR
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
 * Pure. The travel along a world line that the pointer names now, less
 * `grabTravel` (where the press named, less the value the handle stood at), so
 * the hand keeps the offset it grabbed the handle at. Exact under
 * perspective: a handle travelling toward or away from the camera stays under
 * the hand, where the press-time screen linearisation (`screenDragValue`) left
 * it drifting further off the pointer the further it went.
 *
 * The pointer is first dropped onto the line's screen image (the foot of its
 * perpendicular), so only motion along the line moves the value — motion
 * across it reads zero, as with the linear mapping — and the ray through that
 * foot meets the line itself.
 *
 * Null where the line is too foreshortened to read (`axis.readsFromPointer`
 * false, including the screen-vertical fallback), where the foot's ray runs
 * along the line, or where the point it names lies behind the camera (the
 * pointer past the line's vanishing point). The caller keeps its last reading
 * or the linear mapping, whose floor bounds how much a pixel is worth.
 *
 * `pointer` is in CSS pixels within `viewport` (+Y down). The camera's world
 * and projection matrices must be current.
 */
export function pointerAxisTravel(
  pointer: { x: number; y: number },
  camera: THREE.Camera,
  viewport: { width: number; height: number },
  origin: THREE.Vector3,
  direction: THREE.Vector3,
  axis: Pick<ScreenDragAxis, 'directionX' | 'directionY' | 'readsFromPointer'>,
  grabTravel: number
): number | null {
  if (!axis.readsFromPointer || viewport.width <= 0 || viewport.height <= 0) {
    return null;
  }
  const anchor = origin.clone().project(camera);
  const anchorX = ((anchor.x + 1) / 2) * viewport.width;
  const anchorY = ((1 - anchor.y) / 2) * viewport.height;
  const along =
    (pointer.x - anchorX) * axis.directionX +
    (pointer.y - anchorY) * axis.directionY;
  const footX = anchorX + along * axis.directionX;
  const footY = anchorY + along * axis.directionY;
  if (!Number.isFinite(footX) || !Number.isFinite(footY)) return null;
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(
    new THREE.Vector2(
      (footX / viewport.width) * 2 - 1,
      1 - (footY / viewport.height) * 2
    ),
    camera
  );
  const ray = raycaster.ray;
  const t = closestAxisT(ray, origin, direction);
  if (t === null || !Number.isFinite(t)) return null;
  const named = origin.clone().addScaledVector(direction, t);
  // Past the vanishing point the line's nearest approach is behind the eye:
  // reading it would flip a shrink into a huge growth.
  if (!(named.sub(ray.origin).dot(ray.direction) > 0)) return null;
  return t - grabTravel;
}
