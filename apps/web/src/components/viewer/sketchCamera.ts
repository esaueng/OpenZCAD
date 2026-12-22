import * as THREE from 'three';
import type { Vector3 } from '@openzcad/shared';
import type { CameraPose } from '@openzcad/viewport';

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
