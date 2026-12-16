import * as THREE from 'three';
import type { FaceTopology } from '@openzcad/shared';
import { forEachMesh } from '../pick/meshes';

class FaceHighlightGeometry extends THREE.BufferGeometry {
  override dispose() {
    // Three releases every attached attribute on disposal. These two belong
    // to the body, which continues drawing after a hover or selection ends.
    this.deleteAttribute('position');
    this.deleteAttribute('normal');
    super.dispose();
  }
}

type FaceSlice = Pick<FaceTopology, 'triangleStart' | 'triangleCount'>;

/**
 * Builds one face-only index slice over the body's installed render buffers.
 * Sharing the position and normal attributes keeps selection shading identical
 * to the body, including its topology-aware smoothing groups. Several faces
 * (one wall an exporter wrote in pieces, see `wholeFaceFrom`) make one slice;
 * a piece without triangles is skipped, and one whose range the buffers do
 * not hold fails the whole slice.
 */
export function createFaceHighlightGeometry(
  bodyObject: THREE.Object3D,
  face: FaceSlice | readonly FaceSlice[]
): THREE.BufferGeometry | null {
  const installed: THREE.BufferGeometry[] = [];
  forEachMesh(bodyObject, (mesh) => {
    if (installed.length === 0) {
      installed.push(mesh.geometry);
    }
  });
  const source = installed[0];
  if (!source) {
    return null;
  }

  const position = source.getAttribute('position');
  const normal = source.getAttribute('normal');
  const index = source.getIndex();
  if (!position || !normal || !index) {
    return null;
  }
  const faces: readonly FaceSlice[] = Array.isArray(face) ? face : [face];
  const ranges: [number, number][] = [];
  for (const piece of faces) {
    const start = piece.triangleStart * 3;
    const end = (piece.triangleStart + piece.triangleCount) * 3;
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < start ||
      end > index.count
    ) {
      return null;
    }
    // A piece the tessellation left without triangles draws nothing; the
    // rest of its wall still does.
    if (end > start) ranges.push([start, end]);
  }
  if (ranges.length === 0) {
    return null;
  }

  const geometry = new FaceHighlightGeometry();
  geometry.setAttribute('position', position);
  geometry.setAttribute('normal', normal);
  if (ranges.length === 1) {
    const [start, end] = ranges[0]!;
    geometry.setIndex(
      new THREE.BufferAttribute(index.array.slice(start, end), 1)
    );
    return geometry;
  }
  const indices = index.array;
  const total = ranges.reduce((sum, [start, end]) => sum + end - start, 0);
  const slice = new (
    indices.constructor as new (length: number) => typeof indices
  )(total);
  let at = 0;
  for (const [start, end] of ranges) {
    slice.set(indices.subarray(start, end), at);
    at += end - start;
  }
  geometry.setIndex(new THREE.BufferAttribute(slice, 1));
  return geometry;
}
