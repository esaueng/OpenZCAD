import * as THREE from 'three';
import type { Vector3 } from '@openzcad/shared';
import {
  computeNormalToFacePose,
  type CameraPose,
  type NdcFrame
} from '@openzcad/viewport';

/** Presentation-only: a view within one degree already faces this plane. */
export function alreadyFacesSketch(
  camera: THREE.Camera,
  normal: Vector3
): boolean {
  const direction = new THREE.Vector3(normal.x, normal.y, normal.z);
  if (direction.lengthSq() < 1e-12) return false;
  return (
    camera.getWorldDirection(new THREE.Vector3()).dot(direction.normalize()) <
    -Math.cos(Math.PI / 180)
  );
}

/** The visible roll, including a held plane roll rather than world up. */
export function sketchReturnUp(camera: THREE.Camera): THREE.Vector3 {
  return new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
}

/**
 * The view on screen as a pose a glide can go back to. An orthographic zoom
 * is no distance of the perspective camera's, so it is turned into one:
 * without that, a sketch zoomed by the wheel came back at its first size.
 */
export function drawnPose(view: {
  camera: THREE.PerspectiveCamera;
  orthographic: THREE.OrthographicCamera;
  projection: 'perspective' | 'orthographic';
  controls: { target: THREE.Vector3 };
}): CameraPose {
  const { camera, orthographic, controls } = view;
  const flat = view.projection === 'orthographic';
  const seen: THREE.Camera = flat ? orthographic : camera;
  const target = controls.target.clone();
  const offset = seen.position.clone().sub(target);
  if (flat && offset.lengthSq() > 1e-12) {
    offset.setLength(
      Math.abs(orthographic.top) /
        (Math.max(orthographic.zoom, 1e-4) *
          Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)))
    );
  }
  return {
    position: target.clone().add(offset),
    target,
    up: sketchReturnUp(seen),
    near: camera.near,
    far: camera.far
  };
}

/** A box's corners and `origin`, the points a sketch on a plane is drawn by. */
function sketchReach(model: THREE.Box3, origin: THREE.Vector3) {
  return [
    origin,
    ...Array.from(
      { length: 8 },
      (_, index) =>
        new THREE.Vector3(
          index & 1 ? model.max.x : model.min.x,
          index & 2 ? model.max.y : model.min.y,
          index & 4 ? model.max.z : model.min.z
        )
    )
  ];
}

/**
 * Where a touch stage opens a new sketch on a plane, when `pose` (head-on
 * over its origin, at the distance the camera had) would leave the model or
 * the origin under something: both framed in `stage`, what is left clear.
 * On an iPad held upright, with a panel docked and the sketch's rails up,
 * the origin stood in the middle of the canvas and the part to sketch on
 * wholly behind them (the iPad review, J7).
 *
 * Null keeps `pose`: nothing to frame, or nothing in the way of it.
 */
export function clearSketchPose(
  camera: THREE.PerspectiveCamera,
  pose: Pick<CameraPose, 'position' | 'target' | 'up'>,
  {
    origin,
    normal,
    up,
    model
  }: {
    origin: THREE.Vector3;
    normal: THREE.Vector3;
    up: THREE.Vector3 | null;
    model: THREE.Box3;
  },
  stage: NdcFrame | undefined,
  isClear: (corners: THREE.Vector3[]) => boolean
): CameraPose | null {
  if (model.isEmpty() || !stage) return null;
  const points = sketchReach(model, origin);
  const there = camera.clone();
  there.position.copy(pose.position);
  if (pose.up) there.up.copy(pose.up);
  else there.up.set(0, 0, 1);
  there.lookAt(pose.target);
  there.updateMatrixWorld();
  if (isClear(points.map((point) => point.clone().project(there)))) return null;
  const center = new THREE.Box3()
    .setFromPoints(points)
    .getCenter(new THREE.Vector3());
  return computeNormalToFacePose(camera, points, center, normal, up, stage);
}
