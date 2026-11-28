import * as THREE from 'three';
import type { CylinderProfilePreview } from '@openzcad/viewport';
import type { DrawnBounds } from '../../lib/drawnOffsetReport';

const point = new THREE.Vector3();

/**
 * The world box of the model points an object draws, read vertex by vertex
 * through each mesh's world matrix: tight under any transform, where a box
 * moved through the matrix (`Box3.setFromObject` without `precise`) grows
 * under a tilted radial scale. Fat lines contribute their segment ends,
 * not the screen quad their `position` holds. Null when nothing is drawn.
 */
export function drawnMeshBounds(object: THREE.Object3D): DrawnBounds | null {
  const box = new THREE.Box3();
  object.updateMatrixWorld(true);
  object.traverse((child) => {
    const geometry = (child as THREE.Mesh).geometry;
    if (!(geometry instanceof THREE.BufferGeometry)) return;
    const names = geometry.hasAttribute('instanceStart')
      ? ['instanceStart', 'instanceEnd']
      : ['position'];
    for (const name of names) {
      const attribute = geometry.getAttribute(name);
      if (!attribute || attribute.itemSize !== 3) continue;
      for (let index = 0; index < attribute.count; index += 1) {
        point.fromBufferAttribute(attribute, index);
        point.applyMatrix4(child.matrixWorld);
        box.expandByPoint(point);
      }
    }
  });
  return box.isEmpty() ? null : toBounds(box);
}

/**
 * Where a cylinder radius proxy draws what it moved, as a world box: a
 * profile proxy's own box of the points it moved, or, for a proxy that
 * scales the whole part about its axis, every point the part draws. Null
 * while it draws the part as it is (`atRest`: the drag is back at the
 * radius it started from).
 */
export function cylinderRadiusProxyBounds(proxy: {
  object: THREE.Object3D;
  profile?: CylinderProfilePreview | undefined;
  atRest: boolean;
}): DrawnBounds | null {
  if (proxy.atRest) return null;
  if (proxy.profile?.movedBounds) {
    const moved = proxy.profile.movedBounds();
    if (!moved) return null;
    proxy.object.updateMatrixWorld(true);
    // The profile moves world-space vertices on an unmoved object; its box
    // goes through the matrix only in case one is set.
    const box = new THREE.Box3(
      new THREE.Vector3(moved.min.x, moved.min.y, moved.min.z),
      new THREE.Vector3(moved.max.x, moved.max.y, moved.max.z)
    ).applyMatrix4(proxy.object.matrixWorld);
    return toBounds(box);
  }
  return drawnMeshBounds(proxy.object);
}

function toBounds(box: THREE.Box3): DrawnBounds {
  return {
    min: { x: box.min.x, y: box.min.y, z: box.min.z },
    max: { x: box.max.x, y: box.max.y, z: box.max.z }
  };
}
