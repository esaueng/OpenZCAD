import * as THREE from 'three';

/** What of `mesh` a reader sees: not a press volume, nor a faded-out part. */
function isDrawn(mesh: THREE.Mesh): boolean {
  const materials = Array.isArray(mesh.material)
    ? mesh.material
    : [mesh.material];
  return materials.some((material) => material.visible && material.opacity > 0);
}

/**
 * The stretch of the screen, top to bottom in client pixels, that what
 * `groups` draw covers on `canvas`, or null when they draw nothing.
 *
 * Handles are measured with this before the view is lifted clear of a sheet.
 * Their press volumes are several times the arrow, so a bounding box of the
 * whole group lifted the view that much too far and ran the part up under the
 * header. Each vertex counts for itself for the same reason: the corners of a
 * box around a gizmo's rings and arrows stand well off all of them.
 */
export function drawnScreenReach(
  groups: readonly THREE.Object3D[],
  camera: THREE.Camera,
  canvas: { top: number; height: number }
): { top: number; bottom: number } | null {
  let top = Infinity;
  let bottom = -Infinity;
  const point = new THREE.Vector3();
  const add = (mesh: THREE.Mesh) => {
    const { y } = point.applyMatrix4(mesh.matrixWorld).project(camera);
    const at = canvas.top + ((1 - y) / 2) * canvas.height;
    top = Math.min(top, at);
    bottom = Math.max(bottom, at);
  };
  for (const group of groups) {
    group.updateWorldMatrix(true, true);
    group.traverseVisible((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      const mesh = object as THREE.Mesh;
      if (!isDrawn(mesh)) return;
      const position = mesh.geometry.getAttribute('position');
      if (!position || mesh.geometry instanceof THREE.InstancedBufferGeometry) {
        // A fat line's own vertices are one segment's template.
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        const box = mesh.geometry.boundingBox;
        if (!box || box.isEmpty()) return;
        for (let corner = 0; corner < 8; corner += 1) {
          point.set(
            corner & 1 ? box.max.x : box.min.x,
            corner & 2 ? box.max.y : box.min.y,
            corner & 4 ? box.max.z : box.min.z
          );
          add(mesh);
        }
        return;
      }
      for (let index = 0; index < position.count; index += 1) {
        point.fromBufferAttribute(position, index);
        add(mesh);
      }
    });
  }
  return bottom >= top ? { top, bottom } : null;
}
