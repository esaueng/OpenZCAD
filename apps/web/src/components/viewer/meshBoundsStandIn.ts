import * as THREE from 'three';
import type { GeometryBodyRepresentation } from '@openzcad/shared';

const boundsByMesh = new WeakMap<
  GeometryBodyRepresentation['mesh'],
  THREE.Box3
>();

/**
 * An invisible object whose bounds are a body's mesh bounds, for a body that
 * is not drawn yet. Fitting the opening view to these with the drawn bodies
 * frames the whole model, as it would once every body is shown. Never added
 * to a scene.
 */
export function meshBoundsStandIn(
  body: Pick<GeometryBodyRepresentation, 'mesh'>
): THREE.Object3D {
  let box = boundsByMesh.get(body.mesh);
  if (!box) {
    box = new THREE.Box3();
    const vertices = body.mesh.vertices;
    const point = new THREE.Vector3();
    for (let index = 0; index + 2 < vertices.length; index += 3)
      box.expandByPoint(
        point.set(vertices[index]!, vertices[index + 1]!, vertices[index + 2])
      );
    boundsByMesh.set(body.mesh, box);
  }
  return boundsStandIn(box);
}

/** An invisible object that measures as `box`. Never added to a scene. */
export function boundsStandIn(box: THREE.Box3): THREE.Object3D {
  const geometry = new THREE.BufferGeometry();
  geometry.boundingBox = box.clone();
  return new THREE.Mesh(geometry);
}
