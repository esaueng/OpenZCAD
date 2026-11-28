import * as THREE from 'three';
import {
  forEachDrawnPoint,
  type CylinderProfilePreview
} from '@openzcad/viewport';
import type { DrawnBounds } from '../../lib/drawnOffsetReport';

const point = new THREE.Vector3();

/**
 * The world box of the model points an object draws, read through each
 * mesh's world matrix (`forEachDrawnPoint`): tight under any transform,
 * where a box moved through the matrix (`Box3.setFromObject` without
 * `precise`) grows under a tilted radial scale, and blind to what is not
 * drawn (hidden batches, idle zero-filled capacity). Null when nothing is.
 */
export function drawnMeshBounds(object: THREE.Object3D): DrawnBounds | null {
  const box = new THREE.Box3();
  object.updateMatrixWorld(true);
  forEachDrawnPoint(object, (attribute, index, owner) => {
    point.fromBufferAttribute(attribute, index).applyMatrix4(owner.matrixWorld);
    box.expandByPoint(point);
  });
  return box.isEmpty() ? null : toBounds(box);
}

/** A radius proxy as the viewer holds it. */
export interface RadiusProxyBoundsState {
  object: THREE.Object3D;
  profile?: CylinderProfilePreview | undefined;
  originalRadius: number;
}

/**
 * Where a cylinder radius proxy draws what it moved at `radius`, as a
 * world box: a profile proxy's own box of the drawn points it moved, or,
 * for a proxy that scales the whole part about its axis, every point the
 * part draws at that scale. Null while it draws the part as it is (the
 * drag back at its starting radius) or draws nothing.
 */
export function cylinderRadiusProxyBounds(
  proxy: RadiusProxyBoundsState,
  radius: number
): DrawnBounds | null {
  if (radius === proxy.originalRadius) return null;
  if (proxy.profile?.movedBounds) {
    const moved = proxy.profile.movedBounds();
    if (!moved) return null;
    proxy.object.updateMatrixWorld(true);
    // The profile moves world-space vertices on an unmoved object; its box
    // goes through the matrix only in case one is set.
    return toBounds(
      new THREE.Box3(
        new THREE.Vector3(moved.min.x, moved.min.y, moved.min.z),
        new THREE.Vector3(moved.max.x, moved.max.y, moved.max.z)
      ).applyMatrix4(proxy.object.matrixWorld)
    );
  }
  // Scaled about its axis as a whole: every point it draws moved. Read
  // once per rendered frame, and only while a section view is on.
  return drawnMeshBounds(proxy.object);
}

function toBounds(box: THREE.Box3): DrawnBounds {
  return {
    min: { x: box.min.x, y: box.min.y, z: box.min.z },
    max: { x: box.max.x, y: box.max.y, z: box.max.z }
  };
}
